import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, parse as parsePath } from "node:path";

import type { PackageInfo } from "./snapshot.js";

/** How deep nested `node_modules` chains are followed before giving up. Real
 * trees are shallow; pathological ones are the reason for a bound at all. */
const MAX_DEPTH = 12;

/**
 * One package found on disk: what to report, where it is, and what it depends
 * on. The directory is the real path, so a package reached through a link and
 * through a hoisted copy is recognised as one thing.
 */
interface Installed {
  info: PackageInfo;
  dir: string;
  dependencies: Record<string, unknown>;
  optionalDependencies: Record<string, unknown>;
  peerDependencies: Record<string, unknown>;
}

/**
 * Finds the directory to inventory packages from.
 *
 * Walks up from `start` looking for a directory with both a `package.json` and
 * a `node_modules`. Falls back to the nearest `package.json` on its own, which
 * is what a process launched before `npm install` looks like.
 *
 * @param start Where to start walking up from. Default: `process.cwd()`.
 * @throws {Error} If no `package.json` is found anywhere up to the filesystem root.
 */
export function findAppRoot(start: string = process.cwd()): string {
  let current = realpathSyncSafe(start);
  const root = parsePath(current).root;
  let firstManifest: string | undefined;

  for (;;) {
    const hasManifest = existsSync(join(current, "package.json"));
    if (hasManifest) {
      if (existsSync(join(current, "node_modules"))) return current;
      firstManifest ??= current;
    }
    if (current === root) break;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }

  if (firstManifest !== undefined) return firstManifest;
  throw new Error(
    `@williambelle-co/monitoring: no package.json found at or above ${start}. ` +
      "Pass options.appRoot explicitly.",
  );
}

/**
 * Reads the packages this deployment runs on, from `appRoot/node_modules`.
 *
 * This is what the .NET agent's dependency manifest becomes in Node. There is
 * no cross-format equivalent of "currently loaded" — `require.cache` is
 * CommonJS-only and misses anything imported lazily — so the agent reports what
 * is on disk.
 *
 * **Reachable from the application's own dependencies, not everything on
 * disk.** A deployment installed without `--omit=dev` has its build tooling
 * sitting in `node_modules` beside the real dependencies, and a published
 * vulnerability in a bundler that never runs in production is a false alarm.
 * Reporting it would spend the reader's attention on something they cannot act
 * on, which is how a person learns to stop reading. So the walk finds every
 * package and this keeps the ones the application can actually reach.
 *
 * Where reachability cannot be worked out — no readable manifest at the root,
 * or one declaring no dependencies at all — everything found is reported. A
 * missed vulnerability is worse than a noisy one, so the uncertain case errs
 * towards saying too much.
 *
 * Every filesystem error is swallowed per entry. One unreadable dependency
 * must not cost the whole snapshot.
 *
 * @param appRoot Directory holding the `node_modules` to inventory.
 * @returns Distinct `{ Name, Version }` pairs, sorted ordinally by name then
 * version. A name appears more than once when the tree holds more than one
 * version of it — which is itself worth seeing.
 */
export function readInstalledPackages(appRoot: string): PackageInfo[] {
  const found = new Map<string, Installed>();
  const visited = new Set<string>();

  walkNodeModules(join(appRoot, "node_modules"), 0, found, visited);

  const reachable = reachableFrom(appRoot, found);
  const wanted = reachable === undefined ? [...found.values()] : reachable;

  // Distinct by name and version: the same package reached through a hoisted
  // copy and a link is one entry, two genuine versions are two.
  const distinct = new Map<string, PackageInfo>();
  for (const entry of wanted) {
    distinct.set(`${entry.info.Name}@${entry.info.Version}`, entry.info);
  }

  return [...distinct.values()].sort(compareOrdinal);
}

/**
 * The installed packages the application can reach at runtime, or `undefined`
 * when that cannot be determined and the caller should report everything.
 *
 * Walks the dependency graph the way Node resolves it: start at the root
 * manifest's `dependencies` and `optionalDependencies`, and follow each
 * package's own. `peerDependencies` are followed too — a peer is provided by
 * whoever depends on it and is genuinely loaded at runtime, and leaving them
 * out would drop real packages from the report.
 *
 * `devDependencies` are followed from nowhere, including from the root, which
 * is the whole point.
 */
function reachableFrom(
  appRoot: string,
  found: Map<string, Installed>,
): Installed[] | undefined {
  // Read for its dependency lists alone. An application's own manifest is
  // often private and carries no version, and requiring one would quietly send
  // every deployment down the report-everything path.
  //
  // Only an unreadable manifest gives up. A readable one declaring no runtime
  // dependencies is an answer, not a gap: it means everything in node_modules
  // is build tooling, and reporting all of it is precisely the noise this
  // exists to remove.
  const rootManifest = readJson(join(appRoot, "package.json"));
  if (rootManifest === undefined) return undefined;

  const rootNames = [
    ...Object.keys(record(rootManifest, "dependencies")),
    ...Object.keys(record(rootManifest, "optionalDependencies")),
  ];

  const reached = new Map<string, Installed>();
  const queue: { dir: string; names: string[] }[] = [{ dir: appRoot, names: rootNames }];

  while (queue.length > 0) {
    const { dir, names } = queue.shift()!;

    for (const name of names) {
      const entry = resolve(dir, name, found);
      // A name that resolves to nothing is an optional dependency that was
      // skipped, or a peer nobody installed. Neither is on disk, so neither
      // can be vulnerable here.
      if (entry === undefined || reached.has(entry.dir)) continue;

      reached.set(entry.dir, entry);
      queue.push({
        dir: entry.dir,
        names: [
          ...Object.keys(entry.dependencies),
          ...Object.keys(entry.optionalDependencies),
          ...Object.keys(entry.peerDependencies),
        ],
      });
    }
  }

  return [...reached.values()];
}

/**
 * Finds the directory Node would load `name` from when required by code in
 * `dir`: the nearest `node_modules/<name>` at or above it.
 *
 * The same walk covers pnpm's store without knowing about it. A package there
 * lives at `.pnpm/<pkg>@<ver>/node_modules/<name>`, and its own dependencies
 * are siblings in that same `node_modules` — which is the first directory this
 * looks in.
 */
function resolve(dir: string, name: string, found: Map<string, Installed>): Installed | undefined {
  let current = dir;
  const root = parsePath(current).root;

  for (;;) {
    const candidate = realpathSyncSafe(join(current, "node_modules", name));
    const entry = found.get(candidate);
    if (entry !== undefined) return entry;

    if (current === root) return undefined;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

/**
 * Ordinal, not locale-aware. Snapshots are diffed across time and machines to
 * spot drift, so the ordering must not depend on the host's locale — the same
 * reason the .NET agent passes `StringComparer.Ordinal`.
 */
function compareOrdinal(a: PackageInfo, b: PackageInfo): number {
  if (a.Name !== b.Name) return a.Name < b.Name ? -1 : 1;
  if (a.Version !== b.Version) return a.Version < b.Version ? -1 : 1;
  return 0;
}

function walkNodeModules(
  nodeModulesDir: string,
  depth: number,
  found: Map<string, Installed>,
  visited: Set<string>,
): void {
  if (depth > MAX_DEPTH) return;
  if (!enter(nodeModulesDir, visited)) return;

  let entries: string[];
  try {
    entries = readdirSync(nodeModulesDir);
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry === ".bin") continue;

    if (entry === ".pnpm") {
      // pnpm's virtual store. The real packages live at
      // node_modules/.pnpm/<name>@<version>/node_modules/<name>, so the store
      // itself is one extra hop rather than a package directory.
      walkPnpmStore(join(nodeModulesDir, entry), depth + 1, found, visited);
      continue;
    }
    if (entry.startsWith(".")) continue;

    const entryPath = join(nodeModulesDir, entry);

    if (entry.startsWith("@")) {
      let scoped: string[];
      try {
        scoped = readdirSync(entryPath);
      } catch {
        continue;
      }
      for (const name of scoped) {
        if (name.startsWith(".")) continue;
        readPackage(join(entryPath, name), depth, found, visited);
      }
      continue;
    }

    readPackage(entryPath, depth, found, visited);
  }
}

function walkPnpmStore(
  storeDir: string,
  depth: number,
  found: Map<string, Installed>,
  visited: Set<string>,
): void {
  if (depth > MAX_DEPTH) return;

  let entries: string[];
  try {
    entries = readdirSync(storeDir);
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.startsWith(".")) continue;
    walkNodeModules(join(storeDir, entry, "node_modules"), depth + 1, found, visited);
  }
}

function readPackage(
  packageDir: string,
  depth: number,
  found: Map<string, Installed>,
  visited: Set<string>,
): void {
  const manifest = readManifest(join(packageDir, "package.json"));
  if (manifest !== undefined) {
    // Keyed on the real directory, because that is what resolution produces.
    // Two paths to one package are one entry; two versions are two directories
    // and stay two.
    found.set(realpathSyncSafe(packageDir), { ...manifest, dir: realpathSyncSafe(packageDir) });
  }
  walkNodeModules(join(packageDir, "node_modules"), depth + 1, found, visited);
}

/**
 * Reads a `package.json` for what this agent needs from it: the name and
 * version to report, and the dependency lists that say what the package can
 * reach. The root manifest is read the same way, and its own name and version
 * are simply not used.
 */
function readManifest(manifestPath: string): Omit<Installed, "dir"> | undefined {
  const parsed = readJson(manifestPath);
  if (parsed === undefined) return undefined;

  const { name, version } = parsed as { name?: unknown; version?: unknown };
  if (typeof name !== "string" || name === "") return undefined;
  if (typeof version !== "string" || version === "") return undefined;

  return {
    info: { Name: name, Version: version },
    dependencies: record(parsed, "dependencies"),
    optionalDependencies: record(parsed, "optionalDependencies"),
    peerDependencies: record(parsed, "peerDependencies"),
  };
}

/**
 * A `package.json` as an object, or `undefined` when it cannot be read.
 *
 * A malformed manifest in someone else's dependency is not this package's
 * problem to raise, and definitely not at the cost of the whole snapshot.
 */
function readJson(path: string): object | undefined {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return undefined;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** One dependency list, or an empty one when it is absent or malformed. */
function record(manifest: object, key: string): Record<string, unknown> {
  const value = (manifest as Record<string, unknown>)[key];
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Records a directory as visited by its real path, so symlinked and
 * workspace-linked trees cannot send the walk round in a circle.
 *
 * @returns `false` if this directory has already been walked or cannot be read.
 */
function enter(dir: string, visited: Set<string>): boolean {
  let real: string;
  try {
    real = realpathSync(dir);
  } catch {
    return false;
  }
  if (visited.has(real)) return false;
  visited.add(real);
  return true;
}

function realpathSyncSafe(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}
