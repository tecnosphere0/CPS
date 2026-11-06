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
| **Self-Service Password Change** | `POST /api/auth/change-password` enables authenticated users to change their password by validating their current password and hashing the new one with bcrypt. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L550-L585) |
| **Administrative Password Reset** | `POST /api/auth/admin/change-password` enables authorized administrators (`super_admin`) to reset another user's password securely without requiring old password. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L590-L618) |
| **Password Complexity Policy** | Configurable policy defined in `authConfig.passwordPolicy` (minimum length: 8, uppercase, lowercase, numbers, special characters) with clear TODO markers. | [`backend/config/authConfig.ts`](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts#L60-L80) |
| **Flow Configuration** | Reset workflow strategy configured in `authConfig.passwordReset` (options: `admin_only` vs `email_link`), avoiding invention of unagreed email reset flows. | [`backend/config/authConfig.ts`](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts#L82-L95) |

---

## 3. Automated Tests

All tests run via Jest + Supertest in `backend/tests/`:
- `should change password successfully when current password is valid` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L450-L480))
- `should reject password change when current password is invalid` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L482-L505))
- `admin should reset user password successfully` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L510-L535))

---

## 4. Status
**PARTIAL / OPEN POINT** (Self-service change and administrative reset operational; final complexity rules and external reset link workflow await CPS confirmation).

---

## 5. Open Points for CPS
1. **Section 10, Point 1 (Password Rules)**: Agree on minimum length and complexity rules (currently configured as min 8 characters, uppercase, lowercase, number, symbol in `authConfig.ts`).
2. **Section 10, Point 2 (Password Reset Flow)**: Agree on how a user resets a forgotten password (e.g. self-service email reset link with time-bounded cryptographic token vs. administrative-only reset), and role permissions governing who can reset another user's password.
