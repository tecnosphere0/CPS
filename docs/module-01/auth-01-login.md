# AUTH 01: Login and Stateless JWT Authentication

## 1. Specification Requirement
- **Requirement ID**: AUTH 01 Login
- **Source**: Appendix A Module 01, Sections 03, 04, and 08; SOW 4.1 Secure Login, User Authentication

### Spec Bullets
1. Users log in with their email and password. The email is unique per user.
2. Login email is the user's unique email in the `users` table.
3. On success, the backend issues a JWT: a signed token holding the user ID and role, sent with every request.
4. The approach is stateless: the backend verifies the token on every request, as in the Rota Dashboard example in Appendix A Section 03 (verify the JWT, read the role, then serve the data).
5. `last_login_at` is updated on every successful login.

---

## 2. Implementation Details

| Spec Bullet | Implementation | File & Line References |
| :--- | :--- | :--- |
| **Email/Password Login** | `POST /api/auth/login` endpoint validates payload, verifies bcrypt hash. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L130-L245) |
| **Unique Email & Blind Index** | User email lookup strictly queries deterministic HMAC-SHA256 blind index (`email_hash`). AES-256-GCM encryption (`email_encrypted`) formats as `v1:iv:tag:ct` with AAD bound to user ID to prevent cross-record ciphertext swapping. Decryption failures fail closed (500) with loud server-side fatal logging. | [`backend/lib/crypto.ts`](file:///d:/CPS/cps-intranet/backend/lib/crypto.ts#L105-L215)<br>[`backend/models/User.ts`](file:///d:/CPS/cps-intranet/backend/models/User.ts#L52-L65)<br>[`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L140-L160)<br>[`backend/middleware/auth.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auth.ts#L93-L105) |
| **JWT with ID and Role** | `signToken(user.id, user.role, user.tokenVersion)` creates signed JWT containing `{ id, role, tv: user.tokenVersion }` using `JWT_SECRET`. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L127-L131) |
| **Token Verification & Revocation** | `verifyToken` middleware validates JWT signature, decodes `{ id, role, tv }`, and verifies that `user.tokenVersion === decoded.tv`. Mismatched or revoked tokens return 401 `TOKEN_INVALID`. | [`backend/middleware/auth.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auth.ts#L15-L95) |
| **httpOnly Cookie Session** | Login sets httpOnly `cps_auth_token` cookie with `sameSite: "lax"`, `secure` (in prod), `path: "/"`. Session cookie if `rememberMe` false/omitted, 8h maxAge if true. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L220-L245) |
| **CSRF Protection** | Uses double-submit cookie via `csrf-csrf`. Protected routes require matching `x-csrf-token` header. `GET /api/auth/csrf-token` provides initial token for SPA. | [`backend/middleware/csrf.ts`](file:///d:/CPS/cps-intranet/backend/middleware/csrf.ts)<br>[`backend/routes/authRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/authRoutes.ts) |
| **`last_login_at` Update** | Successful login executes `prisma.user.update` setting `lastLoginAt: new Date()`. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L225-L229) |
| **Timing Attack Mitigation** | Unknown emails execute a constant-work dummy bcrypt compare (`DUMMY_BCRYPT_HASH`) so verification time is identical to known accounts. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L28,L179) |
| **Uniform Failure Response** | Unknown email and wrong password return identical HTTP 401 status and error message (`"Invalid email or password"`). | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L181-L199) |
| **Account Enumeration Defense** | Account deactivation (`isActive === false`) check runs strictly after password verification, preventing disclosure of inactive status to unauthorized parties. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L201-L211) |
| **Response Credential Scrubbing** | API endpoints (`login`, `/me`, `/users`, `/users/:id`) sanitize user records; `password_hash`, `passwordHash`, `emailHash`, and `emailEncrypted` are never exposed. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L80-L95) |
| **Boot Security Validation** | `validateSecurityConfig()` verifies `EMAIL_HASH_KEY` and `EMAIL_ENC_KEY` (required, 64-char hex, non-repeated, distinct from each other) and `JWT_SECRET` (required, >=32 chars, not placeholder) BEFORE server accepts connections. | [`backend/lib/crypto.ts`](file:///d:/CPS/cps-intranet/backend/lib/crypto.ts)<br>[`backend/config/authConfig.ts`](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts)<br>[`backend/server.ts`](file:///d:/CPS/cps-intranet/backend/server.ts) |

---

## 3. Automated Tests

All tests run via Jest + Supertest in `backend/tests/`:
- `should successfully log in with email and password, issuing a JWT holding user ID and role, and updating last_login_at (AUTH 01)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L77-L99))
- `should refuse login with wrong password (401), issue no token, and report remaining attempts (AUTH 01)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L101-L109))
- `should execute bcrypt.compare for an unknown email using constant-work dummy hash (AUTH 01)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L111-L121))
- `should return the exact same status (401) and error message for unknown email and wrong password (AUTH 01)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L123-L135))
- `should return 401 when attempting login on a deactivated account with wrong password, and 403 only with correct password (AUTH 01, AUTH 11)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L137-L170))
- `API responses must never contain password_hash, passwordHash, emailHash, or emailEncrypted on login, /me, user list, and user detail (AUTH 01, AUTH 02)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L172-L225))
- `should return 401 when no token is provided` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts))
- `should return 401 when token is tampered/invalid` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts))
- `users table must store email_hash (HMAC-SHA256) and email_encrypted (AES-256-GCM) (AUTH 01, AUTH 13)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts))
- `Crypto utilities: HMAC-SHA256 email hashing & AES-256-GCM encryption/decryption` ([`backend/tests/crypto.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/crypto.test.ts#L1-L75))
- `should encrypt with v1 prefix and successfully decrypt back to original lowercased email (Review #13)` ([`backend/tests/crypto.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/crypto.test.ts))
- `should support AAD (e.g. user ID) and verify cryptographic integrity (Review #13)` ([`backend/tests/crypto.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/crypto.test.ts))
- `should loudly log and throw fatal error if ciphertext or auth tag is tampered (Review #13)` ([`backend/tests/crypto.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/crypto.test.ts))

---

## 4. Database Migrations and Backfill Procedure

### Migration `20261106000000_add_email_hash_and_encrypted`
- Adds `email_hash VARCHAR(255)` and `email_encrypted TEXT` to table `users`.
- Adds unique index `users_email_hash_key` on `users(email_hash)`.

### Email Hash Backfill Script
- **Script**: `backend/scripts/backfill-email-hashes.ts`
- **NPM Script**: `npm run backfill:email-hashes` (root or `npm run backfill:email-hashes --workspace=backend`)
- **When to Run**:
  1. Immediately after deploying migration `20261106000000_add_email_hash_and_encrypted` on any existing database that has user records without `email_hash`.
  2. The script is fully idempotent: users with non-null `email_hash` and `email_encrypted` are skipped automatically.
  3. Safe to run repeatedly; reports counts of updated vs. skipped records.

---

## 5. Status
**DONE** (Core login, stateless JWT with `{ id, role }`, `last_login_at` update, HMAC-SHA256 blind indexing, AES-256-GCM encryption, and Prisma migration verified).

---

## 6. Open Points for CPS
1. **Drop Plain Email Column**: Email blind indexing (`email_hash`) and encryption (`email_encrypted`) are active. Plain text `email` column is retained during verification phase. CPS confirmation required before executing final drop.
2. **Section 10, Point 10 (Token Storage)**: The current frontend uses the stateless Bearer token stored in browser `localStorage`. Section 5.6 recommends httpOnly, Secure SameSite cookies with CSRF double-submit protection. Awaiting CPS direction on whether to transition frontend to cookie-based session storage.
