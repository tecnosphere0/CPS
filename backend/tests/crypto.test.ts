import { jest } from "@jest/globals";
import dotenv from "dotenv";
dotenv.config();

import {
  hashEmail,
  encryptEmail,
  decryptEmail,
  maskEmail,
  validateHexKey,
  validateSecurityConfig,
  validateCronSecret,
} from "../lib/crypto.js";
import { validateJwtSecret } from "../config/authConfig.js";
import { safeEqualSecret } from "../lib/safeEqualSecret.js";

describe("Crypto Helper: Email Hashing & Field-Level Encryption (AUTH 01, AUTH 13)", () => {
  const sampleEmail = "admin@coreprescribing.co.uk";
  const validKeyA = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const validKeyB = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

  describe("validateHexKey & validateSecurityConfig", () => {
    it("should succeed and return 32-byte Buffer for valid 64-char hex key", () => {
      const buf = validateHexKey("TEST_KEY", validKeyA);
      expect(Buffer.isBuffer(buf)).toBe(true);
      expect(buf.length).toBe(32);
    });

    it("should throw when key is missing or undefined", () => {
      expect(() => validateHexKey("TEST_KEY", undefined)).toThrow(/required but not set/);
    });

    it("should throw when key is empty or whitespace", () => {
      expect(() => validateHexKey("TEST_KEY", "")).toThrow(/required but not set/);
      expect(() => validateHexKey("TEST_KEY", "   ")).toThrow(/required but not set/);
    });

    it("should throw when key is a known placeholder", () => {
      expect(() => validateHexKey("TEST_KEY", "CHANGE_ME_MUST_BE_64_HEX_CHARS_DO_NOT_USE")).toThrow(
        /known placeholder/
      );
    });

    it("should throw when key length is 63 chars", () => {
      expect(() => validateHexKey("TEST_KEY", "a".repeat(63))).toThrow(/exactly 64 hex characters/);
    });

    it("should throw when key length is 65 chars", () => {
      expect(() => validateHexKey("TEST_KEY", "a".repeat(65))).toThrow(/exactly 64 hex characters/);
    });

    it("should throw when key contains non-hex characters", () => {
      const invalidHex = "g".repeat(64);
      expect(() => validateHexKey("TEST_KEY", invalidHex)).toThrow(/exactly 64 hex characters/);
    });

    it("should throw when key consists of repeated identical characters", () => {
      const repeatedA = "a".repeat(64);
      expect(() => validateHexKey("TEST_KEY", repeatedA)).toThrow(/weak key/);
      const repeatedF = "f".repeat(64);
      expect(() => validateHexKey("TEST_KEY", repeatedF)).toThrow(/weak key/);
    });

    it("should throw in validateSecurityConfig when EMAIL_HASH_KEY and EMAIL_ENC_KEY are identical", () => {
      const originalHash = process.env.EMAIL_HASH_KEY;
      const originalEnc = process.env.EMAIL_ENC_KEY;
      try {
        process.env.EMAIL_HASH_KEY = validKeyA;
        process.env.EMAIL_ENC_KEY = validKeyA;
        expect(() => validateSecurityConfig()).toThrow(/must be different keys/);
      } finally {
        process.env.EMAIL_HASH_KEY = originalHash;
        process.env.EMAIL_ENC_KEY = originalEnc;
      }
    });

    it("should succeed in validateSecurityConfig with valid distinct keys", () => {
      const originalHash = process.env.EMAIL_HASH_KEY;
      const originalEnc = process.env.EMAIL_ENC_KEY;
      try {
        process.env.EMAIL_HASH_KEY = validKeyA;
        process.env.EMAIL_ENC_KEY = validKeyB;
        expect(() => validateSecurityConfig()).not.toThrow();
      } finally {
        process.env.EMAIL_HASH_KEY = originalHash;
        process.env.EMAIL_ENC_KEY = originalEnc;
      }
    });
  });

  describe("validateJwtSecret", () => {
    it("should succeed for secret of at least 32 characters", () => {
      const strongSecret = "a_very_strong_secret_that_is_at_least_32_chars_long";
      expect(validateJwtSecret(strongSecret)).toBe(strongSecret);
    });

    it("should throw when JWT_SECRET is missing or empty", () => {
      expect(() => validateJwtSecret("")).toThrow(/JWT_SECRET is required/);
      expect(() => validateJwtSecret("   ")).toThrow(/JWT_SECRET is required/);
      const originalJwt = process.env.JWT_SECRET;
      try {
        delete process.env.JWT_SECRET;
        expect(() => validateJwtSecret()).toThrow(/JWT_SECRET is required/);
      } finally {
        process.env.JWT_SECRET = originalJwt;
      }
    });

    it("should throw when JWT_SECRET is a known placeholder", () => {
      expect(() => validateJwtSecret("CHANGE_ME")).toThrow(/known placeholder/);
      expect(() => validateJwtSecret("your_jwt_secret_min_32_characters_here")).toThrow(/known placeholder/);
    });

    it("should throw when JWT_SECRET is shorter than 32 characters", () => {
      expect(() => validateJwtSecret("short_secret")).toThrow(/at least 32 characters long/);
    });
  });

  describe("validateCronSecret (AUTH 15)", () => {
    it("should succeed for valid secret of at least 32 characters", () => {
      const validSecret = "cps_cron_worker_secret_key_32_chars_ok";
      expect(validateCronSecret(validSecret)).toBe(validSecret);
    });

    it("should throw when CRON_SECRET is missing or empty", () => {
      expect(() => validateCronSecret("")).toThrow(/CRON_SECRET environment variable is required/);
      expect(() => validateCronSecret("   ")).toThrow(/CRON_SECRET environment variable is required/);
      const orig = process.env.CRON_SECRET;
      try {
        delete process.env.CRON_SECRET;
        expect(() => validateCronSecret()).toThrow(/CRON_SECRET environment variable is required/);
      } finally {
        process.env.CRON_SECRET = orig;
      }
    });

    it("should throw when CRON_SECRET is shorter than 32 characters", () => {
      expect(() => validateCronSecret("short_cron_secret")).toThrow(/at least 32 characters long/);
    });

    it("should reject placeholder values (e.g. contains 'your_', 'changeme', 'placeholder')", () => {
      expect(() => validateCronSecret("your_cron_secret_min_32_characters_here")).toThrow(/placeholder/);
      expect(() => validateCronSecret("changeme_0123456789abcdef0123456789")).toThrow(/placeholder/);
      expect(() => validateCronSecret("my_secret_change_me_0123456789abcdef")).toThrow(/placeholder/);
      expect(() => validateCronSecret("some_placeholder_secret_0123456789a")).toThrow(/placeholder/);
    });
  });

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

    it("should throw if EMAIL_HASH_KEY is missing or invalid", () => {
      const original = process.env.EMAIL_HASH_KEY;
      try {
        delete process.env.EMAIL_HASH_KEY;
        expect(() => hashEmail("test@example.com")).toThrow(/EMAIL_HASH_KEY is required/);
      } finally {
        process.env.EMAIL_HASH_KEY = original;
      }
    });
  });

  describe("encryptEmail & decryptEmail (AES-256-GCM with v1 prefix & AAD - Review #13)", () => {
    it("should encrypt with v1 prefix and successfully decrypt back to original lowercased email", () => {
      const encrypted = encryptEmail(sampleEmail);
      expect(encrypted.startsWith("v1:")).toBe(true);
      const parts = encrypted.split(":");
      expect(parts).toHaveLength(4); // v1:iv:tag:ciphertext

      const decrypted = decryptEmail(encrypted);
      expect(decrypted).toBe(sampleEmail.toLowerCase());
    });

    it("should support AAD (e.g. user ID) and verify cryptographic integrity", () => {
      const userId = "b11fc7b7-bbc2-496b-87c2-13acdef70815";
      const encryptedWithAad = encryptEmail(sampleEmail, userId);
      expect(encryptedWithAad.startsWith("v1:")).toBe(true);

      // Decryption with matching AAD succeeds
      const decrypted = decryptEmail(encryptedWithAad, userId, { fieldName: "emailEncrypted", recordId: userId });
      expect(decrypted).toBe(sampleEmail.toLowerCase());

      // Decryption with mismatched AAD throws fatal error (tampered context)
      expect(() =>
        decryptEmail(encryptedWithAad, "different-user-uuid", { fieldName: "emailEncrypted", recordId: userId })
      ).toThrow(/Decryption failed for field 'emailEncrypted'/);
    });

    it("should maintain backward-compatibility with un-prefixed legacy ciphertexts (AUTH 13 / Review #13)", () => {
      // Create a legacy 3-part ciphertext: iv:tag:ciphertext without v1: prefix
      const fullEncrypted = encryptEmail(sampleEmail);
      const parts = fullEncrypted.split(":");
      const legacyCiphertext = `${parts[1]}:${parts[2]}:${parts[3]}`; // iv:tag:ct

      const decrypted = decryptEmail(legacyCiphertext);
      expect(decrypted).toBe(sampleEmail.toLowerCase());
    });

    it("should generate unique ciphertext on every call due to random IV", () => {
      const enc1 = encryptEmail(sampleEmail);
      const enc2 = encryptEmail(sampleEmail);
      expect(enc1).not.toBe(enc2);

      expect(decryptEmail(enc1)).toBe(sampleEmail);
      expect(decryptEmail(enc2)).toBe(sampleEmail);
    });

    it("should loudly log and throw fatal error if ciphertext or auth tag is tampered (Review #13)", () => {
      const encrypted = encryptEmail(sampleEmail);
      const parts = encrypted.split(":");
      const cipher = parts[3];

      // Tamper ciphertext
      const tamperedCipher = cipher.slice(0, -2) + (cipher.slice(-2) === "aa" ? "bb" : "aa");
      const tamperedEncrypted = `v1:${parts[1]}:${parts[2]}:${tamperedCipher}`;

      const consoleSpy = jest.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(() => decryptEmail(tamperedEncrypted)).toThrow(/Decryption failed/);
        expect(consoleSpy).toHaveBeenCalledWith(
          expect.stringContaining("[FATAL DECRYPT ERROR]")
        );
      } finally {
        consoleSpy.mockRestore();
      }
    });

    it("should fail if format is invalid", () => {
      expect(() => decryptEmail("invalid-string-without-colons")).toThrow("Invalid encrypted email format");
    });

    it("should throw if EMAIL_ENC_KEY is missing or invalid", () => {
      const original = process.env.EMAIL_ENC_KEY;
      try {
        delete process.env.EMAIL_ENC_KEY;
        expect(() => encryptEmail("test@example.com")).toThrow(/EMAIL_ENC_KEY is required/);
      } finally {
        process.env.EMAIL_ENC_KEY = original;
      }
    });
  });

  describe("maskEmail helper", () => {
    it("should mask email local part while preserving domain", () => {
      expect(maskEmail("superadmin@coreprescribing.co.uk")).toBe("s***n@coreprescribing.co.uk");
      expect(maskEmail("ab@example.com")).toBe("*@example.com");
      expect(maskEmail("invalid-email")).toBe("[REDACTED_EMAIL]");
    });
  });

  describe("safeEqualSecret helper (AUTH 15: Constant-Time Comparison)", () => {
    it("should return true for identical secrets", () => {
      expect(safeEqualSecret("my_secret_token_123", "my_secret_token_123")).toBe(true);
    });

    it("should return false for different secrets of identical length", () => {
      expect(safeEqualSecret("my_secret_token_123", "my_secret_token_456")).toBe(false);
    });

    it("should return false for secrets of differing lengths without throwing RangeError", () => {
      expect(safeEqualSecret("short", "much_longer_secret_token_string")).toBe(false);
      expect(safeEqualSecret("much_longer_secret_token_string", "short")).toBe(false);
    });

    it("should return false when provided or expected is empty or whitespace", () => {
      expect(safeEqualSecret("", "secret")).toBe(false);
      expect(safeEqualSecret("secret", "")).toBe(false);
      expect(safeEqualSecret("   ", "secret")).toBe(false);
      expect(safeEqualSecret("secret", "   ")).toBe(false);
    });

    it("should return false when provided or expected is null, undefined, or non-string", () => {
      expect(safeEqualSecret(null, "secret")).toBe(false);
      expect(safeEqualSecret("secret", null)).toBe(false);
      expect(safeEqualSecret(undefined, "secret")).toBe(false);
      expect(safeEqualSecret("secret", undefined)).toBe(false);
      expect(safeEqualSecret(12345, "12345")).toBe(false);
    });
  });
});
