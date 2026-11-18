/**
 * lib/captcha/hcaptchaProvider.ts
 *
 * hCaptcha verification provider.
 *
 * TODO: [CPS to confirm] To activate hCaptcha:
 * 1. Set CAPTCHA_PROVIDER=hcaptcha
 * 2. Set HCAPTCHA_SECRET_KEY in backend/.env
 * 3. Mount hCaptcha widget in frontend login slot using HCAPTCHA_SITE_KEY
 */

import { CaptchaProvider, CaptchaVerificationResult } from "./types.js";
import { logger } from "../logger.js";

const HCAPTCHA_VERIFY_URL = "https://hcaptcha.com/siteverify";

export class HCaptchaProvider implements CaptchaProvider {
  name = "hcaptcha";

  async verify(token: string, clientIp?: string): Promise<CaptchaVerificationResult> {
    if (!token) {
      return { success: false, errorCodes: ["missing-input-response"] };
    }

    const secretKey = process.env.HCAPTCHA_SECRET_KEY || "";
    if (!secretKey) {
      logger.warn("[HCaptcha] No HCAPTCHA_SECRET_KEY configured");
      return { success: false, errorCodes: ["missing-secret-key"] };
    }

    try {
      const params = new URLSearchParams({
        secret: secretKey,
        response: token,
      });
      if (clientIp) params.append("remoteip", clientIp);

      const res = await fetch(HCAPTCHA_VERIFY_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: params.toString(),
      });
      const data = (await res.json()) as any;
      return { success: Boolean(data.success), errorCodes: data["error-codes"] };
    } catch (err: any) {
      logger.error({ err }, "[HCaptcha] Network error during verification");
      return { success: false, errorCodes: ["network-error"] };
    }
  }
}
