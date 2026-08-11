import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { startMonitoring } from "../src/monitor.js";
import { sign } from "../src/signer.js";
import {
  TEST_APP_ID,
  TEST_SIGNING_KEY,
  findClosedPort,
  makeTempDir,
  recordingLogger,
  removeTempDir,
  startTestIngest,
  writePackage,
} from "./helpers.js";

const tempDirs: string[] = [];

function fixtureRoot(): string {
  const dir = makeTempDir();
  tempDirs.push(dir);
  writePackage(dir, "node_modules/express", { name: "express", version: "4.21.2" });
  return dir;
}

after(() => {
  for (const dir of tempDirs) removeTempDir(dir);
});

function baseOptions(ingestUrl: string) {
  return {
    ingestUrl,
    appId: TEST_APP_ID,
    signingKey: TEST_SIGNING_KEY,
    appRoot: fixtureRoot(),
    environmentName: "production",
  };
}

test("reports immediately on start", async () => {
  const ingest = await startTestIngest();
  const monitor = startMonitoring({ ...baseOptions(ingest.url), logger: recordingLogger() });
  try {
    const request = await ingest.waitForRequest();
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/ingest/sensor");
  } finally {
    monitor.stop();
    await ingest.close();
  }
});

test("sends the envelope the endpoint expects", async () => {
  const ingest = await startTestIngest();
  const monitor = startMonitoring({ ...baseOptions(ingest.url), logger: recordingLogger() });
  try {
    const request = await ingest.waitForRequest();

    assert.ok(request.contentType?.startsWith("application/json"));

    const envelope = JSON.parse(request.body) as Record<string, unknown>;
    // Lowercase keys, matching the .NET agent. The endpoint binds this outer
    // object case-insensitively, but parity between the clients is the point.
    assert.deepEqual(Object.keys(envelope).sort(), ["payload", "signature"]);
    assert.equal(typeof envelope["payload"], "string", "payload must be a JSON string, not an object");
    assert.match(envelope["signature"] as string, /^[0-9a-f]{64}$/);
  } finally {
    monitor.stop();
    await ingest.close();
  }
});

test("signs the exact bytes it transmits", async () => {
  const ingest = await startTestIngest();
  const monitor = startMonitoring({ ...baseOptions(ingest.url), logger: recordingLogger() });
  try {
    const request = await ingest.waitForRequest();
    const envelope = JSON.parse(request.body) as { payload: string; signature: string };

    // This is the rule that breaks a port silently: sign one serialization,
    // send another, and every request comes back 401 looking like a bad key.
    assert.equal(sign(envelope.payload, TEST_SIGNING_KEY), envelope.signature);
  } finally {
    monitor.stop();
    await ingest.close();
  }
});

test("the inner payload is PascalCase and complete", async () => {
  const ingest = await startTestIngest();
  const monitor = startMonitoring({ ...baseOptions(ingest.url), logger: recordingLogger() });
  try {
    const request = await ingest.waitForRequest();
    const envelope = JSON.parse(request.body) as { payload: string };
    const payload = JSON.parse(envelope.payload) as Record<string, unknown>;

    assert.deepEqual(Object.keys(payload), [
      "AppId",
      "RuntimeVersion",
      "EnvironmentName",
      "Packages",
      "Ecosystem",
      "CollectedAt",
    ]);
    assert.equal(payload["AppId"], TEST_APP_ID);
    assert.equal(payload["EnvironmentName"], "production");
    assert.deepEqual(payload["Packages"], [{ Name: "express", Version: "4.21.2" }]);
  } finally {
    monitor.stop();
    await ingest.close();
  }
});

test("sends no authentication headers — the signature is the credential", async () => {
  const ingest = await startTestIngest();
  const monitor = startMonitoring({ ...baseOptions(ingest.url), logger: recordingLogger() });
  try {
    const request = await ingest.waitForRequest();

    assert.equal(request.headers["authorization"], undefined);
    const custom = Object.keys(request.headers).filter((h) => h.toLowerCase().startsWith("x-"));
    assert.deepEqual(custom, []);
  } finally {
    monitor.stop();
    await ingest.close();
  }
});

test("logs one line per accepted snapshot", async () => {
  const ingest = await startTestIngest(202);
  const logger = recordingLogger();
  const monitor = startMonitoring({ ...baseOptions(ingest.url), logger });
  try {
    const accepted = await monitor.reportOnce();

    assert.equal(accepted, true);
    assert.ok(logger.infos.some((m) => m.includes("Monitoring snapshot reported (1 packages).")));
    assert.deepEqual(logger.warns, []);
  } finally {
    monitor.stop();
    await ingest.close();
  }
});

test("a 500 is logged and swallowed", async () => {
  const ingest = await startTestIngest(500);
  const logger = recordingLogger();
  const monitor = startMonitoring({ ...baseOptions(ingest.url), logger });
  try {
    const accepted = await monitor.reportOnce();

    assert.equal(accepted, false);
    assert.ok(logger.warns.some((w) => w.message.includes("will retry next interval")));
  } finally {
    monitor.stop();
    await ingest.close();
  }
});

test("a 401 is logged and swallowed", async () => {
  const ingest = await startTestIngest(401);
  const logger = recordingLogger();
  const monitor = startMonitoring({ ...baseOptions(ingest.url), logger });
  try {
    assert.equal(await monitor.reportOnce(), false);
    assert.ok(logger.warns.length > 0);
  } finally {
    monitor.stop();
    await ingest.close();
  }
});

test("an unreachable endpoint is logged and swallowed", async () => {
  const port = await findClosedPort();
  const logger = recordingLogger();
  const monitor = startMonitoring({
    ...baseOptions(`http://127.0.0.1:${port}/ingest/sensor`),
    logger,
  });
  try {
    assert.equal(await monitor.reportOnce(), false);
    assert.ok(logger.warns.some((w) => w.message.includes("will retry next interval")));
  } finally {
    monitor.stop();
  }
});

test("keeps reporting after a failure", async () => {
  const ingest = await startTestIngest(500);
  const logger = recordingLogger();
  const monitor = startMonitoring({ ...baseOptions(ingest.url), logger });
  try {
    assert.equal(await monitor.reportOnce(), false);
    ingest.respondWith(202);
    assert.equal(await monitor.reportOnce(), true);
  } finally {
    monitor.stop();
    await ingest.close();
  }
});

test("stop() halts reporting and is idempotent", async () => {
  const ingest = await startTestIngest();
  const monitor = startMonitoring({
    ...baseOptions(ingest.url),
    intervalMs: 25,
    logger: recordingLogger(),
  });
  await ingest.waitForRequest();

  monitor.stop();
  monitor.stop();

  const afterStop = ingest.requests.length;
  await delay(120);

  assert.equal(ingest.requests.length, afterStop, "no requests after stop()");
  assert.equal(await monitor.reportOnce(), false, "reportOnce is inert after stop()");
  await ingest.close();
});

test("stop() during an in-flight request does not log a warning", async () => {
  const ingest = await startTestIngest();
  const logger = recordingLogger();
  const monitor = startMonitoring({ ...baseOptions(ingest.url), logger });

  const inFlight = monitor.reportOnce();
  monitor.stop();
  assert.equal(await inFlight, false);

  // An aborted request is a shutdown, not a failure. Warning about it would
  // put a scary line in the host's logs on every clean exit.
  assert.deepEqual(logger.warns, []);
  await ingest.close();
});

test("reports again on the interval", async () => {
  const ingest = await startTestIngest();
  const monitor = startMonitoring({
    ...baseOptions(ingest.url),
    intervalMs: 40,
    logger: recordingLogger(),
  });
  try {
    await ingest.waitForRequest(3);
    assert.ok(ingest.requests.length >= 3);
  } finally {
    monitor.stop();
    await ingest.close();
  }
});

test("times out a hung endpoint instead of hanging forever", async () => {
  // A server that accepts the connection and never answers — a wedged
  // endpoint, which is worse for the host than a refused one because `fetch`
  // has no timeout of its own to fall back on.
  const ingest = await startTestIngest();
  ingest.hang();
  const logger = recordingLogger();
  const monitor = startMonitoring({ ...baseOptions(ingest.url), timeoutMs: 150, logger });
  try {
    const started = Date.now();
    assert.equal(await monitor.reportOnce(), false);

    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 100, `gave up before the timeout (${elapsed}ms)`);
    assert.ok(elapsed < 3_000, `did not give up (${elapsed}ms)`);
    assert.ok(logger.warns.some((w) => w.message.includes("will retry next interval")));
  } finally {
    monitor.stop();
    await ingest.close();
  }
});

test("rejects a non-GUID app id at startup", async () => {
  const ingest = await startTestIngest();
  try {
    assert.throws(
      () => startMonitoring({ ...baseOptions(ingest.url), appId: "not-a-guid" }),
      /appId must be a GUID/,
    );
    // Nothing was sent: the endpoint answers 400 for this, which reads as a
    // malformed payload rather than a configuration mistake.
    assert.equal(ingest.requests.length, 0);
  } finally {
    await ingest.close();
  }
});

test("rejects missing and malformed options at startup", () => {
  const ok = baseOptions("http://127.0.0.1:1/ingest/sensor");

  assert.throws(() => startMonitoring({ ...ok, ingestUrl: "" }), /ingestUrl is required/);
  assert.throws(() => startMonitoring({ ...ok, ingestUrl: "not a url" }), /not a valid URL/);
  assert.throws(() => startMonitoring({ ...ok, ingestUrl: "ftp://host/x" }), /must be http or https/);
  assert.throws(() => startMonitoring({ ...ok, signingKey: "" }), /signingKey is required/);
  assert.throws(() => startMonitoring({ ...ok, intervalMs: 0 }), /intervalMs must be a positive/);
  assert.throws(() => startMonitoring({ ...ok, timeoutMs: -1 }), /timeoutMs must be a positive/);
});

test("exposes the resolved options", async () => {
  const ingest = await startTestIngest();
  const monitor = startMonitoring({ ...baseOptions(ingest.url), logger: recordingLogger() });
  try {
    assert.equal(monitor.options.intervalMs, 24 * 60 * 60 * 1000);
    assert.equal(monitor.options.timeoutMs, 30_000);
    assert.equal(monitor.options.appId, TEST_APP_ID);
  } finally {
    monitor.stop();
    await ingest.close();
  }
});
