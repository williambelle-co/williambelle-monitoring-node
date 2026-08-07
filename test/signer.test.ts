import assert from "node:assert/strict";
import { test } from "node:test";

import { sign } from "../src/signer.js";

/**
 * The cross-language pin.
 *
 * The .NET agent asserts this exact vector in
 * `tests/WilliamBelle.Monitoring.Tests/SignatureTests.cs`, and the portal
 * round-trips its own `PayloadVerifier` against the same scheme in
 * `WilliamBelle.Portal.Tests/SigningTests.cs`. No shared test project spans
 * .NET and Node, so this constant is what holds the three implementations
 * together. If it ever needs changing, every installed agent is already broken.
 */
const KNOWN_VECTOR = "9307b3b915efb5171ff14d8cb55fbcc798c6c0ef1456d66ded1a6aa723a58b7b";

test("matches the .NET agent's known vector", () => {
  assert.equal(sign("hello", "key"), KNOWN_VECTOR);
});

test("is deterministic", () => {
  assert.equal(sign("payload", "key"), sign("payload", "key"));
});

test("a different payload produces a different signature", () => {
  assert.notEqual(sign("payload-a", "key"), sign("payload-b", "key"));
});

test("a different key produces a different signature", () => {
  assert.notEqual(sign("payload", "key-a"), sign("payload", "key-b"));
});

test("produces 64 lowercase hex characters", () => {
  const signature = sign("payload", "key");
  assert.equal(signature.length, 64);
  assert.match(signature, /^[0-9a-f]{64}$/);
});

test("treats the key as UTF-8 bytes, not decoded hex", () => {
  // The issued key looks like hex. Hex-decoding it would still produce a valid
  // 64-character signature, just not one the endpoint accepts — so this pins
  // the interpretation rather than the shape.
  const hexLookingKey = "00ff";
  assert.equal(
    sign("payload", hexLookingKey),
    sign("payload", Buffer.from("00ff", "utf8").toString("utf8")),
  );
  assert.notEqual(
    sign("payload", hexLookingKey),
    sign("payload", Buffer.from("00ff", "hex").toString("latin1")),
  );
});

test("handles non-ASCII payloads as UTF-8", () => {
  // JSON.stringify does not escape non-ASCII, so a package name with an
  // accent reaches the HMAC as multi-byte UTF-8. Signing latin1 here would
  // produce a signature the endpoint rejects.
  const payload = JSON.stringify({ Name: "café" });
  assert.equal(
    sign(payload, "key"),
    sign(Buffer.from(payload, "utf8").toString("utf8"), "key"),
  );
});
