/**
 * lib/captcha/turnstileProvider.ts
 *
 * Cloudflare Turnstile verification provider.
 *
 * TODO: [CPS to confirm] To activate Cloudflare Turnstile:
 * 1. Set CAPTCHA_PROVIDER=cloudflare_turnstile
 * 2. Set TURNSTILE_SECRET_KEY in backend/.env
 * 3. Mount Turnstile widget in frontend login slot using site key TURNSTILE_SITE_KEY
 */

import { CaptchaProvider, CaptchaVerificationResult } from "./types.js";
import { logger } from "../logger.js";

const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export class CloudflareTurnstileProvider implements CaptchaProvider {
  name = "cloudflare_turnstile";

  async verify(token: string, clientIp?: string): Promise<CaptchaVerificationResult> {
    if (!token) {
      return { success: false, errorCodes: ["missing-input-response"] };
    }

    const secretKey = process.env.TURNSTILE_SECRET_KEY || "";
    if (!secretKey) {
      logger.warn("[CloudflareTurnstile] No TURNSTILE_SECRET_KEY configured");
      return { success: false, errorCodes: ["missing-secret-key"] };
    }

    try {
      const formData = new FormData();
      formData.append("secret", secretKey);
      formData.append("response", token);
      if (clientIp) formData.append("remoteip", clientIp);

      const res = await fetch(TURNSTILE_VERIFY_URL, {
        method: "POST",
        body: formData,
      });
      const data = (await res.json()) as any;
      return { success: Boolean(data.success), errorCodes: data["error-codes"] };
    } catch (err: any) {
      logger.error({ err }, "[CloudflareTurnstile] Network error during verification");
      return { success: false, errorCodes: ["network-error"] };
    }
  }
}
