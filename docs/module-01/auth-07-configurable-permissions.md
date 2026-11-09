# AUTH 07: Configurable Permissions and Dynamic Roles

## 1. Specification Requirement
- **Requirement ID**: AUTH 07 Configurable permissions and roles
- **Source**: Appendix A Module 01; SOW 9; Spec Section 5.2 & Section 10
- **Spec Bullets**:
  1. CASL ability builder reading from database permissions cache with fallback to in-code defaults if DB is unseeded or during bootstrap.
  2. Database schema: `roles` and `role_permissions` tables created via Prisma migration.
  3. Seed 7 canonical roles and their default CASL permissions idempotently.
  4. Super admin API:
     - `GET /api/auth/permissions`: list all roles and their assigned permissions/abilities.
     - `PUT /api/auth/permissions/:roleKey`: update permissions for a role, with Zod validation, audit logging, and cache invalidation.
     - `POST /api/auth/roles`: create a custom role (Module 14 forward compatibility).
     - Self-lockout guard: Super admin cannot remove their own ability to manage permissions or users.
  5. Document design proposal for custom role assignment (Module 14).

---

## 2. Implementation Details

| Spec Bullet | Implementation | File & Line References |
| :--- | :--- | :--- |
| **Database Schema & Migration** | Tables `roles` (`RoleDefinition`) and `role_permissions` (`RolePermission`) created via Prisma migration `20261106120000_roles_and_permissions`. Uses cascade deletion and compound uniqueness on `[role_id, action, subject, inverted]`. | [`backend/prisma/schema.prisma`](file:///d:/CPS/cps-intranet/backend/prisma/schema.prisma#L586-L614)<br>[`backend/prisma/migrations/20261106120000_roles_and_permissions/migration.sql`](file:///d:/CPS/cps-intranet/backend/prisma/migrations/20261106120000_roles_and_permissions/migration.sql) |
| **Idempotent Non-Overwriting Seeder** | `seedDefaultRolesAndPermissions()` idempotently checks the 7 canonical roles (`super_admin`, `director`, `ops_manager`, `finance`, `compliance_training`, `workforce`, `clinician`). If a role has no permissions configured yet (`existing.length === 0`), it populates the canonical default CASL permissions. If permissions already exist, it leaves any changed/custom permissions alone, ensuring administrator customizations are never wiped or reverted. An optional `{ force: true }` parameter allows explicit factory resets. | [`backend/services/rolePermissionService.ts`](file:///d:/CPS/cps-intranet/backend/services/rolePermissionService.ts#L170-L245)<br>[`backend/lib/clinicianLink.ts`](file:///d:/CPS/cps-intranet/backend/lib/clinicianLink.ts#L120-L195) |
| **In-Memory Cache & Distributed Invalidation** | Fast in-memory cache with 5-minute TTL and cross-instance invalidation via DB `updatedAt` tracking on `roles`. Any permission update touches `updatedAt` in the database and local cache via `invalidatePermissionsCache(roleKey)`; other running instances verify `updatedAt` before serving cached permissions and seamlessly reload fresh rules (Review #10). | [`backend/services/rolePermissionService.ts`](file:///d:/CPS/cps-intranet/backend/services/rolePermissionService.ts#L155-L168) |
| **Resilient Failure Handling & Fail Closed** | `getPermissionsForRole()` fails safely: if DB query errors, logs with correlation ID. If a last-known-good cache exists, serves it; otherwise fails closed (throws 500) so callers never receive empty or broken permissions sets (Review #10). `buildAbilityFromRules()` constructs the CASL `MongoAbility`. | [`backend/services/rolePermissionService.ts`](file:///d:/CPS/cps-intranet/backend/services/rolePermissionService.ts#L230-L310) |
| **Super Admin Permissions API** | `GET /api/auth/permissions` lists all roles with permissions; `PUT /api/auth/permissions/:roleKey` atomically replaces rules and logs audit trail. | [`backend/controllers/rolePermissionController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/rolePermissionController.ts)<br>[`backend/routes/authRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/authRoutes.ts) |
| **Self-Lockout Guard** | In `updateRolePermissions`, evaluates the real CASL `Ability` via `buildAbilityFromRules(newPermissions)` and asserts `testAbility.can('manage', 'User')`. Rejects inverted-rule payloads (e.g. `manage all` + `cannot manage all`) that strip management privileges with HTTP 400 Bad Request (AUTH 07 / Review #9). | [`backend/services/rolePermissionService.ts`](file:///d:/CPS/cps-intranet/backend/services/rolePermissionService.ts#L318-L335) |
| **Custom Roles API** | `POST /api/auth/roles` validates role keys with regex `^[a-z0-9_-]+$`, rejects duplicate keys, and persists custom roles with `is_system = false`. | [`backend/services/rolePermissionService.ts`](file:///d:/CPS/cps-intranet/backend/services/rolePermissionService.ts#L380-L425) |

---

## 3. Production Execution Model & Migration Proof

### What Runs the Seeder in Production?
- **Server Startup (`server.ts`)**: Does **not** run the seeder on startup. This prevents server reboot loops from contending on database writes or touching custom permissions.
- **Docker Entrypoint (`docker-entrypoint.sh`)**: Runs `npx prisma migrate deploy` on startup to guarantee the schema and all tables/indexes are present before starting `dist/server.js`. It does not seed application permission rows.
- **Manual / Setup Endpoint**: Super Admin triggers `POST /api/auth/permissions/seed` on demand. Because the seeder checks `existing.length === 0`, it safely populates unseeded roles while leaving customized roles intact. Passing `{ "force": true }` performs an intentional reset.
- **Fallback Guarantee**: In production, if the database is unseeded or temporarily unreachable, `getPermissionsForRole()` immediately falls back to canonical in-code definitions in `CANONICAL_ROLES`, ensuring zero downtime or lockouts during initial rollout.

### Migration Proof on Scratch Database (`cps_migcheck_scratch`)
To verify that all committed migrations can build the database cleanly from zero and match `schema.prisma` with zero drift:
1. Created scratch database `cps_migcheck_scratch` on PostgreSQL.
2. Executed:
   ```bash
   npx prisma migrate deploy
   ```
   **Output**:
   ```text
   4 migrations found in prisma/migrations
   Applying migration `20261105000000_init`
   Applying migration `20261106000000_add_email_hash_and_encrypted`
   Applying migration `20261106120000_roles_and_permissions`
   Applying migration `20261106140000_deactivated_leavers`
   All migrations have been successfully applied.
   ```
3. Executed schema diff against live migrated scratch database:
   ```bash
   npx prisma migrate diff --from-schema-datamodel prisma/schema.prisma --to-schema-datasource prisma/schema.prisma
   ```
   **Output**:
   ```text
   No difference detected.
   ```
4. Dropped scratch database `cps_migcheck_scratch`.

---

## 4. Design Proposal for Custom Role Assignment (Module 14)

### Context & Objective
In Module 01, users have a single canonical `role` enum stored on the `users` table. Module 14 requires flexible enterprise role assignment, including custom roles, multiple role assignments, and department/PCN-scoped roles.

### Proposed Architecture for Module 14
1. **User Role Association Table (`user_roles`)**:
   ```sql
   CREATE TABLE user_roles (
       id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
       user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
       role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
       scope_entity_type VARCHAR(50), -- NULL for global, or 'pcn', 'practice', 'icb'
       scope_entity_id UUID,          -- ID of the scoped organization
       granted_by UUID REFERENCES users(id),
       created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
       CONSTRAINT uq_user_role_scope UNIQUE (user_id, role_id, scope_entity_type, scope_entity_id)
   );
   ```
2. **Backward Compatibility**:
   - `users.role` remains the primary role for legacy compatibility.
   - For users with multiple or custom roles, CASL combines rules from all assigned roles using union:
     ```typescript
     const abilityRules = await Promise.all(userRoleKeys.map(getPermissionsForRole));
     const combinedRules = abilityRules.flat();
     return buildAbilityFromRules(combinedRules);
     ```
3. **Admin UI Experience**:
   - Super admin views user details and selects primary role plus optional secondary/custom roles via a multi-select chip interface.

---

## 4. Automated Tests
All tests run via Jest + Supertest:
- `should seed all 7 canonical roles into roles table` ([`backend/tests/rolePermissions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/rolePermissions.test.ts#L55-L75))
- `should load permissions with in-memory caching and fallback` ([`backend/tests/rolePermissions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/rolePermissions.test.ts#L77-L88))
- `should allow super_admin to list all roles and permissions` ([`backend/tests/rolePermissions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/rolePermissions.test.ts#L91-L106))
- `should refuse non-super_admin roles (403)` ([`backend/tests/rolePermissions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/rolePermissions.test.ts#L108-L120))
- `should update role permissions dynamically and invalidate cache` ([`backend/tests/rolePermissions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/rolePermissions.test.ts#L123-L153))
- `should enforce validation: rejects empty permissions array (400)` ([`backend/tests/rolePermissions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/rolePermissions.test.ts#L155-L165))
- `should prevent super_admin from removing their own critical abilities (400)` ([`backend/tests/rolePermissions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/rolePermissions.test.ts#L168-L186))
- `should allow super_admin to create a custom role with permissions` ([`backend/tests/rolePermissions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/rolePermissions.test.ts#L189-L215))
- `should reject duplicate role key (400)` ([`backend/tests/rolePermissions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/rolePermissions.test.ts#L217-L228))
- `should reject invalid key format (uppercase, spaces) with 400 validation error` ([`backend/tests/rolePermissions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/rolePermissions.test.ts#L230-L242))
- `defineAbilityForUserAsync: handles missing user or missing role safely` ([`backend/tests/rolePermissions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/rolePermissions.test.ts))
- `getPermissionsForRole: normalizes legacy role key 'training' to 'compliance_training'` ([`backend/tests/rolePermissions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/rolePermissions.test.ts))
- `getAllRolesWithPermissions: falls back to CANONICAL_ROLES when DB is empty` ([`backend/tests/rolePermissions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/rolePermissions.test.ts))
- `updateRolePermissions: throws 404 when role does not exist` ([`backend/tests/rolePermissions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/rolePermissions.test.ts))
- `updateRolePermissions: self-lockout allows super_admin if hasManageUser is preserved` ([`backend/tests/rolePermissions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/rolePermissions.test.ts))
- `seedDefaultRolesAndPermissions: seeds empty role when force is false and existing.length === 0` ([`backend/tests/rolePermissions.test.ts`](file:///d:/CPS/cps-intranet/backend/tests/rolePermissions.test.ts))

---

## 5. Status
**DONE**: Prisma models and migration created, canonical roles seeded idempotently, dynamic CASL ability builder with in-code fallback and cache invalidation implemented, Super Admin management endpoints live, and self-lockout guard verified.

---

## 6. Assumptions
1. **Canonical System Roles Protection**: The 7 canonical roles are marked with `is_system: true` and cannot be deleted via the API to prevent breaking core application workflows.
2. **Self-Lockout Invariant**: The Super Admin role must retain at least one rule granting `manage:all` or `manage:User`/`manage:Settings` to prevent permanent administrator lockout.
3. **Dynamic Rule Precedence**: In CASL, explicit inverted rules (`cannot`) take precedence over broad `can("manage", "all")` or `can("read", "all")` rules, allowing precise permission sculpting.
