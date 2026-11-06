# AUTH 05: Login Rate Limiting and CAPTCHA Enforcement

## 1. Specification Requirement
- **Requirement ID**: AUTH 05 Login rate limiting
- **Source**: Appendix A Module 01 and Security areas of improvement; SOW 9; Spec Section 5.1 & Section 10 (Points 4, 5, and 6)

### Spec Bullets
1. Limit: 5 failed attempts per 15 minutes per IP. CPS confirmed 5 on 18 October 2026.
2. Then: CAPTCHA and a temporary block.
3. Also applied to other sensitive endpoints.
4. Block length, CAPTCHA provider and the list of sensitive endpoints are not set in the documents. See section 10, points 4 to 6.

---

## 2. Implementation Details

| Spec Bullet | Implementation | File & Line References |
| :--- | :--- | :--- |
| **5 Failures in 15 Minutes Limit** | In-memory sliding tracker in `authController.ts` counts consecutive failed logins per client IP (`LOGIN_FAIL_LIMIT = 5`, `LOGIN_FAIL_WINDOW_MS = 15 * 60 * 1000`). | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L115-L135) |
| **Block & CAPTCHA Enforcement** | When limit reached, `isLoginBlocked(ip)` evaluates to true. Request returns HTTP 429 Too Many Requests (`captchaRequired: true, blocked: true`), blocking further attempts without valid CAPTCHA verification. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L137-L153) |
| **Sensitive Endpoints** | Configured in `authConfig.rateLimit.sensitiveEndpoints` to protect `/api/auth/login`, `/api/auth/change-password`, `/api/auth/admin/change-password`, and password reset. | [`backend/config/authConfig.ts`](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts#L100-L115) |
| **CAPTCHA Evaluation** | Integration helper `verifyRecaptcha` currently integrates Google reCAPTCHA v3. Analysis reveals reCAPTCHA v3 is an invisible score-based system (`0.0`-`1.0`) and does not require user completion. An interactive provider is needed to strictly meet "user must complete a CAPTCHA". | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L55-L75) |

---

## 3. Automated Tests

All tests run via Jest + Supertest in `backend/tests/`:
- `5 failed logins in 15 minutes from one IP: CAPTCHA required and IP temporarily blocked (AUTH 05)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L180-L225))
- `should reset failed login tracking upon successful authentication` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L227-L245))

---

## 4. Status
**PARTIAL / OPEN POINT** (5-failure / 15-minute threshold and blocking mechanism fully active; CAPTCHA provider selection and block duration await CPS decision).

---

## 5. Open Points for CPS
1. **Section 10, Point 4 (Temporary Block Length)**: Confirm how many minutes an IP remains blocked once 5 failed attempts occur (default in `authConfig.ts`: 15 minutes).
2. **Section 10, Point 5 (CAPTCHA Provider)**: Google reCAPTCHA v3 is invisible. If CPS strictly requires user interaction ("complete a CAPTCHA"), CPS must approve switching to Cloudflare Turnstile (interactive mode), Google reCAPTCHA v2 ("I'm not a robot" checkbox), or hCaptcha.
3. **Section 10, Point 6 (Sensitive Endpoints List)**: Confirm exact set of sensitive endpoints to protect under rate limiting.
