# AUTH 11: Deactivating Leavers and Soft-Delete Preservation

## 1. Spec Requirements (Section 5.4: Leavers & GDPR)
When a staff member leaves CPS:
1. **Immediate Revocation of Access:**
   - Account deactivated (`is_active = false`, `deactivated_at = NOW()`, `deactivated_by = actor_id`).
   - Active JWT sessions terminated and immediately rejected.
   - User cannot log in (`403 ACCOUNT_DEACTIVATED`).
2. **Data Retention:**
   - Historical rotas, timesheets, compliance records, and audit records remain intact and linked to user ID.
3. **Soft Delete / Invariant:**
   - User marked inactive; hard deletion is prohibited across administrative deletion endpoints to preserve database foreign key integrity and audit trails.
4. **Reactivation Support:**
   - Immediate reactivation path (`PATCH /api/auth/users/:id/reactivate`) clearing deactivation timestamps and restoring active access.

---

## 2. Implementation Details

| Spec Requirement | Implementation File & Line | Description |
| :--- | :--- | :--- |
| **Schema Migration** | [schema.prisma](file:///d:/CPS/cps-intranet/backend/prisma/schema.prisma#L30-L32) <br> [migration.sql](file:///d:/CPS/cps-intranet/backend/prisma/migrations/20261106140000_deactivated_leavers/migration.sql) | Added `deactivatedAt DateTime? @map("deactivated_at")` and `deactivatedBy String? @map("deactivated_by") @db.Uuid` to `users` model. |
| **Immediate Token Rejection** | [auth.ts](file:///d:/CPS/cps-intranet/backend/middleware/auth.ts#L17-L58) | High-performance in-memory cache `userStatusCache` (TTL 60s) with instantaneous cache population on deactivation (`setUserStatusCache(id, false)`), returning `403 AUTH_ACCOUNT_DEACTIVATED` upon incoming requests. |
| **Login Rejection** | [authController.ts](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L225-L232) | Login endpoint checks `user.isActive === false` and returns `403` with code `ACCOUNT_DEACTIVATED`. |
| **Deactivate Endpoint** | [authController.ts](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L515-L557) <br> [authRoutes.ts](file:///d:/CPS/cps-intranet/backend/routes/authRoutes.ts#L439) | `PATCH /api/auth/users/:id/deactivate`: Super Admin only; updates `isActive: false`, `deactivatedAt: new Date()`, `deactivatedBy: actorId`; deactivates linked `clinicians` record; evicts and populates cache; writes audit log. |
| **Reactivate Endpoint** | [authController.ts](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L559-L601) <br> [authRoutes.ts](file:///d:/CPS/cps-intranet/backend/routes/authRoutes.ts#L440) | `PATCH /api/auth/users/:id/reactivate`: Super Admin only; restores `isActive: true`, clears `deactivatedAt` and `deactivatedBy`; re-enables linked clinician record; invalidates cache; writes audit log. |
| **Soft Delete Enforcement** | [authController.ts](file:///d:/CPS/cps-intranet/backend/controllers/authController.ts#L480-L512) | `DELETE /api/auth/users/:id` executes soft-deactivation instead of raw database deletion, preventing cascading delete failures or historical data loss. |

---

## 3. Automated Test Suite

Suite: [backend/tests/leavers.test.ts](file:///d:/CPS/cps-intranet/backend/tests/leavers.test.ts) (8 passing tests):
- `1. Authorization on Deactivate/Reactivate Endpoints`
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

---

## 4. Status & Assumptions

- **Status:** DONE
- **Assumptions & Open Points for CPS:**
  - In-memory status cache TTL is provisionally set to 60 seconds (`USER_STATUS_TTL_MS = 60 * 1000`). Immediate deactivation via the API actively seeds the cache with `isActive = false`, making token rejection instantaneous for the current server process. For multi-node load balanced setups (future AWS deployment), a Redis pub/sub invalidation channel is recommended.
  - Linked clinician profiles in `clinicians` have their `is_active` synchronized upon user deactivation/reactivation.
