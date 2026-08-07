import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, parse as parsePath } from "node:path";

import type { PackageInfo } from "./snapshot.js";

/** How deep nested `node_modules` chains are followed before giving up. Real
 * trees are shallow; pathological ones are the reason for a bound at all. */
const MAX_DEPTH = 12;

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
 * Reads every package installed under `appRoot/node_modules`.
 *
 * This is what the .NET agent's loaded-assembly list becomes in Node. There is
 * no cross-format equivalent of "currently loaded" here — `require.cache` is
 * CommonJS-only and misses anything imported lazily — so the agent reports what
 * is actually on disk in this deployment. That is the stronger drift signal
 * anyway: it is the difference between what the lockfile claims and what
 * shipped.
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
  const found = new Map<string, PackageInfo>();
  const visited = new Set<string>();

  walkNodeModules(join(appRoot, "node_modules"), 0, found, visited);

  return [...found.values()].sort(compareOrdinal);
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
  found: Map<string, PackageInfo>,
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
  found: Map<string, PackageInfo>,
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
  found: Map<string, PackageInfo>,
  visited: Set<string>,
): void {
  const info = readManifest(join(packageDir, "package.json"));
  if (info !== undefined) {
    // Keyed on name@version: the same package reached twice through different
    // paths (a pnpm link, a hoisted copy) is one entry, but two genuinely
    // different versions are two.
    found.set(`${info.Name}@${info.Version}`, info);
  }
  walkNodeModules(join(packageDir, "node_modules"), depth + 1, found, visited);
}

function readManifest(manifestPath: string): PackageInfo | undefined {
  let raw: string;
  try {
    raw = readFileSync(manifestPath, "utf8");
  } catch {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // A malformed manifest in someone else's dependency is not this package's
    // problem to raise, and definitely not at the cost of the whole snapshot.
    return undefined;
  }

  if (parsed === null || typeof parsed !== "object") return undefined;
  const { name, version } = parsed as { name?: unknown; version?: unknown };
  if (typeof name !== "string" || name === "") return undefined;
  if (typeof version !== "string" || version === "") return undefined;

  return { Name: name, Version: version };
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
