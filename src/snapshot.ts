import { findAppRoot, readInstalledPackages } from "./packages.js";
import { resolveEnvironmentName } from "./options.js";

/**
 * One installed package.
 *
 * The PascalCase field names are not a style choice. The ingest endpoint
 * deserializes this payload with default `System.Text.Json` options, which are
 * case-sensitive — camelCase keys bind to nulls and the request is rejected
 * with a 400.
 */
export interface PackageInfo {
  /** Package name, e.g. `express` or `@fastify/cors`. */
  Name: string;
  /** Version from the installed package's own `package.json`. */
  Version: string;
}

/**
 * Everything the agent reports. This is the complete data surface — no logs,
 * no request payloads, no user data, no environment variables.
 *
 * Property order matters. `JSON.stringify` follows insertion order, and the
 * emitted string is both what gets signed and what the .NET agent's output is
 * diffed against.
 */
export interface MonitoringSnapshot {
  /** The monitored app's id, issued by William Belle LLC. */
  AppId: string;
  /** The runtime this process is actually on, e.g. `Node.js 22.5.1`. */
  RuntimeVersion: string;
  /** The environment this process believes it is in. */
  EnvironmentName: string;
  /** The runtime dependencies of this deployment. */
  Packages: PackageInfo[];
  /**
   * Which advisory registry {@link Packages} belong to, spelled the way that
   * registry spells it. Constant per agent.
   *
   * Sent rather than left to be inferred. The endpoint can read it out of
   * {@link RuntimeVersion} instead, and does for agents older than this one,
   * but that only holds for as long as both agents keep describing themselves
   * the same way — and the wrong registry either misses a real advisory or
   * matches an unrelated package that shares a name.
   */
  Ecosystem: string;
  /**
   * When the snapshot was taken, ISO-8601. Sent and signed, but the endpoint
   * records its own receive time and ignores this — kept for parity with the
   * .NET agent and for reading a payload by hand.
   */
  CollectedAt: string;
}

/** Inputs to {@link collect}. */
export interface CollectOptions {
  /** The monitored app's id. */
  appId: string;
  /** Overrides the `NODE_ENV`-derived default. */
  environmentName?: string;
  /** Overrides the {@link findAppRoot} search. */
  appRoot?: string;
}

/** How the advisory database spells this agent's registry. */
const ECOSYSTEM = "npm";

/**
 * Takes a snapshot of this process and its deployment.
 *
 * Reads only: the Node version, the environment name, and the runtime
 * dependency tree. Nothing here touches the network, and nothing here can be
 * influenced from outside the process.
 */
export function collect(options: CollectOptions): MonitoringSnapshot {
  const appRoot = options.appRoot ?? findAppRoot();

  // Insertion order is the wire order — see the note on MonitoringSnapshot.
  return {
    AppId: options.appId,
    RuntimeVersion: `Node.js ${process.versions.node}`,
    EnvironmentName: options.environmentName ?? resolveEnvironmentName(),
    Packages: readInstalledPackages(appRoot),
    Ecosystem: ECOSYSTEM,
    CollectedAt: new Date().toISOString(),
  };
}
