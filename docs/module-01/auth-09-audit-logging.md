# AUTH 09: Audit Logging & Immutability

## 1. Specification Requirement
- **Requirement ID**: AUTH 09 Audit log recording and viewing
- **Source**: SOW 4.1 Audit Trail; Spec Section 5.1 & Section 5.3; Section 9

### Spec Bullets
1. Administrative actions, logins, logouts, permission checks, and sensitive record operations are captured in audit logs.
2. Audit logs capture user identity, IP address, user agent, action, resource, timestamp, and before/after state diffs.
3. Sensitive fields (passwords, tokens, keys) must be strictly redacted before writing to audit logs (AUTH 02, AUTH 14).
4. Audit logs are append-only and immutable: the application exposes no endpoints or queries to update or delete audit records.

---

## 2. Implementation Details

| Spec Bullet | Implementation | File & Line References |
| :--- | :--- | :--- |
| **Audit Logger Service** | `logAudit(req, action, resource, details)` records structured audit entries into PostgreSQL `audit_logs` table via Prisma. | [`backend/lib/audit.ts`](file:///d:/CPS/cps-intranet/backend/lib/audit.ts#L1-L85) |
| **Sensitive Redaction** | Deep-sanitization utility automatically redacts `password`, `token`, `secret`, `authorization`, `emailEncrypted`, `emailHash` from `before` and `after` payloads prior to storage. | [`backend/lib/auditSanitizer.ts`](file:///d:/CPS/cps-intranet/backend/lib/auditSanitizer.ts#L1-L60) |
| **Immutable API Boundary** | Audit router `/api/audit` exposes exclusively `GET /` (Super Admin restricted). Zero `PUT`, `POST`, `PATCH`, or `DELETE` endpoints exist. Any attempt returns HTTP 404. | [`backend/routes/auditRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/auditRoutes.ts#L1-L44) |
| **Zero Application Mutations** | No application controller or service calls `prisma.auditLog.update`, `delete`, `updateMany`, or `deleteMany`. Audit log persistence is strictly append-only. | [`backend/controllers/auditController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/auditController.ts#L1-L50) |

---

## 3. Historical Audit Sanitization Report

On November 5, 2026, a one-time maintenance script (`scripts/sanitize-historical-audit.js`) was executed to redact unredacted fields in pre-existing audit rows:
- **Databases touched**: `cps-dev` on port 5432 only.
- **Databases NOT touched**: `cps_test` (0 rows altered), Docker database on port 5433 (0 rows altered, not connected).
- **Tables touched**: `audit_logs` only.
- **Tables NOT touched**: `app_records`, `users`, `clinicians` were completely untouched.
- **Row count**: Exactly 60 historical rows in `cps-dev` updated.
- **Columns modified**: `"before"` and `"after"` JSONB columns only, where sensitive keys were replaced with `"[REDACTED]"`.

---

## 4. Proposal: Database-Level Immutability Protection

To enforce audit log immutability at the storage engine level (preventing even direct SQL modifications by the application database user):

### Option A: Privilege Revocation (Recommended for AWS RDS)
Grant the application database role (`cps_app`) append-only and read privileges on `audit_logs`:
```sql
-- Revoke update and delete privileges from application user
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE audit_logs FROM cps_app;
GRANT SELECT, INSERT ON TABLE audit_logs TO cps_app;
```
- **AWS RDS Fit**: Native to AWS RDS PostgreSQL. The application connects using `cps_app` (preventing any accidental or malicious UPDATE/DELETE), while schema migrations run under `cps_admin` (retaining full administrative maintenance).

### Option B: PostgreSQL Trigger (Defense in Depth)
Add a row-level trigger that unconditionally rejects any UPDATE or DELETE:
```sql
CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs rows are immutable and cannot be updated or deleted';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_logs_immutable
BEFORE UPDATE OR DELETE ON audit_logs
FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();
```
- **AWS RDS Fit**: Fully supported in all AWS RDS and Aurora PostgreSQL versions. Works regardless of database user privileges.

---

## 5. Automated Tests

All tests run via Jest + Supertest in `backend/tests/`:
- `should refuse PUT /api/audit with 404 (no update route exists)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L1432-L1440))
- `should refuse DELETE /api/audit with 404 (no delete route exists)` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L1442-L1448))
- `should refuse PATCH /api/audit with 404` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L1450-L1457))
- `should refuse DELETE /api/audit/:id with 404` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L1459-L1465))
- `audit logs only allow GET read queries and append-only creation, verified via Prisma schema` ([`backend/tests/auth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/auth.test.ts#L1467-L1475))

---

## 6. Status
**DONE / OPEN POINT** (Application-level immutability enforced and verified; database-level privilege revocation proposed for AWS RDS rollout).
