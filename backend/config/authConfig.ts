/**
 * config/authConfig.ts
 *
 * Central configuration for Module 01: Authentication, Authorization & Security.
 * Contains open points with explicit TODO comments as requested by CPS specification.
 */

// ─── FINANCE DASHBOARD ACCESS ROLES (AUTH 08) ───────────────────────────────
// TODO: [CPS to confirm] Specification states only Director and Finance have access.
// Currently super_admin is also allowed until CPS explicitly confirms whether super_admin
// should have access or if it must be strictly restricted to director and finance only.
export const FINANCE_DASHBOARD_ROLES: string[] = [
  "director",
  "finance",
  "super_admin",
];

export const authConfig = {
  // ─── 0. TRUST PROXY CONFIGURATION (AUTH 01, AUTH 05) ─────────────────────
  // TODO: [CPS to confirm] Reverse proxy trust setting.
  // In development and Docker, Nginx acts as 1 hop (trust proxy = 1).
  // In production behind AWS ALB (Application Load Balancer), trust proxy should be set to 1
  // (or specific VPC subnet CIDR) so Express safely extracts the real client IP into req.ip
  // from the rightmost untrusted hop in X-Forwarded-For, preventing client IP header spoofing.
  trustProxy: process.env.TRUST_PROXY
    ? isNaN(Number(process.env.TRUST_PROXY))
      ? process.env.TRUST_PROXY
      : Number(process.env.TRUST_PROXY)
    : 1,

  // ─── 1. SESSION MANAGEMENT & EXTENSIONS (AUTH 04) ──────────────────────────
  // TODO: [CPS to confirm] Confirm final session length, idle timeout, and session extension features.
  // Appendix A Section 04 specifies stateless JWT; SOW 4.1 specifies session management.
  session: {
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || "8h",
    refreshTokenExpiresIn: "7d",
  },

  // Switchable features added beyond the baseline spec (AUTH 04 extensions)
  features: {
    // TODO: [CPS to confirm] Confirm if refresh tokens should be supported alongside short-lived access tokens.
    // Default: true (allows seamless token renewal without re-entering credentials).
    enableRefreshTokens: process.env.ENABLE_REFRESH_TOKENS === "true", // default: false (spec: stateless JWT baseline)

    // TODO: [CPS to confirm] Confirm if logout must actively blacklist tokens before JWT expiration.
    // Default: true (in-memory / store token revocation list).
    enableTokenBlacklist: process.env.ENABLE_TOKEN_BLACKLIST === "true", // default: false (spec: stateless token verification)

    // TODO: [CPS to confirm] Confirm maximum allowed concurrent active sessions / devices per user account.
    // Default: false (unlimited concurrent sessions unless enabled; capped at maxConcurrentSessions if true).
    enableConcurrentDeviceCaps: process.env.ENABLE_DEVICE_CAPS === "true", // default: false
    maxConcurrentSessions: parseInt(process.env.MAX_CONCURRENT_SESSIONS || "5", 10),

    // TODO: [CPS to confirm] Confirm whether sliding window session renewal (activity resets expiry) is desired.
    // Default: false (fixed lifetime tokens).
    enableSlidingSession: process.env.ENABLE_SLIDING_SESSION === "true", // default: false

    // TODO: [CPS to confirm] Confirm whether cookie-based authentication is preferred over Bearer Authorization headers.
    // Default: true (supports httpOnly Secure cookies).
    enableCookieAuth: process.env.ENABLE_COOKIE_AUTH === "true", // default: false (frontend uses Bearer token in Authorization header; open point 10)

    // TODO: [CPS to confirm] Confirm Double-Submit CSRF requirement for web clients using cookies.
    // Default: true when cookie auth is used.
    enableCsrfValidation: process.env.CSRF_ENABLED === "true", // default: false (only required when cookie auth is enabled; open point 10)
  },

  // ─── 2. COOKIE & CSRF SECURITY (AUTH 01, AUTH 04) ──────────────────────────
  // Recommended in SOW 9 and Section 5.6: httpOnly, Secure, SameSite cookies.
  cookies: {
    name: "cps_auth_token",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: (process.env.COOKIE_SAME_SITE as "lax" | "strict" | "none") || "lax",
    maxAge: 8 * 60 * 60 * 1000, // 8 hours in milliseconds
    domain: process.env.COOKIE_DOMAIN || undefined,
  },
  csrf: {
    headerName: "x-csrf-token",
    cookieName: "XSRF-TOKEN",
  },

  // ─── 3. RATE LIMITING & LOCKOUT (AUTH 05) ──────────────────────────────────
  // Specification: "After 5 failed login attempts in 15 minutes from one IP address,
  // the user must complete a CAPTCHA and the IP is temporarily blocked."
  // CPS confirmed 5 attempts on 18 October 2026.
  rateLimiting: {
    windowMs: 15 * 60 * 1000, // 15 minutes
    maxFailedAttempts: 5,     // 5 failed attempts per IP
    // TODO: [CPS to confirm] Confirm temporary block duration after 5 failed attempts (defaulting to 15m window).
    blockDurationMs: 15 * 60 * 1000, // 15 minutes lockout
    standardEndpointLimit: 100, // General requests per minute per IP
  },

  // ─── 4. CAPTCHA PROVIDER (AUTH 05) ─────────────────────────────────────────
  // TODO: [CPS to confirm] Choose primary CAPTCHA provider:
  // "Google reCAPTCHA v3", "Cloudflare Turnstile", or "hCaptcha".
  // Google reCAPTCHA v3 is currently wired in code with bypass enabled when DISABLE_INTEGRATIONS=true.
  captcha: {
    provider: (process.env.CAPTCHA_PROVIDER as "google_recaptcha_v3" | "cloudflare_turnstile" | "hcaptcha") || "google_recaptcha_v3",
    scoreThreshold: parseFloat(process.env.RECAPTCHA_SCORE_THRESHOLD || "0.5"),
    secretKey: process.env.RECAPTCHA_SECRET_KEY || "",
    enabled: process.env.RECAPTCHA_ENABLED !== "false",
  },

  // ─── 5. SENSITIVE ENDPOINTS (AUTH 05) ──────────────────────────────────────
  // TODO: [CPS to confirm] Confirm complete list of sensitive endpoints subjected to strict rate limiting.
  sensitiveEndpoints: [
    "/api/auth/login",
    "/api/auth/forgot-password",
    "/api/auth/reset-password",
    "/api/auth/change-password",
  ],

  // ─── 6. PASSWORD RULES (AUTH 02, AUTH 03) ──────────────────────────────────
  // TODO: [CPS to confirm] Confirm password complexity policy and reset link expiry.
  // SOW 4.1 names Password Management but does not describe password policy.
  passwordPolicy: {
    minLength: 8,
    requireUppercase: true,
    requireLowercase: true,
    requireNumber: true,
    requireSpecialChar: true,
    bcryptRounds: 12,
    resetTokenExpiresInHours: 24, // Reset token expiry
  },

  // ─── 7. LOG REDACTION (AUTH 02, AUTH 14) ───────────────────────────────────
  // Keys redacted by Pino logger to prevent plain-text credentials in logs
  redactKeys: [
    "password",
    "passwordHash",
    "password_hash",
    "token",
    "accessToken",
    "refreshToken",
    "jwt",
    "authorization",
    "cookie",
    "email",
    "emailHash",
    "email_hash",
    "emailEncrypted",
    "email_encrypted",
    "req.headers.authorization",
    "req.headers.cookie",
    "*.password",
    "*.passwordHash",
    "*.email",
  ],

  // ─── 8. FINANCE DASHBOARD CONFIGURATION (AUTH 08) ──────────────────────────
  financeDashboardRoles: FINANCE_DASHBOARD_ROLES,

  // ─── 9. IN-MEMORY STATE & AWS HORIZONTAL SCALING (TODO FOR AWS / REDIS) ────
  // TODO: [AWS Horizontal Scaling / Redis Requirement]
  // Currently, the following components rely on single-process in-memory state:
  // 1. Rate Limiting IP Tracking: `backend/middleware/authRateLimiter.ts` uses an in-memory Map
  //    (`failedAttempts`) and express-rate-limit memory store. On AWS ECS/Fargate with multiple
  //    replicas behind an ALB, an IP can hit different tasks. Needs AWS ElastiCache (Redis)
  //    using `rate-limit-redis` or Redis key expiration.
  // 2. Token Revocation / Blacklist: `tokenBlacklist` Set in memory. On multiple containers,
  //    a token revoked on Task A will still be accepted on Task B until expiration.
  //    Needs Redis key-value store with TTL (`SETEX blacklist:<token> <ttl> 1`) or DB `revoked_tokens` table.
  // 3. In-process Intervals / Schedulers: Background timers like `rotaGapService.ts` interval timers.
  //    When scaled out across multiple instances, intervals fire concurrently on every container.
  //    Needs distributed locking (e.g. Redlock) or dedicated AWS worker / EventBridge scheduled tasks.
  horizontalScaling: {
    stateStore: process.env.STATE_STORE || "in-memory", // "in-memory" | "redis"
    redisUrl: process.env.REDIS_URL || undefined,
  },
};

export default authConfig;
