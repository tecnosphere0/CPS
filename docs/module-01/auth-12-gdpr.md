# AUTH 12: GDPR Compliance, Anonymisation & DSAR Export

## 1. Spec Requirements (Section 5.4: Leavers & GDPR)
1. **Right to Erasure vs. Statutory Retention:**
   - Under UK GDPR Art. 17(3)(b) & (e), right to erasure is qualified by statutory retention requirements (NHS England Information Governance, HMRC payroll retention requiring records to be held for 7 years / 2555 days).
   - Provisional retention period defined in `authConfig.ts` (`gdpr.retentionDays: 2555`).
2. **Automated Anonymisation CLI Tool:**
   - Command: `npm run gdpr:anonymise`
   - Default mode: `--dry-run` (safe, read-only inspection of candidate leavers).
   - Execution mode: `--execute` (mutates records for leavers deactivated beyond the retention window).
   - Replaces personal identifiers (`fullName` -> `"Anonymised User"`, `email` -> `anonymised_<hash>@redacted.local`, `emailHash` and `emailEncrypted` re-computed, `passwordHash` cleared, linked clinician phone/address wiped).
   - Invariant: Historical shifts, rotas, timesheets, compliance metadata, and audit log foreign keys remain intact.
3. **Data Subject Access Request (DSAR) Export:**
   - Endpoint: `GET /api/auth/users/:id/export`
   - Role: `super_admin` only (non-admin receives `403 Forbidden`).
   - Format: Machine-readable JSON package including user profile, clinician profile, shifts, timesheets, leaves, compliance documents, and audit history.
   - Audited with action `DSAR_EXPORT`.
4. **Direct User Anonymisation Endpoint:**
   - Endpoint: `POST /api/auth/users/:id/anonymise` (also mirrored at `/users/:id/gdpr`).
   - Role: `super_admin` only.
5. **Compliance Documentation Drafted:**
   - `docs/gdpr/dsar-process.md`: Operational DSAR protocol, 1-month statutory timeline, identity verification, export endpoint.
   - `docs/gdpr/breach-response.md`: Incident response plan, 72h ICO notification, credential revocation, risk assessment.
   - `docs/gdpr/dpia.md`: Data Protection Impact Assessment for CPS CRM & Intranet platform.
   - `docs/gdpr/data-inventory.md`: UK GDPR Article 30 Record of Processing Activities (ROPA).

---

## 2. Implementation Details

| Component | File & Lines | Description |
| :--- | :--- | :--- |
| **Config & Open Points** | [authConfig.ts](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts#L187-L198) | Added `gdpr` configuration with provisional 7-year default (`retentionDays: 2555`). |
| **Anonymisation CLI** | [gdpr-anonymise.ts](file:///d:/CPS/cps-intranet/backend/scripts/gdpr-anonymise.ts#L1-L180) <br> [package.json](file:///d:/CPS/cps-intranet/backend/package.json#L14) | CLI script supporting `--dry-run` (default) and `--execute`, safe pseudonymisation, and `npm run gdpr:anonymise`. |
| **DSAR Export Controller** | [authController.ts](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L603-L697) | Aggregates user profile, linked clinician profile, shifts, timesheets, leaves, compliance docs, and audit logs into a unified Article 15 JSON bundle. |
| **User Anonymise Controller** | [authController.ts](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L699-L745) | Wipes PII, updates blind hash and AES-256 encrypted email, clears passwords, updates clinician profile, invalidates cache, and writes audit record. |
| **Route Protection** | [authRoutes.ts](file:///d:/CPS/cps-intranet/backend/routes/authRoutes.ts#L150) <br> [authRoutes.ts](file:///d:/CPS/cps-intranet/backend/routes/authRoutes.ts#L276-L278) | Restricted strictly to `super_admin` via `verifyToken, allowRoles("super_admin")`. |
| **DSAR Procedure** | [dsar-process.md](file:///d:/CPS/cps-intranet/docs/gdpr/dsar-process.md) | Standard Operating Procedure for handling DSARs within statutory deadlines. |
| **Breach Response** | [breach-response.md](file:///d:/CPS/cps-intranet/docs/gdpr/breach-response.md) | 72-hour ICO notification and containment workflow. |
| **DPIA** | [dpia.md](file:///d:/CPS/cps-intranet/docs/gdpr/dpia.md) | Comprehensive Data Protection Impact Assessment evaluating Module 01 controls. |
| **Article 30 ROPA** | [data-inventory.md](file:///d:/CPS/cps-intranet/docs/gdpr/data-inventory.md) | Comprehensive Personal Data Inventory and processing register. |

---

## 3. Automated Test Suite

Suite: [backend/tests/gdpr.test.ts](file:///d:/CPS/cps-intranet/backend/tests/gdpr.test.ts) (9 passing tests):
- `1. CLI Dry-Run Mode`
  - `should identify old leavers past retention period without modifying database`
  - `should NOT identify recent leavers or active users as eligible`
- `2. CLI Execute Mode`
  - `should anonymise old leaver past retention and wipe personal identifiers`
  - `should leave active staff and recent leavers completely untouched`
- `3. DSAR Data Export Endpoint (GET /api/auth/users/:id/export)`
  - `should refuse non-super_admin roles with 403`
  - `should return complete personal data bundle for super_admin`
  - `should return 404 for non-existent user id`
- `4. Direct User Anonymise Endpoint (POST /api/auth/users/:id/anonymise)`
  - `should refuse non-super_admin with 403`
  - `should allow super_admin to manually anonymise a leaver`

---

## 4. Status & Assumptions

- **Status:** DONE
- **Assumptions & Open Points for CPS:**
  - Retention threshold is provisionally configured to 2555 days (7 years) based on NHS England Information Governance and HMRC statutory payroll rules. CPS management and Caldicott Guardian can override this via `GDPR_RETENTION_DAYS` in environment variables.
  - Anonymised emails use the internal pseudonymous format `anonymised_<shortId>@redacted.local` with updated HMAC-SHA256 blind indexing to ensure uniqueness constraints in PostgreSQL while wiping personal email traces.
