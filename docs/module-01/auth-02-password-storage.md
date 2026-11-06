# AUTH 02: Password Storage and Credential Redaction

## 1. Specification Requirement
- **Requirement ID**: AUTH 02 Password storage
- **Source**: Appendix A Module 01 and Section 08; SOW 9 Secure Password Storage

### Spec Bullets
1. Every password is hashed with `bcryptjs` before it is stored. Plain text passwords are never stored anywhere.
2. Only `password_hash` is kept in the `users` table.
3. Plain text passwords must not appear in logs, error messages, API responses or the audit trail.

---

## 2. Implementation Details

| Spec Bullet | Implementation | File & Line References |
| :--- | :--- | :--- |
| **Bcrypt Hashing** | Passwords hashed using `bcrypt.hash` (12 rounds) on create and update operations. Plain passwords never stored. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L363)<br>[`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L449)<br>[`backend/models/User.ts`](file:///d:/CPS/cps-intranet/backend/models/User.ts#L98-L125) |
| **Storage Schema** | Database stores hash exclusively in `password_hash` column mapped via Prisma model `User.passwordHash`. | [`backend/prisma/schema.prisma`](file:///d:/CPS/cps-intranet/backend/prisma/schema.prisma#L503) |
| **API Response Sanitization** | `sanitizeUser()` and `buildAuthUser()` explicitly strip `passwordHash` and `password` properties before serializing user objects. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L79-L90) |
| **Audit Trail Redaction** | `sanitizeAuditPayload()` Prisma middleware extension recursively scrubs `password`, `passwordHash`, `password_hash`, and credentials from `before` and `after` audit payloads, replacing with `[REDACTED]`. | [`backend/lib/prisma.ts`](file:///d:/CPS/cps-intranet/backend/lib/prisma.ts#L35-L68)<br>[`backend/lib/prisma.ts`](file:///d:/CPS/cps-intranet/backend/lib/prisma.ts#L88)<br>[`backend/lib/prisma.ts`](file:///d:/CPS/cps-intranet/backend/lib/prisma.ts#L121) |
| **Structured Log Redaction** | Pino logger configured with strict redaction paths for `password`, `passwordHash`, `*.password`, `*.passwordHash`, and session tokens. Replaced all `console.log/warn/error` calls in auth controller and middleware with Pino structured logging. Stdout/stderr during login verified 0 matches for emails, passwords, and `eyJ`. | [`backend/config/authConfig.ts`](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts#L120-L138)<br>[`backend/lib/logger.ts`](file:///d:/CPS/cps-intranet/backend/lib/logger.ts)<br>[`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts)<br>[`backend/middleware/auditLogger.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auditLogger.ts) |

---

## 3. Automated Tests

All tests run via Jest + Supertest in `backend/tests/`:
- `Inspect stored password: only bcryptjs hash, never plain text, also not in logs (AUTH 02)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts))
- `audit logs must sanitize passwords, tokens, and plain emails from before/after payloads (AUTH 02, AUTH 09)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts))
- `Pino logger redacts password, email, and tokens; stdout/stderr captures contain 0 credentials (AUTH 02)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts))
- `login execution does not leak email, password, or token into stdout/stderr (AUTH 02)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts))
- `audit_logs rows must contain 0 plain emails and 0 password hashes (AUTH 02)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts))

---

## 4. Status
**DONE** (Bcrypt hashing, database storage mapping, API sanitization, audit trail redaction, and logger redaction fully verified).

---

## 5. Open Points for CPS
- None. All specification requirements for password storage and redaction are met without open questions.
