/**
 * backend/tests/rolePermissions.test.ts
 *
 * AUTH 07: Configurable Permissions and Roles Integration Tests
 *
 * Verifies:
 * 1. Idempotent seeding of 7 canonical roles and their CASL permissions.
 * 2. GET /api/auth/permissions: super_admin only (403 for others).
 * 3. PUT /api/auth/permissions/:roleKey: updates permissions, cache invalidates immediately.
 * 4. Self-Lockout Guard: super_admin cannot strip their own critical management abilities (400).
 * 5. POST /api/auth/roles: creates custom role, enforces lowercase regex, rejects duplicate keys.
 * 6. Dynamic CASL ability: ability builder reflects DB changes dynamically with fallback.
 */

import request from "supertest";
import jwt from "jsonwebtoken";
import { jest } from "@jest/globals";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import {
  seedDefaultRolesAndPermissions,
  getPermissionsForRole,
  defineAbilityForUserAsync,
  invalidatePermissionsCache,
  getAllRolesWithPermissions,
  updateRolePermissions,
  CANONICAL_ROLES,
} from "../services/rolePermissionService.js";

const JWT_SECRET = process.env.JWT_SECRET || "cps_jwt_secret_dev_key_2026";

function makeToken(role: string, id: string = "00000000-0000-0000-0000-000000000001", tv: number = 0): string {
  return jwt.sign(
    {
      id,
      _id: id,
      role,
      email: `${role}@test.local`,
      tv,
    },
    JWT_SECRET,
    { expiresIn: "1h" }
  );
}

describe("AUTH 07: Configurable Permissions & Dynamic Roles", () => {
  let superAdminToken: string;
  let directorToken: string;
  let clinicianToken: string;

  beforeAll(async () => {
    // 1. Seed canonical roles and permissions
    await seedDefaultRolesAndPermissions();

    const saUser = await prisma.user.findFirst({ where: { role: "super_admin" } });
    superAdminToken = saUser ? makeToken("super_admin", saUser.id, saUser.tokenVersion ?? 0) : makeToken("super_admin");

    const dirUser = await prisma.user.findFirst({ where: { role: "director" } });
    directorToken = dirUser ? makeToken("director", dirUser.id, dirUser.tokenVersion ?? 0) : makeToken("director");

    const clinUser = await prisma.user.findFirst({ where: { role: "clinician" } });
    clinicianToken = clinUser ? makeToken("clinician", clinUser.id, clinUser.tokenVersion ?? 0) : makeToken("clinician");
  });

  afterEach(() => {
    invalidatePermissionsCache();
  });

  describe("1. Idempotent Seeding & DB Verification", () => {
    it("should seed all 7 canonical roles into roles table", async () => {
      const roles = await prisma.roleDefinition.findMany({
        include: { permissions: true },
      });

      expect(roles.length).toBeGreaterThanOrEqual(7);

      const roleKeys = roles.map((r) => r.key);
      expect(roleKeys).toContain("super_admin");
      expect(roleKeys).toContain("director");
      expect(roleKeys).toContain("ops_manager");
      expect(roleKeys).toContain("finance");
      expect(roleKeys).toContain("compliance_training");
      expect(roleKeys).toContain("workforce");
      expect(roleKeys).toContain("clinician");

      // Verify re-running seed does not produce duplicate rows
      await seedDefaultRolesAndPermissions();
      const countAfter = await prisma.roleDefinition.count();
      expect(countAfter).toBe(roles.length);
    });

    it("should load permissions with in-memory caching and fallback", async () => {
      const perms1 = await getPermissionsForRole("finance");
      expect(perms1.length).toBeGreaterThan(0);

      // Cached lookup
      const perms2 = await getPermissionsForRole("finance");
      expect(perms2).toEqual(perms1);

      // Unknown role falls back to safe deny
      const unknownPerms = await getPermissionsForRole("non_existent_role");
      expect(unknownPerms).toEqual([{ action: "manage", subject: "all", inverted: true }]);
    });
  });

  describe("2. GET /api/auth/permissions", () => {
    it("should allow super_admin to list all roles and permissions", async () => {
      const res = await request(app)
        .get("/api/auth/permissions")
        .set("Authorization", `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.roles)).toBe(true);
      expect(res.body.roles.length).toBeGreaterThanOrEqual(7);

      const superAdminRole = res.body.roles.find((r: any) => r.key === "super_admin");
      expect(superAdminRole).toBeDefined();
      expect(superAdminRole.permissions.some((p: any) => p.action === "manage" && p.subject === "all")).toBe(true);
    });

    it("should refuse non-super_admin roles (403)", async () => {
      const resDir = await request(app)
        .get("/api/auth/permissions")
        .set("Authorization", `Bearer ${directorToken}`);
      expect(resDir.status).toBe(403);

      const resClin = await request(app)
        .get("/api/auth/permissions")
        .set("Authorization", `Bearer ${clinicianToken}`);
      expect(resClin.status).toBe(403);
    });
  });

  describe("3. PUT /api/auth/permissions/:roleKey", () => {
    it("should update role permissions dynamically and invalidate cache", async () => {
      // 1. Initial workforce ability: cannot read FinanceDashboard
      const initialAbility = await defineAbilityForUserAsync({ role: "workforce" });
      expect(initialAbility.can("read", "FinanceDashboard")).toBe(false);

      // 2. Grant workforce read on FinanceDashboard via API
      const existingRules = await getPermissionsForRole("workforce");
      const updatedRules = [
        ...existingRules.filter((r) => r.subject !== "FinanceDashboard"),
        { action: "read", subject: "FinanceDashboard", inverted: false },
      ];

      const res = await request(app)
        .put("/api/auth/permissions/workforce")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ permissions: updatedRules });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);

      // 3. Dynamic ability immediately reflects DB update
      const updatedAbility = await defineAbilityForUserAsync({ role: "workforce" });
      expect(updatedAbility.can("read", "FinanceDashboard")).toBe(true);

      // 4. AUTH 07 Seeder non-overwrite: re-running seeder does NOT revert custom additions
      await seedDefaultRolesAndPermissions();
      const abilityAfterSeed = await defineAbilityForUserAsync({ role: "workforce" });
      expect(abilityAfterSeed.can("read", "FinanceDashboard")).toBe(true);

      // 5. AUTH 07 Seeder non-overwrite: remove a permission from workforce via API
      const workforceRules = await getPermissionsForRole("workforce");
      const withoutClinician = workforceRules.filter((r) => r.subject !== "Clinician");
      const removeRes = await request(app)
        .put("/api/auth/permissions/workforce")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ permissions: withoutClinician });

      expect(removeRes.status).toBe(200);
      const abilityWithoutClinician = await defineAbilityForUserAsync({ role: "workforce" });
      expect(abilityWithoutClinician.can("manage", "Clinician")).toBe(false);

      // Re-run seeder: canonical defaults must NOT overwrite or revert the removal
      await seedDefaultRolesAndPermissions();
      const abilityAfterSecondSeed = await defineAbilityForUserAsync({ role: "workforce" });
      expect(abilityAfterSecondSeed.can("manage", "Clinician")).toBe(false);

      // 6. Explicit force reset reverts to canonical defaults
      await seedDefaultRolesAndPermissions({ force: true });
      const revertedAbility = await defineAbilityForUserAsync({ role: "workforce" });
      expect(revertedAbility.can("manage", "Clinician")).toBe(true);
      expect(revertedAbility.can("read", "FinanceDashboard")).toBe(false);
    });

    it("should enforce validation: rejects empty permissions array (400)", async () => {
      const res = await request(app)
        .put("/api/auth/permissions/workforce")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ permissions: [] });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain("validation");
    });
  });

  describe("4. Self-Lockout Guard (AUTH 07)", () => {
    it("should prevent super_admin from removing their own critical abilities (400)", async () => {
      // Attempt to strip all permissions from super_admin
      const res = await request(app)
        .put("/api/auth/permissions/super_admin")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({
          permissions: [
            { action: "read", subject: "Shift", inverted: false },
          ],
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain("Self-lockout guard");

      // Verify super_admin still has manage all
      const saAbility = await defineAbilityForUserAsync({ role: "super_admin" });
      expect(saAbility.can("manage", "all")).toBe(true);
    });

    it("should reject inverted rules that strip manage permissions even if .some() would have matched (AUTH 07 / Review #9)", async () => {
      const res = await request(app)
        .put("/api/auth/permissions/super_admin")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({
          permissions: [
            { action: "manage", subject: "all", inverted: false },
            { action: "manage", subject: "all", inverted: true },
          ],
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain("Self-lockout guard");

      // Verify super_admin still has manage all
      const saAbility = await defineAbilityForUserAsync({ role: "super_admin" });
      expect(saAbility.can("manage", "all")).toBe(true);
    });
  });

  describe("5. POST /api/auth/roles (Custom Roles - Module 14)", () => {
    const testCustomRoleKey = `custom_auditor_${Date.now()}`;

    afterAll(async () => {
      await prisma.roleDefinition.deleteMany({ where: { key: { startsWith: "custom_auditor_" } } });
    });

    it("should allow super_admin to create a custom role with permissions", async () => {
      const res = await request(app)
        .post("/api/auth/roles")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({
          key: testCustomRoleKey,
          name: "Custom Compliance Auditor",
          description: "Temporary auditor role for external inspections",
          permissions: [
            { action: "read", subject: "Compliance", inverted: false },
            { action: "read", subject: "AuditLog", inverted: false },
          ],
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.role.key).toBe(testCustomRoleKey);
      expect(res.body.role.isSystem).toBe(false);

      // Verify ability works for custom role
      const ability = await defineAbilityForUserAsync({ role: testCustomRoleKey });
      expect(ability.can("read", "Compliance")).toBe(true);
      expect(ability.can("read", "AuditLog")).toBe(true);
      expect(ability.can("manage", "User")).toBe(false);
    });

    it("should reject duplicate role key (400)", async () => {
      const res = await request(app)
        .post("/api/auth/roles")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({
          key: testCustomRoleKey,
          name: "Duplicate Key",
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain("already exists");
    });

    it("should reject invalid key format (uppercase, spaces) with 400 validation error", async () => {
      const res = await request(app)
        .post("/api/auth/roles")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({
          key: "INVALID ROLE KEY!",
          name: "Invalid Key Test",
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain("validation");
    });
  });

  describe("6. Edge Cases & Branch Coverage (AUTH 07)", () => {
    it("defineAbilityForUserAsync: handles missing user or missing role safely", async () => {
      const abilityNoUser = await defineAbilityForUserAsync(undefined);
      expect(abilityNoUser.can("manage", "all")).toBe(false);

      const abilityNoRole = await defineAbilityForUserAsync({} as any);
      expect(abilityNoRole.can("manage", "all")).toBe(false);
    });

    it("getPermissionsForRole: normalizes legacy role key 'training' to 'compliance_training'", async () => {
      const perms = await getPermissionsForRole("training");
      expect(perms.length).toBeGreaterThan(0);
      expect(perms.some((p) => p.subject === "Compliance")).toBe(true);
    });

    it("getAllRolesWithPermissions: falls back to CANONICAL_ROLES when DB is empty", async () => {
      const spy = jest.spyOn(prisma.roleDefinition, "findMany").mockResolvedValueOnce([] as any);
      const roles = await getAllRolesWithPermissions();
      expect(roles).toEqual(CANONICAL_ROLES);
      spy.mockRestore();
    });

    it("updateRolePermissions: throws 404 when role does not exist", async () => {
      await expect(
        updateRolePermissions("non_existent_xyz", [{ action: "read", subject: "AuditLog" }])
      ).rejects.toMatchObject({ statusCode: 404 });
    });

    it("updateRolePermissions: self-lockout allows super_admin if hasManageUser is preserved", async () => {
      const updated = await updateRolePermissions(
        "super_admin",
        [{ action: "manage", subject: "User", inverted: false }],
        { user: { id: "mock-sa" }, ip: "127.0.0.1" } as any
      );
      expect(updated).toBeDefined();

      // Restore full manage all for super_admin
      await updateRolePermissions("super_admin", [
        { action: "manage", subject: "all", inverted: false },
      ]);
    });

    it("seedDefaultRolesAndPermissions: seeds empty role when force is false and existing.length === 0", async () => {
      const orphanRoleKey = `orphan_${Date.now()}`;
      await prisma.roleDefinition.create({
        data: { key: orphanRoleKey, name: "Orphan Role", isSystem: false },
      });

      // Call seedDefaultRolesAndPermissions({ force: false })
      await seedDefaultRolesAndPermissions({ force: false });

      // Clean up
      await prisma.roleDefinition.deleteMany({ where: { key: orphanRoleKey } });
    });

    it("getPermissionsForRole: returns last-known-good cache when DB fails (Review #10)", async () => {
      // 1. Populate cache
      const initialPerms = await getPermissionsForRole("finance");
      expect(initialPerms.length).toBeGreaterThan(0);

      // 2. Mock DB failure on findUnique
      const spy = jest.spyOn(prisma.roleDefinition, "findUnique").mockRejectedValue(new Error("DB connection lost"));

      try {
        const fallbackPerms = await getPermissionsForRole("finance");
        expect(fallbackPerms).toEqual(initialPerms);
      } finally {
        spy.mockRestore();
      }
    });

    it("getPermissionsForRole: fails closed (throws 500) when DB fails and no cache exists (Review #10)", async () => {
      invalidatePermissionsCache();
      const spy = jest.spyOn(prisma.roleDefinition, "findUnique").mockRejectedValue(new Error("DB connection lost"));

      try {
        await expect(getPermissionsForRole("finance")).rejects.toMatchObject({
          statusCode: 500,
          message: expect.stringContaining("Failed to load permissions"),
        });
      } finally {
        spy.mockRestore();
      }
    });

    it("getPermissionsForRole: reloads permissions across instances when DB updatedAt is modified (Review #10)", async () => {
      // 1. Warm cache
      await getPermissionsForRole("finance");

      // 2. Simulate another instance updating the database directly
      const updatedTime = new Date(Date.now() + 10000);
      await prisma.roleDefinition.update({
        where: { key: "finance" },
        data: { updatedAt: updatedTime },
      });

      // 3. Spy on findUnique to confirm it queries the full permissions when updatedAt is newer
      const findUniqueSpy = jest.spyOn(prisma.roleDefinition, "findUnique");
      const perms = await getPermissionsForRole("finance");
      expect(perms.length).toBeGreaterThan(0);
      expect(findUniqueSpy).toHaveBeenCalledWith(expect.objectContaining({
        include: expect.objectContaining({
          permissions: expect.anything(),
        }),
      }));
      findUniqueSpy.mockRestore();
    });
  });

  describe("R2: Stable ordering and inverted cannot rules placement", () => {
    afterEach(async () => {
      // Restore ops_manager to canonical defaults
      await seedDefaultRolesAndPermissions({ force: true });
    });

    it("rules inserted in reverse order (cannot read FinanceDashboard first, read all second) still deny ops_manager; also after delete-and-recreate", async () => {
      const opsRole = await prisma.roleDefinition.findUnique({ where: { key: "ops_manager" } });
      expect(opsRole).toBeTruthy();

      // 1. Delete all permissions for ops_manager
      await prisma.rolePermission.deleteMany({ where: { roleId: opsRole!.id } });
      invalidatePermissionsCache();

      // 2. Insert in reverse order:
      // First: inverted cannot read FinanceDashboard
      await prisma.rolePermission.create({
        data: {
          roleId: opsRole!.id,
          action: "read",
          subject: "FinanceDashboard",
          inverted: true,
          conditions: {},
        },
      });

      // Second: non-inverted read all
      await prisma.rolePermission.create({
        data: {
          roleId: opsRole!.id,
          action: "read",
          subject: "all",
          inverted: false,
          conditions: {},
        },
      });

      invalidatePermissionsCache();

      // Build ability and verify cannot read FinanceDashboard still denies
      const ability = await defineAbilityForUserAsync({ role: "ops_manager" });
      expect(ability.can("read", "Shift")).toBe(true);
      expect(ability.can("read", "FinanceDashboard")).toBe(false);

      // 3. Delete and recreate in reverse order again to ensure persistence & stability
      await prisma.rolePermission.deleteMany({ where: { roleId: opsRole!.id } });
      invalidatePermissionsCache();

      await prisma.rolePermission.create({
        data: {
          roleId: opsRole!.id,
          action: "read",
          subject: "FinanceDashboard",
          inverted: true,
          conditions: {},
        },
      });
      await prisma.rolePermission.create({
        data: {
          roleId: opsRole!.id,
          action: "read",
          subject: "all",
          inverted: false,
          conditions: {},
        },
      });

      invalidatePermissionsCache();
      const abilityRecreated = await defineAbilityForUserAsync({ role: "ops_manager" });
      expect(abilityRecreated.can("read", "Shift")).toBe(true);
      expect(abilityRecreated.can("read", "FinanceDashboard")).toBe(false);
    });
  });
});
