import { createServer, type IncomingMessage, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { MonitoringLogger } from "../src/options.js";

/**
 * Fixture trees are built at run time rather than checked in: a directory
 * literally named `node_modules` would be swallowed by .gitignore and npm's
 * own packing rules, and symlink cycles do not survive a git checkout.
 */
export function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "wb-monitoring-"));
}

export function removeTempDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

/** Writes a package manifest at `root/relative/package.json`. Pass a string to
 * write it verbatim, which is how the malformed-manifest fixture is built. */
export function writePackage(root: string, relative: string, manifest: object | string): string {
  const dir = join(root, ...relative.split("/"));
  mkdirSync(dir, { recursive: true });
  const body = typeof manifest === "string" ? manifest : JSON.stringify(manifest, null, 2);
  writeFileSync(join(dir, "package.json"), body);
  return dir;
}

/** A logger that records instead of printing, so tests can assert on the two
 * lines the agent is allowed to emit. */
export interface RecordingLogger extends MonitoringLogger {
  infos: string[];
  warns: { message: string; error?: unknown }[];
}

export function recordingLogger(): RecordingLogger {
  const infos: string[] = [];
  const warns: { message: string; error?: unknown }[] = [];
  return {
    infos,
    warns,
    info(message) {
      infos.push(message);
    },
    warn(message, error) {
      warns.push({ message, error });
    },
  };
}

export interface CapturedRequest {
  method: string;
  url: string;
  contentType: string | undefined;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export interface TestIngest {
  url: string;
  requests: CapturedRequest[];
  /** Resolves with the nth request (1-based), whenever it arrives. */
  waitForRequest(count?: number): Promise<CapturedRequest>;
  /** Sets the status code answered to every subsequent request. */
  respondWith(status: number): void;
  /** Accepts subsequent requests and never answers them, which is what a
   * partitioned or wedged endpoint looks like from the client side. */
  hang(): void;
  close(): Promise<void>;
}

/** An ephemeral ingest endpoint. Real HTTP, so the envelope, the headers, and
 * the exact signed bytes are all asserted against the wire rather than a mock. */
export async function startTestIngest(status = 202): Promise<TestIngest> {
  const requests: CapturedRequest[] = [];
  const waiters: { count: number; resolve: (request: CapturedRequest) => void }[] = [];
  let currentStatus = status;
  let hanging = false;

  const server: Server = createServer((request: IncomingMessage, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const captured: CapturedRequest = {
        method: request.method ?? "",
        url: request.url ?? "",
        contentType: request.headers["content-type"],
        headers: request.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      requests.push(captured);
      for (const waiter of waiters.splice(0)) {
        if (waiter.count <= requests.length) waiter.resolve(captured);
        else waiters.push(waiter);
      }
      if (!hanging) response.writeHead(currentStatus).end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");

  return {
    url: `http://127.0.0.1:${address.port}/ingest/sensor`,
    requests,
    waitForRequest(count = 1) {
      const existing = requests[count - 1];
      if (existing !== undefined) return Promise.resolve(existing);
      return new Promise<CapturedRequest>((resolve) => waiters.push({ count, resolve }));
    },
    respondWith(next: number) {
      currentStatus = next;
    },
    hang() {
      hanging = true;
    },
    close() {
      const closed = new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      // fetch keeps sockets alive, and server.close() waits for them. Without
      // this the suite spends seconds per test waiting on idle connections.
      server.closeAllConnections();
      return closed;
    },
  };
}

/** A port nothing is listening on, for the endpoint-is-down case. */
export async function findClosedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const { port } = address;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

/** Any valid GUID; the endpoint only cares that it parses. */
export const TEST_APP_ID = "8f14e45f-ceea-467a-9f6b-1c2d3e4f5a6b";
export const TEST_SIGNING_KEY = "a".repeat(64);
