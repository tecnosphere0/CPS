/**
 * lib/captcha/recaptchaV3Provider.ts
 *
 * Google reCAPTCHA v3 verification provider.
 */

import { CaptchaProvider, CaptchaVerificationResult } from "./types.js";
import authConfig from "../../config/authConfig.js";
import { logger } from "../logger.js";

const RECAPTCHA_VERIFY_URL = "https://www.google.com/recaptcha/api/siteverify";

export class GoogleRecaptchaV3Provider implements CaptchaProvider {
  name = "google_recaptcha_v3";

  async verify(
    token: string,
    clientIp?: string,
    expectedAction = "login"
  ): Promise<CaptchaVerificationResult> {
    if (!token) {
      return { success: false, errorCodes: ["missing-input-response"] };
    }

    const secretKey = authConfig.captcha.secretKey || process.env.RECAPTCHA_SECRET_KEY || "";
    if (!secretKey) {
      logger.warn("[GoogleRecaptchaV3] No secret key configured; failing verification");
      return { success: false, errorCodes: ["missing-secret-key"] };
    }

    try {
      const body = new URLSearchParams({
        secret: secretKey,
        response: token,
      });
      if (clientIp) {
        body.append("remoteip", clientIp);
      }

      const res = await fetch(RECAPTCHA_VERIFY_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });

      const data = (await res.json()) as any;

      if (!data.success) {
        logger.warn({ errorCodes: data["error-codes"] }, "[GoogleRecaptchaV3] Verification failed");
        return { success: false, errorCodes: data["error-codes"] };
      }

      if (expectedAction && data.action && data.action !== expectedAction) {
        logger.warn({ expectedAction, action: data.action }, "[GoogleRecaptchaV3] Action mismatch");
        return { success: false, errorCodes: ["action-mismatch"] };
      }

      const threshold = authConfig.captcha.scoreThreshold || 0.5;
      if (typeof data.score === "number" && data.score < threshold) {
        logger.warn({ score: data.score, threshold }, "[GoogleRecaptchaV3] Score too low");
        return { success: false, score: data.score, errorCodes: ["score-below-threshold"] };
      }

      return { success: true, score: data.score };
    } catch (err: any) {
      logger.error({ err }, "[GoogleRecaptchaV3] Network error during verification");
      return { success: false, errorCodes: ["network-error"] };
    }
  }
}
