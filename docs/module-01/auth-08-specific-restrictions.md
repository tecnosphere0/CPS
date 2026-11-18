# AUTH 08: Specific Access Restrictions & Leave Balance Redaction

## 1. Specification Requirement
- **Requirement ID**: AUTH 08 Specific access restrictions
- **Source**: Appendix A Module 01 and Security areas of improvement; SOW 9; Spec Section 5.2 & Section 10
- **Spec Directives**:
  1. Clinicians NEVER see leave balances on any page or in any API response, including their own records.
  2. Central leave balance serializer: deep recursive key scan ensuring clinician responses never contain entitlement, balance, remaining, taken, accrued, allowance, or carry-over days/hours.
  3. Single permission for Finance Dashboard and KPI reporting (`read:FinanceDashboard`) covering the unified finance endpoint; roles: `director`, `finance`, provisional `super_admin`.
  4. Sensitive administration endpoints (Audit trail, user management, GDPR anonymisation, Xero integration, HubSpot integration) restricted exclusively to `super_admin`.

---

## 2. Implementation Details

| Spec Bullet | Implementation | File & Line References |
| :--- | :--- | :--- |
| **Strict Leave Balance Redaction** | Dedicated serializer `sanitizeLeavePayload` recursively performs deep key scan over payloads. Prohibited keys matching `REDACTED_KEY_PATTERN` (`balances?`, `leavebalances?`, `albalances?`, `annualleavebalances?`, `entitlements?`, `annualentitlements?`, `totalentitlements?`, `entitlementdays`, `daysentitlement`, `entitlementhours`, `hoursentitlement`, `remaining`, `remainingdays`, `daysremaining`, `remaininghours`, `hoursremaining`, `remainingleave`, `takendays`, `daystaken`, `takenhours`, `hourstaken`, `totaltaken`, `taken`, `allowances?`, `annualleaveallowance`, `accrued`, `accrueddays`, `daysaccrued`, `accruedhours`, `hoursaccrued`, `carryover`, `broughtforward`) are omitted whenever the requester role is `clinician`. Own record included. | [`backend/lib/leaveSerializer.ts`](file:///d:/CPS/cps-intranet/backend/lib/leaveSerializer.ts#L10-L61) |
| **Global & Route Interception** | `leaveBalanceRedactionMiddleware` hooks `res.json` globally on Express app and across all clinician and leave controllers, scrubbing balance fields from outgoing responses for clinician requests. In addition, `getAllClinicians` and `getClinicianById` conditionally omit `alBalance` and `leaveBalances` when requester is `clinician`. | [`backend/server.ts`](file:///d:/CPS/cps-intranet/backend/server.ts#L40)<br>[`backend/controllers/clinicianController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/clinicianController.ts#L205-L215)<br>[`backend/controllers/leaveController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/leaveController.ts#L244-L278) |
| **Frontend Clinician Cleanup** | Inspected all frontend clinician pages to ensure zero leave balance displays:<br>• `frontend/src/pages/RoleDashboards.tsx`: Removed "Leave Remaining 12d" card from `ClinicianDashboard`.<br>• `frontend/src/pages/clinician/ApplyForLeavePage.tsx`: Removed unused `Balance` interface and `balance` prop from `DayPreviewBanner`.<br>• `frontend/src/pages/clinician/MyLeaveBalancePage.tsx`: Decommissioned page permanently redirects to clinician portal. | [`frontend/src/pages/RoleDashboards.tsx`](file:///d:/CPS/cps-intranet/frontend/src/pages/RoleDashboards.tsx#L60-L67)<br>[`frontend/src/pages/clinician/ApplyForLeavePage.tsx`](file:///d:/CPS/cps-intranet/frontend/src/pages/clinician/ApplyForLeavePage.tsx)<br>[`frontend/src/pages/clinician/MyLeaveBalancePage.tsx`](file:///d:/CPS/cps-intranet/frontend/src/pages/clinician/MyLeaveBalancePage.tsx) |
| **Unified Finance Dashboard** | Git diff evidence confirms `/api/finance/kpi` did not exist prior to commit `6e41ea3` and was created with mock data; it has been removed. The existing endpoint `/api/finance/dashboard` is mapped to the single `read:FinanceDashboard` CASL permission. Allowed roles configured via `FINANCE_DASHBOARD_ROLES = ["director", "finance", "super_admin"]` with super_admin marked PROVISIONAL. Operations managers, clinicians, workforce, and compliance training roles receive HTTP 403 Forbidden. | [`backend/server.ts`](file:///d:/CPS/cps-intranet/backend/server.ts#L220-L232)<br>[`backend/config/authConfig.ts`](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts#L12-L16)<br>[`backend/lib/permissions.ts`](file:///d:/CPS/cps-intranet/backend/lib/permissions.ts#L152-L158) |
| **Administrative Segregation** | Audit logs (`/api/audit`), user management (`/api/auth/users`), Xero integration (`/api/xero`), and HubSpot integration (`/api/hubspot`) restricted strictly to `super_admin` via `allowRoles("super_admin")`. | [`backend/routes/auditRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/auditRoutes.ts)<br>[`backend/routes/authRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/authRoutes.ts)<br>[`backend/routes/xeroRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/xeroRoutes.ts)<br>[`backend/integrations/hubspot/hubspot.routes.ts`](file:///d:/CPS/cps-intranet/backend/integrations/hubspot/hubspot.routes.ts) |

---

## 3. Finance & KPI Endpoints Table

| Endpoint | Method | Permission Guard | Allowed Roles | Denied Roles (403) | Description |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `/api/finance/dashboard` | `GET` | `read:FinanceDashboard` | `director`, `finance`, `super_admin` (PROVISIONAL) | `ops_manager`, `workforce`, `compliance_training`, `clinician` | Unified Finance & Executive KPI Dashboard |

*Note: `/api/finance/kpi` was verified by `git log -S "api/finance/kpi"` to have been created in commit `6e41ea3`. It was removed, ensuring the platform relies exclusively on the existing `/api/finance/dashboard` endpoint.*

---

## 4. Frontend Files Inspected & Modified
1. [`frontend/src/pages/RoleDashboards.tsx`](file:///d:/CPS/cps-intranet/frontend/src/pages/RoleDashboards.tsx): Removed `{ icon: Clock, label: "Leave Remaining", value: "12d", sub: "ARRS balance" }` from `ClinicianDashboard`. Replaced with `{ icon: Clock, label: "Submitted Requests", value: "Active", sub: "Leave Portal" }`.
2. [`frontend/src/pages/clinician/ApplyForLeavePage.tsx`](file:///d:/CPS/cps-intranet/frontend/src/pages/clinician/ApplyForLeavePage.tsx): Removed `interface Balance`, unused `balance` state calculation, and `balance` prop from `DayPreviewBanner`.
3. [`frontend/src/pages/clinician/MyLeaveBalancePage.tsx`](file:///d:/CPS/cps-intranet/frontend/src/pages/clinician/MyLeaveBalancePage.tsx): Verified decommissioned; redirects to clinician portal.

---

## 5. Automated Tests
All tests run via Jest + Supertest in [`backend/tests/specificRestrictions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/specificRestrictions.test.ts):
- `should identify all prohibited keys matching pattern`
- `should deeply scan and redact nested balances for clinician role`
- `should preserve full leave payload unredacted for management roles`
- `should preserve Date, Decimal, null, and primitive values untouched while still stripping balance keys (AUTH 08)`
- `clinician querying GET /api/clinicians is denied (403), while managers receive data with balances`
- `clinician querying own leave receives entries without balance/entitlement fields`
- `clinician querying another clinician's leave is blocked (403 Forbidden)`
- `clinician is strictly blocked (403) from accessing admin leave routes (/api/leaves)`
- `should allow director, finance, and super_admin to access /api/finance/dashboard`
- `should deny access (403) to ops_manager, workforce, compliance_training, and clinician`
- `confirms /api/finance/kpi has been removed (returns 404)`
- `GET /api/audit is accessible strictly by super_admin`
- `GET /api/auth/users is accessible strictly by super_admin`
- `Xero endpoints are accessible strictly by super_admin`
- `HubSpot endpoints are accessible strictly by super_admin`

---

## 6. Status
**DONE**: Complete clinician leave balance redaction enforced across frontend and backend; mock `/api/finance/kpi` removed; `/api/finance/dashboard` protected by `read:FinanceDashboard`.

---

## 7. Assumptions & Provisional Config
1. **Leave Balance Invariant**: Clinicians must never see entitlement, remaining, taken, accrued, allowance, or carry-over numbers in any JSON response. Only authorized managers (`director`, `finance`, `ops_manager`, `workforce`, `super_admin`) have visibility.
2. **Finance Access Model**: Super Admin access to `/api/finance/dashboard` remains provisional via `FINANCE_DASHBOARD_ROLES` in `backend/config/authConfig.ts` pending final CPS confirmation.
