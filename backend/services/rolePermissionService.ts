/**
 * backend/services/rolePermissionService.ts
 *
 * Configurable Roles & CASL Permissions Service (AUTH 07).
 * Provides:
 * 1. Idempotent seeding of 7 canonical roles and their CASL permissions.
 * 2. In-memory caching with TTL and instant cache invalidation.
 * 3. Fallback to in-code defaults if database is unseeded or during bootstrap.
 * 4. Super Admin management API (get, update, create custom role) with self-lockout guard.
 */

import { AbilityBuilder, createMongoAbility } from "@casl/ability";
import { prisma } from "../lib/prisma.js";
import { Actions, Subjects, AppAbility, AuthUser } from "../lib/permissions.js";
import { logAudit, logAuditTx } from "../middleware/auditLogger.js";
import { Request } from "express";
import { getAuditContext } from "../middleware/auditContext.js";

export interface PermissionRule {
  action: Actions;
  subject: Subjects;
  inverted?: boolean;
  conditions?: Record<string, any>;
}

export interface CanonicalRoleDefinition {
  key: string;
  name: string;
  description: string;
  isSystem: boolean;
  permissions: PermissionRule[];
}

export const CANONICAL_ROLES: CanonicalRoleDefinition[] = [
  {
    key: "super_admin",
    name: "Super Administrator",
    description: "Full platform control, user administration, and system configuration",
    isSystem: true,
    permissions: [{ action: "manage", subject: "all" }],
  },
  {
    key: "director",
    name: "Director",
    description: "High-level operational oversight, finance reporting, and client management",
    isSystem: true,
    permissions: [
      { action: "read", subject: "all" },
      { action: "manage", subject: "Settings" },
      { action: "manage", subject: "Client" },
      { action: "manage", subject: "Practice" },
      { action: "read", subject: "Finance" },
      { action: "read", subject: "FinanceDashboard" },
      { action: "read", subject: "AuditLog" },
      { action: "read", subject: "LeaveBalance" },
      { action: "approve", subject: "Leave" },
    ],
  },
  {
    key: "ops_manager",
    name: "Operations Manager",
    description: "Day-to-day rota management, shift coverage, and clinician scheduling",
    isSystem: true,
    permissions: [
      { action: "read", subject: "all" },
      { action: "manage", subject: "Rota" },
      { action: "manage", subject: "Shift" },
      { action: "manage", subject: "Leave" },
      { action: "read", subject: "LeaveBalance" },
      { action: "manage", subject: "Clinician" },
      { action: "read", subject: "Timesheet" },
      { action: "read", subject: "Compliance" },
      { action: "read", subject: "Client" },
      { action: "read", subject: "Practice" },
      { action: "read", subject: "FinanceDashboard", inverted: true },
      { action: "delete", subject: "User", inverted: true },
    ],
  },
  {
    key: "finance",
    name: "Finance Manager",
    description: "Financial dashboard, invoicing, timesheet verification, and rate cards",
    isSystem: true,
    permissions: [
      { action: "read", subject: "Clinician" },
      { action: "read", subject: "Practice" },
      { action: "read", subject: "Client" },
      { action: "read", subject: "Shift" },
      { action: "manage", subject: "Timesheet" },
      { action: "manage", subject: "TimesheetEntry" },
      { action: "manage", subject: "Finance" },
      { action: "read", subject: "FinanceDashboard" },
      { action: "read", subject: "LeaveBalance" },
      { action: "manage", subject: "Rota", inverted: true },
    ],
  },
  {
    key: "compliance_training",
    name: "Compliance & Training Manager",
    description: "Clinician compliance tracking, document verification, and training logs",
    isSystem: true,
    permissions: [
      { action: "read", subject: "Clinician" },
      { action: "manage", subject: "Compliance" },
      { action: "read", subject: "Practice" },
      { action: "read", subject: "Client" },
      { action: "read", subject: "Shift" },
      { action: "read", subject: "FinanceDashboard", inverted: true },
      { action: "manage", subject: "Finance", inverted: true },
      { action: "read", subject: "LeaveBalance", inverted: true },
    ],
  },
  {
    key: "workforce",
    name: "Workforce Manager",
    description: "Clinician staffing, rota oversight, and leave administration",
    isSystem: true,
    permissions: [
      { action: "read", subject: "all" },
      { action: "manage", subject: "Clinician" },
      { action: "manage", subject: "Shift" },
      { action: "read", subject: "Rota" },
      { action: "manage", subject: "Compliance" },
      { action: "manage", subject: "Leave" },
      { action: "read", subject: "LeaveBalance" },
      { action: "read", subject: "FinanceDashboard", inverted: true },
      { action: "manage", subject: "Finance", inverted: true },
    ],
  },
  {
    key: "clinician",
    name: "Clinician",
    description: "Self-service timesheet entry, clock-in, personal compliance, and leave request",
    isSystem: true,
    permissions: [
      { action: "read", subject: "Shift" },
      { action: "read", subject: "Rota" },
      { action: "manage", subject: "TimesheetEntry" },
      { action: "manage", subject: "Timesheet" },
      { action: "create", subject: "Leave" },
      { action: "read", subject: "Compliance" },
      { action: "read", subject: "LeaveBalance", inverted: true },
      { action: "read", subject: "FinanceDashboard", inverted: true },
      { action: "manage", subject: "User", inverted: true },
      { action: "manage", subject: "Clinician", inverted: true },
      { action: "read", subject: "AuditLog", inverted: true },
    ],
  },
];

// In-memory cache for dynamic role permissions
interface CacheEntry {
  permissions: PermissionRule[];
  cachedAt: number;
  dbUpdatedAt?: number;
}
const permissionsCache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

export function invalidatePermissionsCache(roleKey?: string): void {
  if (roleKey) {
    permissionsCache.delete(roleKey);
  } else {
    permissionsCache.clear();
  }
}

/**
 * Seed canonical roles and permissions idempotently into DB.
 * Preserves administrator customizations: missing rows are inserted on initial seed,
 * but existing permissions are never overwritten or deleted unless options.force = true.
 */
export async function seedDefaultRolesAndPermissions(options: { force?: boolean } = {}): Promise<void> {
  for (const roleDef of CANONICAL_ROLES) {
    const role = await prisma.roleDefinition.upsert({
      where: { key: roleDef.key },
      create: {
        key: roleDef.key,
        name: roleDef.name,
        description: roleDef.description,
        isSystem: roleDef.isSystem,
      },
      update: {
        name: roleDef.name,
        description: roleDef.description,
        isSystem: roleDef.isSystem,
      },
    });

    if (options.force) {
      // Explicit force reset back to canonical factory defaults
      await prisma.rolePermission.deleteMany({
        where: { roleId: role.id },
      });

      for (const p of roleDef.permissions) {
        await prisma.rolePermission.create({
          data: {
            roleId: role.id,
            action: p.action,
            subject: p.subject,
            inverted: Boolean(p.inverted),
            conditions: p.conditions || {},
          },
        });
      }
    } else {
      const existing = await prisma.rolePermission.findMany({
        where: { roleId: role.id },
        orderBy: [{ id: "asc" }],
      });

      // If no permissions exist for this role (fresh install or new role), seed defaults.
      // If permissions already exist, leave any changed / custom permissions alone.
      if (existing.length === 0) {
        for (const p of roleDef.permissions) {
          await prisma.rolePermission.create({
            data: {
              roleId: role.id,
              action: p.action,
              subject: p.subject,
              inverted: Boolean(p.inverted),
              conditions: p.conditions || {},
            },
          });
        }
      }
    }
  }
  invalidatePermissionsCache();
}

/**
 * Load permissions for role with DB cache and in-code fallback
 */
export async function getPermissionsForRole(roleKey: string): Promise<PermissionRule[]> {
  const normalizedKey = roleKey === "training" ? "compliance_training" : roleKey;
  const cached = permissionsCache.get(normalizedKey);

  try {
    // Cross-instance invalidation check (AUTH 07 / Review #10):
    // If we have a cached entry with dbUpdatedAt, verify DB updatedAt hasn't changed.
    if (cached && cached.dbUpdatedAt) {
      const meta = await prisma.roleDefinition.findUnique({
        where: { key: normalizedKey },
        select: { updatedAt: true },
      });

      if (meta && meta.updatedAt && meta.updatedAt.getTime() <= cached.dbUpdatedAt) {
        return cached.permissions;
      }
      // If meta.updatedAt is newer, cache is stale; proceed to reload full permissions below
    }

    const role = await prisma.roleDefinition.findUnique({
      where: { key: normalizedKey },
      include: {
        permissions: {
          orderBy: [
            { inverted: "asc" },
            { action: "asc" },
            { subject: "asc" },
            { id: "asc" },
          ],
        },
      },
    });

    if (role && role.permissions && role.permissions.length > 0) {
      const rules: PermissionRule[] = role.permissions.map((p) => ({
        action: p.action as Actions,
        subject: p.subject as Subjects,
        inverted: p.inverted,
        conditions: (p.conditions as Record<string, any>) || undefined,
      }));

      permissionsCache.set(normalizedKey, {
        permissions: rules,
        cachedAt: Date.now(),
        dbUpdatedAt: role.updatedAt ? role.updatedAt.getTime() : Date.now(),
      });
      return rules;
    }

    if (!role) {
      const fallback = CANONICAL_ROLES.find((r) => r.key === normalizedKey);
      if (fallback) {
        return fallback.permissions;
      }
      return [{ action: "manage" as Actions, subject: "all" as Subjects, inverted: true }];
    }

    // Role exists but permissions empty (fresh unseeded role)
    const fallback = CANONICAL_ROLES.find((r) => r.key === normalizedKey);
    const rules = fallback ? fallback.permissions : [{ action: "manage" as Actions, subject: "all" as Subjects, inverted: true }];
    permissionsCache.set(normalizedKey, {
      permissions: rules,
      cachedAt: Date.now(),
      dbUpdatedAt: role.updatedAt ? role.updatedAt.getTime() : Date.now(),
    });
    return rules;
  } catch (err: any) {
    const auditCtx = getAuditContext();
    const correlationId = auditCtx?.correlationId || "no-correlation-id";
    console.error(
      `[ERROR] [${correlationId}] Failed to load permissions for role '${normalizedKey}' from database:`,
      err?.message || err
    );

    // If a last-known-good cache exists, return it with warning
    if (cached && cached.permissions && cached.permissions.length > 0) {
      console.warn(
        `[WARN] [${correlationId}] Serving last-known-good cached permissions for '${normalizedKey}' due to database error.`
      );
      return cached.permissions;
    }

    // Otherwise fail closed: throw 500 error, never return empty permissions
    const dbError: any = new Error(`Failed to load permissions for role '${normalizedKey}'. Database error.`);
    dbError.statusCode = 500;
    dbError.originalError = err;
    throw dbError;
  }
}

/**
 * Builds CASL MongoAbility from permission rules
 */
export function buildAbilityFromRules(rules: PermissionRule[]): AppAbility {
  const { can, cannot, build } = new AbilityBuilder<AppAbility>(createMongoAbility);

  // In CASL, rules evaluated later take precedence.
  // Inverted (cannot) rules must always be placed AFTER non-inverted (can) rules
  // so that negative exceptions properly restrict broader allow rules (R2).
  const nonInverted = rules.filter((r) => !r.inverted);
  const inverted = rules.filter((r) => r.inverted);

  for (const r of nonInverted) {
    can(r.action, r.subject, r.conditions);
  }

  for (const r of inverted) {
    cannot(r.action, r.subject, r.conditions);
  }

  return build();
}

/**
 * Async CASL ability builder reading dynamic DB permissions
 */
export async function defineAbilityForUserAsync(user?: AuthUser): Promise<AppAbility> {
  if (!user || !user.role) {
    const { cannot, build } = new AbilityBuilder<AppAbility>(createMongoAbility);
    cannot("manage", "all");
    return build();
  }

  const rules = await getPermissionsForRole(user.role);
  return buildAbilityFromRules(rules);
}

/**
 * Super Admin Management: Get all roles and permissions
 */
export async function getAllRolesWithPermissions() {
  const roles = await prisma.roleDefinition.findMany({
    include: {
      permissions: {
        orderBy: [{ subject: "asc" }, { action: "asc" }],
      },
    },
    orderBy: { createdAt: "asc" },
  });

  if (roles.length === 0) {
    // If not yet seeded, return canonical definitions
    return CANONICAL_ROLES;
  }

  return roles;
}

/**
 * Super Admin Management: Update role permissions with self-lockout guard
 */
export async function updateRolePermissions(
  roleKey: string,
  newPermissions: PermissionRule[],
  req?: Request
) {
  const normalizedKey = roleKey === "training" ? "compliance_training" : roleKey;

  // 1. Self-lockout Guard: Super Admin cannot strip their own critical management abilities (AUTH 07 / Review #9)
  if (normalizedKey === "super_admin") {
    const testAbility = buildAbilityFromRules(newPermissions);
    if (!testAbility.can("manage", "User")) {
      const err: any = new Error(
        "Self-lockout guard: Super Administrator cannot remove their own ability to manage permissions or users."
      );
      err.statusCode = 400;
      throw err;
    }
  }

  const role = await prisma.roleDefinition.findUnique({
    where: { key: normalizedKey },
  });

  if (!role) {
    const err: any = new Error(`Role '${normalizedKey}' not found.`);
    err.statusCode = 404;
    throw err;
  }

  // 2. Perform atomic replace of permissions and transactional audit (AUTH 09)
  await prisma.$transaction(async (tx) => {
    await tx.rolePermission.deleteMany({
      where: { roleId: role.id },
    });

    for (const p of newPermissions) {
      await tx.rolePermission.create({
        data: {
          roleId: role.id,
          action: p.action,
          subject: p.subject,
          inverted: Boolean(p.inverted),
          conditions: p.conditions || {},
        },
      });
    }

    // Touch role updatedAt to propagate cache invalidation across distributed instances (AUTH 07 / Review #10)
    await tx.roleDefinition.update({
      where: { id: role.id },
      data: { updatedAt: new Date() },
    });

    if (req) {
      await logAuditTx(tx, req, "UPDATE_ROLE_PERMISSIONS", "RoleDefinition", {
        resourceId: role.id,
        detail: `Updated permissions for role ${role.key}`,
        after: { roleKey: role.key, permissionCount: newPermissions.length },
      });
    }
  });

  // 3. Invalidate cache
  invalidatePermissionsCache(normalizedKey);

  return await prisma.roleDefinition.findUnique({
    where: { id: role.id },
    include: { permissions: true },
  });
}

/**
 * Super Admin Management: Create a custom role (Module 14 forward compatibility)
 */
export async function createCustomRole(
  input: { key: string; name: string; description?: string; permissions?: PermissionRule[] },
  req?: Request
) {
  const existing = await prisma.roleDefinition.findUnique({
    where: { key: input.key },
  });
  if (existing) {
    const err: any = new Error(`Role with key '${input.key}' already exists.`);
    err.statusCode = 400;
    throw err;
  }

  const role = await prisma.$transaction(async (tx) => {
    const createdRole = await tx.roleDefinition.create({
      data: {
        key: input.key,
        name: input.name,
        description: input.description,
        isSystem: false,
      },
    });

    if (input.permissions && input.permissions.length > 0) {
      for (const p of input.permissions) {
        await tx.rolePermission.create({
          data: {
            roleId: createdRole.id,
            action: p.action,
            subject: p.subject,
            inverted: Boolean(p.inverted),
            conditions: p.conditions || {},
          },
        });
      }
    }

    if (req) {
      await logAuditTx(tx, req, "CREATE_ROLE", "RoleDefinition", {
        resourceId: createdRole.id,
        detail: `Created custom role ${createdRole.key}`,
        after: { key: createdRole.key, name: createdRole.name },
      });
    }

    return createdRole;
  });

  invalidatePermissionsCache(input.key);

  return await prisma.roleDefinition.findUnique({
    where: { id: role.id },
    include: { permissions: true },
  });
}
