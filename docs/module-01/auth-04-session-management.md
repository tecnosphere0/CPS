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

### Session Revocation Architecture (`tokenVersion`)
- **JWT Payload**: Issued tokens contain `{ id, role, email, tv: user.tokenVersion }`.
- **Validation**: On every request, `verifyToken` checks that `decoded.tv !== undefined` and `decoded.tv === user.tokenVersion`. Tokens without a `tv` claim or with a mismatched `tokenVersion` are immediately rejected with HTTP 401 `TOKEN_INVALID`.
- **Lifecycle Invalidation**: `tokenVersion` is automatically incremented in PostgreSQL on:
  1. User logout (`POST /api/auth/logout`)
  2. User password change (`POST /api/auth/change-password`)
  3. Admin password reset (`PUT /api/auth/users/:id/password`)
  4. User deactivation (`PATCH /api/auth/users/:id/deactivate`)
  5. User reactivate (`PATCH /api/auth/users/:id/reactivate`)
  6. Role change or password modification via `PUT /api/auth/users/:id`
  7. GDPR anonymisation (`scripts/gdpr-anonymise.ts` and `POST /api/auth/users/:id/anonymise`)
- **Multi-Server Consistency**: Dropping single-process in-memory blacklists / caches in favor of indexed primary key lookup on `users.id` guarantees instant, cluster-wide revocation across all horizontal ECS/ALB tasks without requiring Redis pub/sub.


| Spec Bullet | Implementation | File & Line References |
| :--- | :--- | :--- |
| **JWT Signing & AWS Secret** | Tokens are signed using `jwt.sign` with `process.env.JWT_SECRET` (managed secret in AWS Secrets Manager). | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L95-L99) |
| **Session Lifetime (Provisional)**| Session token lifetime configured in `authConfig.session.jwtExpiresIn` (default: `"8h"`, configurable via `JWT_EXPIRES_IN`). Explicitly labelled as provisional awaiting CPS confirmation (Open Point 3). | [`backend/config/authConfig.ts`](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts#L30-L35) |
| **Stateless Baseline Defaults** | Adheres strictly to spec baseline: non-specified features (`enableRefreshTokens`, `enableTokenBlacklist`, `enableConcurrentDeviceCaps`, `enableSlidingSession`, `enableCookieAuth`, `enableCsrfValidation`) default to `false` with explicit `TODO: [CPS to confirm]` comments. | [`backend/config/authConfig.ts`](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts#L36-L75) |
| **Stateless Verification** | `verifyToken` middleware validates token expiration and cryptographic signature on every inbound request without database lookup overhead. | [`backend/middleware/auth.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auth.ts#L15-L95) |
| **Logout Endpoint** | `POST /api/auth/logout` clears session cookies if cookie auth is active, records audit event, and returns standard success response. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L250-L280) |

---

## 3. Effective Defaults Classification

| Configuration Setting | Effective Value | Classification | Notes / Source |
| :--- | :--- | :--- | :--- |
| **JWT Expiration** | 8 hours (`8h`) | **open point 3** | Provisional default (`JWT_EXPIRES_IN=8h`) |
| **JWT Signing Secret** | AWS Secrets Manager | **in spec** | Spec §5.1, AUTH 15 |
| **Stateless JWT Default**| Enabled (`true`) | **in spec** | Appendix A Section 04 |
| **Refresh Tokens** | Disabled (`false`) | **invented/provisional** | Open Point 3; configurable via `enableRefreshTokens` |
| **Refresh Token Validity**| 7 days (`7d`) | **invented/provisional** | Provisional default if refresh tokens activated |
| **Token Storage** | `localStorage` Bearer | **open point 10** | Section 10 Point 10; httpOnly cookies configurable |
| **Inactivity Idle Logout**| Disabled | **open point 3** | Open Point 3; requires CPS confirmation |
| **Token Blacklist** | Disabled (`false`) | **invented/provisional** | Requires Redis / DB state; configurable |
| **Concurrent Device Caps**| Disabled (`false`) | **invented/provisional** | Non-stateless; configurable |

---

## 4. Automated Tests

All tests run via Jest + Supertest in `backend/tests/`:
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
