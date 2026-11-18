/**
 * lib/captcha/index.ts
 *
 * Provider-agnostic CAPTCHA verification interface (AUTH 05).
 * Fails closed: CAPTCHA_PROVIDER=mock is the ONLY way to select the mock provider,
 * and is strictly forbidden in production. Unset or unknown provider refuses to start.
 */

import { CaptchaProvider } from "./types.js";
import { MockCaptchaProvider } from "./mockProvider.js";
import { GoogleRecaptchaV3Provider } from "./recaptchaV3Provider.js";
import { CloudflareTurnstileProvider } from "./turnstileProvider.js";
import { HCaptchaProvider } from "./hcaptchaProvider.js";

export * from "./types.js";
export { MockCaptchaProvider } from "./mockProvider.js";
export { GoogleRecaptchaV3Provider } from "./recaptchaV3Provider.js";
export { CloudflareTurnstileProvider } from "./turnstileProvider.js";
export { HCaptchaProvider } from "./hcaptchaProvider.js";

export const ALLOWED_CAPTCHA_PROVIDERS = new Set([
  "google_recaptcha_v3",
  "cloudflare_turnstile",
  "hcaptcha",
  "mock",
]);

/**
 * Validates CAPTCHA configuration at boot.
 * - CAPTCHA_PROVIDER is required and must be one of the supported providers.
 * - In NODE_ENV=production, 'mock' is strictly forbidden.
 */
export function validateCaptchaConfig(): void {
  const provider = process.env.CAPTCHA_PROVIDER;
  if (!provider || provider.trim() === "") {
    throw new Error(
      "[BOOT] CAPTCHA_PROVIDER is required but not set. Options: 'google_recaptcha_v3', 'cloudflare_turnstile', 'hcaptcha', or 'mock' (development/testing only)."
    );
  }
  const p = provider.trim();
  if (!ALLOWED_CAPTCHA_PROVIDERS.has(p)) {
    throw new Error(
      `[BOOT] Unknown CAPTCHA_PROVIDER '${p}'. Must be one of: google_recaptcha_v3, cloudflare_turnstile, hcaptcha, mock.`
    );
  }
  if (process.env.NODE_ENV === "production" && p === "mock") {
    throw new Error("[BOOT] CAPTCHA_PROVIDER cannot be 'mock' in NODE_ENV=production.");
  }
}

/**
 * Returns an instance of the configured CAPTCHA provider.
 * Throws immediately if CAPTCHA_PROVIDER is unset, invalid, or mock in production.
 */
export function getCaptchaProvider(): CaptchaProvider {
  validateCaptchaConfig();
  const providerType = process.env.CAPTCHA_PROVIDER!.trim();

  switch (providerType) {
    case "mock":
      return new MockCaptchaProvider();
    case "cloudflare_turnstile":
      return new CloudflareTurnstileProvider();
    case "hcaptcha":
      return new HCaptchaProvider();
    case "google_recaptcha_v3":
      return new GoogleRecaptchaV3Provider();
    default:
      throw new Error(`[BOOT] Unknown CAPTCHA_PROVIDER '${providerType}'.`);
  }
}

/**
 * Verifies a CAPTCHA response token.
 * Rejects missing or empty tokens immediately without contacting provider.
 */
export async function verifyCaptcha(
  token?: string,
  clientIp?: string,
  expectedAction = "login"
): Promise<boolean> {
  if (!token || typeof token !== "string" || !token.trim()) {
    return false;
  }
  const provider = getCaptchaProvider();
  const result = await provider.verify(token.trim(), clientIp, expectedAction);
  return result.success;
}
