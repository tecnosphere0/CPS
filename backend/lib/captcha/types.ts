/**
 * lib/captcha/types.ts
 *
 * Provider-agnostic CAPTCHA interfaces (AUTH 05).
 */

export interface CaptchaVerificationResult {
  success: boolean;
  score?: number;
  errorCodes?: string[];
}

export interface CaptchaProvider {
  name: string;
  verify(token: string, clientIp?: string, expectedAction?: string): Promise<CaptchaVerificationResult>;
}
