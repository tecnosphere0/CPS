# AUTH 05: Login Rate Limiting, Server Lockout Window & CAPTCHA System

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
| **5 Failures in 15 Minutes Limit (IP & Account)** | Shared PostgreSQL storage (`auth_rate_limits`) tracks failed attempts per client IP AND per account (by `emailHash`) independently with atomic row-level locks (`SELECT ... FOR UPDATE`). An attacker spraying passwords across accounts from one IP gets blocked; an attacker spraying one account from 100 IPs gets that account locked (Review #8). | [`backend/middleware/authRateLimiter.ts`](file:///d:/CPS/cps-intranet/backend/middleware/authRateLimiter.ts)<br>[`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts) |
| **IPv6 /64 Subnet Normalization** | IPv6 addresses are expanded to 8 hextets and normalised to their /64 subnet prefix (`xxxx:xxxx:xxxx:xxxx::/64`) using `node:net` and hextet expansion before rate-limit counting, preventing rotation bypass across /64 subnets (Review #8). | [`backend/middleware/authRateLimiter.ts`](file:///d:/CPS/cps-intranet/backend/middleware/authRateLimiter.ts) |
| **Server Source of Truth Lockout** | On the 5th failed attempt, `blockedUntil = now + blockDurationMs` (configurable via `LOGIN_BLOCK_MINUTES`, default 15m) is set ONCE. Subsequent attempts while `now < blockedUntil` **do NOT extend or restart the block window**. The 6th attempt and any attempts during lockout return HTTP 429 Too Many Requests with standard `Retry-After: N` header (seconds remaining), `blockedUntil` (ISO timestamp), `retryAfterSeconds`, and `captchaRequired: true`. Password verification is skipped during block to prevent bcrypt CPU burn. | [`backend/middleware/authRateLimiter.ts`](file:///d:/CPS/cps-intranet/backend/middleware/authRateLimiter.ts) |
| **Lockout Status API** | Public endpoint `GET /api/auth/lock-status` returns `{ locked: boolean, blockedUntil: string | null, retryAfterSeconds: number }` for the caller's own IP. Calling this endpoint never modifies or extends the block. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts)<br>[`backend/routes/authRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/authRoutes.ts) |
| **Trust Proxy (Environment Driven)** | `authConfig.trustProxy` defaults to `0` (or `false`) for direct connections (safe dev, e.g. `npm run dev` on port 5000), completely ignoring spoofed `X-Forwarded-For` headers. In Docker Compose, `TRUST_PROXY=1` is set for 1 hop behind Nginx. Behind AWS ALB, `TRUST_PROXY=1` (or VPC CIDR) is configured. | [`backend/config/authConfig.ts`](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts)<br>[`backend/server.ts`](file:///d:/CPS/cps-intranet/backend/server.ts)<br>[`deployment/docker/docker-compose.yml`](file:///d:/CPS/cps-intranet/deployment/docker/docker-compose.yml) |
| **Provider-Agnostic CAPTCHA System** | Modular `CaptchaProvider` interface with 4 concrete providers: `MockCaptchaProvider` (local dev/test; throws error in `production`), `GoogleRecaptchaV3Provider` (existing invisible reCAPTCHA v3), `CloudflareTurnstileProvider` (backend provider for Turnstile), and `HCaptchaProvider` (backend provider for hCaptcha). | [`backend/lib/captcha/index.ts`](file:///d:/CPS/cps-intranet/backend/lib/captcha/index.ts)<br>[`backend/lib/captcha/types.ts`](file:///d:/CPS/cps-intranet/backend/lib/captcha/types.ts)<br>[`backend/lib/captcha/mockProvider.ts`](file:///d:/CPS/cps-intranet/backend/lib/captcha/mockProvider.ts) |
| **Frontend Lockout UI & Multi-Tab Sync** | On mount and window focus (`focus` event), frontend queries `GET /api/auth/lock-status`. If locked, displays lockout alert, disables submit button with live countdown `Locked (mm:ss)`, and re-checks server on timer finish. Multiple browser tabs share identical remaining time. | [`frontend/src/pages/auth/Login.tsx`](file:///d:/CPS/cps-intranet/frontend/src/pages/auth/Login.tsx) |
| **Login UI Bug C Fix** | Resolved vertical scroll clipping of "Welcome back" heading by replacing `justify-center` with `my-auto` on the child card. Added `role="alert"` and eliminated duplicate error display. | [`frontend/src/pages/auth/Login.tsx`](file:///d:/CPS/cps-intranet/frontend/src/pages/auth/Login.tsx) |

---

## 3. CAPTCHA Reality Check & Mechanics

1. **API Requirements Today**:
   - In dev/test: `CAPTCHA_PROVIDER=mock` is the **only** sanctioned mechanism to select `MockCaptchaProvider`. Unset or unknown `CAPTCHA_PROVIDER` halts server boot immediately. `MockCaptchaProvider` unconditionally refuses to execute in `NODE_ENV=production`.
   - In production: `CAPTCHA_PROVIDER` must be explicitly set to a production provider (`google_recaptcha_v3`, `cloudflare_turnstile`, or `hcaptcha`). If `CAPTCHA_PROVIDER=mock` is passed in production, `validateCaptchaConfig()` aborts server boot with an immediate fatal error.
   - Fail-closed verification: `verifyCaptcha` rejects missing or empty tokens without exception. The login endpoint invokes CAPTCHA verification when required (`isCaptchaRequired(ip)` returns true upon reaching the failed attempt threshold, or when a real external provider is enabled).
2. **Frontend Token Origin**:
   - In `frontend/src/pages/LoginPage.tsx`: token is acquired via `useGoogleReCaptcha().executeRecaptcha("login")` (invisible background scoring) and sent in the login body as `recaptchaToken`.
3. **Lockout Unlock vs. Hard Block**:
   - The 15-minute lockout is an **absolute server-enforced hard block**. During the 15-minute window (`now < blockedUntil`), `authRateLimiter` middleware returns HTTP 429 (`ACCOUNT_TEMPORARILY_BLOCKED`) on any login attempt without evaluating credentials.
   - Solving a CAPTCHA alone does **NOT** prematurely unlock a locked IP; the block expires only when `blockedUntil` elapses (or is reset by an administrator via `clearFailedLogin`).
4. **Cloudflare Turnstile & hCaptcha Status**:
   - Backend verification providers (`CloudflareTurnstileProvider` and `HCaptchaProvider`) are fully implemented and verified via unit tests with mocked `fetch`. Frontend widget integration is now implemented for all four providers (`mock`, `google_recaptcha_v3`, `cloudflare_turnstile`, `hcaptcha`) in [`frontend/src/pages/auth/Login.tsx`](file:///d:/CPS/cps-intranet/frontend/src/pages/auth/Login.tsx): the active provider is driven by `GET /api/auth/captcha-config` (which returns the PUBLIC `siteKey`), and Turnstile/hCaptcha scripts are loaded on demand with the token passed to login via the existing `recaptchaToken` field. Which provider is enabled in production remains a CPS decision (see Open Point 5).

---

## 4. Automated Tests

All tests run via Jest + Supertest:
- `trust proxy 0 (default): spoofed X-Forwarded-For headers are ignored, attempts accumulate on real socket IP (127.0.0.1), 5th locks and 6th is blocked with 429 (AUTH 05)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L666-L730))
- `trust proxy 1 (reverse proxy mode): trusts 1 hop, isolates attempts per X-Forwarded-For client IP, leaves unblocked IPs unlocked (AUTH 05)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L732-L770))
- `testable lockout duration: short window/block values via LOGIN_BLOCK_MINUTES and LOGIN_WINDOW_MINUTES expire properly and leave 0 locked IPs (AUTH 05)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L772-L808))
- `AUTH 05: Provider-Agnostic CAPTCHA Unit Tests` (24 passing unit tests covering `MockCaptchaProvider`, `GoogleRecaptchaV3Provider`, `CloudflareTurnstileProvider`, `HCaptchaProvider`, and factory configuration with mocked `fetch`) ([`backend/tests/captcha.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/captcha.test.ts#L1-L260))

---

## 5. Status
**DONE (Provisional CAPTCHA Integration)**: Rate limiting, server-side lockout source of truth, testable lockout durations, trust proxy anti-spoofing, 5th-attempt CAPTCHA timing, and backend CAPTCHA providers implemented and tested with >90% statement / >80% branch coverage across all auth modules.

---

## 6. Assumptions
1. **CAPTCHA Timing**: Following spec section 5.1 ("5 failed attempts per 15 minutes per IP. Then: CAPTCHA and a temporary block"), CAPTCHA is required on and after the 5th failed attempt (attempts 1–4 do not demand CAPTCHA).
2. **Provisional CAPTCHA Provider**: In local development and Docker containers without external API keys, `MockCaptchaProvider` is permitted when `DISABLE_INTEGRATIONS=true`. For production staging, Google reCAPTCHA v3 remains the provisional default until CPS confirms whether they prefer Turnstile or hCaptcha.
3. **Lockout Extension Immunity**: Subsequent requests while locked return 429 and do not reset or prolong `blockedUntil`.

---

## 7. Open Points for CPS
1. **Production CAPTCHA Provider Selection (Open Point 5)**: Confirm whether CPS prefers Google reCAPTCHA v3 (invisible score), Cloudflare Turnstile (interactive or managed checkbox), or hCaptcha.
2. **Lockout Duration (Open Point 4)**: Confirm whether temporary block duration after 5 failed attempts is 15 minutes or another duration.
3. **AWS Horizontal Scaling (ElastiCache Redis)**: When scaled out horizontally across multiple ECS/Fargate containers behind AWS ALB, Redis (AWS ElastiCache) is required to share IP lock state.
