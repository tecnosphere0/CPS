/**
 * lib/captcha/mockProvider.ts
 *
 * Mock CAPTCHA provider for local development and testing.
 * Strictly forbidden in production.
 */

import { CaptchaProvider, CaptchaVerificationResult } from "./types.js";

export class MockCaptchaProvider implements CaptchaProvider {
  name = "mock";

  async verify(
    token: string,
    clientIp?: string,
    expectedAction?: string
  ): Promise<CaptchaVerificationResult> {
    if (process.env.NODE_ENV === "production") {
      throw new Error("CRITICAL SECURITY ERROR: MockCaptchaProvider cannot run in NODE_ENV=production.");
    }
    if (!token || typeof token !== "string" || !token.trim()) {
      return { success: false, errorCodes: ["missing-mock-token"] };
    }
    if (token === "invalid-captcha-token") {
      return { success: false, errorCodes: ["invalid-mock-token"] };
    }
    return { success: true, score: 0.9 };
  }
}
