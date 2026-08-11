import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { findAppRoot, readInstalledPackages } from "../src/packages.js";
import { makeTempDir, removeTempDir, writePackage } from "./helpers.js";

const tempDirs: string[] = [];

function tempRoot(): string {
  const dir = makeTempDir();
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) removeTempDir(dir);
});

function names(root: string): string[] {
  return readInstalledPackages(root).map((p) => `${p.Name}@${p.Version}`);
}

test("reads a flat npm tree", () => {
  const root = tempRoot();
  writePackage(root, "node_modules/express", { name: "express", version: "4.21.2" });
  writePackage(root, "node_modules/lodash", { name: "lodash", version: "4.17.21" });

  assert.deepEqual(names(root), ["express@4.21.2", "lodash@4.17.21"]);
});

test("reads scoped packages", () => {
  const root = tempRoot();
  writePackage(root, "node_modules/@fastify/cors", { name: "@fastify/cors", version: "10.0.1" });
  writePackage(root, "node_modules/@types/node", { name: "@types/node", version: "20.19.0" });
  writePackage(root, "node_modules/express", { name: "express", version: "4.21.2" });

  assert.deepEqual(names(root), ["@fastify/cors@10.0.1", "@types/node@20.19.0", "express@4.21.2"]);
});

test("reports both versions when a nested tree holds two", () => {
  const root = tempRoot();
  writePackage(root, "node_modules/lodash", { name: "lodash", version: "4.17.21" });
  writePackage(root, "node_modules/legacy", { name: "legacy", version: "1.0.0" });
  writePackage(root, "node_modules/legacy/node_modules/lodash", {
    name: "lodash",
    version: "3.10.1",
  });

  // Two versions of the same package in one deployment is drift-relevant on
  // its own, so both survive rather than one winning.
  assert.deepEqual(names(root), ["legacy@1.0.0", "lodash@3.10.1", "lodash@4.17.21"]);
});

test("deduplicates a package reached through more than one path", () => {
  const root = tempRoot();
  writePackage(root, "node_modules/shared", { name: "shared", version: "2.0.0" });
  writePackage(root, "node_modules/consumer", { name: "consumer", version: "1.0.0" });
  mkdirSync(join(root, "node_modules/consumer/node_modules"), { recursive: true });
  symlinkSync(
    join(root, "node_modules/shared"),
    join(root, "node_modules/consumer/node_modules/shared"),
    "dir",
  );

  assert.deepEqual(names(root), ["consumer@1.0.0", "shared@2.0.0"]);
});

test("sorts ordinally, not by locale", () => {
  const root = tempRoot();
  writePackage(root, "node_modules/Zebra", { name: "Zebra", version: "1.0.0" });
  writePackage(root, "node_modules/apple", { name: "apple", version: "1.0.0" });

  // localeCompare would put "apple" first. Ordinal puts uppercase first, and
  // that is the point: the order must not depend on the host's locale, because
  // snapshots are diffed across machines.
  assert.deepEqual(names(root), ["Zebra@1.0.0", "apple@1.0.0"]);
});

test("sorts by version within a name", () => {
  const root = tempRoot();
  writePackage(root, "node_modules/dep", { name: "dep", version: "2.0.0" });
  writePackage(root, "node_modules/outer", { name: "outer", version: "1.0.0" });
  writePackage(root, "node_modules/outer/node_modules/dep", { name: "dep", version: "1.9.0" });

  assert.deepEqual(names(root), ["dep@1.9.0", "dep@2.0.0", "outer@1.0.0"]);
});

test("reads the pnpm virtual store", () => {
  const root = tempRoot();
  writePackage(root, "node_modules/.pnpm/express@4.21.2/node_modules/express", {
    name: "express",
    version: "4.21.2",
  });
  writePackage(root, "node_modules/.pnpm/@fastify+cors@10.0.1/node_modules/@fastify/cors", {
    name: "@fastify/cors",
    version: "10.0.1",
  });

  assert.deepEqual(names(root), ["@fastify/cors@10.0.1", "express@4.21.2"]);
});

test("skips .bin and other dot directories", () => {
  const root = tempRoot();
  writePackage(root, "node_modules/express", { name: "express", version: "4.21.2" });
  writePackage(root, "node_modules/.bin", { name: "not-a-package", version: "9.9.9" });
  writePackage(root, "node_modules/.cache", { name: "also-not", version: "9.9.9" });

  assert.deepEqual(names(root), ["express@4.21.2"]);
});

test("skips a malformed manifest without failing the snapshot", () => {
  const root = tempRoot();
  writePackage(root, "node_modules/broken", "{ this is not json");
  writePackage(root, "node_modules/express", { name: "express", version: "4.21.2" });

  assert.deepEqual(names(root), ["express@4.21.2"]);
});

test("skips a manifest missing name or version", () => {
  const root = tempRoot();
  writePackage(root, "node_modules/nameless", { version: "1.0.0" });
  writePackage(root, "node_modules/versionless", { name: "versionless" });
  writePackage(root, "node_modules/nonstring", { name: "nonstring", version: 3 });
  writePackage(root, "node_modules/express", { name: "express", version: "4.21.2" });

  assert.deepEqual(names(root), ["express@4.21.2"]);
});

test("survives a symlink cycle", () => {
  const root = tempRoot();
  writePackage(root, "node_modules/looper", { name: "looper", version: "1.0.0" });
  mkdirSync(join(root, "node_modules/looper/node_modules"), { recursive: true });
  // node_modules/looper/node_modules/self -> node_modules/looper
  symlinkSync(
    join(root, "node_modules/looper"),
    join(root, "node_modules/looper/node_modules/self"),
    "dir",
  );

  assert.deepEqual(names(root), ["looper@1.0.0"]);
});

test("returns an empty list when there is no node_modules", () => {
  const root = tempRoot();
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "app", version: "1.0.0" }));

  assert.deepEqual(readInstalledPackages(root), []);
});

test("does not report the app's own root manifest", () => {
  const root = tempRoot();
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "the-host-app", version: "1.0.0", dependencies: { express: "^4" } }),
  );
  writePackage(root, "node_modules/express", { name: "express", version: "4.21.2" });

  // The application is not one of its own dependencies, and nobody can look up
  // an advisory for it.
  assert.deepEqual(names(root), ["express@4.21.2"]);
});

test("findAppRoot prefers a directory with both package.json and node_modules", () => {
  const root = tempRoot();
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "app", version: "1.0.0" }));
  mkdirSync(join(root, "node_modules"), { recursive: true });
  const nested = join(root, "src", "deep");
  mkdirSync(nested, { recursive: true });

  assert.equal(findAppRoot(nested), findAppRoot(root));
});

test("findAppRoot falls back to the nearest package.json before npm install", () => {
  const root = tempRoot();
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "app", version: "1.0.0" }));
  const nested = join(root, "src");
  mkdirSync(nested, { recursive: true });

  assert.equal(findAppRoot(nested), findAppRoot(root));
});

// ---------------------------------------------------------------------------
// What the application can actually reach.
//
// A deployment installed without --omit=dev has its build tooling sitting in
// node_modules beside the real dependencies. A published vulnerability in a
// bundler that never runs in production is a false alarm, and a check that
// raises one teaches its reader to stop reading.

/** Writes an application manifest at the root of a fixture tree. */
function writeApp(root: string, manifest: object): void {
  writeFileSync(join(root, "package.json"), JSON.stringify(manifest));
}

test("leaves out a dev dependency that is only on disk because dev was installed", () => {
  const root = tempRoot();
  writeApp(root, { name: "app", version: "1.0.0", dependencies: { express: "^4" } });
  writePackage(root, "node_modules/express", { name: "express", version: "4.21.2" });
  writePackage(root, "node_modules/vite", { name: "vite", version: "5.4.0" });

  assert.deepEqual(names(root), ["express@4.21.2"]);
});

test("follows dependencies transitively", () => {
  const root = tempRoot();
  writeApp(root, { name: "app", version: "1.0.0", dependencies: { express: "^4" } });
  writePackage(root, "node_modules/express", {
    name: "express",
    version: "4.21.2",
    dependencies: { "body-parser": "^1" },
  });
  writePackage(root, "node_modules/body-parser", {
    name: "body-parser",
    version: "1.20.3",
    dependencies: { bytes: "^3" },
  });
  writePackage(root, "node_modules/bytes", { name: "bytes", version: "3.1.2" });
  writePackage(root, "node_modules/eslint", { name: "eslint", version: "9.0.0" });

  assert.deepEqual(names(root), ["body-parser@1.20.3", "bytes@3.1.2", "express@4.21.2"]);
});

test("resolves a nested copy over the hoisted one, the way Node would", () => {
  const root = tempRoot();
  writeApp(root, { name: "app", version: "1.0.0", dependencies: { outer: "^1" } });
  writePackage(root, "node_modules/outer", {
    name: "outer",
    version: "1.0.0",
    dependencies: { dep: "^1" },
  });
  // Two versions on disk. `outer` loads the one beside it; the hoisted 2.0.0
  // belongs to something the application does not depend on.
  writePackage(root, "node_modules/outer/node_modules/dep", { name: "dep", version: "1.9.0" });
  writePackage(root, "node_modules/dep", { name: "dep", version: "2.0.0" });

  assert.deepEqual(names(root), ["dep@1.9.0", "outer@1.0.0"]);
});

test("follows optional and peer dependencies, which do run", () => {
  const root = tempRoot();
  writeApp(root, {
    name: "app",
    version: "1.0.0",
    dependencies: { widget: "^1" },
    optionalDependencies: { fsevents: "^2" },
  });
  writePackage(root, "node_modules/widget", {
    name: "widget",
    version: "1.0.0",
    peerDependencies: { react: "^18" },
  });
  writePackage(root, "node_modules/react", { name: "react", version: "18.3.1" });
  writePackage(root, "node_modules/fsevents", { name: "fsevents", version: "2.3.3" });

  // Missing a package that really does load is worse than naming one that does
  // not, so a peer counts as reachable.
  assert.deepEqual(names(root), ["fsevents@2.3.3", "react@18.3.1", "widget@1.0.0"]);
});

test("an optional dependency that was skipped is simply absent", () => {
  const root = tempRoot();
  writeApp(root, {
    name: "app",
    version: "1.0.0",
    dependencies: { express: "^4" },
    optionalDependencies: { fsevents: "^2" },
  });
  writePackage(root, "node_modules/express", { name: "express", version: "4.21.2" });

  // Not installed on this platform, so nothing on disk and nothing to report.
  assert.deepEqual(names(root), ["express@4.21.2"]);
});

test("a dependency cycle terminates", () => {
  const root = tempRoot();
  writeApp(root, { name: "app", version: "1.0.0", dependencies: { a: "^1" } });
  writePackage(root, "node_modules/a", { name: "a", version: "1.0.0", dependencies: { b: "^1" } });
  writePackage(root, "node_modules/b", { name: "b", version: "1.0.0", dependencies: { a: "^1" } });

  assert.deepEqual(names(root), ["a@1.0.0", "b@1.0.0"]);
});

test("reports everything when there is no manifest to say what is reachable", () => {
  const root = tempRoot();
  writePackage(root, "node_modules/express", { name: "express", version: "4.21.2" });
  writePackage(root, "node_modules/vite", { name: "vite", version: "5.4.0" });

  // Cannot tell, so says too much rather than too little: a missed
  // vulnerability is worse than a noisy one.
  assert.deepEqual(names(root), ["express@4.21.2", "vite@5.4.0"]);
});

test("a manifest declaring no runtime dependencies reports none", () => {
  const root = tempRoot();
  writeApp(root, { name: "app", version: "1.0.0", devDependencies: { vite: "^5" } });
  writePackage(root, "node_modules/vite", { name: "vite", version: "5.4.0" });

  // Readable and explicit, so it is an answer rather than a gap. Everything
  // here is build tooling.
  assert.deepEqual(names(root), []);
});

test("filters the pnpm store the same way", () => {
  const root = tempRoot();
  writeApp(root, { name: "app", version: "1.0.0", dependencies: { express: "^4" } });
  writePackage(root, "node_modules/.pnpm/express@4.21.2/node_modules/express", {
    name: "express",
    version: "4.21.2",
  });
  writePackage(root, "node_modules/.pnpm/vite@5.4.0/node_modules/vite", {
    name: "vite",
    version: "5.4.0",
  });
  // pnpm links what the application depends on into the top level.
  mkdirSync(join(root, "node_modules"), { recursive: true });
  symlinkSync(
    join(root, "node_modules/.pnpm/express@4.21.2/node_modules/express"),
    join(root, "node_modules/express"),
    "dir",
  );

  assert.deepEqual(names(root), ["express@4.21.2"]);
});

test("this package reports no runtime dependencies, because it has none", () => {
  // Not a fixture: the real tree this repo installs, which holds TypeScript and
  // the Node type definitions. Both are build tooling, and this agent's promise
  // is to add nothing to the supply chain of the application it is installed
  // into. An empty answer here is that promise, checked.
  const here = dirname(fileURLToPath(import.meta.url));

  assert.deepEqual(readInstalledPackages(findAppRoot(here)), []);
});

test("a real npm tree resolves, and every entry is usable", () => {
  // The same real tree, borrowed by a manifest that depends on TypeScript at
  // runtime. Resolution runs against something npm actually produced rather
  // than only against synthetic fixtures.
  const here = dirname(fileURLToPath(import.meta.url));
  const root = tempRoot();
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "borrower", version: "1.0.0", dependencies: { typescript: "*" } }),
  );
  symlinkSync(join(findAppRoot(here), "node_modules"), join(root, "node_modules"), "dir");

  const found = readInstalledPackages(root);

  assert.ok(found.some((p) => p.Name === "typescript"), "expected typescript in the inventory");
  for (const info of found) {
    assert.ok(info.Name.trim() !== "", "package name must be non-blank");
    assert.ok(info.Version.trim() !== "", "package version must be non-blank");
  }
});
