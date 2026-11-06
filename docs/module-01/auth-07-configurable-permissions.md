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
| **Idempotent Seeder** | `seedDefaultRolesAndPermissions()` idempotently resets the 7 canonical roles (`super_admin`, `director`, `ops_manager`, `finance`, `compliance_training`, `workforce`, `clinician`) and their granular CASL permissions by deleting previous canonical assignments and re-creating them fresh. Also enhances clinician linking to support both PostgreSQL native user accounts and legacy records. | [`backend/services/rolePermissionService.ts`](file:///d:/CPS/cps-intranet/backend/services/rolePermissionService.ts#L170-L215)<br>[`backend/lib/clinicianLink.ts`](file:///d:/CPS/cps-intranet/backend/lib/clinicianLink.ts#L120-L195) |
| **In-Memory Cache & Invalidation** | Fast in-memory cache with 5-minute TTL. Any permission update immediately invalidates the cache via `invalidatePermissionsCache(roleKey)` for real-time policy enforcement without server restarts. | [`backend/services/rolePermissionService.ts`](file:///d:/CPS/cps-intranet/backend/services/rolePermissionService.ts#L155-L168) |
| **Dynamic Ability Builder & In-Code Fallback** | `getPermissionsForRole()` queries the cached DB rules. If the database is unreachable or during bootstrap, seamlessly falls back to canonical in-code rules. `buildAbilityFromRules()` constructs the CASL `MongoAbility`. | [`backend/services/rolePermissionService.ts`](file:///d:/CPS/cps-intranet/backend/services/rolePermissionService.ts#L220-L280) |
| **Super Admin Permissions API** | `GET /api/auth/permissions` lists all roles with permissions; `PUT /api/auth/permissions/:roleKey` atomically replaces rules and logs audit trail. | [`backend/controllers/rolePermissionController.ts`](file:///d:/CPS/cps-intranet/backend/controllers/rolePermissionController.ts)<br>[`backend/routes/authRoutes.ts`](file:///d:/CPS/cps-intranet/backend/routes/authRoutes.ts) |
| **Self-Lockout Guard** | In `updateRolePermissions`, prevents `super_admin` from stripping their own `manage:all` or `manage:User` permissions, returning HTTP 400 Bad Request with an audit warning. | [`backend/services/rolePermissionService.ts`](file:///d:/CPS/cps-intranet/backend/services/rolePermissionService.ts#L318-L335) |
| **Custom Roles API** | `POST /api/auth/roles` validates role keys with regex `^[a-z0-9_-]+$`, rejects duplicate keys, and persists custom roles with `is_system = false`. | [`backend/services/rolePermissionService.ts`](file:///d:/CPS/cps-intranet/backend/services/rolePermissionService.ts#L380-L425) |

---

## 3. Design Proposal for Custom Role Assignment (Module 14)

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

---

## 5. Status
**DONE**: Prisma models and migration created, canonical roles seeded idempotently, dynamic CASL ability builder with in-code fallback and cache invalidation implemented, Super Admin management endpoints live, and self-lockout guard verified.

---

## 6. Assumptions
1. **Canonical System Roles Protection**: The 7 canonical roles are marked with `is_system: true` and cannot be deleted via the API to prevent breaking core application workflows.
2. **Self-Lockout Invariant**: The Super Admin role must retain at least one rule granting `manage:all` or `manage:User`/`manage:Settings` to prevent permanent administrator lockout.
3. **Dynamic Rule Precedence**: In CASL, explicit inverted rules (`cannot`) take precedence over broad `can("manage", "all")` or `can("read", "all")` rules, allowing precise permission sculpting.
