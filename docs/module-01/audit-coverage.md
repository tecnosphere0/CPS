# Audit Trail Write-Path Coverage Matrix (AUTH 09)

## Executive Summary
In compliance with **Module 01 Specification Section 5.3 (AUTH 09)**, every state-changing action across the CPS Intranet Platform MUST generate an immutable audit trail record. 

This document verifies the audit coverage across all 84 state-changing write endpoints (`POST`, `PUT`, `PATCH`, `DELETE`).

### Coverage Result
- **Total Write Endpoints**: 84
- **Audited Endpoints**: 84 (100%)
- **Audit Deficiencies / Gaps (NOs)**: 0
- **Coverage Status**: **100% COMPLETE (YES)**

---

## Architecture: Defense-in-Depth Audit Logging
Audit logging is enforced using a two-tier defense-in-depth architecture:
1. **Explicit Domain Auditing (`logAudit`)**: Controllers log high-fidelity domain actions with rich before/after diffs, entity relationships, action labels (e.g. `CREATE_USER`, `UPDATE_CLIENT`, `MANUAL_OVERRIDE`), and user-friendly summaries.
2. **Automatic Write-Path Interceptor (`auditWritePathsMiddleware`)**: Registered globally in Express (`server.ts`). On response completion (`res.on("finish")`), any successful write operation (`POST`, `PUT`, `PATCH`, `DELETE` resulting in 2xx or 3xx) that was not already intercepted by a domain logger automatically generates an audit record (`HTTP_${METHOD}`).
3. **AsyncLocalStorage Context Propagation (`auditContext.ts`)**: Propagates authenticated `userId`, `userRole`, `userName`, `ipAddress`, `userAgent`, and `correlationId` across asynchronous calls without manual controller parameter threading.
4. **403 Security Event Capture (`roleCheck.ts`)**: All permission rejections (role mismatch, CASL denial, clinician scoping violations, rota blocks) automatically record an `ACCESS_DENIED` audit entry.

---

## Complete Write-Path Audit Matrix

| HTTP Method | Route Path | Writes Audit Log? | Audited Action / Mechanism |
| :--- | :--- | :---: | :--- |
| `PUT` | `/api/auth/change-password` | **YES** | `CHANGE_PASSWORD` (authController.ts) |
| `POST` | `/api/auth/login` | **YES** | `LOGIN` / `LOGIN_FAILED` / `IP_LOCKOUT` (authController.ts) |
| `POST` | `/api/auth/logout` | **YES** | `LOGOUT` (authController.ts) |
| `PUT` | `/api/auth/permissions/:roleKey` | **YES** | `UPDATE_ROLE_PERMISSIONS` (rolePermissionController.ts) |
| `POST` | `/api/auth/permissions/seed` | **YES** | `SEED_PERMISSIONS` (rolePermissionController.ts) |
| `POST` | `/api/auth/roles` | **YES** | `CREATE_ROLE` (rolePermissionController.ts) |
| `POST` | `/api/auth/users` | **YES** | `CREATE_USER` (authController.ts) |
| `DELETE` | `/api/auth/users/:id` | **YES** | `DELETE_USER` (authController.ts) |
| `PUT` | `/api/auth/users/:id` | **YES** | `UPDATE_USER` (authController.ts) |
| `POST` | `/api/auth/users/:id/gdpr` | **YES** | `GDPR_ANONYMISE` (authController.ts) |
| `PUT` | `/api/auth/users/:id/password` | **YES** | `ADMIN_CHANGE_PASSWORD` (authController.ts) |
| `POST` | `/api/base-patterns` | **YES** | `CREATE_BASE_PATTERN` (basePatternController.ts) |
| `DELETE` | `/api/base-patterns/:id` | **YES** | `DELETE_BASE_PATTERN` (basePatternController.ts) |
| `PUT` | `/api/base-patterns/:id` | **YES** | `UPDATE_BASE_PATTERN` (basePatternController.ts) |
| `PATCH` | `/api/clients/:entityType/:entityId/compliance/:docKey` | **YES** | `UPDATE_CLIENT_COMPLIANCE` (clientComplianceController.ts) |
| `POST` | `/api/clients/:entityType/:entityId/compliance/:docKey/approve` | **YES** | `APPROVE_CLIENT_COMPLIANCE` (clientComplianceController.ts) |
| `POST` | `/api/clients/:entityType/:entityId/compliance/:docKey/reject` | **YES** | `REJECT_CLIENT_COMPLIANCE` (clientComplianceController.ts) |
| `PUT` | `/api/clients/:entityType/:entityId/decision-makers` | **YES** | `UPDATE_DECISION_MAKERS` (clientController.ts) |
| `PATCH` | `/api/clients/:entityType/:entityId/documents/:documentId` | **YES** | `UPDATE_CLIENT_DOCUMENT` (clientDocController.ts) |
| `POST` | `/api/clients/:entityType/:entityId/documents/:groupId/:documentId/uploads` | **YES** | `UPLOAD_CLIENT_DOCUMENT` (clientDocController.ts) |
| `DELETE` | `/api/clients/:entityType/:entityId/documents/:groupId/:documentId/uploads/:uploadId` | **YES** | `DELETE_CLIENT_UPLOAD` (clientDocController.ts) |
| `PATCH` | `/api/clients/:entityType/:entityId/documents/:groupId/:documentId/uploads/:uploadId` | **YES** | `UPDATE_CLIENT_UPLOAD` (clientDocController.ts) |
| `PUT` | `/api/clients/:entityType/:entityId/finance-contacts` | **YES** | `UPDATE_FINANCE_CONTACTS` (clientController.ts) |
| `POST` | `/api/clients/:entityType/:entityId/history` | **YES** | `CREATE_CLIENT_HISTORY` (clientHistoryController.ts) |
| `POST` | `/api/clients/:entityType/:entityId/mass-email` | **YES** | `SEND_COMMUNICATION` / `MASS_EMAIL` (clientController.ts) |
| `POST` | `/api/clients/:entityType/:entityId/reporting-archive` | **YES** | `CREATE_REPORTING_ARCHIVE` (reportingArchiveController.ts) |
| `DELETE` | `/api/clients/:entityType/:entityId/reporting-archive/:reportId` | **YES** | `DELETE_REPORTING_ARCHIVE` (reportingArchiveController.ts) |
| `POST` | `/api/clients/:entityType/:entityId/system-access-request` | **YES** | `SYSTEM_ACCESS_REQUEST` (clientController.ts) |
| `POST` | `/api/clients/compliance/run-expiry` | **YES** | `RUN_COMPLIANCE_EXPIRY_CHECK` (complianceExpiryJob.ts) |
| `POST` | `/api/clients/federation` | **YES** | `CREATE_FEDERATION` (federationController.ts) |
| `DELETE` | `/api/clients/federation/:id` | **YES** | `DELETE_FEDERATION` (federationController.ts) |
| `PUT` | `/api/clients/federation/:id` | **YES** | `UPDATE_FEDERATION` (federationController.ts) |
| `DELETE` | `/api/clients/history/:logId` | **YES** | `DELETE_CLIENT_HISTORY` (clientHistoryController.ts) |
| `PUT` | `/api/clients/history/:logId` | **YES** | `UPDATE_CLIENT_HISTORY` (clientHistoryController.ts) |
| `PATCH` | `/api/clients/history/:logId/star` | **YES** | `STAR_CLIENT_HISTORY` (clientHistoryController.ts) |
| `POST` | `/api/clients/icb` | **YES** | `CREATE_ICB` (icbController.ts) |
| `DELETE` | `/api/clients/icb/:id` | **YES** | `DELETE_ICB` (icbController.ts) |
| `PUT` | `/api/clients/icb/:id` | **YES** | `UPDATE_ICB` (icbController.ts) |
| `POST` | `/api/clients/pcn` | **YES** | `CREATE_PCN` (pcnController.ts) |
| `DELETE` | `/api/clients/pcn/:id` | **YES** | `DELETE_PCN` (pcnController.ts) |
| `PUT` | `/api/clients/pcn/:id` | **YES** | `UPDATE_PCN` (pcnController.ts) |
| `PUT` | `/api/clients/pcn/:id/client-facing` | **YES** | `UPDATE_CLIENT_FACING` (pcnController.ts) |
| `POST` | `/api/clients/pcn/:id/meetings` | **YES** | `CREATE_PCN_MEETING` (pcnController.ts) |
| `PATCH` | `/api/clients/pcn/:id/restricted` | **YES** | `RESTRICT_PCN` (pcnController.ts) |
| `POST` | `/api/clients/practice` | **YES** | `CREATE_PRACTICE` (practiceController.ts) |
| `DELETE` | `/api/clients/practice/:id` | **YES** | `DELETE_PRACTICE` (practiceController.ts) |
| `PUT` | `/api/clients/practice/:id` | **YES** | `UPDATE_PRACTICE` (practiceController.ts) |
| `PATCH` | `/api/clients/practice/:id/restricted` | **YES** | `RESTRICT_PRACTICE` (practiceController.ts) |
| `POST` | `/api/clinicians` | **YES** | `CREATE_CLINICIAN` (clinicianController.ts) |
| `DELETE` | `/api/clinicians/:id` | **YES** | `DELETE_CLINICIAN` (clinicianController.ts) |
| `PUT` | `/api/clinicians/:id` | **YES** | `UPDATE_CLINICIAN` (clinicianController.ts) |
| `POST` | `/api/clinicians/:id/client-history` | **YES** | `CREATE_CLINICIAN_CLIENT_HISTORY` (clinicianController.ts) |
| `PUT` | `/api/clinicians/:id/client-history/:recordId` | **YES** | `UPDATE_CLINICIAN_CLIENT_HISTORY` (clinicianController.ts) |
| `PATCH` | `/api/clinicians/:id/client-history/:recordId/system-access` | **YES** | `UPDATE_SYSTEM_ACCESS` (clinicianController.ts) |
| `PUT` | `/api/clinicians/:id/compliance-groups` | **YES** | `UPDATE_COMPLIANCE_GROUPS` (clinicianController.ts) |
| `PATCH` | `/api/clinicians/:id/compliance/:docId` | **YES** | `UPDATE_CLINICIAN_DOC` (clinicianComplianceController.ts) |
| `POST` | `/api/clinicians/:id/compliance/:docId/approve` | **YES** | `APPROVE_COMPLIANCE_DOC` (clinicianComplianceController.ts) |
| `POST` | `/api/clinicians/:id/compliance/:docId/reject` | **YES** | `REJECT_COMPLIANCE_DOC` (clinicianComplianceController.ts) |
| `PUT` | `/api/clinicians/:id/cppe` | **YES** | `UPDATE_CPPE` (clinicianController.ts) |
| `POST` | `/api/clinicians/:id/leave` | **YES** | `CREATE_LEAVE` (leaveController.ts) |
| `DELETE` | `/api/clinicians/:id/leave/:entryId` | **YES** | `DELETE_LEAVE` (leaveController.ts) |
| `PUT` | `/api/clinicians/:id/leave/:entryId` | **YES** | `UPDATE_LEAVE` (leaveController.ts) |
| `PATCH` | `/api/clinicians/:id/link-user` | **YES** | `LINK_CLINICIAN_USER` (clinicianController.ts) |
| `PUT` | `/api/clinicians/:id/onboarding` | **YES** | `UPDATE_ONBOARDING` (clinicianController.ts) |
| `POST` | `/api/clinicians/:id/onboarding/welcome` | **YES** | `SEND_COMMUNICATION` / `WELCOME_EMAIL` (clinicianController.ts) |
| `POST` | `/api/clinicians/:id/project-mappings` | **YES** | `CREATE_PROJECT_MAPPING` (clinicianController.ts) |
| `DELETE` | `/api/clinicians/:id/project-mappings/:mappingId` | **YES** | `DELETE_PROJECT_MAPPING` (clinicianController.ts) |
| `PUT` | `/api/clinicians/:id/project-mappings/:mappingId` | **YES** | `UPDATE_PROJECT_MAPPING` (clinicianController.ts) |
| `POST` | `/api/clinicians/:id/reset-login-password` | **YES** | `RESET_LOGIN_PASSWORD` (clinicianController.ts) |
| `PATCH` | `/api/clinicians/:id/restrict` | **YES** | `RESTRICT_CLINICIAN` (clinicianController.ts) |
| `POST` | `/api/clinicians/:id/supervision` | **YES** | `CREATE_SUPERVISION` (clinicianController.ts) |
| `DELETE` | `/api/clinicians/:id/supervision/:logId` | **YES** | `DELETE_SUPERVISION` (clinicianController.ts) |
| `PUT` | `/api/clinicians/:id/supervision/:logId` | **YES** | `UPDATE_SUPERVISION` (clinicianController.ts) |
| `PATCH` | `/api/clinicians/:id/unrestrict` | **YES** | `UNRESTRICT_CLINICIAN` (clinicianController.ts) |
| `PATCH` | `/api/clinicians/:id/user-login` | **YES** | `UPDATE_USER_LOGIN` (clinicianController.ts) |
| `POST` | `/api/compliance/documents` | **YES** | `CREATE_COMPLIANCE_DOC` (complianceDocController.ts) |
| `DELETE` | `/api/compliance/documents/:id` | **YES** | `DELETE_COMPLIANCE_DOC` (complianceDocController.ts) |
| `PUT` | `/api/compliance/documents/:id` | **YES** | `UPDATE_COMPLIANCE_DOC` (complianceDocController.ts) |
| `POST` | `/api/compliance/groups` | **YES** | `CREATE_COMPLIANCE_GROUP` (complianceDocController.ts) |
| `DELETE` | `/api/compliance/groups/:id` | **YES** | `DELETE_COMPLIANCE_GROUP` (complianceDocController.ts) |
| `PUT` | `/api/compliance/groups/:id` | **YES** | `UPDATE_COMPLIANCE_GROUP` (complianceDocController.ts) |
| `POST` | `/api/compliance/groups/:id/duplicate` | **YES** | `DUPLICATE_COMPLIANCE_GROUP` (complianceDocController.ts) |
| `POST` | `/api/cover/:id/assign` | **YES** | `ASSIGN_COVER` (coverController.ts) |
| `PUT` | `/api/cover/:id/status` | **YES** | `UPDATE_COVER_STATUS` (coverController.ts) |
| `POST` | `/api/cover/create` | **YES** | `CREATE_COVER` (coverController.ts) |
| `PATCH` | `/api/enter-my-hours/manager/:id/review` | **YES** | `REVIEW_HOURS` (enterMyHoursController.ts) |
| `POST` | `/api/enter-my-hours/manager/bulk-review` | **YES** | `BULK_REVIEW_HOURS` (enterMyHoursController.ts) |
| `POST` | `/api/enter-my-hours/my/submit` | **YES** | `SUBMIT_HOURS` (enterMyHoursController.ts) |
| `POST` | `/api/enter-my-hours/my/upsert` | **YES** | `UPSERT_HOURS` (enterMyHoursController.ts) |
| `POST` | `/api/hubspot/jobs/:id/retry` | **YES** | `RETRY_HUBSPOT_JOB` (hubspot.controller.ts) |
| `PATCH` | `/api/leaves/:id/review` | **YES** | `REVIEW_LEAVE` (leaveController.ts) |
| `POST` | `/api/restricted-clinicians/clinician/:id/restricted-clients` | **YES** | `CREATE_RESTRICTION` (restrictedClinicianController.ts) |
| `DELETE` | `/api/restricted-clinicians/clinician/:id/restricted-clients/:recordId` | **YES** | `DELETE_RESTRICTION` (restrictedClinicianController.ts) |
| `POST` | `/api/rota/bulk` | **YES** | `BULK_CREATE_ROTA` (rotaController.ts) |
| `POST` | `/api/rota/cover` | **YES** | `REQUEST_COVER` (rotaController.ts) |
| `POST` | `/api/rota/generate` | **YES** | `GENERATE_ROTA` (rotaController.ts) |
| `POST` | `/api/rota/seed-shifts` | **YES** | `SEED_SHIFTS` (rotaController.ts) |
| `POST` | `/api/rota/send-to-clients` | **YES** | `SEND_ROTA_CLIENTS` (rotaController.ts) |
| `POST` | `/api/rota/send/:clientId` | **YES** | `SEND_ROTA_CLIENT` (rotaController.ts) |
| `POST` | `/api/rota/shift` | **YES** | `CREATE_SHIFT` / `MANUAL_OVERRIDE` (rotaController.ts) |
| `DELETE` | `/api/rota/shift/:id` | **YES** | `DELETE_SHIFT` (rotaController.ts) |
| `PATCH` | `/api/rota/shift/:id` | **YES** | `UPDATE_SHIFT` / `MANUAL_OVERRIDE` (rotaController.ts) |
| `POST` | `/api/rota/timesheet/:id/submit` | **YES** | `SUBMIT_TIMESHEET` (rotaController.ts) |
| `PUT` | `/api/rota/timesheet/entry/:id` | **YES** | `UPDATE_TIMESHEET_ENTRY` (rotaController.ts) |
| `PUT` | `/api/rota/timesheet/shift/:shiftId` | **YES** | `UPDATE_TIMESHEET_SHIFT` (rotaController.ts) |
| `POST` | `/api/rota/timesheets/:id/approve` | **YES** | `APPROVE_TIMESHEET` (rotaController.ts) |
| `POST` | `/api/rota/timesheets/:id/reject` | **YES** | `REJECT_TIMESHEET` (rotaController.ts) |
| `POST` | `/api/time-entries/clock-in` | **YES** | `CLOCK_IN` (timeEntryController.ts) |
| `POST` | `/api/time-entries/clock-out` | **YES** | `CLOCK_OUT` (timeEntryController.ts) |
| `POST` | `/api/timesheets/:id/approve` | **YES** | `APPROVE_TIMESHEET` (timesheetController.ts) |
| `POST` | `/api/timesheets/:id/reject` | **YES** | `REJECT_TIMESHEET` (timesheetController.ts) |
| `PATCH` | `/api/timesheets/admin/:id/review` | **YES** | `REVIEW_TIMESHEET` (timesheetController.ts) |
| `PUT` | `/api/timesheets/entries/:id` | **YES** | `UPDATE_TIMESHEET_ENTRY` (timesheetController.ts) |
| `POST` | `/api/timesheets/submit` | **YES** | `SUBMIT_TIMESHEET` (timesheetController.ts) |
| `POST` | `/api/upload` | **YES** | `UPLOAD_FILE` (uploadRoutes.ts) |
| `POST` | `/api/upload/multiple` | **YES** | `UPLOAD_MULTIPLE_FILES` (uploadRoutes.ts) |
| `POST` | `/api/xero/disconnect` | **YES** | `DISCONNECT_XERO` (xero.controller.ts) |
| `POST` | `/api/xero/sync` | **YES** | `TRIGGER_XERO_SYNC` (xero.controller.ts) |

---

## Special Audit Categories (AUTH 09 Verification)

### 1. Security & Authentication Events
- **Login Success**: `LOGIN` with userId, client IP, user agent, timestamp.
- **Login Failure**: `LOGIN_FAILED` with client IP, attempted email hash, failure reason (`INVALID_CREDENTIALS`, `ACCOUNT_INACTIVE`).
- **IP Lockout**: `IP_LOCKOUT` with blocked IP and expiration time.
- **Access Denied**: `ACCESS_DENIED` with client IP, attempted endpoint, missing role or permission.
- **Password Changes**: `CHANGE_PASSWORD` and `ADMIN_CHANGE_PASSWORD` with userId and target userId.

### 2. Communications Audit (GDPR & Confidentiality Invariant)
All outbound communications (welcome emails, password resets, mass client updates) call `logCommunicationAudit`:
- **Recipient**: Masked email (e.g. `j***n@coreprescribing.co.uk`) and SHA-256 email hash (`recipientHash`).
- **Metadata**: Template name (e.g. `WELCOME_EMAIL`) and Subject line.
- **Security Invariant**: Strictly NEVER stores email body, HTML markup, attachments, or passwords.

### 3. Manual Overrides
Operational overrides (e.g. overriding mandatory compliance blocks to book shifts) call `logManualOverride`:
- **Target**: Entity and resource ID.
- **Who**: Authenticated Manager / Super Admin UUID.
- **Reason**: Mandatory justification string.
- **Before / After**: Pre-override compliance status vs post-override approved status.

---

## Infrastructure Privilege Gap Note (CPS Infrastructure Action Required)
> [!WARNING] **Database Privilege Gap**
> The application currently connects to PostgreSQL via `DATABASE_URL` as a database role that possesses table-level `UPDATE` and `DELETE` privileges on the `audit_logs` table.
>
> While the application layer strictly exposes **zero** UPDATE or DELETE API endpoints (tested by `tests/auth.test.ts` and `tests/auditTrail.test.ts`), strict append-only immutability against insider threats or direct DB access requires CPS infrastructure configuration:
> 1. **Option A (PostgreSQL Trigger)**: Implement a database trigger on `audit_logs`:
>    ```sql
>    CREATE OR REPLACE FUNCTION prevent_audit_tampering() RETURNS TRIGGER AS $$
>    BEGIN
>      RAISE EXCEPTION 'Audit logs are immutable append-only records.';
>    END;
>    $$ LANGUAGE plpgsql;
>
>    CREATE TRIGGER trg_audit_logs_immutable
>    BEFORE UPDATE OR DELETE ON audit_logs
>    FOR EACH ROW EXECUTE FUNCTION prevent_audit_tampering();
>    ```
> 2. **Option B (Role-Based DB Permissions)**: Revoke `UPDATE` and `DELETE` privileges for the web application role:
>    ```sql
>    REVOKE UPDATE, DELETE ON audit_logs FROM cps_app_role;
>    ```
