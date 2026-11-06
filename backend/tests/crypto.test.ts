import dotenv from "dotenv";
dotenv.config();

import {
  hashEmail,
  encryptEmail,
  decryptEmail,
  maskEmail,
} from "../lib/crypto.js";

describe("Crypto Helper: Email Hashing & Field-Level Encryption (AUTH 01, AUTH 13)", () => {
  const sampleEmail = "admin@coreprescribing.co.uk";

  describe("hashEmail (HMAC-SHA256 blind index)", () => {
    it("should compute deterministic hash for same email regardless of whitespace or case", () => {
      const hash1 = hashEmail("admin@coreprescribing.co.uk");
      const hash2 = hashEmail("  ADMIN@coreprescribing.co.uk  ");
      const hash3 = hashEmail("Admin@CorePrescribing.Co.Uk");

      expect(hash1).toBe(hash2);
      expect(hash1).toBe(hash3);
      expect(hash1).toHaveLength(64); // 256 bits = 64 hex characters
    });

    it("should produce distinct hashes for different email addresses", () => {
      const hashA = hashEmail("userA@example.com");
      const hashB = hashEmail("userB@example.com");
      expect(hashA).not.toBe(hashB);
    });

    it("should throw error for empty or invalid input", () => {
      expect(() => hashEmail("")).toThrow("hashEmail requires a non-empty string input");
      expect(() => (hashEmail as any)(null)).toThrow();
    });
  });

  describe("encryptEmail & decryptEmail (AES-256-GCM)", () => {
    it("should encrypt and successfully decrypt back to original lowercased email", () => {
      const encrypted = encryptEmail(sampleEmail);
      expect(encrypted).toContain(":");
      const parts = encrypted.split(":");
      expect(parts).toHaveLength(3); // iv:tag:ciphertext

      const decrypted = decryptEmail(encrypted);
      expect(decrypted).toBe(sampleEmail.toLowerCase());
    });

    it("should generate unique ciphertext on every call due to random IV", () => {
      const enc1 = encryptEmail(sampleEmail);
      const enc2 = encryptEmail(sampleEmail);
      expect(enc1).not.toBe(enc2);

      expect(decryptEmail(enc1)).toBe(sampleEmail);
      expect(decryptEmail(enc2)).toBe(sampleEmail);
    });

    it("should fail decryption if ciphertext or auth tag is tampered", () => {
      const encrypted = encryptEmail(sampleEmail);
      const [iv, tag, cipher] = encrypted.split(":");

      // Tamper ciphertext
      const tamperedCipher = cipher.slice(0, -2) + (cipher.slice(-2) === "aa" ? "bb" : "aa");
      const tamperedEncrypted = `${iv}:${tag}:${tamperedCipher}`;

      expect(() => decryptEmail(tamperedEncrypted)).toThrow();
    });

    it("should fail if format is invalid", () => {
      expect(() => decryptEmail("invalid-string-without-colons")).toThrow("Invalid encrypted email format");
    });
  });

  describe("maskEmail helper", () => {
    it("should mask email local part while preserving domain", () => {
      expect(maskEmail("superadmin@coreprescribing.co.uk")).toBe("s***n@coreprescribing.co.uk");
      expect(maskEmail("ab@example.com")).toBe("*@example.com");
      expect(maskEmail("invalid-email")).toBe("[REDACTED_EMAIL]");
    });
  });
});
