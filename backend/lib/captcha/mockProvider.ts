/**
 * lib/captcha/mockProvider.ts
 *
 * Mock CAPTCHA provider for local development and testing.
 * Always passes in dev/test, but REFUSES to run in production.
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
      throw new Error(
        "CRITICAL SECURITY ERROR: MockCaptchaProvider cannot run in NODE_ENV=production. Configure a real provider (google_recaptcha_v3, cloudflare_turnstile, or hcaptcha)."
      );
    }
    if (token === "invalid-captcha-token") {
      return { success: false, errorCodes: ["invalid-mock-token"] };
    }
    return { success: true, score: 0.9 };
  }
}
