/**
 * lib/captcha/index.ts
 *
 * Provider-agnostic CAPTCHA verification interface (AUTH 05).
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

export function getCaptchaProvider(): CaptchaProvider {
  if (
    process.env.CAPTCHA_PROVIDER === "mock" ||
    process.env.DISABLE_INTEGRATIONS === "true" ||
    process.env.RECAPTCHA_ENABLED === "false" ||
    process.env.NODE_ENV === "test"
  ) {
    return new MockCaptchaProvider();
  }

  const providerType = process.env.CAPTCHA_PROVIDER || "google_recaptcha_v3";

  switch (providerType) {
    case "cloudflare_turnstile":
      return new CloudflareTurnstileProvider();
    case "hcaptcha":
      return new HCaptchaProvider();
    case "google_recaptcha_v3":
    default:
      return new GoogleRecaptchaV3Provider();
  }
}

export async function verifyCaptcha(
  token?: string,
  clientIp?: string,
  expectedAction = "login"
): Promise<boolean> {
  const provider = getCaptchaProvider();
  if (provider.name === "mock" && !token) {
    return true;
  }
  const result = await provider.verify(token || "", clientIp, expectedAction);
  return result.success;
}
