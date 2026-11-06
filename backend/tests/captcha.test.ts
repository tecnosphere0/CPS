/**
 * backend/tests/captcha.test.ts
 *
 * Provider-agnostic CAPTCHA verification tests (AUTH 05).
 * Tests MockCaptchaProvider, GoogleRecaptchaV3Provider, CloudflareTurnstileProvider,
 * and HCaptchaProvider with mocked global fetch.
 */

import { jest } from "@jest/globals";
import {
  MockCaptchaProvider,
  GoogleRecaptchaV3Provider,
  CloudflareTurnstileProvider,
  HCaptchaProvider,
  getCaptchaProvider,
} from "../lib/captcha/index.js";
import authConfig from "../config/authConfig.js";

describe("AUTH 05: Provider-Agnostic CAPTCHA Unit Tests", () => {
  const originalFetch = global.fetch;
  const originalEnv = { ...process.env };

  afterEach(() => {
    global.fetch = originalFetch;
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  describe("1. MockCaptchaProvider", () => {
    it("should succeed for valid mock token in non-production environments", async () => {
      process.env.NODE_ENV = "test";
      const provider = new MockCaptchaProvider();
      const result = await provider.verify("valid-mock-token", "127.0.0.1", "login");
      expect(result.success).toBe(true);
      expect(result.score).toBe(0.9);
    });

    it("should fail for 'invalid-captcha-token'", async () => {
      process.env.NODE_ENV = "test";
      const provider = new MockCaptchaProvider();
      const result = await provider.verify("invalid-captcha-token", "127.0.0.1", "login");
      expect(result.success).toBe(false);
      expect(result.errorCodes).toContain("invalid-mock-token");
    });

    it("should refuse to run in production environment without DISABLE_INTEGRATIONS=true", async () => {
      process.env.NODE_ENV = "production";
      delete process.env.DISABLE_INTEGRATIONS;
      const provider = new MockCaptchaProvider();
      await expect(provider.verify("some-token")).rejects.toThrow("MockCaptchaProvider cannot run in NODE_ENV=production");

      process.env.DISABLE_INTEGRATIONS = "true";
      const res = await provider.verify("some-token");
      expect(res.success).toBe(true);
    });
  });

  describe("2. GoogleRecaptchaV3Provider (Mocked Fetch)", () => {
    const provider = new GoogleRecaptchaV3Provider();

    it("should return false when token is missing", async () => {
      const result = await provider.verify("");
      expect(result.success).toBe(false);
      expect(result.errorCodes).toContain("missing-input-response");
    });

    it("should return false when secret key is not configured", async () => {
      const origSecret = authConfig.captcha.secretKey;
      authConfig.captcha.secretKey = "";
      delete process.env.RECAPTCHA_SECRET_KEY;

      const result = await provider.verify("some-token");
      expect(result.success).toBe(false);
      expect(result.errorCodes).toContain("missing-secret-key");

      authConfig.captcha.secretKey = origSecret;
    });

    it("should succeed when Google siteverify returns success with score above threshold", async () => {
      process.env.RECAPTCHA_SECRET_KEY = "mock-secret-key";
      global.fetch = jest.fn<any>().mockResolvedValue({
        json: async () => ({
          success: true,
          score: 0.9,
          action: "login",
        }),
      });

      const result = await provider.verify("good-token", "198.51.100.1", "login");
      expect(result.success).toBe(true);
      expect(result.score).toBe(0.9);
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it("should fail when Google siteverify returns success: false", async () => {
      process.env.RECAPTCHA_SECRET_KEY = "mock-secret-key";
      global.fetch = jest.fn<any>().mockResolvedValue({
        json: async () => ({
          success: false,
          "error-codes": ["invalid-input-response"],
        }),
      });

      const result = await provider.verify("bad-token", "198.51.100.1", "login");
      expect(result.success).toBe(false);
      expect(result.errorCodes).toContain("invalid-input-response");
    });

    it("should fail when score is below configured threshold (bot detection)", async () => {
      process.env.RECAPTCHA_SECRET_KEY = "mock-secret-key";
      global.fetch = jest.fn<any>().mockResolvedValue({
        json: async () => ({
          success: true,
          score: 0.1, // Below 0.5 threshold
          action: "login",
        }),
      });

      const result = await provider.verify("bot-token", "198.51.100.1", "login");
      expect(result.success).toBe(false);
      expect(result.errorCodes).toContain("score-below-threshold");
    });

    it("should fail when expected action does not match response action", async () => {
      process.env.RECAPTCHA_SECRET_KEY = "mock-secret-key";
      global.fetch = jest.fn<any>().mockResolvedValue({
        json: async () => ({
          success: true,
          score: 0.9,
          action: "checkout", // Mismatched action
        }),
      });

      const result = await provider.verify("mismatched-action-token", "198.51.100.1", "login");
      expect(result.success).toBe(false);
      expect(result.errorCodes).toContain("action-mismatch");
    });

    it("should handle network errors gracefully without crashing", async () => {
      process.env.RECAPTCHA_SECRET_KEY = "mock-secret-key";
      global.fetch = jest.fn<any>().mockRejectedValue(new Error("Network timeout"));

      const result = await provider.verify("token-during-network-failure");
      expect(result.success).toBe(false);
      expect(result.errorCodes).toContain("network-error");
    });
  });

  describe("3. CloudflareTurnstileProvider (Mocked Fetch)", () => {
    const provider = new CloudflareTurnstileProvider();

    it("should return false when token is missing", async () => {
      const result = await provider.verify("");
      expect(result.success).toBe(false);
      expect(result.errorCodes).toContain("missing-input-response");
    });

    it("should return false when TURNSTILE_SECRET_KEY is not configured", async () => {
      delete process.env.TURNSTILE_SECRET_KEY;
      const result = await provider.verify("turnstile-token");
      expect(result.success).toBe(false);
      expect(result.errorCodes).toContain("missing-secret-key");
    });

    it("should succeed when Cloudflare verify returns success: true", async () => {
      process.env.TURNSTILE_SECRET_KEY = "mock-turnstile-secret";
      global.fetch = jest.fn<any>().mockResolvedValue({
        json: async () => ({ success: true }),
      });

      const result = await provider.verify("valid-turnstile-token", "198.51.100.2");
      expect(result.success).toBe(true);
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it("should fail when Cloudflare verify returns success: false", async () => {
      process.env.TURNSTILE_SECRET_KEY = "mock-turnstile-secret";
      global.fetch = jest.fn<any>().mockResolvedValue({
        json: async () => ({
          success: false,
          "error-codes": ["invalid-input-response"],
        }),
      });

      const result = await provider.verify("invalid-turnstile-token");
      expect(result.success).toBe(false);
      expect(result.errorCodes).toContain("invalid-input-response");
    });

    it("should handle Cloudflare network error gracefully", async () => {
      process.env.TURNSTILE_SECRET_KEY = "mock-turnstile-secret";
      global.fetch = jest.fn<any>().mockRejectedValue(new Error("Connection reset by peer"));

      const result = await provider.verify("token-when-cf-down");
      expect(result.success).toBe(false);
      expect(result.errorCodes).toContain("network-error");
    });
  });

  describe("4. HCaptchaProvider (Mocked Fetch)", () => {
    const provider = new HCaptchaProvider();

    it("should return false when token is missing", async () => {
      const result = await provider.verify("");
      expect(result.success).toBe(false);
      expect(result.errorCodes).toContain("missing-input-response");
    });

    it("should return false when HCAPTCHA_SECRET_KEY is not configured", async () => {
      delete process.env.HCAPTCHA_SECRET_KEY;
      const result = await provider.verify("hcaptcha-token");
      expect(result.success).toBe(false);
      expect(result.errorCodes).toContain("missing-secret-key");
    });

    it("should succeed when hCaptcha verify returns success: true", async () => {
      process.env.HCAPTCHA_SECRET_KEY = "mock-hcaptcha-secret";
      global.fetch = jest.fn<any>().mockResolvedValue({
        json: async () => ({ success: true }),
      });

      const result = await provider.verify("valid-hcaptcha-token", "198.51.100.3");
      expect(result.success).toBe(true);
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it("should fail when hCaptcha verify returns success: false", async () => {
      process.env.HCAPTCHA_SECRET_KEY = "mock-hcaptcha-secret";
      global.fetch = jest.fn<any>().mockResolvedValue({
        json: async () => ({
          success: false,
          "error-codes": ["invalid-or-already-seen-response"],
        }),
      });

      const result = await provider.verify("invalid-hcaptcha-token");
      expect(result.success).toBe(false);
      expect(result.errorCodes).toContain("invalid-or-already-seen-response");
    });

    it("should handle hCaptcha network error gracefully", async () => {
      process.env.HCAPTCHA_SECRET_KEY = "mock-hcaptcha-secret";
      global.fetch = jest.fn<any>().mockRejectedValue(new Error("Socket timeout"));

      const result = await provider.verify("token-when-hcaptcha-down");
      expect(result.success).toBe(false);
      expect(result.errorCodes).toContain("network-error");
    });
  });

  describe("5. getCaptchaProvider Factory Configuration", () => {
    it("returns MockCaptchaProvider when DISABLE_INTEGRATIONS is true", () => {
      process.env.DISABLE_INTEGRATIONS = "true";
      const provider = getCaptchaProvider();
      expect(provider.name).toBe("mock");
    });

    it("returns CloudflareTurnstileProvider when configured", () => {
      delete process.env.DISABLE_INTEGRATIONS;
      process.env.RECAPTCHA_ENABLED = "true";
      process.env.CAPTCHA_PROVIDER = "cloudflare_turnstile";
      process.env.NODE_ENV = "production";
      const provider = getCaptchaProvider();
      expect(provider.name).toBe("cloudflare_turnstile");
    });

    it("returns HCaptchaProvider when configured", () => {
      delete process.env.DISABLE_INTEGRATIONS;
      process.env.RECAPTCHA_ENABLED = "true";
      process.env.CAPTCHA_PROVIDER = "hcaptcha";
      process.env.NODE_ENV = "production";
      const provider = getCaptchaProvider();
      expect(provider.name).toBe("hcaptcha");
    });

    it("defaults to GoogleRecaptchaV3Provider when no specific provider is given", () => {
      delete process.env.DISABLE_INTEGRATIONS;
      delete process.env.CAPTCHA_PROVIDER;
      process.env.RECAPTCHA_ENABLED = "true";
      process.env.NODE_ENV = "production";
      const provider = getCaptchaProvider();
      expect(provider.name).toBe("google_recaptcha_v3");
    });
  });
});
