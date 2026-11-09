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
| **Audit Durability & Transactional Audits** | For security-critical actions (permission/role changes, user creation, deactivation/reactivation, password resets, GDPR actions), `logAuditTx` writes the audit row inside the exact same database transaction (`prisma.$transaction`) as the state change. If the audit write fails, the entire transaction rolls back. General request auditing remains best-effort with visible error logging. | [`backend/middleware/auditLogger.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auditLogger.ts)<br>[`backend/services/rolePermissionService.ts`](file:///d:/CPS/cps-intranet/backend/services/rolePermissionService.ts)<br>[`backend/controllers/authController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts)<br>[`backend/scripts/gdpr-anonymise.ts`](file:///d:/CPS/cps-intranet/backend/scripts/gdpr-anonymise.ts) |
| **PostgreSQL Immutability Triggers** | Prisma migration `20261109000000_audit_durability_and_immutability` attaches triggers to `audit_logs`: row trigger `audit_logs_immutable_trigger` rejecting `UPDATE` and `DELETE`, and statement trigger `audit_logs_truncate_trigger` rejecting `TRUNCATE`. Foreign key `audit_logs.user_id` set to `ON DELETE RESTRICT` (blocking deletion of users referenced in audit logs). Test harnesses use replica session (`SET session_replication_role = 'replica'`) for test fixtures. | [`backend/prisma/migrations/20261109000000_audit_durability_and_immutability/migration.sql`](file:///d:/CPS/cps-intranet/backend/prisma/migrations/20261109000000_audit_durability_and_immutability/migration.sql)<br>[`backend/prisma/schema.prisma`](file:///d:/CPS/cps-intranet/backend/prisma/schema.prisma) |
| **Failure Logging & Counter** | Audit writing failures are never swallowed silently: `logAudit` logs with Pino at `error` level (omitting personal data) and increments `auditFailureCounter`. Accessible via `getAuditFailureCount()` and `resetAuditFailureCount()`. | [`backend/middleware/auditLogger.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auditLogger.ts) |
| **Write Paths Audit Coverage** | 100% write path coverage via explicit controller `logAudit` calls, Prisma client extensions, and fallback `auditWritePathsMiddleware` catching any unlogged `POST`, `PUT`, `PATCH`, `DELETE` operations upon HTTP response finish. Complete mapping in `docs/module-01/audit-coverage.md`. | [`backend/middleware/auditLogger.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auditLogger.ts#L225-L260)<br>[`docs/module-01/audit-coverage.md`](file:///d:/CPS/cps-intranet/docs/module-01/audit-coverage.md) |
| **Security Events & 403 Access Denied** | All authorization failures in `roleCheck.ts` (`allowRoles`, `checkPermission`, `allowClinicianSelfOrRoles`, `blockClinicianOnRota`) record an `ACCESS_DENIED` audit record with user, IP, attempted action, and endpoint. | [`backend/middleware/roleCheck.ts`](file:///d:/CPS/cps-intranet/backend/middleware/roleCheck.ts#L33-L125) |
| **Communications Audit Logging** | `logCommunicationAudit()` records recipient masked email (e.g. `d***t@nhs.net`), SHA-256 email hash, template name, and subject. Strictly enforces confidentiality invariant: NEVER stores email or message body. | [`backend/middleware/auditLogger.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auditLogger.ts#L130-L165)<br>[`backend/utils/sendEmail.ts`](file:///d:/CPS/cps-intranet/backend/utils/sendEmail.ts#L245-L258) |
| **Manual Override Logging** | `logManualOverride()` records who, when, what was overridden, reason, previous state, and new authorized state for:<br>• Supervision RAG status updates (`supervisionController.ts`)<br>• Timesheet overrides (`timesheetController.ts`)<br>• Leave adjustments (`leaveAdminController.ts`) | [`backend/middleware/auditLogger.ts`](file:///d:/CPS/cps-intranet/backend/middleware/auditLogger.ts#L190-L220)<br>[`backend/controllers/supervisionController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/supervisionController.ts#L115-L125)<br>[`backend/controllers/timesheetController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/timesheetController.ts#L252-L263)<br>[`backend/controllers/leaveAdminController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/leaveAdminController.ts#L124-L135) |
| **Super Admin Query API** | `GET /api/audit` protected by `verifyToken` and `allowRoles("super_admin")`. Supports pagination (`page`, `limit`) and filtering by `userId`, `action`, `entity` / `resource`, `startDate` / `dateFrom`, and `endDate` / `dateTo`. | [`backend/controllers/auditController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/auditController.ts#L38-L105)<br>[`backend/routes/auditRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/auditRoutes.ts#L42) |

---


---

## 3. Database Immutability & Scratch Database Proof

### Scratch Database Deployment & Zero Drift
Verified on scratch database `cps_migcheck`:
1. Executed `npx prisma migrate deploy` from zero across all 5 migrations.
2. Executed `npx prisma migrate diff --from-schema-datamodel prisma/schema.prisma --to-url "$DATABASE_URL" --script`: returned empty diff (`-- This is an empty migration.`).
3. Tested triggers and constraint restrictions:
   - `UPDATE audit_logs`: Rejected with `Code: P0001, Message: Audit logs are immutable: UPDATE operations are prohibited on audit_logs`
   - `DELETE FROM audit_logs`: Rejected with `Code: P0001, Message: Audit logs are immutable: DELETE operations are prohibited on audit_logs`
   - `TRUNCATE TABLE audit_logs`: Rejected with `Code: P0001, Message: Audit logs are immutable: TRUNCATE operations are prohibited on audit_logs`
   - `DELETE FROM users WHERE id = ...`: Rejected with `Code: 23001, Message: update or delete on table "users" violates RESTRICT setting of foreign key constraint "audit_logs_user_id_fkey"`
   - `SET session_replication_role = 'replica'`: Allows test fixture cleanup without trigger exceptions.
4. Scratch database `cps_migcheck` dropped cleanly after verification.
5. Migration deployed to `cps_test` and `cps-dev`.

---

## 4. Automated Test Suite

Suite: [`backend/tests/auditTrail.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auditTrail.test.ts) (29 passing tests):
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
16. `getRequestIp: covers context fallback, ::ffff: stripping, remoteAddress, and fallback`
17. `logAudit: catches Prisma and app_records errors gracefully without throwing`
18. `auditMiddleware: handles finish event and records HTTP write when action was not explicitly logged`
19. `trust proxy 0: ignores forged X-Forwarded-For header and logs socket address (127.0.0.1)`
20. `trust proxy 1: extracts trusted hop address and ignores forged leftmost IP`
21. `should reject UPDATE on audit_logs via PostgreSQL trigger`
22. `should reject DELETE on audit_logs via PostgreSQL trigger`
23. `should reject TRUNCATE on audit_logs via PostgreSQL statement trigger`
24. `should enforce ON DELETE RESTRICT on audit_logs.user_id foreign key`
25. `should write audit transactionally via logAuditTx and roll back change if audit fails`
26. `should track audit write failures in auditFailureCounter`
27. `getCleanPath strips query parameters and hash fragments`
28. `never persists query strings in audit trail on access denied`
29. `auditWritePathsMiddleware strips query parameters from recorded detail and path`

### Query String Sanitization & Correlation ID Validation (AUTH 09 / Review #6)
- sanitizeCorrelationId(headerValue) strictly accepts a single string matching UUID format; invalid, array, or malicious inputs fall back to new uuid, preventing header injection.
- `getCleanPath(req)` extracts pure route paths without query strings (`?...`) or hashes (`#...`).
- `logAudit` and `logAuditTx` strip query strings from embedded URLs in `detail`.
- `roleCheck` middleware records `getCleanPath(req)` in access-denied audit entries.
- `auditWritePathsMiddleware` records `getCleanPath(req)` as both `detail` and `after.path`.
- Pino HTTP logger serializers redact `req.query` and strip `req.url` to path only.
- 404 and global error handlers strip query parameters from logged paths.
## 5. Status & Open Point 8
- **Status:** DONE
- **Open Point 8**: Audit logs are retained indefinitely by the application. Any long-term purge procedure must be an offline script, disabled by default, requiring both non-null `AUDIT_RETENTION_DAYS` and an explicit `--execute` flag.
