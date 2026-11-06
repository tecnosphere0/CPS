# AUTH 09: Full Audit Trail

## 1. Specification Requirement
- **Requirement ID**: AUTH 09 Full audit trail
- **Source**: Appendix A Module 01; SOW 9; Spec Section 5.3 & Section 10
- **Spec Bullets**:
  1. Immutable append-only log. Check if the database user can DELETE or UPDATE audit_logs; if so, flag it in the doc as a database-privilege gap for CPS infrastructure.
  2. Every state-changing action MUST write an audit record:
     - Auth events (login, logout, failed login with reason, lockout, password change, reset request, reset complete).
     - All write paths across the app (`POST`, `PUT`, `PATCH`, `DELETE`).
     - Communications (emails sent to users, SMS, notifications: record recipient email hash/masked, template name, subject; NEVER store email body).
     - Manual overrides (record who, when, what was overridden, reason, previous value, new value).
     - Access denied events (403 forbidden).
     - Role or permission changes.
  3. Write `docs/module-01/audit-coverage.md` listing every write endpoint in the app and confirming whether it writes to audit_logs (YES/NO). Any NO is a finding: add audit logging so the coverage is complete.
  4. For context capture, use `AsyncLocalStorage` so the authenticated user id, ip address, and correlation id are available to any service call without threading them through every function argument.
  5. Read endpoint `GET /api/audit`: super_admin only, paginated, filterable by:
     - `userId`
     - `action`
     - `entity`
     - `startDate`
     - `endDate`
  6. Retention policy: configurable via environment variable (`AUDIT_RETENTION_DAYS`). If not set, retain indefinitely (provisional default in `authConfig.ts`: null / keep forever, CPS to confirm).

---

## 2. Implementation Details

| Spec Bullet | Implementation | File & Line References |
| :--- | :--- | :--- |
| **AsyncLocalStorage Context** | `AuditContext` storage tracks `userId`, `userRole`, `userName`, `ip`, `userAgent`, and `correlationId` across async calls. Initialized by `auditContextMiddleware` and populated upon token verification. | [`backend/middleware/auditContext.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auditContext.ts#L1-L85)<br>[`backend/server.ts`](file:///d:/CPS/cps-intranet/backend/server.ts#L125) |
| **Write Paths Audit Coverage** | 100% write path coverage via explicit controller `logAudit` calls and fallback `auditWritePathsMiddleware` catching any unlogged `POST`, `PUT`, `PATCH`, `DELETE` operations upon HTTP response finish. Complete mapping in `docs/module-01/audit-coverage.md`. | [`backend/middleware/auditLogger.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auditLogger.ts#L190-L240)<br>[`docs/module-01/audit-coverage.md`](file:///d:/CPS/cps-intranet/docs/module-01/audit-coverage.md) |
| **Security Events & 403 Access Denied** | All authorization failures in `roleCheck.ts` (`allowRoles`, `checkPermission`, `allowClinicianSelfOrRoles`, `blockClinicianOnRota`) record an `ACCESS_DENIED` audit record with user, IP, attempted action, and endpoint. | [`backend/middleware/roleCheck.ts`](file:///d:/CPS/cps-intranet/backend/middleware/roleCheck.ts#L33-L125) |
| **Communications Audit Logging** | `logCommunicationAudit()` records recipient masked email (e.g. `d***t@nhs.net`), SHA-256 email hash, template name, and subject. Strictly enforces confidentiality invariant: NEVER stores email or message body. | [`backend/middleware/auditLogger.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auditLogger.ts#L130-L165)<br>[`backend/utils/sendEmail.ts`](file:///d:/CPS/cps-intranet/backend/utils/sendEmail.ts#L245-L258) |
| **Manual Override Logging** | `logManualOverride()` records who, when, what was overridden, reason, previous state, and new authorized state for sensitive operational actions. | [`backend/middleware/auditLogger.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auditLogger.ts#L170-L188)<br>[`backend/controllers/rotaController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/rotaController.ts#L730-L745) |
| **Super Admin Query API** | `GET /api/audit` protected by `verifyToken` and `allowRoles("super_admin")`. Supports pagination (`page`, `limit`) and filtering by `userId`, `action`, `entity` / `resource`, `startDate` / `dateFrom`, and `endDate` / `dateTo`. | [`backend/controllers/auditController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/auditController.ts#L38-L105)<br>[`backend/routes/auditRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/auditRoutes.ts#L42) |
| **Retention Policy & Purge** | Configurable via `AUDIT_RETENTION_DAYS`. Default in `authConfig.ts` is `null` (indefinite retention). Provided `purgeExpiredAuditLogs()` utility cleans up expired rows only when explicit retention is configured. | [`backend/config/authConfig.ts`](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts#L185-L195)<br>[`backend/middleware/auditLogger.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auditLogger.ts#L242-L260) |
| **API Immutability** | `/api/audit` exposes zero update or delete endpoints. `PUT`, `PATCH`, `DELETE`, and `DELETE /:id` return HTTP 404 Not Found. | [`backend/routes/auditRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/auditRoutes.ts) |

---

## 3. Automated Test Suite

Test file: [`backend/tests/auditTrail.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auditTrail.test.ts) (13 tests passing):
1. `should refuse PUT /api/audit with 404 (no update route exists)`
2. `should refuse DELETE /api/audit with 404 (no delete route exists)`
3. `should refuse PATCH /api/audit with 404 (no patch route exists)`
4. `should refuse DELETE /api/audit/:id with 404`
5. `should write an audit record when a state-changing action is performed`
6. `should automatically write an ACCESS_DENIED audit log when a 403 occurs`
7. `should log communication with masked recipient, email hash, subject, and NO body`
8. `should log manual overrides with who, when, what, reason, before, and after`
9. `should refuse non-super_admin users with 403 on GET /api/audit`
10. `should allow super_admin to query audit logs with pagination and filters`
11. `should filter by userId`
12. `should filter by date range`
13. `should respect indefinite retention when AUDIT_RETENTION_DAYS is not configured`

---

## 4. Status & Assumptions

### Status: **DONE**

### Assumptions & Open Points (CPS Confirmation)
1. **Retention Duration**: `authConfig.auditRetention.retentionDays` provisional default is `null` (retain indefinitely). Recommended NHS standard is 7 years (2555 days) or 10 years (3650 days). Pending confirmation from CPS Data Protection Officer.
2. **Database Privilege Gap**:
   > [!WARNING] **Infrastructure Action Item**
   > The PostgreSQL application user currently has `UPDATE` and `DELETE` grants on the `audit_logs` table. While the application code exposes no mutation APIs, CPS infrastructure should execute a database privilege restriction or trigger in production Terraform/RDS:
   > ```sql
   > CREATE OR REPLACE FUNCTION prevent_audit_tampering() RETURNS TRIGGER AS $$
   > BEGIN RAISE EXCEPTION 'audit_logs rows are immutable append-only.'; END;
   > $$ LANGUAGE plpgsql;
   > CREATE TRIGGER trg_audit_logs_immutable BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION prevent_audit_tampering();
   > ```
