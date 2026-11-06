/**
 * lib/crypto.ts
 *
 * Cryptographic helpers for field-level encryption and blind index hashing.
 * Implements HMAC-SHA256 hashing for lookup (AUTH 01, AUTH 13) and
 * AES-256-GCM authenticated encryption for storage (AUTH 13).
 */

import crypto from "crypto";

function getHashKey(): Buffer {
  const key = process.env.EMAIL_HASH_KEY;
  if (!key) {
    throw new Error("EMAIL_HASH_KEY environment variable is required. Please set it in your environment.");
  }
  // Accepts 64-char hex string (32 bytes) or raw buffer
  return Buffer.from(key, "hex");
}

function getEncKey(): Buffer {
  const key = process.env.EMAIL_ENC_KEY;
  if (!key) {
    throw new Error("EMAIL_ENC_KEY environment variable is required. Please set it in your environment.");
  }
  const buf = Buffer.from(key, "hex");
  if (buf.length !== 32) {
    throw new Error(`EMAIL_ENC_KEY must be a 32-byte (64 hex characters) key for AES-256-GCM, got ${buf.length} bytes.`);
  }
  return buf;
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

/**
 * Encrypts an email address using AES-256-GCM (authenticated encryption).
 * Format: iv_hex:auth_tag_hex:ciphertext_hex
 */
export function encryptEmail(email: string): string {
  if (!email || typeof email !== "string") {
    throw new Error("encryptEmail requires a non-empty string input");
  }
  const normalized = email.trim().toLowerCase();
  const key = getEncKey();
  const iv = crypto.randomBytes(12); // Standard 12-byte IV for GCM

  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(normalized, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return `${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

/**
 * Decrypts an AES-256-GCM encrypted email string.
 * Expects format: iv_hex:auth_tag_hex:ciphertext_hex
 */
export function decryptEmail(encryptedStr: string): string {
  if (!encryptedStr || typeof encryptedStr !== "string") {
    throw new Error("decryptEmail requires a non-empty string input");
  }

  const parts = encryptedStr.split(":");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted email format. Expected iv:tag:ciphertext");
  }

  const [ivHex, tagHex, cipherHex] = parts;
  const key = getEncKey();
  const iv = Buffer.from(ivHex, "hex");
  const tag = Buffer.from(tagHex, "hex");
  const ciphertext = Buffer.from(cipherHex, "hex");

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString("utf8");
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
