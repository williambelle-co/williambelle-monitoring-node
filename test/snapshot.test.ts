import assert from "node:assert/strict";
import { after, test } from "node:test";

import { collect } from "../src/snapshot.js";
import { resolveEnvironmentName } from "../src/options.js";
import { TEST_APP_ID, makeTempDir, removeTempDir, writePackage } from "./helpers.js";

const tempDirs: string[] = [];

function fixtureRoot(): string {
  const dir = makeTempDir();
  tempDirs.push(dir);
  writePackage(dir, "node_modules/express", { name: "express", version: "4.21.2" });
  writePackage(dir, "node_modules/lodash", { name: "lodash", version: "4.17.21" });
  return dir;
}

after(() => {
  for (const dir of tempDirs) removeTempDir(dir);
});

test("serializes the fields in the order the .NET agent uses", () => {
  const snapshot = collect({ appId: TEST_APP_ID, appRoot: fixtureRoot() });

  // The endpoint does not care about order, but the two clients' payloads are
  // read side by side, and JSON.stringify follows insertion order — so this
  // pins the wire shape rather than an incidental object literal.
  assert.deepEqual(Object.keys(snapshot), [
    "AppId",
    "RuntimeVersion",
    "EnvironmentName",
    "Packages",
    "Ecosystem",
    "CollectedAt",
  ]);
});

test("serializes package fields as PascalCase", () => {
  const snapshot = collect({ appId: TEST_APP_ID, appRoot: fixtureRoot() });
  const parsed = JSON.parse(JSON.stringify(snapshot)) as {
    Packages: Record<string, unknown>[];
  };

  // The endpoint deserializes the inner payload with default System.Text.Json
  // options, which are case-SENSITIVE. camelCase here binds to nulls and comes
  // back as a 400 that looks like a malformed request.
  assert.ok(parsed.Packages.length > 0);
  for (const entry of parsed.Packages) {
    assert.deepEqual(Object.keys(entry), ["Name", "Version"]);
  }
});

test("names the advisory registry the way that registry spells it", () => {
  const snapshot = collect({ appId: TEST_APP_ID, appRoot: fixtureRoot() });

  // Lower case, because the lookup is case-sensitive: "npm" matches and "NPM"
  // finds nothing, which would read as an application with nothing wrong.
  assert.equal(snapshot.Ecosystem, "npm");
});

test("reports the running Node version", () => {
  const snapshot = collect({ appId: TEST_APP_ID, appRoot: fixtureRoot() });

  assert.equal(snapshot.RuntimeVersion, `Node.js ${process.versions.node}`);
});

test("passes the app id through untouched", () => {
  const snapshot = collect({ appId: TEST_APP_ID, appRoot: fixtureRoot() });

  assert.equal(snapshot.AppId, TEST_APP_ID);
});

test("collects the installed packages from the given root", () => {
  const snapshot = collect({ appId: TEST_APP_ID, appRoot: fixtureRoot() });

  assert.deepEqual(
    snapshot.Packages.map((p) => `${p.Name}@${p.Version}`),
    ["express@4.21.2", "lodash@4.17.21"],
  );
});

test("stamps CollectedAt as UTC ISO-8601", () => {
  const snapshot = collect({ appId: TEST_APP_ID, appRoot: fixtureRoot() });

  assert.ok(snapshot.CollectedAt.endsWith("Z"), "must be UTC");
  assert.ok(!Number.isNaN(Date.parse(snapshot.CollectedAt)), "must parse");
});

test("an explicit environment name wins", () => {
  const snapshot = collect({
    appId: TEST_APP_ID,
    appRoot: fixtureRoot(),
    environmentName: "staging",
  });

  assert.equal(snapshot.EnvironmentName, "staging");
});

test("falls back to NODE_ENV", () => {
  const original = process.env["NODE_ENV"];
  try {
    process.env["NODE_ENV"] = "production";
    assert.equal(resolveEnvironmentName(), "production");
  } finally {
    if (original === undefined) delete process.env["NODE_ENV"];
    else process.env["NODE_ENV"] = original;
  }
});

test("reports 'unset' rather than inventing an environment", () => {
  const original = process.env["NODE_ENV"];
  try {
    delete process.env["NODE_ENV"];
    assert.equal(resolveEnvironmentName(), "unset");
    process.env["NODE_ENV"] = "  ";
    assert.equal(resolveEnvironmentName(), "unset");
  } finally {
    if (original === undefined) delete process.env["NODE_ENV"];
    else process.env["NODE_ENV"] = original;
  }
});

test("collects nothing beyond the documented surface", () => {
  const snapshot = collect({ appId: TEST_APP_ID, appRoot: fixtureRoot() });

  // The README promises this is the complete data surface. A field added
  // without updating that promise should fail here first.
  assert.equal(Object.keys(snapshot).length, 6);
});
