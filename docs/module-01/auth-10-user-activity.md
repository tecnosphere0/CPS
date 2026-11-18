# AUTH 10: User Activity Tracking

## 1. Specification Requirement
- **Requirement ID**: AUTH 10 User activity tracking
- **Source**: Appendix A Module 01; SOW 9; Spec Section 5.3 & Section 10
- **Spec Bullets**:
  1. Track `last_login_at` timestamp on the `users` table.
  2. Updated strictly on successful login only; NEVER on token refresh, `/api/auth/me` calls, or failed login attempts.
  3. Surface user activity in the audit trail: Super Admin can query the chronological activity history of any specific user via `GET /api/audit?userId=...`.
  4. Non-admin roles are restricted from querying user activity logs (403 Forbidden).

---

## 2. Implementation Details

| Spec Bullet | Implementation | File & Line References |
| :--- | :--- | :--- |
| **`last_login_at` Column** | Managed in PostgreSQL `users` table via Prisma schema (`lastLoginAt DateTime? @map("last_login_at")`). | [`backend/prisma/schema.prisma`](file:///d:/CPS/cps-intranet/backend/prisma/schema.prisma#L38) |
| **Atomic Login Update** | In `login()`, `prisma.user.update` updates `lastLoginAt: new Date()` strictly after verifying credentials, lockout checks, and active account status. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L188-L191) |
| **Non-Mutation on Refresh/Failure** | Failed logins return HTTP 401/403 prior to the update. Session checks (`GET /api/auth/me`) read the user record without modifying timestamps. | [`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L140-L182) |
| **Chronological Audit History** | Super Admin queries `GET /api/audit?userId=...` which filters by `data->>'userId'` / `user_id` and sorts `ORDER BY created_at DESC`, returning the user's complete event timeline. | [`backend/controllers/auditController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/auditController.ts#L61-L90)<br>[`backend/routes/auditRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/auditRoutes.ts#L42) |

---

## 3. Automated Test Suite

Test file: [`backend/tests/userActivity.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/userActivity.test.ts) (6 tests passing):
1. `should start with null last_login_at prior to any successful login`
2. `should NOT update last_login_at on failed login attempts (wrong password)`
3. `should update last_login_at on successful login`
4. `should NOT update last_login_at on token verification or /api/auth/me`
5. `should allow Super Admin to query chronological events for a specific user via GET /api/audit?userId=...`
6. `should refuse non-super_admin roles from accessing user activity audit trail`

---

## 4. Status & Assumptions

### Status: **DONE**

### Assumptions & Open Points (CPS Confirmation)
1. **Activity Granularity**: Login timestamp tracks platform-level access. Granular in-app activity (e.g. shifts created, documents approved, timesheets submitted) is captured through the immutable audit trail (`audit_logs`) rather than mutating user records, preserving strict database normalization and point-in-time auditing.
