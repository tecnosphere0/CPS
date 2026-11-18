/**
 * backend/lib/safeEqualSecret.ts
 *
 * Constant-time comparison helper for cryptographic secrets, tokens, and webhooks (AUTH 15).
 * Prevents timing attacks by comparing SHA-256 digests using `crypto.timingSafeEqual`.
 * Returns false if either argument is undefined, null, empty, or not a string.
 */

import crypto from "crypto";

/**
 * Compares two secrets in constant time using SHA-256 and crypto.timingSafeEqual.
 * @param provided The untrusted input secret/token (e.g. from an HTTP header)
 * @param expected The trusted secret/token (e.g. from process.env)
 * @returns boolean true if strings match, false otherwise
 */
export function safeEqualSecret(provided: unknown, expected: unknown): boolean {
  if (
    typeof provided !== "string" ||
    typeof expected !== "string" ||
    provided.trim() === "" ||
    expected.trim() === ""
  ) {
    return false;
  }

  // Hash both inputs to fixed 32-byte buffers to avoid length leaks and length-mismatch errors
  const hashProvided = crypto.createHash("sha256").update(provided).digest();
  const hashExpected = crypto.createHash("sha256").update(expected).digest();

  return crypto.timingSafeEqual(hashProvided, hashExpected);
}

export default safeEqualSecret;
