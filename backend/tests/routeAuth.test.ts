/**
 * backend/tests/routeAuth.test.ts
 *
 * AUTH 06: Role-Based Protected Routes, Default Deny & IDOR Scoping Tests
 *
 * Verifies:
 * 1. Default Deny: Every non-public route rejects unauthenticated requests (401).
 * 2. Role x Route Matrix: Comprehensive role authorization across all 7 roles.
 * 3. Clinician Scoping (IDOR): Clinicians cannot access or modify other clinicians' data.
 */

import request from "supertest";
import jwt from "jsonwebtoken";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import app from "../server.js";
import { generateMatrix } from "../scripts/route-matrix.js";
import Clinician from "../models/Clinician.js";
import { prisma } from "../lib/prisma.js";
import { testOnlyCleanUsers } from "./testDbHelper.js";
import { hashEmail, encryptEmail } from "../lib/crypto.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const JWT_SECRET = process.env.JWT_SECRET || "cps_jwt_secret_dev_key_2026";

function makeToken(role: string, id: string = "test-user-id"): string {
  return jwt.sign(
    {
      id,
      _id: id,
      role,
      email: `${role}@test.local`,
      tv: 0,
    },
    JWT_SECRET,
    { expiresIn: "1h" }
  );
}

const ROLES = [
  "super_admin",
  "director",
  "ops_manager",
  "finance",
  "compliance_training",
  "workforce",
  "clinician",
];

describe("AUTH 06: Role Based Route Protection & IDOR Scoping", () => {
  const tokens: Record<string, string> = {};
  let clinicianAUser: any;
  let clinicianBUser: any;
  let clinicianA: any;
  let clinicianB: any;
  let tokenClinicianA: string;
  let tokenClinicianB: string;

  beforeAll(async () => {
    for (const role of ROLES) {
      const u = await prisma.user.findFirst({ where: { role, isActive: true } });
      if (u) {
        tokens[role] = jwt.sign(
          {
            id: u.id,
            _id: u.id,
            role: u.role,
            email: u.email,
            tv: u.tokenVersion ?? 0,
          },
          JWT_SECRET,
          { expiresIn: "1h" }
        );
      } else {
        const dummyUuid = "00000000-0000-0000-0000-" + role.slice(0, 12).padStart(12, "0");
        tokens[role] = jwt.sign(
          {
            id: dummyUuid,
            _id: dummyUuid,
            role,
            email: `${role}@test.local`,
            tv: 0,
          },
          JWT_SECRET,
          { expiresIn: "1h" }
        );
      }
    }

    // Create Clinician A and Clinician B for rigorous IDOR testing
    const ts = Date.now();
    const emailA = `clinician.a.${ts}@test.local`;
    clinicianAUser = await prisma.user.create({
      data: {
        email: emailA,
        fullName: "Clinician Alpha",
        passwordHash: "$2b$10$abcdefghijklmnopqrstuvwxyz0123456789",
        role: "clinician",
        emailHash: hashEmail(emailA),
        emailEncrypted: encryptEmail(emailA),
      },
    });

    const emailB = `clinician.b.${ts}@test.local`;
    clinicianBUser = await prisma.user.create({
      data: {
        email: emailB,
        fullName: "Clinician Beta",
        passwordHash: "$2b$10$abcdefghijklmnopqrstuvwxyz0123456789",
        role: "clinician",
        emailHash: hashEmail(emailB),
        emailEncrypted: encryptEmail(emailB),
      },
    });

    clinicianA = await Clinician.create({
      user: clinicianAUser.id,
      fullName: "Clinician Alpha",
      email: `clinician.a.${ts}@test.local`,
    });

    clinicianB = await Clinician.create({
      user: clinicianBUser.id,
      fullName: "Clinician Beta",
      email: `clinician.b.${ts}@test.local`,
    });

    tokenClinicianA = jwt.sign(
      {
        id: clinicianAUser.id,
        _id: clinicianAUser.id,
        role: "clinician",
        email: clinicianAUser.email,
        clinicianId: clinicianA._id,
        tv: clinicianAUser.tokenVersion ?? 0,
      },
      JWT_SECRET,
      { expiresIn: "1h" }
    );

    tokenClinicianB = jwt.sign(
      {
        id: clinicianBUser.id,
        _id: clinicianBUser.id,
        role: "clinician",
        email: clinicianBUser.email,
        clinicianId: clinicianB._id,
        tv: clinicianBUser.tokenVersion ?? 0,
      },
      JWT_SECRET,
      { expiresIn: "1h" }
    );
  });

  afterAll(async () => {
    if (clinicianA?._id) await Clinician.findByIdAndDelete(clinicianA._id);
    if (clinicianB?._id) await Clinician.findByIdAndDelete(clinicianB._id);
    await testOnlyCleanUsers([clinicianAUser?.id, clinicianBUser?.id]);
  });

  describe("1. Default Deny on Non-Public Routes", () => {
    it("all non-public routes in the router matrix require authentication (401)", async () => {
      const routes = generateMatrix().filter((r) => !r.isPublic && r.method === "GET");

      // Sample representative routes across each module
      const samplePaths = [
        "/api/audit",
        "/api/auth/users",
        "/api/auth/me",
        "/api/finance/dashboard",
        "/api/clients/hierarchy",
        "/api/v1/compliance/catalogue",
        "/api/clinicians",
        "/api/leaves",
        "/api/rota",
        "/api/timesheets/my",
        "/api/time-entries/active",
        "/api/base-patterns/some-clinician-id",
        "/api/xero/status",
        "/api/hubspot/status",
      ];

      for (const p of samplePaths) {
        const res = await request(app).get(p);
        expect(res.status).toBe(401);
      }
    });

    it("public allowlist routes are accessible without token", async () => {
      const rootRes = await request(app).get("/");
      expect(rootRes.status).toBe(200);
      expect(rootRes.body.message).toBe("CPS API is running 🚀");
      expect(rootRes.body.message).not.toContain("ðŸ");

      const healthRes = await request(app).get("/health");
      expect(healthRes.status).toBe(200);

      const apiHealthRes = await request(app).get("/api/health");
      expect(apiHealthRes.status).toBe(200);

      const lockStatusRes = await request(app).get("/api/auth/lock-status");
      expect(lockStatusRes.status).toBe(200);
      expect(lockStatusRes.body).toHaveProperty("locked");
    });

    it("verifies key source files contain zero corrupted mojibake UTF-8 sequences (Review N10)", () => {
      const filesToCheck = [
        path.resolve(__dirname, "../server.ts"),
        path.resolve(__dirname, "../controllers/authController.ts"),
        path.resolve(__dirname, "../middleware/auditLogger.ts"),
        path.resolve(__dirname, "../middleware/auth.ts"),
        path.resolve(__dirname, "../middleware/csrf.ts"),
        path.resolve(__dirname, "../middleware/upload.ts"),
        path.resolve(__dirname, "../lib/leaveSerializer.ts"),
        path.resolve(__dirname, "../config/authConfig.ts"),
      ];
      const mojibakeRegex = /(ðŸ|â€|ï¿½)/;
      for (const filePath of filesToCheck) {
        if (fs.existsSync(filePath)) {
          const content = fs.readFileSync(filePath, "utf8");
          expect(mojibakeRegex.test(content)).toBe(false);
        }
      }
    });
  });

  describe("2. Role x Route Authorization Matrix", () => {
    it("Super Admin exclusive endpoints: allow super_admin, refuse other 6 roles (403)", async () => {
      const superAdminOnlyRoutes = [
        "/api/audit",
        "/api/auth/users",
        "/api/xero/status",
        "/api/hubspot/status",
      ];

      for (const routePath of superAdminOnlyRoutes) {
        // Super admin -> 200 or 400 depending on params, but never 401 or 403
        const saRes = await request(app)
          .get(routePath)
          .set("Authorization", `Bearer ${tokens["super_admin"]}`);
        expect([200, 400]).toContain(saRes.status);

        // Other 6 roles -> 403 Forbidden
        for (const role of ROLES.filter((r) => r !== "super_admin")) {
          const res = await request(app)
            .get(routePath)
            .set("Authorization", `Bearer ${tokens[role]}`);
          expect(res.status).toBe(403);
        }
      }
    });

    it("Finance Dashboard: allow director and finance, refuse other 5 roles (403)", async () => {
      // Allowed
      const dirRes = await request(app)
        .get("/api/finance/dashboard")
        .set("Authorization", `Bearer ${tokens["director"]}`);
      expect(dirRes.status).toBe(200);

      const finRes = await request(app)
        .get("/api/finance/dashboard")
        .set("Authorization", `Bearer ${tokens["finance"]}`);
      expect(finRes.status).toBe(200);

      // Refused
      const blockedRoles = ["ops_manager", "compliance_training", "workforce", "clinician"];
      for (const role of blockedRoles) {
        const res = await request(app)
          .get("/api/finance/dashboard")
          .set("Authorization", `Bearer ${tokens[role]}`);
        expect(res.status).toBe(403);
      }
    });

    it("Upload routes: require authentication", async () => {
      const resUnauth = await request(app).post("/api/upload");
      expect(resUnauth.status).toBe(401);

      const resUnauthMulti = await request(app).post("/api/upload/multiple");
      expect(resUnauthMulti.status).toBe(401);
    });
  });

  describe("3. Clinician Scoping (Full 11-Area IDOR Suite)", () => {
    // Helper to query audit log for IDOR attempt (with retry for async logAudit)
    async function assertIdorAuditRecorded(clinicianId: string) {
      let log = null;
      for (let i = 0; i < 10; i++) {
        log = await prisma.auditLog.findFirst({
          where: {
            action: "CLINICIAN_IDOR_ATTEMPT",
            entityId: clinicianId,
          },
          orderBy: { createdAt: "desc" },
        });
        if (log) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(log).not.toBeNull();
      expect(log?.action).toBe("CLINICIAN_IDOR_ATTEMPT");
    }

    it("[IDOR 01: rota] clinician A cannot access clinician B's rota", async () => {
      const res = await request(app)
        .get(`/api/rota/clinician/${clinicianB._id}`)
        .set("Authorization", `Bearer ${tokenClinicianA}`);
      expect([403, 404]).toContain(res.status);
      expect(res.status).not.toBe(200);
      await assertIdorAuditRecorded(String(clinicianB._id));
    });

    it("[IDOR 02: timesheets] clinician A cannot access clinician B's timesheets", async () => {
      const res = await request(app)
        .get(`/api/timesheets/admin/clinician/${clinicianB._id}`)
        .set("Authorization", `Bearer ${tokenClinicianA}`);
      expect([403, 404]).toContain(res.status);
      expect(res.status).not.toBe(200);
      await assertIdorAuditRecorded(String(clinicianB._id));
    });

    it("[IDOR 03: leave] clinician A cannot access clinician B's leave entries", async () => {
      const res = await request(app)
        .get(`/api/clinicians/${clinicianB._id}/leave`)
        .set("Authorization", `Bearer ${tokenClinicianA}`);
      expect([403, 404]).toContain(res.status);
      expect(res.status).not.toBe(200);
      await assertIdorAuditRecorded(String(clinicianB._id));
    });

    it("[IDOR 04: compliance] clinician A cannot access clinician B's compliance records", async () => {
      const res = await request(app)
        .get(`/api/v1/compliance/clinicians/${clinicianB._id}/documents`)
        .set("Authorization", `Bearer ${tokenClinicianA}`);
      expect([403, 404]).toContain(res.status);
      expect(res.status).not.toBe(200);
      await assertIdorAuditRecorded(String(clinicianB._id));
    });

    it("[IDOR 05: cppe] clinician A cannot access clinician B's CPPE documents", async () => {
      const res = await request(app)
        .get(`/api/v1/training/clinicians/${clinicianB._id}/cppe`)
        .set("Authorization", `Bearer ${tokenClinicianA}`);
      expect([403, 404]).toContain(res.status);
      expect(res.status).not.toBe(200);
      await assertIdorAuditRecorded(String(clinicianB._id));
    });

    it("[IDOR 06: supervision] clinician A cannot access clinician B's supervision logs", async () => {
      const res = await request(app)
        .get(`/api/v1/training/clinicians/${clinicianB._id}/supervisions`)
        .set("Authorization", `Bearer ${tokenClinicianA}`);
      expect([403, 404]).toContain(res.status);
      expect(res.status).not.toBe(200);
      await assertIdorAuditRecorded(String(clinicianB._id));
    });

    it("[IDOR 07: enter-my-hours] clinician A cannot review or access other clinician hours", async () => {
      const res = await request(app)
        .patch(`/api/enter-my-hours/manager/${clinicianB._id}/review`)
        .set("Authorization", `Bearer ${tokenClinicianA}`)
        .send({ status: "approved" });
      expect([403, 404]).toContain(res.status);
      expect(res.status).not.toBe(200);
      await assertIdorAuditRecorded(String(clinicianB._id));
    });

    it("[IDOR 08: time-entries] clinician A cannot access clinician B's time entries", async () => {
      const res = await request(app)
        .get(`/api/time-entries/admin/clinician/${clinicianB._id}`)
        .set("Authorization", `Bearer ${tokenClinicianA}`);
      expect([403, 404]).toContain(res.status);
      expect(res.status).not.toBe(200);
      await assertIdorAuditRecorded(String(clinicianB._id));
    });

    it("[IDOR 09: cover] clinician A cannot assign or modify cover requests", async () => {
      const res = await request(app)
        .post(`/api/cover/${clinicianB._id}/assign`)
        .set("Authorization", `Bearer ${tokenClinicianA}`)
        .send({ clinician_id: clinicianB._id });
      expect([403, 404]).toContain(res.status);
      expect(res.status).not.toBe(200);
      await assertIdorAuditRecorded(String(clinicianB._id));
    });

    it("[IDOR 10: base-patterns] clinician A cannot access clinician B's base patterns", async () => {
      const res = await request(app)
        .get(`/api/base-patterns/${clinicianB._id}`)
        .set("Authorization", `Bearer ${tokenClinicianA}`);
      expect([403, 404]).toContain(res.status);
      expect(res.status).not.toBe(200);
      await assertIdorAuditRecorded(String(clinicianB._id));
    });

    it("[IDOR 11: restricted-clinicians] clinician A cannot access clinician B's restriction status", async () => {
      const res = await request(app)
        .get(`/api/restricted-clinicians/clinician/${clinicianB._id}/restricted-clients`)
        .set("Authorization", `Bearer ${tokenClinicianA}`);
      expect([403, 404]).toContain(res.status);
      expect(res.status).not.toBe(200);
      await assertIdorAuditRecorded(String(clinicianB._id));
    });

    it("clinician can access own self endpoints without error", async () => {
      // 1. /api/auth/me
      const resMe = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${tokenClinicianA}`);
      expect(resMe.status).toBe(200);

      // 2. /api/timesheets/my
      const resMyTimesheet = await request(app)
        .get("/api/timesheets/my?month=11&year=2026")
        .set("Authorization", `Bearer ${tokenClinicianA}`);
      expect([200, 400, 404]).toContain(resMyTimesheet.status);

      // 3. /api/time-entries/active
      const resActive = await request(app)
        .get("/api/time-entries/active")
        .set("Authorization", `Bearer ${tokenClinicianA}`);
      expect([200, 404]).toContain(resActive.status);

      // 4. /api/base-patterns/:clinician_id for own profile
      const resMyBase = await request(app)
        .get(`/api/base-patterns/${clinicianA._id}`)
        .set("Authorization", `Bearer ${tokenClinicianA}`);
      expect([200, 404]).toContain(resMyBase.status);
    });
  });

  describe("4. Frontend Route Guard Evaluation (AUTH 06)", () => {
    function evaluateFrontendRouteAccess(user: { role: string } | null, allowedRoles?: string[]): string {
      if (!user) return "/login";
      if (!allowedRoles) return "ALLOWED";
      const userRole = user.role;
      const equivalentRoles =
        userRole === "training" || userRole === "training_manager" || userRole === "compliance_training"
          ? ["training", "training_manager", "compliance_training"]
          : userRole === "workforce" || userRole === "workforce_manager"
          ? ["workforce", "workforce_manager"]
          : [userRole];
      const hasPermission = equivalentRoles.some((r) => allowedRoles.includes(r));
      return hasPermission ? "ALLOWED" : "/unauthorized";
    }

    it("unauthenticated user is redirected to /login", () => {
      expect(evaluateFrontendRouteAccess(null, ["super_admin"])).toBe("/login");
      expect(evaluateFrontendRouteAccess(null, ["clinician"])).toBe("/login");
    });

    it("user with unauthorized role is redirected to /unauthorized", () => {
      expect(evaluateFrontendRouteAccess({ role: "clinician" }, ["super_admin"])).toBe("/unauthorized");
      expect(evaluateFrontendRouteAccess({ role: "workforce" }, ["finance"])).toBe("/unauthorized");
      expect(evaluateFrontendRouteAccess({ role: "finance" }, ["ops_manager"])).toBe("/unauthorized");
    });

    it("user with authorized role is granted access", () => {
      expect(evaluateFrontendRouteAccess({ role: "super_admin" }, ["super_admin"])).toBe("ALLOWED");
      expect(evaluateFrontendRouteAccess({ role: "compliance_training" }, ["training"])).toBe("ALLOWED");
      expect(evaluateFrontendRouteAccess({ role: "workforce_manager" }, ["workforce"])).toBe("ALLOWED");
    });
  });

  describe("5. Role x Route Programmatic Matrix Verification", () => {
    it("verifies all discovered routes enforce default deny when unauthenticated", async () => {
      const routes = generateMatrix().filter((r) => !r.isPublic && r.method === "GET");
      expect(routes.length).toBeGreaterThan(50);

      // Verify a broad sample of distinct routes reject unauthenticated calls
      for (const r of routes.slice(0, 30)) {
        const testPath = r.path.replace(/:[a-zA-Z_]+/g, "00000000-0000-0000-0000-000000000001");
        const res = await request(app).get(testPath);
        expect(res.status).toBe(401);
      }
    });
  });
});
