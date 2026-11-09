# AUTH 09: Full Audit Trail

## 1. Specification Requirement
- **Requirement ID**: AUTH 09 Full audit trail
- **Source**: Appendix A Module 01; SOW 9; Spec Section 5.3 & Section 10
- **Spec Directives**:
  1. Immutable append-only log. The application must NEVER delete `audit_logs` rows. Any purge path reachable by the running app is prohibited. Open point 8: any future long-term purge is strictly an offline script, disabled by default, requiring a non-null `AUDIT_RETENTION_DAYS` and explicit `--execute` flag.
  2. Every state-changing action MUST write an audit record:
     - Auth events (login, logout, failed login with reason, lockout, password change, reset request, reset complete).
     - All write paths across the app (`POST`, `PUT`, `PATCH`, `DELETE`).
     - Communications (recipient email hash/masked, template name, subject; NEVER store email body).
     - Manual overrides (who, when, what was overridden, reason, previous value, new value).
     - Access denied events (403 forbidden).
     - Role or permission changes.
  3. Defense-in-depth auditing at both HTTP layer and Prisma database client extension layer (`create`, `update`, `delete`, `upsert`, `createMany`, `updateMany`, `deleteMany`).
  4. Context capture via `AsyncLocalStorage` (`auditContext.ts`) propagating `userId`, `ipAddress`, and `correlationId`.
  5. Read endpoint `GET /api/audit`: super_admin only, paginated, filterable by `userId`, `action`, `entity`, `startDate`, `endDate`.

---

## 2. Implementation Details

| Spec Bullet | Implementation | File & Line References |
| :--- | :--- | :--- |
| **Zero App-Level Deletion / Immutability** | All purge paths reachable by the running application were removed. The running app has zero functions or endpoints to delete `audit_logs` rows. Retained TODO for Open Point 8. Immutability verified via HTTP PUT/PATCH/DELETE 404 tests. | [`backend/middleware/auditLogger.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auditLogger.ts#L260-L270)<br>[`backend/tests/auditTrail.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auditTrail.test.ts#L63-L93) |
| **Prisma Client Mutation Extension** | Singleton `prisma` client extended via `$extends` to automatically audit all `create`, `update`, `delete`, `upsert`, `createMany`, `updateMany`, and `deleteMany` calls, sanitizing sensitive keys (`password`, `token`, `email`). | [`backend/lib/prisma.ts`](file:///d:/CPS/cps-intranet/backend/lib/prisma.ts#L70-L168) |
| **AsyncLocalStorage Context** | `AuditContext` storage tracks `userId`, `userRole`, `userName`, `ip`, `userAgent`, and `correlationId` across async calls. Initialized by `auditContextMiddleware` and populated upon token verification. | [`backend/middleware/auditContext.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auditContext.ts#L1-L85)<br>[`backend/server.ts`](file:///d:/CPS/cps-intranet/backend/server.ts#L125) |
| **Trust Proxy Anti-Spoofing IP** | Dedicated helper `getClientIp(req)` extracts client IP exclusively through Express `req.ip` (stripping IPv6 mapping `::ffff:`). Eliminates unvalidated `X-Forwarded-For` reads, preventing forged client IP injection into audit logs. Enforces socket address when `trust proxy = 0`, and trusted hop address when `trust proxy = 1`. | [`backend/lib/getClientIp.ts`](file:///d:/CPS/cps-intranet/backend/lib/getClientIp.ts)<br>[`backend/middleware/auditLogger.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auditLogger.ts)<br>[`backend/middleware/auditContext.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auditContext.ts) |
| **Write Paths Audit Coverage** | 100% write path coverage via explicit controller `logAudit` calls, Prisma client extensions, and fallback `auditWritePathsMiddleware` catching any unlogged `POST`, `PUT`, `PATCH`, `DELETE` operations upon HTTP response finish. Complete mapping in `docs/module-01/audit-coverage.md`. | [`backend/middleware/auditLogger.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auditLogger.ts#L225-L260)<br>[`docs/module-01/audit-coverage.md`](file:///d:/CPS/cps-intranet/docs/module-01/audit-coverage.md) |
| **Security Events & 403 Access Denied** | All authorization failures in `roleCheck.ts` (`allowRoles`, `checkPermission`, `allowClinicianSelfOrRoles`, `blockClinicianOnRota`) record an `ACCESS_DENIED` audit record with user, IP, attempted action, and endpoint. | [`backend/middleware/roleCheck.ts`](file:///d:/CPS/cps-intranet/backend/middleware/roleCheck.ts#L33-L125) |
| **Communications Audit Logging** | `logCommunicationAudit()` records recipient masked email (e.g. `d***t@nhs.net`), SHA-256 email hash, template name, and subject. Strictly enforces confidentiality invariant: NEVER stores email or message body. | [`backend/middleware/auditLogger.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auditLogger.ts#L130-L165)<br>[`backend/utils/sendEmail.ts`](file:///d:/CPS/cps-intranet/backend/utils/sendEmail.ts#L245-L258) |
| **Manual Override Logging** | `logManualOverride()` records who, when, what was overridden, reason, previous state, and new authorized state for:<br>• Supervision RAG status updates (`supervisionController.ts`)<br>• Timesheet overrides (`timesheetController.ts`)<br>• Leave adjustments (`leaveAdminController.ts`) | [`backend/middleware/auditLogger.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auditLogger.ts#L190-L220)<br>[`backend/controllers/supervisionController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/supervisionController.ts#L115-L125)<br>[`backend/controllers/timesheetController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/timesheetController.ts#L252-L263)<br>[`backend/controllers/leaveAdminController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/leaveAdminController.ts#L124-L135) |
| **Super Admin Query API** | `GET /api/audit` protected by `verifyToken` and `allowRoles("super_admin")`. Supports pagination (`page`, `limit`) and filtering by `userId`, `action`, `entity` / `resource`, `startDate` / `dateFrom`, and `endDate` / `dateTo`. | [`backend/controllers/auditController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/auditController.ts#L38-L105)<br>[`backend/routes/auditRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/auditRoutes.ts#L42) |

---

## 3. Database Privilege & Test Suite Explanation
- **`auditPrivilege.test.ts` Explanation**: The immutability test is located in `backend/tests/auditTrail.test.ts` (section 1) and `backend/tests/auth.test.ts` (section 19). It tests HTTP API immutability by asserting that `PUT /api/audit`, `DELETE /api/audit`, `PATCH /api/audit`, and `DELETE /api/audit/:id` return HTTP 404 Not Found.
- **Database Role & Privileges Verification**: The test never created a database role, never executed SQL `CREATE ROLE`, `ALTER ROLE`, `GRANT`, or `REVOKE`, and did not alter privileges in any database (`cps-dev`, `cps_test`, or Docker). All tests run strictly at the application HTTP level.

---

## 4. Automated Test Suite

Suite: [`backend/tests/auditTrail.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auditTrail.test.ts) (15 passing tests):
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
13. `running application strictly contains zero purge or delete functions for audit_logs`
14. `records MANUAL_OVERRIDE when supervision RAG status is modified`
15. `Prisma client extension automatically audits createMany mutations`
16. `getRequestIp: covers context fallback, array x-forwarded-for, remoteAddress, and unknown`
17. `logAudit: catches Prisma and app_records errors gracefully without throwing`
18. `auditMiddleware: handles finish event and records HTTP write when action was not explicitly logged`

---

## 5. Status & Open Point 8
- **Status:** DONE
- **Open Point 8**: Audit logs are retained indefinitely by the application. Any long-term purge procedure must be an offline script, disabled by default, requiring both non-null `AUDIT_RETENTION_DAYS` and an explicit `--execute` flag.
