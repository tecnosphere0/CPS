/**
 * lib/crypto.ts
 *
 * Cryptographic helpers for field-level encryption and blind index hashing.
 * Implements HMAC-SHA256 hashing for lookup (AUTH 01, AUTH 13) and
 * AES-256-GCM authenticated encryption for storage (AUTH 13).
 */

import crypto from "crypto";
import authConfig, { validateJwtSecret } from "../config/authConfig.js";
import { validateCaptchaConfig } from "./captcha/index.js";
import { getAuditContext } from "../middleware/auditContext.js";
import { validateCsrfSecret } from "../middleware/csrf.js";
export { validateCsrfSecret };

/** Placeholder values in .env.example that must never be used in real environments. */
const KNOWN_PLACEHOLDERS = new Set([
  "CHANGE_ME_MUST_BE_64_HEX_CHARS_DO_NOT_USE",
  "0000000000000000000000000000000000000000000000000000000000000000",
]);

/**
 * Validates a hex key string used for HMAC or AES operations.
 * Throws with a descriptive message on any violation.
 * @param name   Environment variable name (for error messages)
 * @param value  The raw string value from process.env
 * @returns      The decoded 32-byte Buffer
 */
export function validateHexKey(name: string, value: string | undefined): Buffer {
  if (!value || value.trim() === "") {
    throw new Error(`[BOOT] ${name} is required but not set. Set it to exactly 64 lowercase hex characters.`);
  }
  const v = value.trim();
  if (KNOWN_PLACEHOLDERS.has(v)) {
    throw new Error(`[BOOT] ${name} contains a known placeholder value. Replace it with a real 64-char hex key.`);
  }
  if (!/^[0-9a-f]{64}$/i.test(v)) {
    throw new Error(
      `[BOOT] ${name} must be exactly 64 hex characters (got ${v.length} chars). Generate one with: openssl rand -hex 32`
    );
  }
  // Reject all-same-character keys (e.g. all zeros or all 'f')
  if (new Set(v.toLowerCase().split("")).size === 1) {
    throw new Error(`[BOOT] ${name} is a weak key (all identical characters). Use a cryptographically random key.`);
  }
  return Buffer.from(v, "hex");
}

/**
 * Validates CRON_SECRET at boot (AUTH 15).
 * Must be present, at least 32 characters, and not contain placeholder strings.
 */
export function validateCronSecret(secretVal?: string): string {
  const secret = secretVal !== undefined ? secretVal : process.env.CRON_SECRET;
  if (!secret || secret.trim().length < 32) {
    throw new Error("[BOOT] CRON_SECRET environment variable is required and must be at least 32 characters long.");
  }
  const trimmed = secret.trim();
  const lower = trimmed.toLowerCase();
  if (
    lower.includes("your_") ||
    lower.includes("changeme") ||
    lower.includes("change_me") ||
    lower.includes("placeholder")
  ) {
    throw new Error("[BOOT] CRON_SECRET contains a placeholder value. Set a cryptographically secure secret.");
  }
  return trimmed;
}

/**
 * validateSecurityConfig — call once at server startup BEFORE listening.
 * Validates EMAIL_HASH_KEY and EMAIL_ENC_KEY for length, entropy, and distinctness,
 * and validates JWT_SECRET.
 * Throws immediately on any violation so the process exits with a clear error.
 */
export function validateSecurityConfig(): void {
  const hashKey = validateHexKey("EMAIL_HASH_KEY", process.env.EMAIL_HASH_KEY);
  const encKey  = validateHexKey("EMAIL_ENC_KEY",  process.env.EMAIL_ENC_KEY);

  // The two keys must differ — using the same key for HMAC and AES is a security mistake.
  if (hashKey.equals(encKey)) {
    throw new Error(
      "[BOOT] EMAIL_HASH_KEY and EMAIL_ENC_KEY must be different keys. Using the same key for both operations is insecure."
    );
  }

  // Validate JWT_SECRET at boot
  validateJwtSecret();

  // Validate CSRF_SECRET at boot (Review Round 2 N1)
  validateCsrfSecret();

  // Validate CRON_SECRET at boot (AUTH 15)
  validateCronSecret();

  // Validate CAPTCHA configuration at boot (AUTH 05)
  validateCaptchaConfig();

  // Production security boot checks (AUTH 04): cookie auth, CSRF, and secure cookies must be active
  if (process.env.NODE_ENV === "production") {
    if (!authConfig.features.enableCookieAuth) {
      throw new Error("[BOOT] Production security violation: enableCookieAuth must be true.");
    }
    if (!authConfig.features.enableCsrfValidation) {
      throw new Error("[BOOT] Production security violation: enableCsrfValidation must be true.");
    }
    if (!authConfig.cookies.secure) {
      throw new Error("[BOOT] Production security violation: cookies.secure must be true.");
    }
  }
}

function getHashKey(): Buffer {
  return validateHexKey("EMAIL_HASH_KEY", process.env.EMAIL_HASH_KEY);
}

function getEncKey(): Buffer {
  return validateHexKey("EMAIL_ENC_KEY", process.env.EMAIL_ENC_KEY);
}

/**
 * Computes an HMAC-SHA256 blind index hash for an email address.
 * Input is automatically trimmed and converted to lower case.
 */
export function hashEmail(email: string): string {
  if (!email || typeof email !== "string") {
    throw new Error("hashEmail requires a non-empty string input");
  }
  const normalized = email.trim().toLowerCase();
  const key = getHashKey();
  return crypto.createHmac("sha256", key).update(normalized).digest("hex");
}

/** A keyed hash (HMAC-SHA256) of any text, exactly as it is: it shows that a text changed, and not what it says. */
export function keyedHash(text: string): string {
  return crypto.createHmac("sha256", getHashKey()).update(text).digest("hex");
}

/**
 * Encrypts an email address using AES-256-GCM (authenticated encryption).
 * Format: iv_hex:auth_tag_hex:ciphertext_hex
 */
export function encryptEmail(email: string, aad?: string): string {
  if (!email || typeof email !== "string") {
    throw new Error("encryptEmail requires a non-empty string input");
  }
  const normalized = email.trim().toLowerCase();
  const key = getEncKey();
  const iv = crypto.randomBytes(12); // Standard 12-byte IV for GCM

  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  if (aad && typeof aad === "string") {
    cipher.setAAD(Buffer.from(aad, "utf8"));
  }

  const encrypted = Buffer.concat([cipher.update(normalized, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return `v1:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

/**
 * Decrypts an AES-256-GCM encrypted email string (AUTH 13 / Review #13).
 * Supports:
 * - Versioned ciphertexts: v1:iv_hex:tag_hex:cipher_hex (with optional AAD)
 * - Legacy un-prefixed ciphertexts: iv_hex:tag_hex:cipher_hex (backward compatibility during migration)
 *
 * Loudly logs failures with correlation ID, field name, and record ID.
 * Throws a fatal error on integrity/decryption failure; never silently falls back to plaintext or returns null.
 */
export function decryptEmail(
  encryptedStr: string,
  aad?: string,
  meta?: { fieldName?: string; recordId?: string }
): string {
  if (!encryptedStr || typeof encryptedStr !== "string") {
    throw new Error("decryptEmail requires a non-empty string input");
  }

  const parts = encryptedStr.split(":");
  let version = "legacy";
  let ivHex = "";
  let tagHex = "";
  let cipherHex = "";

  if (parts.length === 4 && parts[0] === "v1") {
    version = "v1";
    [, ivHex, tagHex, cipherHex] = parts;
  } else if (parts.length === 3) {
    version = "legacy";
    [ivHex, tagHex, cipherHex] = parts;
  } else {
    const auditCtx = getAuditContext();
    const correlationId = auditCtx?.correlationId || "no-correlation-id";
    const fieldName = meta?.fieldName || "emailEncrypted";
    const recordId = meta?.recordId || aad || "unknown-record";
    console.error(
      `[FATAL DECRYPT ERROR] [${correlationId}] Malformed ciphertext format for ${fieldName} (record: ${recordId})`
    );
    throw new Error("Invalid encrypted email format. Expected v1:iv:tag:ciphertext or iv:tag:ciphertext");
  }

  const key = getEncKey();
  const iv = Buffer.from(ivHex, "hex");
  const tag = Buffer.from(tagHex, "hex");
  const ciphertext = Buffer.from(cipherHex, "hex");

  try {
    if (version === "v1" && aad && typeof aad === "string") {
      try {
        const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAuthTag(tag);
        decipher.setAAD(Buffer.from(aad, "utf8"));
        const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        return decrypted.toString("utf8");
      } catch (aadErr) {
        // Backward-compatible fallback for v1 encrypted without AAD
        const decipherNoAad = crypto.createDecipheriv("aes-256-gcm", key, iv);
        decipherNoAad.setAuthTag(tag);
        const decryptedNoAad = Buffer.concat([decipherNoAad.update(ciphertext), decipherNoAad.final()]);
        return decryptedNoAad.toString("utf8");
      }
    } else {
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return decrypted.toString("utf8");
    }
  } catch (err: any) {
    const auditCtx = getAuditContext();
    const correlationId = auditCtx?.correlationId || "no-correlation-id";
    const fieldName = meta?.fieldName || "emailEncrypted";
    const recordId = meta?.recordId || aad || "unknown-record";

    console.error(
      `[FATAL DECRYPT ERROR] [${correlationId}] Failed to decrypt ${fieldName} for record ${recordId}: ${err?.message || err}`
    );

    const fatalError: any = new Error(
      `Decryption failed for field '${fieldName}' (record '${recordId}'). Cryptographic integrity verification failed.`
    );
    fatalError.statusCode = 500;
    fatalError.correlationId = correlationId;
    fatalError.fieldName = fieldName;
    fatalError.recordId = recordId;
    fatalError.originalError = err;
    throw fatalError;
  }
}

/**
 * Masks an email for safe display in non-privileged logs or audit trails
 * e.g., "doctor.smith@example.co.uk" -> "d***h@example.co.uk"
 */
export function maskEmail(email: string): string {
  if (!email || typeof email !== "string" || !email.includes("@")) {
    return "[REDACTED_EMAIL]";
  }
  const [local, domain] = email.trim().toLowerCase().split("@");
  if (local.length <= 2) {
    return `*@${domain}`;
  }
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
}
