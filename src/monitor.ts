import { type MonitoringOptions, type ResolvedOptions, resolveOptions } from "./options.js";
import { collect } from "./snapshot.js";
import { sign } from "./signer.js";

/** A running agent. */
export interface MonitoringHandle {
  /**
   * Stops reporting and aborts any request in flight. Idempotent, and safe to
   * call from a shutdown hook.
   */
  stop(): void;
  /**
   * Reports once, now, without disturbing the schedule. Never rejects.
   *
   * @returns `true` if the endpoint accepted the snapshot.
   */
  reportOnce(): Promise<boolean>;
  /** The options actually in use, with defaults resolved. */
  readonly options: Readonly<ResolvedOptions>;
}

/**
 * Starts reporting snapshots on the configured interval.
 *
 * Reports immediately, then every `intervalMs` (24 hours by default), until
 * {@link MonitoringHandle.stop} is called or the process exits.
 *
 * Two guarantees are worth stating plainly, because the whole package is built
 * around keeping them true:
 *
 * - **It cannot break the host.** Every reporting cycle is wrapped in
 *   catch-log-continue, and the interval timer is `unref`'d, so an unreachable
 *   endpoint costs the host nothing and the agent never keeps a process alive.
 * - **The channel is one-way.** Nothing is listened for, nothing is executed,
 *   and no response body is ever interpreted.
 *
 * Malformed *configuration* is the one thing that does throw, and it throws
 * here at startup rather than failing silently for a day.
 *
 * @throws {TypeError} If any option is missing or malformed.
 *
 * @example
 * ```ts
 * const monitor = startMonitoring({
 *   ingestUrl: process.env.MONITORING_INGEST_URL!,
 *   appId: process.env.MONITORING_APP_ID!,
 *   signingKey: process.env.MONITORING_SIGNING_KEY!,
 * });
 * ```
 */
export function startMonitoring(options: MonitoringOptions): MonitoringHandle {
  const opts = resolveOptions(options);
  const stopController = new AbortController();
  let stopped = false;

  const runReport = async (): Promise<boolean> => {
    if (stopped) return false;
    try {
      return await report(opts, stopController.signal);
    } catch (error) {
      // A report that fails waits for the next interval, exactly as the .NET
      // agent does. No retry, no backoff: a monitoring agent that gets busier
      // when the endpoint is down is a monitoring agent that makes outages
      // worse.
      if (!stopped) opts.logger.warn("Monitoring report failed; will retry next interval.", error);
      return false;
    }
  };

  const timer = setInterval(() => void runReport(), opts.intervalMs);
  // Never hold the process open. .NET has a host that owns the lifetime;
  // in Node a live timer is the difference between a script exiting and
  // hanging, which would be precisely the "cannot break the host" violation
  // this package promises against.
  timer.unref();

  void runReport();

  return {
    options: opts,
    reportOnce: runReport,
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      stopController.abort(new Error("monitoring stopped"));
    },
  };
}

/**
 * Collects, signs, and POSTs one snapshot.
 *
 * @returns `true` when the endpoint accepted it.
 * @throws On any collection, network, or non-2xx failure — the caller logs and continues.
 */
async function report(opts: ResolvedOptions, stopSignal: AbortSignal): Promise<boolean> {
  const snapshot = collect({
    appId: opts.appId,
    environmentName: opts.environmentName,
    appRoot: opts.appRoot,
  });

  // Serialized exactly once. This string is what gets signed and what gets
  // sent; re-serializing between the two would produce a signature the
  // endpoint rejects, and the failure would look like a bad key.
  const payload = JSON.stringify(snapshot);
  const signature = sign(payload, opts.signingKey);

  // Envelope keys are lowercase. The endpoint binds this outer object with
  // case-insensitive web defaults, but the .NET agent sends lowercase and
  // wire-level parity between the two clients is worth keeping.
  const body = JSON.stringify({ payload, signature });

  const response = await post(opts, body, stopSignal);

  // The channel is one-way: the body is drained to release the connection and
  // then discarded unread.
  await response.arrayBuffer().catch(() => undefined);

  if (!response.ok) {
    throw new Error(`Ingest endpoint returned ${response.status} ${response.statusText}`.trimEnd());
  }

  opts.logger.info(`Monitoring snapshot reported (${snapshot.Packages.length} packages).`);
  return true;
}

function post(opts: ResolvedOptions, body: string, stopSignal: AbortSignal): Promise<Response> {
  // Built by hand rather than with AbortSignal.any, which landed mid-20.x and
  // would quietly raise this package's Node floor.
  const controller = new AbortController();
  const onStop = (): void => controller.abort(stopSignal.reason);

  if (stopSignal.aborted) controller.abort(stopSignal.reason);
  else stopSignal.addEventListener("abort", onStop, { once: true });

  const timer = setTimeout(
    () => controller.abort(new Error(`Ingest request timed out after ${opts.timeoutMs}ms`)),
    opts.timeoutMs,
  );
  timer.unref();

  return fetch(opts.ingestUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    signal: controller.signal,
  }).finally(() => {
    clearTimeout(timer);
    stopSignal.removeEventListener("abort", onStop);
  });
}
