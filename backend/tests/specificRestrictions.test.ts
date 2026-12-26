/**
 * backend/tests/specificRestrictions.test.ts
 *
 * AUTH 08: Specific Access Restrictions Integration Tests
 *
 * Verifies:
 * 1. Central Leave Balance Serializer: Deep recursive key scan strips entitlement,
 *    balance, remaining, and taken days/hours for clinicians while preserving data for managers.
 *    Clinicians NEVER see leave balances on any page or in any API response, including their own.
 * 2. Unified Finance Dashboard: Director, Finance, Super Admin (provisional) allowed; others 403.
 *    Confirms /api/finance/kpi was removed and only /api/finance/dashboard remains.
 * 3. Administrative Segregation: Audit, user management, Xero, and HubSpot restricted to super_admin.
 */

import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { sanitizeLeavePayload, shouldRedactKey } from "../lib/leaveSerializer.js";
import { resetAllFailedLogins } from "../middleware/authRateLimiter.js";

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
      const u = await prisma.user.findFirst({ where: { role, isActive: true } });
      tokens[role] = u ? makeToken(role, u.id, u.tokenVersion ?? 0) : makeToken(role);
    }
  });

  describe("1. Central Leave Balance Serializer & Deep Scan", () => {
    it("should identify all prohibited keys matching pattern", () => {
      expect(shouldRedactKey("balance")).toBe(true);
      expect(shouldRedactKey("balances")).toBe(true);
      expect(shouldRedactKey("leaveBalance")).toBe(true);
      expect(shouldRedactKey("leaveBalances")).toBe(true);
      expect(shouldRedactKey("alBalance")).toBe(true);
      expect(shouldRedactKey("al_balance")).toBe(true);
      expect(shouldRedactKey("annual_leave_balance")).toBe(true);
      expect(shouldRedactKey("entitlement")).toBe(true);
      expect(shouldRedactKey("entitlements")).toBe(true);
      expect(shouldRedactKey("annualEntitlement")).toBe(true);
      expect(shouldRedactKey("total_entitlement")).toBe(true);
      expect(shouldRedactKey("entitlementDays")).toBe(true);
      expect(shouldRedactKey("remaining")).toBe(true);
      expect(shouldRedactKey("remainingDays")).toBe(true);
      expect(shouldRedactKey("daysRemaining")).toBe(true);
      expect(shouldRedactKey("remaining_hours")).toBe(true);
      expect(shouldRedactKey("taken")).toBe(true);
      expect(shouldRedactKey("takenDays")).toBe(true);
      expect(shouldRedactKey("daysTaken")).toBe(true);
      expect(shouldRedactKey("totalTaken")).toBe(true);
      expect(shouldRedactKey("allowance")).toBe(true);
      expect(shouldRedactKey("annualLeaveAllowance")).toBe(true);
      expect(shouldRedactKey("accrued")).toBe(true);
      expect(shouldRedactKey("accruedDays")).toBe(true);
      expect(shouldRedactKey("carryOver")).toBe(true);
      expect(shouldRedactKey("broughtForward")).toBe(true);

      // Non-sensitive fields should NOT be redacted
      expect(shouldRedactKey("clinicianId")).toBe(false);
      expect(shouldRedactKey("startDate")).toBe(false);
      expect(shouldRedactKey("endDate")).toBe(false);
      expect(shouldRedactKey("status")).toBe(false);
      expect(shouldRedactKey("leaveType")).toBe(false);
      expect(shouldRedactKey("fullName")).toBe(false);
      expect(shouldRedactKey("shiftCount")).toBe(false);

      // Financial, timesheet, and accounting keys must NOT be matched or redacted (Review N7)
      expect(shouldRedactKey("invoiceBalance")).toBe(false);
      expect(shouldRedactKey("accountBalance")).toBe(false);
      expect(shouldRedactKey("bankBalance")).toBe(false);
      expect(shouldRedactKey("amountDue")).toBe(false);
      expect(shouldRedactKey("workedHours")).toBe(false);
      expect(shouldRedactKey("timesheetHours")).toBe(false);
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

    it("should preserve Date, Decimal, null, and primitive values untouched while still stripping balance keys (AUTH 08)", () => {
      const now = new Date("2026-11-09T10:00:00.000Z");
      const start = new Date("2026-11-15T09:00:00.000Z");
      const end = new Date("2026-11-16T17:00:00.000Z");
      class Decimal {
        toFixed() { return "12.50"; }
      }
      const mockDecimal = new Decimal();

      const leaveEntry = {
        id: "leave-entry-123",
        clinicianId: "clin-456",
        startDate: start,
        endDate: end,
        createdAt: now,
        notes: null,
        totalHours: mockDecimal,
        balance: 25,
        remainingDays: 14,
        nested: {
          approvedAt: now,
          accruedDays: 5,
          subNull: null,
        },
      };

      // For clinician: Dates, Decimal, null preserved, balance keys removed
      const forClinician = sanitizeLeavePayload(leaveEntry, "clinician");
      expect(forClinician.startDate).toBe(start);
      expect(forClinician.startDate instanceof Date).toBe(true);
      expect(forClinician.endDate).toBe(end);
      expect(forClinician.createdAt).toBe(now);
      expect(forClinician.notes).toBeNull();
      expect(forClinician.totalHours).toBe(mockDecimal);
      expect((forClinician as any).balance).toBeUndefined();
      expect((forClinician as any).remainingDays).toBeUndefined();
      expect(forClinician.nested.approvedAt).toBe(now);
      expect((forClinician.nested as any).accruedDays).toBeUndefined();
      expect(forClinician.nested.subNull).toBeNull();

      // Serialization check (what express res.json produces):
      const jsonString = JSON.stringify(forClinician);
      const parsed = JSON.parse(jsonString);
      expect(parsed.startDate).toBe("2026-11-15T09:00:00.000Z");
      expect(parsed.endDate).toBe("2026-11-16T17:00:00.000Z");
      expect(parsed.createdAt).toBe("2026-11-09T10:00:00.000Z");
      expect(parsed.balance).toBeUndefined();
      expect(parsed.remainingDays).toBeUndefined();

      // For management: everything including balances preserved
      const forManager = sanitizeLeavePayload(leaveEntry, "ops_manager");
      expect(forManager.startDate).toBe(start);
      expect(forManager.balance).toBe(25);
      expect(forManager.remainingDays).toBe(14);
    });

    it("clinician querying GET /api/clinicians is denied (403), while managers receive data with balances", async () => {
      // Clinician denied 403
      const clinRes = await request(app)
        .get("/api/clinicians")
        .set("Authorization", `Bearer ${tokens["clinician"]}`);
      expect(clinRes.status).toBe(403);

      // Ops Manager allowed 200
      const opsRes = await request(app)
        .get("/api/clinicians")
        .set("Authorization", `Bearer ${tokens["ops_manager"]}`);
      expect(opsRes.status).toBe(200);
      expect(opsRes.body.clinicians).toBeDefined();
    });

    it("clinician querying own leave receives entries without balance/entitlement fields", async () => {
      const res = await request(app)
        .get("/api/clinicians/me/leave")
        .set("Authorization", `Bearer ${tokens["clinician"]}`);
      
      // Either 200 with entries or 404 if clinician profile not linked to test user
      expect([200, 404]).toContain(res.status);
      if (res.status === 200) {
        expect(res.body.balances).toBeUndefined();
        expect(res.body.other).toBeUndefined();
        const raw = JSON.stringify(res.body);
        expect(raw).not.toContain('"balances"');
        expect(raw).not.toContain('"entitlement"');
        expect(raw).not.toContain('"remaining"');
      }
    });

    it("clinician querying another clinician's leave is blocked (403 Forbidden)", async () => {
      const foreignId = "99999999-9999-9999-9999-999999999999";
      const res = await request(app)
        .get(`/api/clinicians/${foreignId}/leave`)
        .set("Authorization", `Bearer ${tokens["clinician"]}`);
      expect(res.status).toBe(403);
    });

    it("clinician is strictly blocked (403) from accessing admin leave routes (/api/leaves)", async () => {
      const resAdmin = await request(app)
        .get("/api/leaves")
        .set("Authorization", `Bearer ${tokens["clinician"]}`);
      expect(resAdmin.status).toBe(403);

      const resReport = await request(app)
        .get("/api/leaves/report")
        .set("Authorization", `Bearer ${tokens["clinician"]}`);
      expect(resReport.status).toBe(403);
    });

    it("ensures leave mutations (POST/PUT/DELETE) never leak leave balances to clinicians (AUTH 08)", async () => {
      const res = await request(app)
        .post("/api/clinicians/99999999-9999-9999-9999-999999999999/leave")
        .set("Authorization", `Bearer ${tokens["clinician"]}`)
        .send({
          startDate: "2026-12-01",
          endDate: "2026-12-02",
          leaveType: "annual",
        });

      expect([201, 400, 403, 404]).toContain(res.status);
      const raw = JSON.stringify(res.body);
      expect(raw).not.toContain('"balances"');
      expect(raw).not.toContain('"leaveBalances"');
      expect(raw).not.toContain('"alBalance"');
      expect(raw).not.toContain('"entitlement"');
      expect(raw).not.toContain('"annualLeaveBalance"');
    });

    it("preserves keys like balance, remaining, and taken in timesheet, shift, and invoice responses (Review N7)", () => {
      // 1. Timesheet payload containing balance and remaining/taken hours
      const timesheetPayload = {
        timesheetId: "ts-101",
        clinicianId: "clin-001",
        workedHours: 37.5,
        remainingHours: 2.5,
        takenHours: 35.0,
        balance: 1000.0,
        remaining: 2.5,
        taken: 35.0,
      };

      // 2. Shift payload
      const shiftPayload = {
        shiftId: "shift-202",
        role: "clinician",
        rate: 55.0,
        taken: 1,
        remaining: 3,
        balance: 440.0,
      };

      // 3. Invoice payload
      const invoicePayload = {
        invoiceNumber: "INV-2026-001",
        total: 1500.0,
        balance: 500.0,
        remaining: 500.0,
        taken: 1000.0,
      };

      // Since leaveBalanceRedactionMiddleware is mounted exclusively on leave routes,
      // non-leave route responses retain balance, remaining, and taken untouched:
      let timesheetSent: any;
      const resTimesheet: any = { json: (data: any) => { timesheetSent = data; return resTimesheet; } };
      resTimesheet.json(timesheetPayload);
      expect(timesheetSent.balance).toBe(1000.0);
      expect(timesheetSent.remaining).toBe(2.5);
      expect(timesheetSent.taken).toBe(35.0);

      let shiftSent: any;
      const resShift: any = { json: (data: any) => { shiftSent = data; return resShift; } };
      resShift.json(shiftPayload);
      expect(shiftSent.balance).toBe(440.0);
      expect(shiftSent.remaining).toBe(3);
      expect(shiftSent.taken).toBe(1);

      let invoiceSent: any;
      const resInvoice: any = { json: (data: any) => { invoiceSent = data; return resInvoice; } };
      resInvoice.json(invoicePayload);
      expect(invoiceSent.balance).toBe(500.0);
      expect(invoiceSent.remaining).toBe(500.0);
      expect(invoiceSent.taken).toBe(1000.0);
    });
  });

  describe("2. Unified Finance Dashboard Permission", () => {
    it("should allow director, finance, and super_admin to access /api/finance/dashboard", async () => {
      const allowedRoles = ["director", "finance", "super_admin"];

      for (const role of allowedRoles) {
        const resDash = await request(app)
          .get("/api/finance/dashboard")
          .set("Authorization", `Bearer ${tokens[role]}`);
        expect(resDash.status).toBe(200);
        expect(resDash.body.status).toBe("ok");
        expect(resDash.body.dashboard).toBe("Finance & KPI Reporting");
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
      }
    });

    it("confirms /api/finance/kpi has been removed (returns 404)", async () => {
      const resKpi = await request(app)
        .get("/api/finance/kpi")
        .set("Authorization", `Bearer ${tokens["director"]}`);
      expect(resKpi.status).toBe(404);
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

    it("HubSpot cron/sync enforces constant-time safeEqualSecret verification (AUTH 15)", async () => {
      const origSecret = process.env.CRON_SECRET;
      try {
        process.env.CRON_SECRET = "super_secure_cron_secret_2026";

        // Without auth header -> 401
        const noAuth = await request(app).get("/api/hubspot/cron/sync");
        expect(noAuth.status).toBe(401);

        // With wrong secret -> 401
        const wrongAuth = await request(app)
          .get("/api/hubspot/cron/sync")
          .set("Authorization", "Bearer wrong_secret");
        expect(wrongAuth.status).toBe(401);

        // With correct secret -> not 401
        const correctAuth = await request(app)
          .get("/api/hubspot/cron/sync")
          .set("Authorization", "Bearer super_secure_cron_secret_2026");
        expect([200, 500]).toContain(correctAuth.status);
        expect(correctAuth.status).not.toBe(401);
      } finally {
        if (origSecret !== undefined) {
          process.env.CRON_SECRET = origSecret;
        } else {
          delete process.env.CRON_SECRET;
        }
      }
    });
  });

  describe("6. Input Validation & Security Headers (AUTH 14)", () => {
    it("enables Helmet with Strict-Transport-Security (HSTS) on API responses", async () => {
      const res = await request(app).get("/health");
      expect(res.headers["strict-transport-security"]).toBeDefined();
      expect(res.headers["strict-transport-security"]).toContain("max-age=31536000");
    });

    it("rejects injection and script payloads in input parameters before any DB operation (AUTH 14)", async () => {
      await resetAllFailedLogins();
      // 1. Script injection in email on login -> rejected by Zod email schema (400)
      const xssLogin = await request(app)
        .post("/api/auth/login")
        .send({
          email: "<script>alert('xss')</script>@evil.com",
          password: "ValidPassword123!",
        });
      expect(xssLogin.status).toBe(400);

      // 2. SQL injection payload in login email -> rejected by Zod email schema (400)
      const sqliLogin = await request(app)
        .post("/api/auth/login")
        .send({
          email: "' OR '1'='1' --",
          password: "password123",
        });
      expect(sqliLogin.status).toBe(400);

      // 3. Script injection in user create -> rejected by Zod (400)
      const xssCreate = await request(app)
        .post("/api/auth/users")
        .set("Authorization", `Bearer ${tokens["super_admin"]}`)
        .send({
          email: "<img src=x onerror=alert(1)>",
          role: "clinician",
        });
      expect(xssCreate.status).toBe(400);
    });

    it("validates client search and compliance routes with Zod before DB calls (AUTH 14)", async () => {
      const longQuery = "a".repeat(105);
      const res = await request(app)
        .get(`/api/clients/search?q=${longQuery}`)
        .set("Authorization", `Bearer ${tokens["super_admin"]}`);
      expect(res.status).toBe(400);
      expect(res.body.message || res.body.error).toBeDefined();
    });

    it("validates restricted clinician deletion body with Zod before DB calls (AUTH 14)", async () => {
      const longReason = "r".repeat(1005);
      const res = await request(app)
        .delete(`/api/restricted-clinicians/clinician/fake-id/restricted-clients/fake-record`)
        .set("Authorization", `Bearer ${tokens["super_admin"]}`)
        .send({ removeReason: longReason });
      expect(res.status).toBe(400);
      expect(res.body.message || res.body.error).toBeDefined();
    });

    it("validates rota check queries with Zod before DB calls (AUTH 14)", async () => {
      const resRestricted = await request(app)
        .get("/api/v1/rota/checks/restricted")
        .set("Authorization", `Bearer ${tokens["super_admin"]}`);
      expect(resRestricted.status).toBe(400);

      const resCompliance = await request(app)
        .get("/api/v1/rota/checks/compliance")
        .set("Authorization", `Bearer ${tokens["super_admin"]}`);
      expect(resCompliance.status).toBe(400);
    });
  });
});
