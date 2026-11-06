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
    if (
      process.env.NODE_ENV === "production" &&
      process.env.DISABLE_INTEGRATIONS !== "true"
    ) {
      throw new Error(
        "CRITICAL SECURITY ERROR: MockCaptchaProvider cannot run in NODE_ENV=production without DISABLE_INTEGRATIONS=true."
      );
    }
    if (token === "invalid-captcha-token") {
      return { success: false, errorCodes: ["invalid-mock-token"] };
    }
    return { success: true, score: 0.9 };
  }
}
