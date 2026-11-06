/**
 * backend/tests/specificRestrictions.test.ts
 *
 * AUTH 08: Specific Access Restrictions Integration Tests
 *
 * Verifies:
 * 1. Central Leave Balance Serializer: Deep recursive key scan strips entitlement,
 *    balance, remaining, and taken days/hours for clinicians while preserving data for managers.
 * 2. Shared Finance Dashboard & KPI permission: Director, Finance, Super Admin allowed; others 403.
 * 3. Administrative Segregation: Audit, user management, Xero, and HubSpot restricted to super_admin.
 */

import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { sanitizeLeavePayload, shouldRedactKey } from "../lib/leaveSerializer.js";

const JWT_SECRET = process.env.JWT_SECRET || "cps_jwt_secret_dev_key_2026";

function makeToken(role: string, id: string = "00000000-0000-0000-0000-000000000001"): string {
  return jwt.sign(
    {
      id,
      _id: id,
      role,
      email: `${role}@test.local`,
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

describe("AUTH 08: Specific Access Restrictions", () => {
  const tokens: Record<string, string> = {};

  beforeAll(async () => {
    for (const role of ROLES) {
      const u = await prisma.user.findFirst({ where: { role } });
      tokens[role] = u ? makeToken(role, u.id) : makeToken(role);
    }
  });

  describe("1. Central Leave Balance Serializer & Deep Scan", () => {
    it("shouldIdentify all prohibited keys matching pattern", () => {
      expect(shouldRedactKey("balance")).toBe(true);
      expect(shouldRedactKey("balances")).toBe(true);
      expect(shouldRedactKey("leaveBalance")).toBe(true);
      expect(shouldRedactKey("annual_leave_balance")).toBe(true);
      expect(shouldRedactKey("entitlement")).toBe(true);
      expect(shouldRedactKey("annualEntitlement")).toBe(true);
      expect(shouldRedactKey("total_entitlement")).toBe(true);
      expect(shouldRedactKey("remaining")).toBe(true);
      expect(shouldRedactKey("remainingDays")).toBe(true);
      expect(shouldRedactKey("remaining_hours")).toBe(true);
      expect(shouldRedactKey("takenDays")).toBe(true);
      expect(shouldRedactKey("totalTaken")).toBe(true);
      expect(shouldRedactKey("accrued")).toBe(true);
      expect(shouldRedactKey("carryOver")).toBe(true);

      // Non-sensitive fields should NOT be redacted
      expect(shouldRedactKey("clinicianId")).toBe(false);
      expect(shouldRedactKey("startDate")).toBe(false);
      expect(shouldRedactKey("endDate")).toBe(false);
      expect(shouldRedactKey("status")).toBe(false);
    });

    it("should deeply scan and redact nested balances for clinician role", () => {
      const complexLeavePayload = {
        clinicianId: "test-c1",
        fullName: "Dr. Jane Doe",
        entries: [
          {
            id: "e1",
            startDate: "2026-06-01",
            endDate: "2026-06-05",
            status: "approved",
            days: 5,
          },
        ],
        balances: [
          { contract: "ARRS", entitlement: 30, taken: 10, remaining: 20 },
        ],
        summary: {
          annualLeaveBalance: 20,
          totalEntitlement: 30,
          remainingDays: 20,
          takenDays: 10,
          carryOver: 2,
        },
      };

      // When serialized for clinician:
      const sanitized = sanitizeLeavePayload(complexLeavePayload, "clinician");

      expect(sanitized.clinicianId).toBe("test-c1");
      expect(sanitized.fullName).toBe("Dr. Jane Doe");
      expect(sanitized.entries).toHaveLength(1);
      expect(sanitized.entries[0].status).toBe("approved");

      // Balance fields must be completely absent
      expect((sanitized as any).balances).toBeUndefined();
      expect((sanitized as any).summary.annualLeaveBalance).toBeUndefined();
      expect((sanitized as any).summary.totalEntitlement).toBeUndefined();
      expect((sanitized as any).summary.remainingDays).toBeUndefined();
      expect((sanitized as any).summary.takenDays).toBeUndefined();
      expect((sanitized as any).summary.carryOver).toBeUndefined();

      // JSON string representation must have zero occurrences of forbidden words
      const rawJson = JSON.stringify(sanitized);
      expect(rawJson).not.toContain("annualLeaveBalance");
      expect(rawJson).not.toContain("remainingDays");
      expect(rawJson).not.toContain("totalEntitlement");
    });

    it("should preserve full leave payload unredacted for management roles", () => {
      const complexLeavePayload = {
        clinicianId: "test-c1",
        balances: [{ contract: "ARRS", remaining: 20 }],
        summary: { remainingDays: 20 },
      };

      for (const mgrRole of ["director", "ops_manager", "finance", "workforce", "super_admin"]) {
        const result = sanitizeLeavePayload(complexLeavePayload, mgrRole);
        expect(result.balances).toBeDefined();
        expect(result.summary.remainingDays).toBe(20);
      }
    });
  });

  describe("2. Single Finance Dashboard & KPI Reporting Permission", () => {
    it("should allow director, finance, and super_admin to access /api/finance/dashboard and /api/finance/kpi", async () => {
      const allowedRoles = ["director", "finance", "super_admin"];

      for (const role of allowedRoles) {
        const resDash = await request(app)
          .get("/api/finance/dashboard")
          .set("Authorization", `Bearer ${tokens[role]}`);
        expect(resDash.status).toBe(200);
        expect(resDash.body.status).toBe("ok");

        const resKpi = await request(app)
          .get("/api/finance/kpi")
          .set("Authorization", `Bearer ${tokens[role]}`);
        expect(resKpi.status).toBe(200);
        expect(resKpi.body.kpis).toBeDefined();
      }
    });

    it("should deny access (403) to ops_manager, workforce, compliance_training, and clinician", async () => {
      const deniedRoles = ["ops_manager", "workforce", "compliance_training", "clinician"];

      for (const role of deniedRoles) {
        const resDash = await request(app)
          .get("/api/finance/dashboard")
          .set("Authorization", `Bearer ${tokens[role]}`);
        expect(resDash.status).toBe(403);
        expect(resDash.body.code).toBe("FORBIDDEN");

        const resKpi = await request(app)
          .get("/api/finance/kpi")
          .set("Authorization", `Bearer ${tokens[role]}`);
        expect(resKpi.status).toBe(403);
        expect(resKpi.body.code).toBe("FORBIDDEN");
      }
    });
  });

  describe("3. Administrative Segregation (Super Admin Exclusivity)", () => {
    it("GET /api/audit is accessible strictly by super_admin", async () => {
      const saRes = await request(app)
        .get("/api/audit")
        .set("Authorization", `Bearer ${tokens["super_admin"]}`);
      expect([200, 400]).toContain(saRes.status);

      for (const role of ROLES.filter((r) => r !== "super_admin")) {
        const res = await request(app)
          .get("/api/audit")
          .set("Authorization", `Bearer ${tokens[role]}`);
        expect(res.status).toBe(403);
      }
    });

    it("GET /api/auth/users is accessible strictly by super_admin", async () => {
      const saRes = await request(app)
        .get("/api/auth/users")
        .set("Authorization", `Bearer ${tokens["super_admin"]}`);
      expect(saRes.status).toBe(200);

      for (const role of ROLES.filter((r) => r !== "super_admin")) {
        const res = await request(app)
          .get("/api/auth/users")
          .set("Authorization", `Bearer ${tokens[role]}`);
        expect(res.status).toBe(403);
      }
    });

    it("Xero endpoints are accessible strictly by super_admin", async () => {
      const saRes = await request(app)
        .get("/api/xero/status")
        .set("Authorization", `Bearer ${tokens["super_admin"]}`);
      expect([200, 400, 500]).toContain(saRes.status);
      expect(saRes.status).not.toBe(403);

      for (const role of ROLES.filter((r) => r !== "super_admin")) {
        const res = await request(app)
          .get("/api/xero/status")
          .set("Authorization", `Bearer ${tokens[role]}`);
        expect(res.status).toBe(403);
      }
    });

    it("HubSpot endpoints are accessible strictly by super_admin", async () => {
      const saRes = await request(app)
        .get("/api/hubspot/status")
        .set("Authorization", `Bearer ${tokens["super_admin"]}`);
      expect(saRes.status).toBe(200);

      for (const role of ROLES.filter((r) => r !== "super_admin")) {
        const res = await request(app)
          .get("/api/hubspot/status")
          .set("Authorization", `Bearer ${tokens[role]}`);
        expect(res.status).toBe(403);
      }
    });
  });
});
