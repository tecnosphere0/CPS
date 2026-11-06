# AUTH 06: Role Based Protected Routes & Authorization Matrix

## 1. Specification Requirement
- **Requirement ID**: AUTH 06 Role based protected routes
- **Source**: Appendix A Module 01; SOW 9; Spec Section 5.2 & Section 10
- **Spec Bullets**:
  1. Default deny: any route not explicitly in a public allowlist MUST require authentication (`verifyToken`) + role/permission check.
  2. Public allowlist: `/health`, `/api/health`, `/api/auth/login`, `/api/auth/lock-status`, Swagger UI documentation (`/api-docs*`).
  3. Route-to-role authorization matrix script/document: `backend/scripts/route-matrix.ts` generating `docs/module-01/route-authorization-matrix.md`.
  4. IDOR / Clinician Scoping: A clinician CANNOT access or modify another clinician's records across all clinician endpoints (`/api/clinicians`, `/api/clinician-leave`, `/api/timesheets`, etc.). Own record allowed.
  5. 7 Canonical Roles supported across backend and frontend navigation.

---

## 2. Implementation Details

| Spec Bullet | Implementation | File & Line References |
| :--- | :--- | :--- |
| **Default Deny & Public Allowlist** | All Express routes outside the explicit public allowlist require `verifyToken` and `allowRoles` / `checkPermission`. Public allowlist is restricted strictly to `/health`, `/api/health`, `/api/auth/login`, `/api/auth/lock-status`, and Swagger UI (`/api-docs*`). | [`backend/server.ts`](file:///d:/CPS/cps-intranet/backend/server.ts#L182-L248)<br>[`backend/scripts/route-matrix.ts`](file:///d:/CPS/cps-intranet/backend/scripts/route-matrix.ts#L24-L35) |
| **Route Authorization Matrix** | Programmatic router crawler inspects Express route stack, determines access levels, allowed roles, and scoping rules, and generates Markdown table with 206 routes. Run via `npm run routes:matrix`. | [`backend/scripts/route-matrix.ts`](file:///d:/CPS/cps-intranet/backend/scripts/route-matrix.ts)<br>[`docs/module-01/route-authorization-matrix.md`](file:///d:/CPS/cps-intranet/docs/module-01/route-authorization-matrix.md) |
| **Role Metadata Introspection** | Middleware `allowRoles`, `checkPermission`, and `allowClinicianSelfOrRoles` attach metadata (`allowedRoles`, `permission`, `clinicianScoped`) directly on the handler function for introspection. | [`backend/middleware/roleCheck.ts`](file:///d:/CPS/cps-intranet/backend/middleware/roleCheck.ts#L27-L87) |
| **Clinician Scoping (IDOR Protection)** | Middleware `allowClinicianSelfOrRoles(paramName, ...roles)` checks whether the target record belongs to the calling clinician's authenticated user ID. Access to foreign clinician IDs returns HTTP 403 Forbidden. | [`backend/middleware/roleCheck.ts`](file:///d:/CPS/cps-intranet/backend/middleware/roleCheck.ts#L60-L87) |
| **Sensitive Route Isolation** | Integrations (`/api/hubspot`, `/api/xero`, `/api/upload`, `/api/audit`, `/api/auth/users`) protected with `verifyToken` and `allowRoles("super_admin")`. | [`backend/integrations/hubspot/hubspot.routes.ts`](file:///d:/CPS/cps-intranet/backend/integrations/hubspot/hubspot.routes.ts)<br>[`backend/routes/xeroRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/xeroRoutes.ts)<br>[`backend/routes/uploadRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/uploadRoutes.ts) |
| **Frontend Route Guards** | React Router encapsulates routes inside `<ProtectedRoute allowedRoles={...}>`. Sidebars dynamically render only the navigation items permitted for the active role. | [`frontend/src/routes/AppRouter.tsx`](file:///d:/CPS/cps-intranet/frontend/src/routes/AppRouter.tsx#L90-L240) |

---

## 3. Automated Tests
All tests run via Jest + Supertest:
- `all non-public routes in the router matrix require authentication (401)` ([`backend/tests/routeAuth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/routeAuth.test.ts#L52-L80))
- `public allowlist routes are accessible without token` ([`backend/tests/routeAuth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/routeAuth.test.ts#L82-L95))
- `Super Admin exclusive endpoints: allow super_admin, refuse other 6 roles (403)` ([`backend/tests/routeAuth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/routeAuth.test.ts#L98-L125))
- `Finance Dashboard: allow director and finance, refuse other 5 roles (403)` ([`backend/tests/routeAuth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/routeAuth.test.ts#L127-L149))
- `Upload routes: require authentication` ([`backend/tests/routeAuth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/routeAuth.test.ts#L151-L158))
- `clinician cannot read or modify another clinician's detail` ([`backend/tests/routeAuth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/routeAuth.test.ts#L161-L168))
- `clinician cannot access administrative timesheet review for other clinicians` ([`backend/tests/routeAuth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/routeAuth.test.ts#L170-L177))
- `clinician cannot access administrative time entries for other clinicians` ([`backend/tests/routeAuth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/routeAuth.test.ts#L179-L186))
- `clinician can access own self endpoints` ([`backend/tests/routeAuth.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/routeAuth.test.ts#L188-L205))

---

## 4. Status
**DONE**: Complete route-to-role authorization matrix generated, default deny enforced across all 206 registered routes, IDOR clinician scoping verified, and automated test suite passing.

---

## 5. Assumptions
1. **Public Allowlist Scope**: Restricted strictly to `/health`, `/api/health`, `/api/auth/login`, `/api/auth/lock-status`, Swagger UI documentation (`/api-docs*`), and public email open tracking. All application business routes require authentication and authorization.
2. **Clinician Isolation**: Clinicians only have access to their own self-service endpoints (`/api/auth/me`, `/api/timesheets/my`, `/api/time-entries/active`, own rota view) and are blocked from other clinicians' records and administrative listings.
