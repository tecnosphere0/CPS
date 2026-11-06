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

| Spec Bullet | Implementation | File & Line References |
| :--- | :--- | :--- |
| **JWT Signing & AWS Secret** | Tokens are signed using `jwt.sign` with `process.env.JWT_SECRET` (managed secret in AWS Secrets Manager). | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L127-L131) |
| **Stateless Baseline Defaults** | Adheres strictly to spec baseline: non-specified features (`enableRefreshTokens`, `enableTokenBlacklist`, `enableConcurrentDeviceCaps`, `enableSlidingSession`, `enableCookieAuth`, `enableCsrfValidation`) default to `false` with explicit `TODO: [CPS to confirm]` comments. | [`backend/config/authConfig.ts`](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts#L25-L55) |
| **Stateless Verification** | `verifyToken` middleware validates token expiration and cryptographic signature on every inbound request without database lookup overhead. | [`backend/middleware/auth.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auth.ts#L15-L95) |
| **Logout Endpoint** | `POST /api/auth/logout` clears session cookies if cookie auth is active, records audit event, and returns standard success response. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L250-L280) |

---

## 3. Automated Tests

All tests run via Jest + Supertest in `backend/tests/`:
- `should return 401 when token is expired` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L123-L133))
- `should authenticate via cookie, perform POST request with cookie, and logout successfully when cookie auth is enabled` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L138-L177))
- `should reject request without token or with tampered token` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L111-L121))

---

## 4. Status
**DONE / OPEN POINT** (Stateless JWT baseline operational; token storage and session longevity open points documented).

---

## 5. Open Points for CPS
1. **Section 10, Point 3 (Session Length & Logout)**: Confirm session duration (default: `8h` in `authConfig.session.jwtExpiresIn`), whether automatic inactivity logout is required, and exact logout semantics.
2. **Section 10, Point 10 (Token Storage)**: Decide whether browser sessions should transition from `localStorage` Bearer tokens to httpOnly Secure SameSite cookies with double-submit CSRF tokens.
3. **Optional Session Features**: Confirm whether CPS wishes to activate refresh tokens (`enableRefreshTokens`), token revocation blacklists (`enableTokenBlacklist`), or concurrent device session caps (`enableConcurrentDeviceCaps`).
