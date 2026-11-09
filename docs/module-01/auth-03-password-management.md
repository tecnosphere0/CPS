# AUTH 03: Password Management and Policy Configuration

## 1. Specification Requirement
- **Requirement ID**: AUTH 03 Password management
- **Source**: SOW 4.1 Password Management; Spec Section 5.1 & Section 10 (Points 1 and 2)

### Spec Bullets
1. The module includes password management.
2. The documents name the feature but do not describe the flow. See section 10, points 1 and 2.

---

## 2. Implementation Details

| Spec Bullet | Implementation | File & Line References |
| :--- | :--- | :--- |
| **One-Time Set-Password Activation** | `POST /api/auth/set-password` allows newly created users to set their initial password via a cryptographically secure, SHA-256 hashed one-time token (24-hour expiry). Plaintext passwords are never emailed. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L970-L1035)<br>[`backend/utils/sendEmail.ts`](file:///d:/CPS/cps-intranet/backend/utils/sendEmail.ts)<br>[`backend/routes/authRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/authRoutes.ts#L198) |
| **Self-Service Password Change** | `PUT /api/auth/change-password` enables authenticated users to change their password by validating their current password and hashing the new one with bcrypt. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L480-L530) |
| **Administrative Password Reset** | `PUT /api/auth/users/:id/password` enables authorized administrators (`super_admin`) to reset another user's password securely without requiring old password. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L535-L570) |
| **Configurable Password Policy** | Defined in `authConfig.passwordPolicy`, environment-driven with provisional defaults awaiting CPS confirmation. | [`backend/config/authConfig.ts`](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts#L130-L145) |
| **Flow Configuration** | Reset workflow strategy configured in `authConfig.passwordReset` (options: `admin_only` vs `email_link`), avoiding invention of unagreed external email reset flows. | [`backend/config/authConfig.ts`](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts#L146-L160) |

---

## 3. Password Policy Configuration & Enforcement

### Configurable Environment Variables (`authConfig.passwordPolicy`)
- `PASSWORD_MIN_LENGTH`: Minimum characters (default: `8`)
- `PASSWORD_REQUIRE_UPPERCASE`: Require uppercase letter (default: `true`)
- `PASSWORD_REQUIRE_LOWERCASE`: Require lowercase letter (default: `true`)
- `PASSWORD_REQUIRE_NUMBER`: Require numeric digit (default: `true`)
- `PASSWORD_REQUIRE_SPECIAL`: Require special symbol (default: `true`)
- `BCRYPT_ROUNDS`: Cost factor for bcrypt hashing (default: `12`)
- `PASSWORD_RESET_TOKEN_EXPIRES_HOURS`: Validity duration for reset tokens (default: `24`)

### Enforcement Points
The password policy is enforced at the following three code execution points prior to hashing and writing to the database:
1. **User Creation (`createUser`)**: Admin creating a new user in `POST /api/auth/users`. Validated via `createUserSchema`.
2. **Self-Service Change (`changePassword`)**: Authenticated user updating their own password in `PUT /api/auth/change-password`. Validated via `changePasswordSchema`.
3. **Admin User Password Reset (`adminChangeUserPassword`)**: Admin resetting a target user's password in `PUT /api/auth/users/:id/password`. Validated via `adminResetPasswordSchema`.

### Existing User Grandfathering
Existing users with password hashes already stored in PostgreSQL (`users.password_hash`) are **grandfathered in**.
- When an existing user logs in, only cryptographic comparison (`bcrypt.compare`) of the submitted password against the stored hash is performed.
- Existing hashes are never invalidated or tested against new complexity rules on login.
- Policy rules are evaluated only when a user or administrator submits a new password during creation or change.

---

## 4. Effective Defaults Classification

| Configuration Setting | Effective Value | Classification | Notes / Source |
| :--- | :--- | :--- | :--- |
| **Failed Login Limit** | 5 attempts | **in spec** | Confirmed by CPS on 18 Oct 2026 |
| **Rate Limit Window** | 15 minutes | **in spec** | Section 5.1 & SOW 9 |
| **Lockout Duration** | 15 minutes | **open point 4** | Provisional default (`LOGIN_BLOCK_MINUTES=15`) |
| **Password Min Length** | 8 characters | **open point 1** | Provisional default (`PASSWORD_MIN_LENGTH=8`) |
| **Password Complexity** | Upper, lower, number, special | **open point 1** | Provisional default, CPS to confirm rules |
| **Bcrypt Cost Factor** | 12 rounds | **invented/provisional** | Standard secure bcrypt work factor |
| **Password Reset Flow** | `admin_only` | **open point 2** | Section 10 Point 2; avoids unagreed email reset |
| **Reset Token Validity** | 24 hours | **invented/provisional** | Provisional default if email reset activated |
| **Session JWT Expiration**| 8 hours | **open point 3** | Provisional default (`JWT_EXPIRES_IN=8h`) |
| **Refresh Token Expiry** | 7 days | **invented/provisional** | Disabled by default (`enableRefreshTokens=false`) |
| **Token Transport** | Authorization header | **open point 10** | Section 10 Point 10; cookies configurable |
| **Trust Proxy** | `0` (direct/safe dev) | **invented/provisional** | 0 direct, 1 for Docker/ALB, anti-spoofing |

---

## 5. Automated Tests

All tests run via Jest + Supertest in `backend/tests/`:
- `POST /api/auth/users: creates user, generates SHA-256 token hash, and sends activation link with NO plain password (Review #21)` ([`backend/tests/setPassword.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/setPassword.test.ts))
- `POST /api/auth/set-password: successfully sets password, invalidates token, and increments tokenVersion (Review #21)` ([`backend/tests/setPassword.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/setPassword.test.ts))
- `POST /api/auth/set-password: rejects expired token with 400 (Review #21)` ([`backend/tests/setPassword.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/setPassword.test.ts))
- `POST /api/auth/set-password: prevents token reuse / replay attacks (Review #21)` ([`backend/tests/setPassword.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/setPassword.test.ts))
- `PUT /api/auth/change-password: user changes own password` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L986-L1028))
- `PUT /api/auth/users/:id/password: admin changes user password and handles validation` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L935-L957))
- `stored passwords in PostgreSQL users table must be bcrypt hashes and not plain text` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L467-L480))

---

## 6. Status
**PARTIAL / OPEN POINT** (Self-service change and administrative reset operational; final complexity rules and external reset link workflow await CPS confirmation).

---

## 7. Open Points for CPS
1. **Section 10, Point 1 (Password Rules)**: Agree on minimum length and complexity rules (currently configured as min 8 characters, uppercase, lowercase, number, symbol in `authConfig.ts`).
2. **Section 10, Point 2 (Password Reset Flow)**: Agree on how a user resets a forgotten password (self-service email reset link vs. administrative-only reset), and role permissions governing who can reset another user's password.
