# Module 03 — Post-Merge Review Responses (Sir's 20 findings)

Branch: `fix/module-03-review-followup` (off `main`). This document records the
decisions applied for the review, and — importantly — every item that is a
**PROVISIONAL default pending CPS / Sir sign-off**. Nothing here changes a signed
requirement; where the signed spec and Sir's rulings do not settle a point, a
clearly-flagged sensible default has been used and is listed below for confirmation.

All provisional defaults live in editable config (`backend/config/clinicianConfig.ts`
and its frontend mirror `frontend/src/config/clinicianRoleVisibility.ts`) so a
decision can be applied in one place.

---

## 0. Per-finding resolution — #1–#20

Status key: **FIXED** (code + regression test) · **DOCUMENTED-PROVISIONAL** (flagged
default, awaiting CPS) · **PROCESS-NOTE** (recorded for sign-off, no code).

| # | Finding | Status | File(s) | Commit | Regression test |
|---|---|---|---|---|---|
| 1 | Clinician self-upload must not self-approve or set status/mandatory/uploadedBy | FIXED | `backend/controllers/clinicianComplianceController.ts` | `cc8cece` | `clinicianCompliance.test.ts` — "clinician cannot self-approve / flip mandatory / set uploadedBy" |
| 2 | Compliance % computed over existing rows, not the required set | FIXED | `backend/lib/clinicianCompliance.ts` | `cc8cece` | `clinicianCompliance.test.ts` — "1 approved DBS → not 100%" |
| 3 | Rejected doc wrongly excluded from the denominator | FIXED | `backend/lib/clinicianCompliance.ts` | `cc8cece` | `clinicianCompliance.test.ts` — "approved + rejected mandatory → rejected counts against" |
| 4 | Combined leave-balance RBAC includes compliance_training | FIXED | `backend/routes/clinicianRoutes.ts` | `511e97c` | `clinicianCover.test.ts` — "compliance_training combined-leave → 403" |
| 5 | Cover search returns inactive/onboarding clinicians | FIXED | `backend/lib/clinicianCover.ts` | `f513857` | `clinicianCover.test.ts` — "inactive tech not returned" |
| 6 | Scheduled expiry: no %-recalc effect / no audit entry | FIXED | `backend/controllers/clinicianComplianceExtra.ts`, `backend/lib/clinicianCompliance.ts` | `cc8cece` | `clinicianCompliance.test.ts` — expiry cron asserts `EXPIRE_CLINICIAN_COMPLIANCE_DOC` + `RECALC_COMPLIANCE_PERCENTAGE` before/after |
| 7 | Route matrix labels CRON_SECRET routes as "All Authenticated" | FIXED | `backend/scripts/route-matrix.ts`, `docs/module-01/route-authorization-matrix.md` | `931551f` | Regenerated `route-authorization-matrix.md` (generator; cron rows now "CRON_SECRET (system)") |
| 8 | Availability only days/hours; cover search has no time window | FIXED | `backend/lib/clinicianCover.ts`, `backend/controllers/clinicianCoverController.ts`, `backend/lib/validation.ts`; `frontend/.../CoverSearchPage.tsx`, `frontend/src/lib/availability.ts` | `f513857` (API), `058ad85` (UI) | `clinicianCover.test.ts` — "Tue 09:00–12:00 window → Range-A clinician only"; `availability.test.ts` — cover-search params |
| 9 | No clinician-portal availability page | FIXED | `frontend/src/pages/clinician/ClinicianAvailabilityPage.tsx`, `routes/AppRouter.tsx`, `data/sidebarConfig.ts` | `058ad85` | `availability.test.ts` (form↔payload); `clinicianRoleVisibility.test.ts` — `canSetOwnAvailability` |
| 10 | Finance sees clinician profiles; ops not own-staff scoped | FIXED | `backend/controllers/clinicianController.ts`, `backend/routes/clinicianRoutes.ts` | `511e97c` | `clinicianApi.test.ts` — "finance 403" + "ops own-staff scope"; `auth.test.ts` — finance list 403 |
| 11 | Own record exposes isRestricted / restrictedClients | FIXED | `backend/controllers/clinicianController.ts` | `511e97c` | `clinicianApi.test.ts` — "own record omits isRestricted/restrictedClients" |
| 12 | CRON_SECRET test cleanup leaves the literal string "undefined" | FIXED | `backend/tests/documentRetentionPurge.test.ts` | `931551f` | `documentRetentionPurge.test.ts` — `afterAll` deletes the var when originally unset |
| 13 | `/portal/clinician` horizontal overflow at 390px (+39px) | FIXED | `frontend/src/layouts/DashboardLayout.tsx`, `frontend/src/pages/clinician/ClinicianDashboard.tsx` | `058ad85` | Layout (root cause: content column `min-w-0`); verified by FE prod build — no unit test for a CSS-layout fix |
| 14 | Clinician portal calls `GET /api/clients/practice` → 403 | FIXED | `frontend/src/hooks/usePractice.ts`, `frontend/src/pages/clinician/ClinicianDashboard.tsx` | `058ad85` | Behavioural — the practices fetch is `enabled:false` for the clinician role (names still resolve from shift rows); no direct unit test |
| 15 | Compliance alert-timing schedule (§10 pt1) | DOCUMENTED-PROVISIONAL | `docs/module-03/review-responses.md` (§1) | `(this doc)` | n/a — flagged default (28/14/7/0), awaiting CPS |
| 16 | Finance / ops-manager visibility scope (§10 pt5/pt6) — same fix as #10 | FIXED | see #10 | `511e97c` | see #10 |
| 17 | Restriction data on a clinician's own record (§10 pt7) — same fix as #11 | FIXED | see #11 | `511e97c` | see #11 |
| 18 | Module 02 changes bundled on this line need CPS sign-off | PROCESS-NOTE | `docs/module-03/review-responses.md` (§2) | `(this doc)` | n/a — see §2 (#18) |
| 19 | No CI gate on PRs | FIXED | `.github/workflows/ci.yml`, `backend/scripts/ci-prepare-test-db.ts`, `backend/middleware/authRateLimiter.ts` | `30c3fa7` | CI runs backend tsc + Jest (Postgres service) and frontend build + vitest |
| 20 | Future-module PRs reviewed before merge | PROCESS-NOTE | `docs/module-03/review-responses.md` (§2) | `(this doc)` | n/a — see §2 (#20) |

> Note: findings #15–#17 were not enumerated verbatim in the follow-up brief; they are
> mapped here per the agreed cross-reference (#15 → §10 pt1 doc-only; #16 → #10; #17 →
> #11). If Sir's original wording for #15–#17 differs, these rows should be re-pointed.

---

## 1. §10 provisional defaults — AWAITING CPS SIGN-OFF

These are enforced in code now (so the product is coherent and testable) but are
**assumptions, not signed decisions**. Each can be changed from config when CPS rules.

| § / Ref | Area | Provisional default applied | Where (config) | Confirm with CPS |
|---|---|---|---|---|
| §10 pt1 | Compliance **alert timing** | Alert at **28 / 14 / 7 / 0 days** before expiry for all document types; expired docs are not re-alerted daily. The signed pack has conflicting schedules. | `COMPLIANCE_ALERT_DAYS` | The exact alert ladder + whether expired docs re-notify. |
| §10 pt4 | **Required doc set + %-formula** | Compliance % is computed against the full **COMPLIANCE_DOC_TYPES required set** (10 types). A required type counts as compliant only if **present AND approved AND not expired**. Missing / rejected / expired = non-compliant (stays in the denominator). Empty profile = 0% (not 100%). | `COMPLIANCE_DOC_TYPES`, `COMPLIANCE_EMPTY_IS_FULL=false`, `COMPLIANCE_EXPIRED_COUNTS_AS_MISSING=true` | The authoritative required-doc set **per clinician type**, and whether an expired doc counts as missing. |
| §10 pt5 | **Ownership / ops-manager scope** | `ops_manager` sees only **own staff** (records they created — `createdBy`) on the clinician list and cover search. | `CLINICIAN_ROLE_VISIBILITY.opsManagerOwnStaffOnly=true` | Whether ops managers are scoped to own staff or see all, pending the per-ops-manager ownership model. |
| §10 pt6 | **Finance visibility** | `finance` is **not named** for clinician profiles → 403 on profile/list reads and no profile tabs in the UI. | `CLINICIAN_ROLE_VISIBILITY.financeSeesClinicianProfiles=false` | Whether finance may read clinician profiles at all. |
| §10 pt7 | **Restricted data on own record** | A clinician's **own** profile response omits `isRestricted` and `restrictedClients`; management still sees them. | `clinicianController` own-record branch | Confirm clinicians should not see their own restriction flags. |
| §10 pt9 | **Availability shape** | Per-day **time ranges** `{ day, from, to }`, with the legacy `days[]` array kept for backward-compat. Cover search matches a clinician only if a range **covers** the requested day + time window. | `lib/clinicianCover.ts`, `lib/availability.ts` (FE) | Confirm the availability model (weekly pattern vs. specific dates; one vs. multiple ranges per day). |
| §10 pt10 | **Clinical systems / competencies source** | Cover-search filters (system EMIS/SystmOne, CPPE status, competencies/workstreams) read from the clinician record fields as entered. | `lib/clinicianCover.ts` | The authoritative source/master-list for clinical systems and competencies. |

Field-level encryption (§10 pt14 / AUTH 13), the storage backend (§10 pt15 / D4),
and the per-manager ownership model (§10 pt5) are **left on the current pattern**
(email-only encryption, local-disk storage, `createdBy`); no new encryption or
storage was added in this review.

---

## 2. Process / cross-cutting flags

### #18 — Module 02 changes bundled into this line (flag for CPS sign-off)
The `main` line now carries Module 02 behaviour changes that merged ahead of this
branch and are **production behaviour changes** needing explicit CPS sign-off:

- Contact-history entry **types** extended to the signed six (emails, calls,
  meetings, contracts, complaints, system access requests).
- Monthly-report **archive + star** hook for Module 13.
- **GDPR document-retention purge gated OFF by default**
  (`DOCUMENT_RETENTION_PURGE_ENABLED=false`) — the purge does **not** run in any
  environment until CPS decides. User-anonymisation is unaffected.

### #20 — Future-module PRs reviewed before merge
Recorded as process: later-module tabs (Calendar/Leave = M08, Supervision = M07,
CPPE = M05, Onboarding = M11) ship as **shells with an owner indicator** and an
empty state — no fabricated data — until their owning module's PR is reviewed and
merged.

---

## 3. What is NOT provisional (applied as signed / Sir-confirmed fixes)

These review findings were implemented as straightforward correctness/security fixes
(not assumptions): clinician self-upload cannot self-approve or set status/uploadedBy
(#1); %-formula over the required set (#2/#3/#6); system-actor audit on scheduled
expiry (#6); combined-leave RBAC excludes compliance_training (#4); cover search is
active-only (#5); deterministic CRON_SECRET test cleanup (#12); cron routes labelled
in the route-authorization matrix (#7); clinician-portal availability page (#9);
cover-search day + time-window filter (#8); 390px portal overflow fix (#13);
clinician portal no longer calls the management practice-list endpoint (#14).

See the branch commits and `backend/tests/*` + `frontend/src/**/*.test.ts` for the
regression test covering each.
