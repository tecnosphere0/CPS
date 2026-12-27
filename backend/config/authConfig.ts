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

const KNOWN_JWT_PLACEHOLDERS = new Set([
  "CHANGE_ME",
  "your_jwt_secret_min_32_characters_here",
  "your_jwt_secret_here",
  "secret",
  "test-jwt-secret-placeholder",
  "CHANGE_ME_MUST_BE_AT_LEAST_32_CHARS",
]);

/**
 * Validates JWT_SECRET at boot.
 * Must be present, at least 32 characters, and not a known placeholder.
 */
export function validateJwtSecret(secret?: string): string {
  const s = secret !== undefined ? secret : process.env.JWT_SECRET;
  if (!s || s.trim() === "") {
    throw new Error("[BOOT] JWT_SECRET is required but not set. Provide a strong secret (at least 32 characters).");
  }
  const trimmed = s.trim();
  if (KNOWN_JWT_PLACEHOLDERS.has(trimmed)) {
    throw new Error("[BOOT] JWT_SECRET contains a known placeholder value. Set a cryptographically secure secret.");
  }
  if (trimmed.length < 32) {
    throw new Error(`[BOOT] JWT_SECRET must be at least 32 characters long (got ${trimmed.length} chars).`);
  }
  return trimmed;
}

export const authConfig = {
  // ─── 0. TRUST PROXY CONFIGURATION (AUTH 01, AUTH 05) ─────────────────────
  // TODO: [CPS to confirm] Reverse proxy trust setting.
  // In development and Docker, Nginx acts as 1 hop (trust proxy = 1).
  // In production behind AWS ALB (Application Load Balancer), trust proxy should be set to 1
  // (or specific VPC subnet CIDR) so Express safely extracts the real client IP into req.ip
  // from the rightmost untrusted hop in X-Forwarded-For, preventing client IP header spoofing.
  // Reverse proxy trust setting (environment driven).
  // Default is 0 (or false) — trust NO reverse proxy headers (direct connections / safe dev).
  // When running directly (e.g. npm run dev on port 5000), trustProxy = 0 ensures clients
  // cannot spoof X-Forwarded-For headers to bypass IP rate limits (req.ip uses direct socket remoteAddress).
  // When running behind Docker Nginx (1 hop), TRUST_PROXY must be set to 1 in deployment/docker/docker-compose.yml.
  //
  // TODO: [CPS / AWS Deployment]
  // In AWS behind an Application Load Balancer (ALB) or CloudFront + ALB:
  // - Set TRUST_PROXY=1 if Node runs directly behind AWS ALB (1 hop).
  // - Set TRUST_PROXY=2 (or specific VPC CIDR e.g. "10.0.0.0/16") if CloudFront fronts the ALB.
  // - Express extracts real client IP from rightmost untrusted hop, preventing client spoofing.
  trustProxy: process.env.TRUST_PROXY !== undefined
    ? (process.env.TRUST_PROXY === "true"
        ? true
        : process.env.TRUST_PROXY === "false"
        ? false
        : isNaN(Number(process.env.TRUST_PROXY))
        ? process.env.TRUST_PROXY
        : Number(process.env.TRUST_PROXY))
    : 0,

  // ─── 1. SESSION MANAGEMENT & EXTENSIONS (AUTH 04) ──────────────────────────
  // TODO: [CPS to confirm] Confirm final session length, idle timeout, and session extension features.
  // Appendix A Section 04 specifies stateless JWT; SOW 4.1 specifies session management.
  session: {
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || "8h", // provisional, CPS to confirm (Open Point 3)
    refreshTokenExpiresIn: process.env.REFRESH_TOKEN_EXPIRES_IN || "7d",
  },

  // Switchable features added beyond the baseline spec (AUTH 04 extensions)
  features: {
    // TODO: [CPS to confirm] Confirm if refresh tokens should be supported alongside short-lived access tokens.
    // Default: true (allows seamless token renewal without re-entering credentials).
    enableRefreshTokens: process.env.ENABLE_REFRESH_TOKENS === "true", // default: false (spec: stateless JWT baseline)

    // Token Revocation (AUTH 04): Handled statefully via users.token_version in Postgres.
    // Zero in-memory blacklist needed; revokes instantly across all distributed containers.

    // TODO: [CPS to confirm] Confirm maximum allowed concurrent active sessions / devices per user account.
    // Default: false (unlimited concurrent sessions unless enabled; capped at maxConcurrentSessions if true).
    enableConcurrentDeviceCaps: process.env.ENABLE_DEVICE_CAPS === "true", // default: false
    maxConcurrentSessions: parseInt(process.env.MAX_CONCURRENT_SESSIONS || "5", 10),

    // TODO: [CPS to confirm] Confirm whether sliding window session renewal (activity resets expiry) is desired.
    // Default: false (fixed lifetime tokens).
    enableSlidingSession: process.env.ENABLE_SLIDING_SESSION === "true", // default: false

    // Cookie-based authentication: httpOnly Secure SameSite=lax cookie by default (AUTH 01, AUTH 04)
    enableCookieAuth: process.env.ENABLE_COOKIE_AUTH !== "false", // default: true

    // Double-Submit CSRF protection for cookie sessions (AUTH 04)
    enableCsrfValidation: process.env.CSRF_ENABLED !== "false", // default: true
  },

  // ─── 2. COOKIE & CSRF SECURITY (AUTH 01, AUTH 04) ──────────────────────────
  // Recommended in SOW 9 and Section 5.6: httpOnly, Secure, SameSite cookies.
  cookies: {
    name: process.env.COOKIE_NAME || "cps_auth_token",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: (process.env.COOKIE_SAME_SITE as "lax" | "strict" | "none") || "lax",
    path: "/",
    maxAge: 8 * 60 * 60 * 1000, // 8 hours in milliseconds (when rememberMe is true)
    domain: process.env.COOKIE_DOMAIN || undefined,
  },
  csrf: {
    headerName: "x-csrf-token",
    cookieName: process.env.CSRF_COOKIE_NAME || "XSRF-TOKEN",
  },
  returnTokenInBody: process.env.AUTH_RETURN_TOKEN_IN_BODY === "true",

  // ─── 3. RATE LIMITING & LOCKOUT (AUTH 05 / R7 / review F3) ──────────────────
  // Specification (AUTH 05 / spec B1): Fewer than 5 failures in 15m = normal.
  // From the 5th failure on: captchaRequired=true AND a temporary block is applied.
  // (CAPTCHA and the ACCOUNT temporary block share the same 5-failure threshold per spec.)
  //
  // F3: the per-ACCOUNT and per-IP lockout counters are DECOUPLED. The account counter
  // blocks at maxFailedAttempts (5, spec B1). The IP counter uses a separate, higher
  // ipMaxFailedAttempts so that 5 wrong attempts on one account do NOT block every other
  // account behind a shared office IP; the IP block is a coarse brute-force backstop.
  // LOGIN_IP_MAX_FAILED_ATTEMPTS default 20 — CPS to tune.
  rateLimiting: {
    windowMs: (parseInt(process.env.LOGIN_WINDOW_MINUTES || "15", 10)) * 60 * 1000, // 15 minutes (in spec)
    captchaThreshold: parseInt(process.env.LOGIN_CAPTCHA_THRESHOLD || "5", 10), // from 5th failure, CAPTCHA required
    maxFailedAttempts: parseInt(process.env.LOGIN_MAX_FAILED_ATTEMPTS || "5", 10), // ACCOUNT: 5 failed attempts → CAPTCHA + temporary 429 block (spec B1)
    ipMaxFailedAttempts: parseInt(process.env.LOGIN_IP_MAX_FAILED_ATTEMPTS || "20", 10), // IP: separate higher brute-force backstop (shared-IP safe); CPS to tune
    blockDurationMs: (parseInt(process.env.LOGIN_BLOCK_MINUTES || "15", 10)) * 60 * 1000, // provisional, CPS to confirm (Open Point 4)
    standardEndpointLimit: 100, // General requests per minute per IP
  },

  // ─── 4. CAPTCHA PROVIDER (AUTH 05) ─────────────────────────────────────────
  // TODO: [CPS to confirm] Choose primary CAPTCHA provider:
  // "Google reCAPTCHA v3", "Cloudflare Turnstile", or "hCaptcha".
  // Fails closed: CAPTCHA_PROVIDER=mock is development-only and forbidden in production.
  captcha: {
    provider: (process.env.CAPTCHA_PROVIDER as "google_recaptcha_v3" | "cloudflare_turnstile" | "hcaptcha" | "mock") || "mock",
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
    "/api/auth/set-password",
    "/api/auth/change-password",
  ],

  // ─── 6. PASSWORD RULES (AUTH 02, AUTH 03) ──────────────────────────────────
  // TODO: [CPS to confirm - Open Point 1] Password complexity policy is NOT specified in Module 01 spec.
  // Values below are provisional (CPS to confirm). Configurable via environment variables.
  // Enforced at: createUser (admin), changePassword (user), adminChangeUserPassword (admin).
  // Existing users: grandfathered in; existing password hashes are not evaluated until password change.

  passwordPolicy: {
    minLength: parseInt(process.env.PASSWORD_MIN_LENGTH || "8", 10),
    requireUppercase: process.env.PASSWORD_REQUIRE_UPPERCASE !== "false",
    requireLowercase: process.env.PASSWORD_REQUIRE_LOWERCASE !== "false",
    requireNumber: process.env.PASSWORD_REQUIRE_NUMBER !== "false",
    requireSpecialChar: process.env.PASSWORD_REQUIRE_SPECIAL !== "false",
    bcryptRounds: parseInt(process.env.BCRYPT_ROUNDS || "12", 10),
    resetTokenExpiresInHours: parseInt(process.env.PASSWORD_RESET_TOKEN_EXPIRES_HOURS || "24", 10), // Reset token expiry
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
  // 2. Session Revocation: Handled via users.token_version column in PostgreSQL.
  //    Every verifyToken check compares JWT tv against users.token_version, ensuring immediate
  //    cluster-wide invalidation across all ECS tasks without requiring a Redis blacklist store.
  // 3. In-process Intervals / Schedulers: Background timers like `rotaGapService.ts` interval timers.
  //    When scaled out across multiple instances, intervals fire concurrently on every container.
  //    Needs distributed locking (e.g. Redlock) or dedicated AWS worker / EventBridge scheduled tasks.
  auditRetention: {
    // Audit logs are immutable and never deleted by the running application.
    // Open point 8: any long-term purge is strictly an offline procedure.
    retentionDays: null,
  },

  // ─── 10. GDPR & DATA RETENTION (AUTH 12) ──────────────────────────────────
  // Specification states: "data of leavers is anonymised after 7 years".
  // Data of leavers deactivated longer than anonymiseAfterYears (calendar years) is eligible for anonymisation.
  gdpr: {
    anonymiseAfterYears: parseInt(process.env.GDPR_ANONYMISE_AFTER_YEARS || "7", 10),
    anonymisedName: "Anonymised User",
    anonymisedEmailDomain: "redacted.local",
  },
  // ─── 11. UPLOAD RESTRICTIONS (AUTH 14) ──────────────────────────────────────
  // Provisional values (CPS to confirm):
  // - maxFileSize: 10MB per file
  // - maxFilesPerRequest: 5 files
  // - rateLimitWindowMs: 1 hour
  // - maxUploadsPerHour: 30 per user
  uploads: {
    maxFileSize: parseInt(process.env.UPLOAD_MAX_FILE_SIZE || `${10 * 1024 * 1024}`, 10), // 10MB (provisional, CPS to confirm)
    maxFilesPerRequest: parseInt(process.env.UPLOAD_MAX_FILES || "5", 10), // 5 files (provisional, CPS to confirm)
    rateLimitWindowMs: parseInt(process.env.UPLOAD_RATE_LIMIT_MINUTES || "60", 10) * 60 * 1000, // 1 hour (provisional, CPS to confirm)
    maxUploadsPerHour: parseInt(process.env.UPLOAD_MAX_PER_HOUR || "30", 10), // 30 per hour (provisional, CPS to confirm)
    allowedExtensions: [".pdf", ".png", ".jpg", ".jpeg", ".docx", ".xlsx", ".csv", ".txt"],
    allowedMimeTypes: [
      "application/pdf",
      "image/png",
      "image/jpeg",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "text/csv",
      "text/plain",
      "application/vnd.ms-excel",
    ],
    allowedRoles: [
      "super_admin",
      "director",
      "ops_manager",
      "finance",
      "workforce",
      "compliance_training",
      "clinician",
    ],
  },
  horizontalScaling: {
    stateStore: process.env.STATE_STORE || "in-memory", // "in-memory" | "redis"
    redisUrl: process.env.REDIS_URL || undefined,
  },
};

export default authConfig;
