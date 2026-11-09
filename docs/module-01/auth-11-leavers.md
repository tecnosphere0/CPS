# AUTH 11: Deactivating Leavers and Soft-Delete Preservation

## 1. Spec Requirements (Section 5.4: Leavers & GDPR)
When a staff member leaves CPS:
1. **Immediate Revocation of Access:**
   - Account deactivated (`is_active = false`, `deactivated_at = NOW()`, `deactivated_by = actor_id`).
   - Active JWT sessions terminated and immediately rejected.
   - User cannot log in (`403 ACCOUNT_DEACTIVATED`).
2. **Explicit Deactivation Operations (No Misleading DELETE Route):**
   - Soft-deactivation is performed via `PATCH /api/auth/users/:id/deactivate`.
   - The misleading `DELETE /api/auth/users/:id` route is completely removed (returns 404).
   - Hard deletion of user rows is prohibited across application endpoints to preserve foreign key constraints (rotas, timesheets, compliance docs, audit records).
3. **Token Revocation Architecture:**
   - In-memory status cache (`userStatusCache`, TTL 60 seconds) in `backend/middleware/auth.ts`.
   - Token revocation is **immediate (0 ms)** in the current server process via synchronous cache population (`setUserStatusCache(id, false)`).
   - In distributed/multi-process environments (e.g. behind AWS ALB), revocation is guaranteed within **at most 60 seconds** across all processes as the 60s TTL expires and falls back to the database.
4. **Reactivation Support:**
   - Dedicated reactivation endpoint (`PATCH /api/auth/users/:id/reactivate`) clearing deactivation timestamps and restoring active access.

---

## 2. Implementation Details

| Spec Requirement | Implementation File & Line | Description |
| :--- | :--- | :--- |
| **Schema Migration** | [schema.prisma](file:///d:/CPS/cps-intranet/backend/prisma/schema.prisma#L30-L32) <br> [migration.sql](file:///d:/CPS/cps-intranet/backend/prisma/migrations/20261106140000_deactivated_leavers/migration.sql) | Added `deactivatedAt DateTime? @map("deactivated_at")` and `deactivatedBy String? @map("deactivated_by") @db.Uuid` to `users` model. |
| **Token Revocation Cache** | [auth.ts](file:///d:/CPS/cps-intranet/backend/middleware/auth.ts#L16-L65) | In-memory cache `userStatusCache` with 60-second TTL (`USER_STATUS_TTL_MS = 60 * 1000`). Revocation occurs immediately in the local process via `setUserStatusCache(id, false)` and within 60 seconds across distributed processes upon TTL expiry. |
| **Deactivate Endpoint** | [authController.ts](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L470-L515) <br> [authRoutes.ts](file:///d:/CPS/cps-intranet/backend/routes/authRoutes.ts#L435) | `PATCH /api/auth/users/:id/deactivate`: Super Admin only, validated with Zod (`idParamSchema`). Updates `isActive: false`, `deactivatedAt: new Date()`, `deactivatedBy: actorId`; synchronizes linked clinician record; evicts and populates cache; logs audit event `DEACTIVATE_USER`. |
| **Reactivate Endpoint** | [authController.ts](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L517-L560) <br> [authRoutes.ts](file:///d:/CPS/cps-intranet/backend/routes/authRoutes.ts#L436) | `PATCH /api/auth/users/:id/reactivate`: Super Admin only, validated with Zod. Restores `isActive: true`, clears timestamps; re-activates linked clinician record; sets cache to active; logs audit event `REACTIVATE_USER`. |
| **DELETE Route Removal** | [authRoutes.ts](file:///d:/CPS/cps-intranet/backend/routes/authRoutes.ts) | Removed `DELETE /api/auth/users/:id` route completely. Frontend callers moved to `PATCH /api/auth/users/:id/deactivate`. |
| **Self-Targeting & Last Super Admin Protection (Review #11)** | [authController.ts](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L480-L530,L560-L610,L810-L860) | Prevents actors from deactivating, anonymising, or demoting their own super_admin account. Inside an atomic transaction (`prisma.$transaction`), counts remaining active `super_admin` records and rejects with 400 if less than 1 remains. |
| **Frontend Callers** | [auth.service.ts](file:///d:/CPS/cps-intranet/frontend/src/services/api/auth.service.ts#L42-L46) <br> [ManageUsers.tsx](file:///d:/CPS/cps-intranet/frontend/src/pages/super-admin/ManageUsers.tsx#L132-L137) | `authService.deleteUser` and `authService.deactivateUser` invoke `apiClient.patch('/auth/users/${id}/deactivate')`. UI prompt updated to "Deactivate this user?". |

---

## 3. Automated Test Suite

Suite: [backend/tests/leavers.test.ts](file:///d:/CPS/cps-intranet/backend/tests/leavers.test.ts) & [backend/tests/authController.unit.test.ts](file:///d:/CPS/cps-intranet/backend/tests/authController.unit.test.ts):
- `1. Authorization on Deactivate/Reactivate Endpoints`
  - `confirms DELETE /api/auth/users/:id is removed and returns 404`
  - `should refuse non-super_admin users (403)`
- `2. Deactivation Flow`
  - `should allow active user to query /api/auth/me before deactivation`
  - `should deactivate user via PATCH /api/auth/users/:id/deactivate`
  - `should immediately reject existing token of deactivated user (403 AUTH_ACCOUNT_DEACTIVATED)`
  - `should reject login attempts from deactivated user (403 ACCOUNT_DEACTIVATED)`
  - `should preserve all related historical records (compliance docs, clinicians)`
- `3. Reactivation Flow`
  - `should reactivate user via PATCH /api/auth/users/:id/reactivate`
  - `should allow user to log in again after reactivation`
- Unit tests:
  - `deactivateUser: soft-deactivates user to preserve foreign keys (AUTH 11)`
  - `deactivateUser: catch block handles error`

---

## 4. Status & Assumptions

- **Status:** DONE
- **Token Revocation Invariant:** Local process token revocation is instantaneous (0s); across distributed nodes without shared state, token verification rejects leavers within at most 60 seconds (matching spec prompt requirement).
