import { createHmac } from "node:crypto";

/**
 * Signs a payload with the application's key.
 *
 * This is the security boundary of the package, and a direct port of
 * `WilliamBelle.Monitoring.PayloadSigner.Sign` in the .NET agent. The two are
 * pinned to each other by a shared known vector asserted in both test suites —
 * changing either implementation breaks every installation at once.
 *
 * Two details are load-bearing and easy to get wrong:
 *
 * - The key is the UTF-8 bytes of the issued key *string*. The key happens to
 *   look like hex, but it is never hex-decoded.
 * - The payload must be the exact string that will be transmitted. Signing one
 *   serialization and sending another produces a signature the endpoint
 *   rejects.
 *
 * @param payload The exact JSON string that will be transmitted.
 * @param key The signing key issued for this application.
 * @returns A lowercase hexadecimal HMAC-SHA256 signature, 64 characters.
 */
export function sign(payload: string, key: string): string {
  return createHmac("sha256", Buffer.from(key, "utf8")).update(payload, "utf8").digest("hex");
}
