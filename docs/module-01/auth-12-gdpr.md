# AUTH 12: GDPR Compliance, Anonymisation & DSAR Export

## 1. Spec Requirements (Section 5.4: Leavers & GDPR)
1. **7-Year Retention & Anonymisation:**
   - Specification directive: **"data of leavers is anonymised after 7 years"**.
   - Retention is measured in **calendar years** via `GDPR_ANONYMISE_AFTER_YEARS=7` (default 7).
   - `GDPR_RETENTION_DAYS` has been removed.
2. **Automated Anonymisation CLI Tool:**
   - Command: `npm run gdpr:anonymise`
   - Default mode: `--dry-run` (safe, read-only inspection of candidate leavers).
   - Execution mode: `--execute` (mutates records for leavers deactivated beyond the 7-year retention window).
   - Replaces personal identifiers:
     - **Columns anonymised on `users`**: `fullName`, `email`, `emailEncrypted`, `emailHash`, `passwordHash`.
     - **Columns anonymised on `clinicians`**: `full_name`, `email`, `phone`, `address_line1`, `address_line2`, `city`, `postcode`.
   - Invariant: Historical shifts, rotas, timesheets, compliance metadata, and audit log foreign keys remain intact.
3. **Data Subject Access Request (DSAR) Export:**
   - Endpoint: `GET /api/auth/users/:id/export`
   - Role: `super_admin` only (non-admin receives `403 Forbidden`).
   - Format: Machine-readable JSON package including user profile, clinician profile, shifts, timesheets, leaves, compliance documents, and audit history.
   - Audited with action `DSAR_EXPORT`.
4. **Direct User Anonymisation Endpoint:**
   - Endpoint: `POST /api/auth/users/:id/anonymise` (also mirrored at `/users/:id/gdpr`).
   - Role: `super_admin` only.
5. **GDPR Documentation Status:**
   - The files in `docs/gdpr/` (`dsar-process.md`, `breach-response.md`, `dpia.md`, `data-inventory.md`) are **DRAFTS for CPS review and legal confirmation**. They do NOT claim formal compliance sign-off or certification.

---

## 2. Implementation Details

| Component | File & Lines | Description |
| :--- | :--- | :--- |
| **Config** | [authConfig.ts](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts#L187-L198) | Added `gdpr.anonymiseAfterYears: parseInt(process.env.GDPR_ANONYMISE_AFTER_YEARS || "7", 10)` in calendar years. |
| **Anonymisation CLI** | [gdpr-anonymise.ts](file:///d:/CPS/cps-intranet/backend/scripts/gdpr-anonymise.ts#L1-L180) <br> [package.json](file:///d:/CPS/cps-intranet/backend/package.json#L14) | CLI script supporting `--dry-run` (default), `--execute`, `--years=7`, and `npm run gdpr:anonymise`. |
| **DSAR Export Controller** | [authController.ts](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L564-L658) | Aggregates user profile, linked clinician profile, shifts, timesheets, leaves, compliance docs, and audit logs using strict column allowlists (excluding internal IDs, billing codes, and storage paths; Review #14). |
| **User Anonymise Controller** | [authController.ts](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L660-L710) | Wipes PII on users and clinicians, updates blind hash and AES-256 encrypted email, clears passwords, invalidates cache, and writes audit record. |
| **Route Protection** | [authRoutes.ts](file:///d:/CPS/cps-intranet/backend/routes/authRoutes.ts#L150) <br> [authRoutes.ts](file:///d:/CPS/cps-intranet/backend/routes/authRoutes.ts#L276-L278) | Restricted strictly to `super_admin` via `verifyToken, allowRoles("super_admin")`. |
| **Draft Compliance Policies** | `docs/gdpr/*.md` | Draft procedures for DSARs, data breach response, DPIA, and Article 30 data inventory marked with draft review banners. |

---

## 3. Automated Test Suite

Suite: [backend/tests/gdpr.test.ts](file:///d:/CPS/cps-intranet/backend/tests/gdpr.test.ts) (11 passing tests):
- `1. Strict 7-Year Retention Boundary Verification`
  - `7 years and 1 day is anonymised`
  - `6 years 364 days is untouched`
  - `running twice changes nothing more`
- `2. CLI Dry-Run Mode`
  - `should identify old leavers past retention period without modifying database`
  - `should NOT identify recent leavers or active users as eligible`
- `3. CLI Execute Mode`
  - `should anonymise old leaver past retention and wipe personal identifiers`
  - `should leave active staff and recent leavers completely untouched`
- `4. DSAR Data Export Endpoint (GET /api/auth/users/:id/export)`
  - `should refuse non-super_admin roles with 403`
  - `should return complete personal data bundle for super_admin`
  - `should return complete personal data bundle for super_admin including linked clinician profile and compliance documents`
  - `exportUserData: catch block handles unexpected error (lines 655-656)`
  - `reactivateUser: catch block handles unexpected database error (lines 558-559)`
- `5. Direct Anonymisation Endpoint (POST /api/auth/users/:id/anonymise)`
  - `should refuse non-super_admin with 403`
  - `should anonymise targeted user when called by super_admin`

---

## 4. Status
**DONE**: Anonymisation job updated to 7 calendar years via `GDPR_ANONYMISE_AFTER_YEARS=7`, boundary tests added, and all GDPR documentation explicitly marked as review drafts without compliance claims.
