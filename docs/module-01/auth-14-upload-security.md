# AUTH 14: Upload Validation, Limits, and Ownership

## 1. Specification Requirement
- **Requirement ID**: AUTH 14 Upload Security & Access Control
- **Source**: Security Review Round A, Item 6
- **Spec Directives**:
  1. Strict allowlist of MIME types and file extensions that must agree (`pdf`, `png`, `jpg`/`jpeg`, `docx`, `xlsx`, `csv`, `txt`). Prohibit executable and script formats (`html`, `svg`, `js`, `exe`, etc.).
  2. Enforce file size limit per file (10MB, provisional CPS default) and file count limit per request (5 files, provisional CPS default) from `authConfig.uploads`.
  3. Generate random server-side stored filenames (never include user-supplied filename or path traversal).
  4. Per-user upload rate limiting (30 uploads per hour, provisional CPS default) via `express-rate-limit`.
  5. Role-based access control on upload endpoints: restrict to authenticated roles with legitimate upload use cases.
  6. Ownership verification when attaching uploads to records: clinicians may only attach or update compliance documents on their own record.
  7. Serve `/uploads` with `X-Content-Type-Options: nosniff` and `Content-Disposition: attachment` for types other than images and PDF.

---

## 2. Allowed Roles & Business Justifications

| Role | Business Justification for Upload Capability |
| :--- | :--- |
| `super_admin` | Full system administration, batch imports, platform configuration, organizational compliance policies. |
| `director` | Executive governance, partner contracts, institutional compliance documents, audit reports. |
| `ops_manager` | Operational schedules, practice service agreements, rota documents. |
| `finance` | Invoicing, payroll evidence, expense receipts, financial reconciliation files. |
| `workforce` | Clinician onboarding packages, right-to-work records, identity verification documents. |
| `compliance_training` | Mandatory training certificates, DBS checks, professional registrations. |
| `clinician` | Own professional documentation (GPhC certificate, indemnity insurance, DBS, CV), timesheet receipts. |

---

## 3. Implementation Details

| Component | File & Line References | Implementation Details |
| :--- | :--- | :--- |
| **Upload Configuration** | [`backend/config/authConfig.ts`](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts#L227-L252) | Added `authConfig.uploads`: `maxFileSize` (10MB), `maxFilesPerRequest` (5), `maxUploadsPerHour` (30), `rateLimitWindowMs` (1h), allowed MIME and extension lists, and allowed roles. |
| **Validation & Middleware** | [`backend/middleware/upload.ts`](file:///d:/CPS/cps-intranet/backend/middleware/upload.ts#L10-L150) | Multer configured with `preservePath: true`, dynamic limits getter, and strict `fileFilter` verifying MIME/extension agreement and rejecting `..` traversal characters. Added `uploadRateLimiter` and `handleMulterError`. |
| **Server-Generated Filenames** | [`backend/services/storageService.ts`](file:///d:/CPS/cps-intranet/backend/services/storageService.ts#L65-L85) | Stored filenames generated via `${Date.now()}-${crypto.randomBytes(16).toString("hex")}${ext}`. Strips all path traversal from subfolder and completely omits user-supplied name from storage path. |
| **Upload Endpoints** | [`backend/routes/uploadRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/uploadRoutes.ts#L12-L75) | Protected by `verifyToken`, `allowRoles(...authConfig.uploads.allowedRoles)`, `uploadRateLimiter`, and `handleMulterError`. |
| **Ownership Enforcement** | [`backend/controllers/clinicianComplianceController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/clinicianComplianceController.ts#L85-L95)<br>[`backend/lib/clinicianAccess.ts`](file:///d:/CPS/cps-intranet/backend/lib/clinicianAccess.ts#L15-L52) | `assertClinicianAccess(req, id)` strictly validates that clinician users may only modify compliance documents belonging to their own resolved clinician ID. Refuses IDOR attempts with HTTP 403 and records audit log. |
| **Safe Static Serving** | [`backend/server.ts`](file:///d:/CPS/cps-intranet/backend/server.ts#L138-L152) | Serves `/uploads` with `X-Content-Type-Options: nosniff`. Attaches `Content-Disposition: attachment; filename="..."` for all file types other than inline viewing types (`.pdf`, `.png`, `.jpg`, `.jpeg`). |

---

## 4. Test Coverage

- **Integration Test Suite**: [`backend/tests/uploads.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/uploads.test.ts)
  1. `should accept valid PDF upload`: Accepts valid PDF and returns random server-generated filename.
  2. `should reject disallowed file type (.exe)`: Refuses `.exe` binary with HTTP 400.
  3. `should reject disallowed script format (.html)`: Refuses `.html` file with HTTP 400.
  4. `should reject MIME type and extension mismatch (.png with application/pdf)`: Refuses mismatch with HTTP 400.
  5. `should reject path traversal in original file name (../ in name)`: Refuses `../` with HTTP 400.
  6. `should reject oversize file exceeding limit`: Refuses files exceeding size limit with HTTP 400.
  7. `should reject too many files exceeding limit of 5 on /api/upload/multiple`: Refuses > 5 files with HTTP 400.
  8. `should enforce per-user rate limit when threshold is exceeded`: Exceeding 30 requests returns HTTP 429.
  9. `should refuse clinician attempting to attach or update another clinician's compliance record`: Refuses clinician attaching to another clinician with HTTP 403 Forbidden.
  10. `should serve non-image/non-PDF files with nosniff and attachment Content-Disposition`: Sets `nosniff` and `Content-Disposition: attachment`.
  11. `should serve PDF and image files with nosniff without attachment Content-Disposition`: Sets `nosniff` without forcing attachment disposition.

---

## 5. Status
- **Status**: DONE
- **Assumptions**: 10MB per file, 5 files per request, and 30 uploads per hour per user set as provisional defaults (CPS to confirm).
