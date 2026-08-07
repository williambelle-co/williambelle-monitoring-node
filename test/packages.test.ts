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
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "the-host-app", version: "1.0.0" }));
  writePackage(root, "node_modules/express", { name: "express", version: "4.21.2" });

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

test("readInstalledPackages finds this package's own dependencies", () => {
  // Not a fixture: the real tree this repo installs. Proves the walk works on
  // something npm actually produced rather than only on synthetic trees.
  const here = dirname(fileURLToPath(import.meta.url));
  const found = readInstalledPackages(findAppRoot(here));
  assert.ok(found.some((p) => p.Name === "typescript"), "expected typescript in the inventory");
  for (const info of found) {
    assert.ok(info.Name.trim() !== "", "package name must be non-blank");
    assert.ok(info.Version.trim() !== "", "package version must be non-blank");
  }
});
