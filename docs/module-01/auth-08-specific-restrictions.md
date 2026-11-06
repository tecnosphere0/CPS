# AUTH 08: Specific Access Restrictions & Leave Balance Redaction

## 1. Specification Requirement
- **Requirement ID**: AUTH 08 Specific access restrictions
- **Source**: Appendix A Module 01 and Security areas of improvement; SOW 9; Spec Section 5.2 & Section 10
- **Spec Bullets**:
  1. Single permission for Finance Dashboard and KPI reporting covering all endpoints; roles: `director`, `finance`, provisional `super_admin`.
  2. Central leave balance serializer: deep key scan ensuring clinician responses never contain entitlement, balance, remaining, or taken days/hours.
  3. Sensitive administration endpoints (Audit trail, user management, GDPR anonymisation, Xero integration, HubSpot integration) restricted exclusively to `super_admin`.

---

## 2. Implementation Details

| Spec Bullet | Implementation | File & Line References |
| :--- | :--- | :--- |
| **Central Leave Balance Serializer** | Dedicated serializer `sanitizeLeavePayload` recursively performs deep key scan over payloads. Prohibited keys (`balances?`, `leavebalances?`, `annualleavebalance`, `entitlements?`, `annualentitlement`, `totalentitlement`, `remaining`, `remainingdays`, `remaininghours`, `remainingleave`, `takendays`, `takenhours`, `totaltaken`, `allowances?`, `accrued`, `carryover`, `broughtforward`) are omitted whenever the requester role is `clinician`. | [`backend/lib/leaveSerializer.ts`](file:///d:/CPS/cps-intranet/backend/lib/leaveSerializer.ts#L18-L62) |
| **Response Interception Middleware** | Middleware `leaveBalanceRedactionMiddleware` hooks `res.json` across all leave routes to enforce deep redaction centrally. | [`backend/lib/leaveSerializer.ts`](file:///d:/CPS/cps-intranet/backend/lib/leaveSerializer.ts#L64-L77)<br>[`backend/controllers/leaveController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/leaveController.ts#L243-L275) |
| **Finance Dashboard & KPI Permission** | Central CASL permission `read:FinanceDashboard` protects `/api/finance/dashboard` and `/api/finance/kpi`. Allowed roles configured via `FINANCE_DASHBOARD_ROLES = ["director", "finance", "super_admin"]`. Operations managers, clinicians, workforce, and compliance training roles receive HTTP 403 Forbidden. | [`backend/server.ts`](file:///d:/CPS/cps-intranet/backend/server.ts#L217-L245)<br>[`backend/config/authConfig.ts`](file:///d:/CPS/cps-intranet/backend/config/authConfig.ts#L5-L10)<br>[`backend/lib/permissions.ts`](file:///d:/CPS/cps-intranet/backend/lib/permissions.ts#L150-L158) |
| **Administrative Segregation** | Audit logs (`/api/audit`), user management (`/api/auth/users`), Xero integration (`/api/xero`), and HubSpot integration (`/api/hubspot`) restricted strictly to `super_admin` via `allowRoles("super_admin")`. | [`backend/routes/auditRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/auditRoutes.ts)<br>[`backend/routes/authRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/authRoutes.ts)<br>[`backend/routes/xeroRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/xeroRoutes.ts)<br>[`backend/integrations/hubspot/hubspot.routes.ts`](file:///d:/CPS/cps-intranet/backend/integrations/hubspot/hubspot.routes.ts) |

---

## 3. Automated Tests
All tests run via Jest + Supertest:
- `shouldIdentify all prohibited keys matching pattern` ([`backend/tests/specificRestrictions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/specificRestrictions.test.ts#L54-L74))
- `should deeply scan and redact nested balances for clinician role` ([`backend/tests/specificRestrictions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/specificRestrictions.test.ts#L76-L121))
- `should preserve full leave payload unredacted for management roles` ([`backend/tests/specificRestrictions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/specificRestrictions.test.ts#L123-L135))
- `should allow director, finance, and super_admin to access /api/finance/dashboard and /api/finance/kpi` ([`backend/tests/specificRestrictions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/specificRestrictions.test.ts#L138-L157))
- `should deny access (403) to ops_manager, workforce, compliance_training, and clinician` ([`backend/tests/specificRestrictions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/specificRestrictions.test.ts#L159-L176))
- `GET /api/audit is accessible strictly by super_admin` ([`backend/tests/specificRestrictions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/specificRestrictions.test.ts#L180-L193))
- `GET /api/auth/users is accessible strictly by super_admin` ([`backend/tests/specificRestrictions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/specificRestrictions.test.ts#L195-L208))
- `Xero endpoints are accessible strictly by super_admin` ([`backend/tests/specificRestrictions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/specificRestrictions.test.ts#L210-L223))
- `HubSpot endpoints are accessible strictly by super_admin` ([`backend/tests/specificRestrictions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/specificRestrictions.test.ts#L225-L238))

---

## 4. Status
**DONE**: Central recursive leave balance serializer implemented, Finance Dashboard and KPI endpoints bound to single CASL permission, and sensitive admin operations strictly segregated.

---

## 5. Assumptions
1. **Leave Balance Invariant**: Clinicians must never see entitlement, remaining, taken, or carry-over numbers in any JSON response. Only authorized managers (`director`, `finance`, `ops_manager`, `workforce`, `super_admin`) have visibility.
2. **Finance Access Model**: Finance Dashboard and KPI reporting share the same permission rule (`read:FinanceDashboard`), provisionally allowing `super_admin` in addition to `director` and `finance`.
3. **Integration Ownership**: External integrations involving third-party credentials and webhook synchronizations (Xero, HubSpot) are treated as system administration functions restricted to `super_admin`.
