/** Where log lines go. Anything with these two methods works: `console`, pino,
 * winston, or a no-op to silence the agent entirely. */
export interface MonitoringLogger {
  /** One line per successful report. */
  info(message: string): void;
  /** One line per failed report. The agent keeps running either way. */
  warn(message: string, error?: unknown): void;
}

/**
 * Where to report to, and as whom. The application id and signing key are
 * issued by William Belle LLC; keep the key in a secret store or environment
 * configuration, never in source.
 */
export interface MonitoringOptions {
  /** Ingest endpoint, e.g. `https://portal.williambelle.co/ingest/sensor`. */
  ingestUrl: string;
  /** The monitored app's id, issued by William Belle LLC. Must be a GUID. */
  appId: string;
  /**
   * Per-app signing key, issued by William Belle LLC. Store in a secret
   * manager or environment configuration, never in source.
   */
  signingKey: string;
  /** How often a snapshot is reported, in milliseconds. Default: 24 hours. */
  intervalMs?: number;
  /**
   * Directory to inventory packages from. Default: the nearest ancestor of
   * `process.cwd()` holding both a `package.json` and a `node_modules`.
   */
  appRoot?: string;
  /**
   * The environment this process believes it is in. Default: `NODE_ENV`, or
   * the literal `"unset"` when `NODE_ENV` is empty — reporting a made-up
   * default would hide exactly the misconfiguration this field exists to
   * catch.
   */
  environmentName?: string;
  /** Per-request timeout in milliseconds. Default: 30 seconds. */
  timeoutMs?: number;
  /** Where the agent's two log lines go. Default: `console`. */
  logger?: MonitoringLogger;
}

/** {@link MonitoringOptions} with every default filled in. */
export interface ResolvedOptions {
  ingestUrl: string;
  appId: string;
  signingKey: string;
  intervalMs: number;
  appRoot: string | undefined;
  environmentName: string;
  timeoutMs: number;
  logger: MonitoringLogger;
}

/** 24 hours, matching the .NET agent's default. */
export const DEFAULT_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** 30 seconds. `fetch` has no default timeout, and unbounded is worse. */
export const DEFAULT_TIMEOUT_MS = 30_000;

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PREFIX = "@williambelle-co/monitoring:";

const defaultLogger: MonitoringLogger = {
  info(message) {
    console.info(`${PREFIX} ${message}`);
  },
  warn(message, error) {
    if (error === undefined) console.warn(`${PREFIX} ${message}`);
    else console.warn(`${PREFIX} ${message}`, error);
  },
};

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${PREFIX} options.${field} is required and must be a non-empty string.`);
  }
  return value;
}

function requirePositive(value: unknown, field: string, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new TypeError(`${PREFIX} options.${field} must be a positive, finite number of milliseconds.`);
  }
  return value;
}

/**
 * Validates options and fills in defaults.
 *
 * Configuration errors throw here, at startup, rather than surfacing as a
 * silent 400 a day later. This is a deliberate divergence from the .NET agent,
 * where `required` is a compile-time hint only and a misconfigured app fails
 * at HTTP time. Everything that can go wrong *after* startup is still caught
 * and swallowed — the agent must never take down the host.
 *
 * @throws {TypeError} If any option is missing or malformed.
 */
export function resolveOptions(options: MonitoringOptions): ResolvedOptions {
  if (options === null || typeof options !== "object") {
    throw new TypeError(`${PREFIX} options object is required.`);
  }

  const ingestUrl = requireString(options.ingestUrl, "ingestUrl");
  let parsed: URL;
  try {
    parsed = new URL(ingestUrl);
  } catch {
    throw new TypeError(`${PREFIX} options.ingestUrl is not a valid URL: ${ingestUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new TypeError(`${PREFIX} options.ingestUrl must be http or https, got ${parsed.protocol}`);
  }

  const appId = requireString(options.appId, "appId");
  if (!GUID.test(appId)) {
    // The endpoint parses this with Guid.TryParse and answers 400, not 401, so
    // a bad id looks like a malformed payload rather than an auth problem.
    // Catching it here saves that diagnosis.
    throw new TypeError(`${PREFIX} options.appId must be a GUID issued by William Belle LLC, got: ${appId}`);
  }

  const signingKey = requireString(options.signingKey, "signingKey");

  if (options.appRoot !== undefined) requireString(options.appRoot, "appRoot");
  if (options.environmentName !== undefined) requireString(options.environmentName, "environmentName");

  return {
    ingestUrl,
    appId,
    signingKey,
    intervalMs: requirePositive(options.intervalMs, "intervalMs", DEFAULT_INTERVAL_MS),
    appRoot: options.appRoot,
    environmentName: options.environmentName ?? resolveEnvironmentName(),
    timeoutMs: requirePositive(options.timeoutMs, "timeoutMs", DEFAULT_TIMEOUT_MS),
    logger: options.logger ?? defaultLogger,
  };
}

/**
 * `NODE_ENV`, or `"unset"` when it is empty.
 *
 * The .NET agent defaults to `"Production"` because that is what
 * `IHostEnvironment` reports. Node has no such convention — `NODE_ENV` is
 * genuinely often unset — so inventing a default would report a value nobody
 * configured, which is the opposite of useful for a field whose job is to
 * catch `development` running in production.
 */
export function resolveEnvironmentName(): string {
  const value = process.env["NODE_ENV"];
  return value !== undefined && value.trim() !== "" ? value : "unset";
}
