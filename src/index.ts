/**
 * An in-app monitoring agent for Node.js applications.
 *
 * It reports, on a schedule, what only the inside of a running deployment can
 * see: the runtime it is actually on, the environment it thinks it is in, and
 * the package versions actually installed. It exposes no endpoint, accepts no
 * commands, collects no logs or user data, and cannot fail the host
 * application.
 *
 * @packageDocumentation
 */

export { startMonitoring, type MonitoringHandle } from "./monitor.js";
export {
  type MonitoringOptions,
  type MonitoringLogger,
  type ResolvedOptions,
  DEFAULT_INTERVAL_MS,
  DEFAULT_TIMEOUT_MS,
} from "./options.js";
export {
  collect,
  type CollectOptions,
  type MonitoringSnapshot,
  type PackageInfo,
} from "./snapshot.js";
export { findAppRoot, readInstalledPackages } from "./packages.js";
export { sign } from "./signer.js";
