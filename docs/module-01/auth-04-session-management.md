# AUTH 04: Session Management and Security

## 1. Specification Requirement
- **Requirement ID**: AUTH 04 Session management and session security
- **Source**: SOW 4.1 Session Management; SOW 9 Session Security; Spec Section 5.1 & Section 10 (Points 3 and 10)

### Spec Bullets
1. Sessions are managed and secured.
2. Tokens are signed with the JWT signing secret held in the AWS secrets store (AUTH 15).
3. The documents do not set session length or logout behaviour. See section 10, point 3.

---

## 2. Implementation Details

### Database Migration: `users.token_version` (AUTH 04)
- **Migration**: `20261109120000_add_token_version/migration.sql`
- **SQL**: `ALTER TABLE "users" ADD COLUMN "token_version" INTEGER NOT NULL DEFAULT 0;`
- **Prisma**: `tokenVersion Int @default(0) @map("token_version")`
- **Verification on Scratch Database**:
  1. Created scratch database `cps_migcheck` from zero.
  2. Executed `prisma migrate deploy` applying all 6 migrations.
  3. Executed `prisma migrate diff --from-url ... --to-schema-datamodel ...` confirming: `No difference detected.`
  4. Deployed migration to `cps-dev` and `cps_test`.
  5. Cleanly dropped `cps_migcheck`.

### Session Revocation Architecture (`tokenVersion` & `jti` Revocation)
- **JWT Payload**: Issued tokens contain `{ id, tv: user.tokenVersion, jti: uuid }`.
- **Validation**: On every request, `verifyToken` checks that `decoded.tv !== undefined` and `decoded.tv === user.tokenVersion`, and verifies that `decoded.jti` has not been revoked in the `revoked_tokens` table. Tokens with a mismatched `tokenVersion` or listed in `revoked_tokens` are immediately rejected with HTTP 401 `TOKEN_INVALID`.
- **Lifecycle Invalidation**:
  - Global user invalidation via `users.token_version` bump in PostgreSQL on:
    1. User password change (`PUT /api/auth/change-password`)
    2. Admin password reset (`PUT /api/auth/users/:id/password`)
    3. User deactivation (`PATCH /api/auth/users/:id/deactivate`)
    4. User reactivate (`PATCH /api/auth/users/:id/reactivate`)
    5. Role change or password modification via `PUT /api/auth/users/:id`
    6. GDPR anonymisation (`scripts/gdpr-anonymise.ts` and `POST /api/auth/users/:id/anonymise`)
  - Single-session invalidation via `revoked_tokens` table on:
    1. User logout (`POST /api/auth/logout`) — stores token `jti` in `revoked_tokens` table with `expires_at` cleanup; does NOT bump `tokenVersion`, so concurrent sessions on other devices remain valid.
- **Multi-Server Consistency**: Cluster-wide revocation across all horizontal ECS/ALB tasks without requiring Redis pub/sub.

### Secure Cookie Sessions & CSRF Protection (`csrf-csrf`)
- **Cookie Auth Enabled by Default**: `authConfig.features.enableCookieAuth = true` sets httpOnly `cps_auth_token` cookie on successful login.
- **CSRF Double-Submit Cookie Pattern**: `authConfig.features.enableCsrfValidation = true` enforces CSRF protection using `csrf-csrf`.
  - Non-mutating methods (`GET`, `HEAD`, `OPTIONS`) bypass CSRF.
  - Requests carrying pure `Authorization: Bearer` (no auth cookie) bypass CSRF for automated scripts, mobile clients, and tests.
  - Requests carrying the auth cookie MUST provide a matching `x-csrf-token` header.
  - Endpoint `GET /api/auth/csrf-token` issues CSRF cookies and returns `{ csrfToken }` for SPA client initialization.
- **Production Fail-Fast**: `validateSecurityConfig()` verifies in production (`NODE_ENV === "production"`) that `enableCookieAuth`, `enableCsrfValidation`, and `cookies.secure` are strictly `true`, refusing server startup if disabled.
- **Remember Me Handling**:
  - `rememberMe: false` / omitted: Sets a true session cookie (no `maxAge` / `expires`). Cookie is discarded upon closing the browser.
  - `rememberMe: true`: Sets persistent cookie with `maxAge: 8 * 60 * 60 * 1000` (8 hours).
- **Body Token Sanitization**: Token is omitted from login JSON response body by default (`returnTokenInBody: false`), unless opted in via `AUTH_RETURN_TOKEN_IN_BODY=true` (e.g. for backend API integration tests).

### Frontend Zero Token Storage & CSRF Integration
- **Zero Token Storage**: `storage.getToken()` returns `null`; `cps_token` is never persisted in `localStorage` or `sessionStorage`. Stored user objects are stripped of any credentials or secrets.
- **`withCredentials: true`**: Configured globally in `frontend/src/services/api/client.ts` for all axios requests.
- **In-Memory CSRF**: CSRF tokens retrieved via `GET /api/auth/csrf-token` are cached strictly in JavaScript memory (`inMemoryCsrfToken`).
- **CSRF Request Header**: Mutating requests (`POST`, `PUT`, `PATCH`, `DELETE`) automatically attach `x-csrf-token`.
- **Automatic CSRF Retry**: If a mutating request returns 403 `CSRF_TOKEN_INVALID`, `client.ts` fetches a fresh CSRF token once and replays the request once.
- **Session Bootstrap (`/me`)**: `AuthProvider` calls `getCsrfToken()` and `authService.getMe()` on application mount to hydrate session state from httpOnly cookies.
- **401 Handling**: 401 on non-login/non-lock-status requests clears user state and redirects to `/login?expired=1` without looping.
- **Remember Me**: `Login.tsx` sends `rememberMe` boolean to backend.

| Spec Bullet | Implementation | File & Line References |
| :--- | :--- | :--- |
| **JWT Signing & AWS Secret** | Tokens are signed using `jwt.sign` with `process.env.JWT_SECRET` (managed secret in AWS Secrets Manager). | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L95-L99) |
| **Session Lifetime (Provisional)**| Session token lifetime configured in `authConfig.session.jwtExpiresIn` (default: `"8h"`, configurable via `JWT_EXPIRES_IN`). Explicitly labelled as provisional awaiting CPS confirmation (Open Point 3). | [`backend/config/authConfig.ts`](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts#L30-L35) |
| **Secure Cookie Defaults** | `enableCookieAuth: true`, `enableCsrfValidation: true`, `cookies.secure: NODE_ENV === 'production'`, `cookies.sameSite: 'lax'`, `path: '/'`. | [`backend/config/authConfig.ts`](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts#L40-L75) |
| **Stateful Invalidation (`tokenVersion`)** | `verifyToken` checks `user.tokenVersion === decoded.tv` on every request. Rejects revoked sessions with 401 `TOKEN_INVALID`. | [`backend/middleware/auth.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auth.ts#L50-L100) |
| **Logout Endpoint** | `POST /api/auth/logout` records token `jti` in `revoked_tokens` table, clears auth and CSRF cookies, records audit event, and returns standard success response (without incrementing `tokenVersion`). | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L250-L280) |
| **Frontend Zero Token Storage** | `storage.getToken()` returns `null`, `apiClient` uses `withCredentials: true`, CSRF memory caching and retry. | [`frontend/src/services/api/client.ts`](file:///d:/CPS/cps-intranet/frontend/src/services/api/client.ts) |

---

## 3. Effective Defaults Classification

| Configuration Setting | Effective Value | Classification | Notes / Source |
| :--- | :--- | :--- | :--- |
| **JWT Expiration** | 8 hours (`8h`) | **open point 3** | Provisional default (`JWT_EXPIRES_IN=8h`) |
| **JWT Signing Secret** | AWS Secrets Manager | **in spec** | Spec §5.1, AUTH 15 |
| **Cookie Authentication** | Enabled (`true`) | **review requirement** | Sir's security review; httpOnly cookie sessions default ON |
| **CSRF Validation** | Enabled (`true`) | **review requirement** | Double-submit cookie with `csrf-csrf` default ON |
| **Cookie Secure** | `NODE_ENV === 'production'` | **review requirement** | Required true in production; fail-fast boot |
| **Cookie SameSite** | `"lax"` | **review requirement** | Standard cross-site request navigation protection |
| **Session Invalidation** | `tokenVersion` on `User` | **review requirement** | DB-backed revocation, zero in-memory blacklists |
| **Refresh Tokens** | Disabled (`false`) | **invented/provisional** | Open Point 3; configurable via `enableRefreshTokens` |
| **Token Storage** | httpOnly Cookie | **review requirement** | Zero token storage in browser JavaScript |
| **Inactivity Idle Logout**| Disabled | **open point 3** | Open Point 3; requires CPS confirmation |

---

## 4. Automated Tests

All tests run via Jest + Supertest in `backend/tests/`:
- **Session Revocation, Cookies & CSRF Suite** ([`backend/tests/sessionDefaults.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/sessionDefaults.test.ts)):
  1. `validateSecurityConfig()` throws if `enableCookieAuth` is false in production.
  2. `validateSecurityConfig()` throws if `enableCsrfValidation` is false in production.
  3. `validateSecurityConfig()` throws if `cookies.secure` is false in production.
  4. `validateSecurityConfig()` passes when all secure defaults are active in production.
  5. Sets httpOnly SameSite=lax cookie on login.
  6. Sets session cookie (no Max-Age or Expires) when rememberMe is false/omitted.
  7. Sets persistent cookie with 8-hour Max-Age when rememberMe is true.
  8. Omits token from response body when returnTokenInBody is false.
  9. `GET /api/auth/csrf-token` returns csrfToken and sets CSRF cookie.
  10. Rejects mutating request with auth cookie when x-csrf-token is missing (403).
  11. Rejects mutating request with auth cookie when x-csrf-token is invalid (403).
  12. Accepts mutating request with auth cookie when valid x-csrf-token matches cookie (200).
  13. Pure Bearer requests without auth cookie bypass CSRF validation (200).
  14. Rejects token missing tv claim with 401 TOKEN_INVALID.
  15. Logout revokes copied token via jti table without bumping tokenVersion, leaving second session active (401).
  16. Rejects token issued before user password change (401).
  17. Rejects token issued before admin changes user password (401).
  18. Rejects token issued before user deactivation with 403 AUTH_ACCOUNT_DEACTIVATED.
  19. Rejects token issued before user role change (401).
- `should successfully log in with email and password, issuing a JWT holding user ID and role, and updating last_login_at (AUTH 01)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L88-L107))
- `should return 401 when token is expired` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L250-L260))
- `should authenticate via cookie, perform POST request with cookie, and logout successfully when cookie auth is enabled` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L262-L300))
- `should return 401 when no token is provided` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L236-L240))
- `should return 401 when token is tampered or invalid` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L242-L248))

---

## 5. Status
**DONE / OPEN POINT** (Stateless JWT baseline operational and tested; provisional 8-hour session lifetime and token transport open points documented for CPS).

---

## 6. Open Points for CPS
1. **Section 10, Point 3 (Session Length & Logout)**: Confirm session duration (default: `8h` in `authConfig.session.jwtExpiresIn`), whether automatic inactivity logout is required, and exact logout semantics.
2. **Section 10, Point 10 (Token Storage)**: Decide whether browser sessions should transition from `localStorage` Bearer tokens to httpOnly Secure SameSite cookies with double-submit CSRF tokens.
3. **Optional Session Features**: Confirm whether CPS wishes to activate refresh tokens (`enableRefreshTokens`), token revocation blacklists (`enableTokenBlacklist`), or concurrent device session caps (`enableConcurrentDeviceCaps`).
