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
| **5 Failures in 15 Minutes Limit** | In-memory sliding tracker counts consecutive failed attempts per client IP (`maxFailedAttempts = 5`, `windowMs = 15 * 60 * 1000`). Attempts 1 to 5 return 401 with remaining attempts. | [`backend/middleware/authRateLimiter.ts`](file:///d:/CPS/cps-intranet/backend/middleware/authRateLimiter.ts)<br>[`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts) |
| **Server Source of Truth Lockout** | On the 5th failed attempt, `blockedUntil = now + blockDurationMs` is set ONCE. Subsequent attempts while `now < blockedUntil` **do NOT extend or restart the block window**. The 6th attempt and any attempts during lockout return HTTP 429 Too Many Requests with standard `Retry-After: N` header (seconds remaining), `blockedUntil` (ISO timestamp), and `retryAfterSeconds`. Password verification is skipped during block to prevent bcrypt CPU burn. | [`backend/middleware/authRateLimiter.ts`](file:///d:/CPS/cps-intranet/backend/middleware/authRateLimiter.ts) |
| **Lockout Status API** | Public endpoint `GET /api/auth/lock-status` returns `{ locked: boolean, blockedUntil: string | null, retryAfterSeconds: number }` for the caller's own IP. Calling this endpoint never modifies or extends the block. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts)<br>[`backend/routes/authRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/authRoutes.ts) |
| **Anti-Spoofing Client IP** | Client IP extracted via Express `req.ip` configured with `app.set("trust proxy", authConfig.trustProxy)` (1 hop for Docker Nginx / AWS ALB), preventing `X-Forwarded-For` spoofing. | [`backend/config/authConfig.ts`](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts)<br>[`backend/server.ts`](file:///d:/CPS/cps-intranet/backend/server.ts) |
| **Provider-Agnostic CAPTCHA System** | Modular `CaptchaProvider` interface with 4 concrete providers: `MockCaptchaProvider` (local dev/test; throws error in `production`), `GoogleRecaptchaV3Provider` (existing invisible reCAPTCHA v3), `CloudflareTurnstileProvider` (stub for Turnstile), and `HCaptchaProvider` (stub for hCaptcha). Login returns `captchaRequired: true` when nearing limit or blocked. | [`backend/lib/captcha/index.ts`](file:///d:/CPS/cps-intranet/backend/lib/captcha/index.ts)<br>[`backend/lib/captcha/types.ts`](file:///d:/CPS/cps-intranet/backend/lib/captcha/types.ts)<br>[`backend/lib/captcha/mockProvider.ts`](file:///d:/CPS/cps-intranet/backend/lib/captcha/mockProvider.ts) |
| **Frontend Lockout UI & Multi-Tab Sync** | On mount and window focus (`focus` event), frontend queries `GET /api/auth/lock-status`. If locked, displays lockout alert, disables submit button with live countdown `Locked (mm:ss)`, and re-checks server on timer finish. Multiple browser tabs share identical remaining time. | [`frontend/src/pages/auth/Login.tsx`](file:///d:/CPS/cps-intranet/frontend/src/pages/auth/Login.tsx) |
| **Login UI Bug C Fix** | Resolved vertical scroll clipping of "Welcome back" heading by replacing `justify-center` with `my-auto` on the child card. Added `role="alert"` and eliminated duplicate error display (removed redundant `toast.error` on login failure). | [`frontend/src/pages/auth/Login.tsx`](file:///d:/CPS/cps-intranet/frontend/src/pages/auth/Login.tsx) |

---

## 3. Automated Tests

All tests run via Jest + Supertest in `backend/tests/`:
- `should return 401 for attempts 1-5, trigger block on 5th, and return 429 on 6th without extending block (AUTH 05)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts))
- `GET /api/auth/lock-status returns locked status without modifying it` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts))
- `7th attempt during block does not extend or restart block window` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts))
- `Correct password entered during block receives 429 without running bcrypt` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts))
- `Lock status check for unblocked IP returns locked: false` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts))
- `MockCaptchaProvider succeeds in dev/test but refuses to run in production (AUTH 05)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts))
- `getCaptchaProvider returns appropriate provider based on config (AUTH 05)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts))

---

## 4. Status
**DONE** (Server source of truth lockout, lock-status endpoint, fixed lockout window, provider-agnostic CAPTCHA interface, frontend multi-tab sync, and Bug C layout fix complete).

---

## 5. Open Points for CPS
1. **Production CAPTCHA Provider Selection**: Confirm whether CPS prefers Google reCAPTCHA v3 (invisible score), Cloudflare Turnstile (interactive or managed checkbox), or hCaptcha for production deployment.
2. **AWS Horizontal Scaling (ElastiCache Redis)**: Currently lockout state is stored in single-process memory. When scaled out horizontally across multiple ECS/Fargate containers behind AWS ALB, Redis (AWS ElastiCache) is required to share IP lock state.
