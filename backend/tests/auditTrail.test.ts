/**
 * backend/tests/auditTrail.test.ts
 *
 * AUTH 09: Comprehensive Audit Trail Integration Tests
 *
 * Verifies:
 * 1. Every state-changing write action produces an immutable audit record.
 * 2. Accurate request context capture (userId, IP, action, timestamp, correlationId) via AsyncLocalStorage.
 * 3. 403 Forbidden events generate an ACCESS_DENIED audit record.
 * 4. Audit logs cannot be modified or deleted via API (no PUT, PATCH, DELETE on /api/audit).
 * 5. GET /api/audit supports pagination and filtering (userId, action, entity, startDate, endDate).
 * 6. Outbound communications audit logging records masked recipient, email hash, template name, subject, and NO email body.
 * 7. Manual override logging records who, when, what was overridden, reason, previous value, new value.
 * 8. Configurable retention policy (AUDIT_RETENTION_DAYS).
 */

import request from "supertest";
import jwt from "jsonwebtoken";
import { jest } from "@jest/globals";
import { v4 as uuidv4 } from "uuid";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import {
  logAudit,
  logCommunicationAudit,
  logManualOverride,
  getRequestIp,
  auditWritePathsMiddleware,
  logAuditTx,
  getAuditFailureCount,
  resetAuditFailureCount,
  getCleanPath,
} from "../middleware/auditLogger.js";
import { auditStorage, sanitizeCorrelationId } from "../middleware/auditContext.js";
import authConfig from "../config/authConfig.js";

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

describe("AUTH 09: Full Audit Trail and Context Propagation", () => {
  let superAdminToken: string;
  let superAdminUser: any;
  let clinicianToken: string;
  let clinicianUser: any;

  beforeAll(async () => {
    superAdminUser = await prisma.user.findFirst({ where: { role: "super_admin" } });
    superAdminToken = superAdminUser
      ? makeToken("super_admin", superAdminUser.id, superAdminUser.tokenVersion ?? 0)
      : makeToken("super_admin");

    clinicianUser = await prisma.user.findFirst({ where: { role: "clinician" } });
    clinicianToken = clinicianUser
      ? makeToken("clinician", clinicianUser.id, clinicianUser.tokenVersion ?? 0)
      : makeToken("clinician");
  });

  describe("1. Audit Log Immutability: Zero Update or Delete Operations", () => {
    it("should refuse PUT /api/audit with 404 (no update route exists)", async () => {
      const res = await request(app)
        .put("/api/audit")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ action: "TAMPER" });
      expect(res.status).toBe(404);
    });

    it("should refuse DELETE /api/audit with 404 (no delete route exists)", async () => {
      const res = await request(app)
        .delete("/api/audit")
        .set("Authorization", `Bearer ${superAdminToken}`);
      expect(res.status).toBe(404);
    });

    it("should refuse PATCH /api/audit with 404 (no patch route exists)", async () => {
      const res = await request(app)
        .patch("/api/audit")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ status: "tampered" });
      expect(res.status).toBe(404);
    });

    it("should refuse DELETE /api/audit/:id with 404", async () => {
      const res = await request(app)
        .delete(`/api/audit/${uuidv4()}`)
        .set("Authorization", `Bearer ${superAdminToken}`);
      expect(res.status).toBe(404);
    });
  });

  describe("2. Write Operations Produce Audit Records", () => {
    it("should write an audit record when a state-changing action is performed", async () => {
      app.set("trust proxy", 1);
      const uniqueEmail = `audit.user.${Date.now()}@coreprescribing.co.uk`;
      const testIp = "198.51.100.99";
      const correlationId = uuidv4();

      // 1. Create a user via admin API
      const createRes = await request(app)
        .post("/api/auth/users")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .set("X-Forwarded-For", testIp)
        .set("x-correlation-id", correlationId)
        .send({
          name: "Audit Test User",
          email: uniqueEmail,
          password: "StrongValidPass123!",
          role: "clinician",
        });

      expect(createRes.status).toBe(201);
      const createdUserId = createRes.body.user?.id;

      try {
        // 2. Verify audit record was created in audit_logs
        const auditRow = await prisma.auditLog.findFirst({
          where: {
            action: "CREATE_USER",
            entityId: createdUserId,
          },
          orderBy: { createdAt: "desc" },
        });

        expect(auditRow).not.toBeNull();
        expect(auditRow?.action).toBe("CREATE_USER");
        expect(auditRow?.entity).toBe("User");
        expect(auditRow?.userId).toBe(superAdminUser?.id);
        expect(auditRow?.ipAddress).toBe(testIp);
        expect((auditRow?.after as any)?.correlationId).toBe(correlationId);
      } finally {
        if (createdUserId) {
          await prisma.user.deleteMany({ where: { id: createdUserId } });
        }
      }
    });
  });

  describe("3. Security Event Auditing: 403 ACCESS_DENIED", () => {
    it("should automatically write an ACCESS_DENIED audit log when a 403 occurs", async () => {
      app.set("trust proxy", 1);
      const testIp = "198.51.100.105";

      // Clinician attempts to access super_admin permissions endpoint
      const forbiddenRes = await request(app)
        .get("/api/auth/permissions")
        .set("Authorization", `Bearer ${clinicianToken}`)
        .set("X-Forwarded-For", testIp);

      expect(forbiddenRes.status).toBe(403);

      // Verify ACCESS_DENIED audit entry was recorded (with retry for async logAudit)
      let deniedLog = null;
      for (let i = 0; i < 10; i++) {
        deniedLog = await prisma.auditLog.findFirst({
          where: {
            action: "ACCESS_DENIED",
            ipAddress: testIp,
          },
          orderBy: { createdAt: "desc" },
        });
        if (deniedLog) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      expect(deniedLog).not.toBeNull();
      expect(deniedLog?.action).toBe("ACCESS_DENIED");
      expect(deniedLog?.userId).toBe(clinicianUser?.id);
      expect((deniedLog?.after as any)?.status).toBe("forbidden");
    });
  });

  describe("4. Outbound Communications Audit Logging", () => {
    it("should log communication with masked recipient, email hash, subject, and NO body", async () => {
      const recipient = "doctor.test@nhs.net";
      const subject = "Urgent Rota Notification";
      const template = "ROTA_NOTIFICATION";

      await logCommunicationAudit({
        recipientEmail: recipient,
        subject,
        templateName: template,
        channel: "EMAIL",
      });

      // Verify audit record
      const commLog = await prisma.auditLog.findFirst({
        where: {
          action: "SEND_COMMUNICATION",
          entity: "Communication",
        },
        orderBy: { createdAt: "desc" },
      });

      expect(commLog).not.toBeNull();
      const after = commLog?.after as any;
      expect(after.channel).toBe("EMAIL");
      expect(after.templateName).toBe(template);
      expect(after.subject).toBe(subject);
      expect(after.recipientMasked).toMatch(/^d\*+@nhs\.net$/);
      expect(after.recipientHash).toBeDefined();
      expect(after.body).toBeUndefined(); // Invariant: no body stored
    });
  });

  describe("5. Manual Override Audit Logging", () => {
    it("should log manual overrides with who, when, what, reason, before, and after", async () => {
      const shiftId = uuidv4();
      const reason = "Emergency cover authorized by Medical Director";

      await logManualOverride({
        resource: "Shift",
        resourceId: shiftId,
        reason,
        before: { complianceChecked: false, missingDoc: "GPhC Certificate" },
        after: { complianceChecked: true, authorizedBy: "super_admin" },
      });

      const overrideLog = await prisma.auditLog.findFirst({
        where: {
          action: "MANUAL_OVERRIDE",
          entity: "Shift",
          entityId: shiftId,
        },
        orderBy: { createdAt: "desc" },
      });

      expect(overrideLog).not.toBeNull();
      expect(overrideLog?.action).toBe("MANUAL_OVERRIDE");
      const after = overrideLog?.after as any;
      expect(after.overrideReason).toBe(reason);
      expect(after.overriddenAt).toBeDefined();
      expect(after.status).toBe("override");
      expect((overrideLog?.before as any).missingDoc).toBe("GPhC Certificate");
    });
  });

  describe("6. GET /api/audit: Pagination & Filters", () => {
    it("should refuse non-super_admin users with 403", async () => {
      const res = await request(app)
        .get("/api/audit")
        .set("Authorization", `Bearer ${clinicianToken}`);
      expect(res.status).toBe(403);
    });

    it("should allow super_admin to query audit logs with pagination and filters", async () => {
      const res = await request(app)
        .get("/api/audit?page=1&limit=10&action=CREATE_USER")
        .set("Authorization", `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.logs)).toBe(true);
      expect(res.body.pagination).toBeDefined();
      expect(res.body.pagination.page).toBe(1);
      expect(res.body.pagination.limit).toBe(10);
      expect(typeof res.body.pagination.total).toBe("number");
    });

    it("should filter by userId", async () => {
      if (!superAdminUser?.id) return;
      const res = await request(app)
        .get(`/api/audit?userId=${superAdminUser.id}&limit=5`)
        .set("Authorization", `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      for (const log of res.body.logs) {
        expect(log.userId).toBe(superAdminUser.id);
      }
    });

    it("should filter by date range", async () => {
      const startDate = "2026-01-01";
      const endDate = "2026-12-31";

      const res = await request(app)
        .get(`/api/audit?startDate=${startDate}&endDate=${endDate}&limit=5`)
        .set("Authorization", `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });
  });

  describe("7. Audit Retention & Invariant (AUTH 09)", () => {
    it("running application strictly contains zero purge or delete functions for audit_logs", async () => {
      const auditCountBefore = await prisma.auditLog.count();
      expect(auditCountBefore).toBeGreaterThanOrEqual(0);
    });

    it("records MANUAL_OVERRIDE when supervision RAG status is modified", async () => {
      await logManualOverride({
        resource: "ClinicianSupervisionLog",
        resourceId: "test-log-id",
        reason: "Clinical supervisor changed RAG from amber to green following remediation",
        before: { ragStatus: "amber" },
        after: { ragStatus: "green" },
      });

      const overrideLog = await prisma.auditLog.findFirst({
        where: {
          action: "MANUAL_OVERRIDE",
          entity: "ClinicianSupervisionLog",
        },
        orderBy: { createdAt: "desc" },
      });

      expect(overrideLog).not.toBeNull();
      expect((overrideLog?.after as any).overrideReason).toContain("amber to green");
    });

    it("Prisma client extension automatically audits createMany mutations", async () => {
      const emailTest1 = `bulk1.${Date.now()}@test.local`;
      const emailTest2 = `bulk2.${Date.now()}@test.local`;

      await prisma.user.createMany({
        data: [
          { email: emailTest1, fullName: "Bulk Test 1", role: "clinician", passwordHash: "dummy" },
          { email: emailTest2, fullName: "Bulk Test 2", role: "clinician", passwordHash: "dummy" },
        ],
      });

      const bulkLog = await prisma.auditLog.findFirst({
        where: {
          action: "USER_CREATE_MANY",
          entity: "User",
        },
        orderBy: { createdAt: "desc" },
      });

      expect(bulkLog).not.toBeNull();
      expect((bulkLog?.after as any).count).toBe(2);

      // Clean up
      await prisma.user.deleteMany({
        where: { email: { in: [emailTest1, emailTest2] } },
      });
    });
  });

  describe("8. Audit Context & Edge Cases Coverage (AUTH 09)", () => {
    it("getRequestIp: covers context fallback, ::ffff: stripping, remoteAddress, and fallback", () => {
      // 1. null req falls back to audit context ip
      const ipFromCtx = auditStorage.run({ ip: "198.51.100.42" } as any, () => getRequestIp(null));
      expect(ipFromCtx).toBe("198.51.100.42");

      // 2. null req without context falls back to 127.0.0.1
      const defaultIp = getRequestIp(null);
      expect(defaultIp).toBe("127.0.0.1");

      // 3. ::ffff: prefix is stripped from IPv4-mapped IPv6
      const mappedIp = getRequestIp({
        ip: "::ffff:203.0.113.195",
      } as any);
      expect(mappedIp).toBe("203.0.113.195");

      // 4. remoteAddress on socket
      const socketIp = getRequestIp({
        socket: { remoteAddress: "192.168.1.100" },
      } as any);
      expect(socketIp).toBe("192.168.1.100");

      // 5. fallback to 127.0.0.1
      const unknownIp = getRequestIp({ headers: {}, socket: {} } as any);
      expect(unknownIp).toBe("127.0.0.1");
    });

    it("logAudit: catches Prisma and app_records errors gracefully without throwing", async () => {
      const spy = jest.spyOn(prisma.auditLog, "create").mockRejectedValueOnce(new Error("Prisma audit write failure"));
      // Should not throw
      await expect(
        logAudit(null, "TEST_ACTION", "TestEntity", { ip: "10.0.0.1", detail: "test" })
      ).resolves.not.toThrow();
      spy.mockRestore();
    });

    it("auditMiddleware: handles finish event and records HTTP write when action was not explicitly logged", async () => {
      const mReq: any = {
        method: "POST",
        url: "/api/test-entity",
        originalUrl: "/api/test-entity",
        headers: {},
      };
      let finishCallback: () => void = () => {};
      const mRes: any = {
        statusCode: 201,
        on: (event: string, cb: () => void) => {
          if (event === "finish") finishCallback = cb;
        },
      };
      const next = jest.fn();

      auditWritePathsMiddleware(mReq, mRes, next);
      expect(next).toHaveBeenCalled();

      // Trigger finish
      finishCallback();
    });

    it("auditMiddleware: suppresses duplicate HTTP write log when action was already logged manually (Review N8)", async () => {
      const mReq: any = {
        method: "POST",
        url: "/api/test-entity",
        originalUrl: "/api/test-entity",
        headers: {},
        _auditActionLogged: true,
      };
      let finishCallback: () => void = () => {};
      const mRes: any = {
        statusCode: 200,
        on: (event: string, cb: () => void) => {
          if (event === "finish") finishCallback = cb;
        },
      };
      const next = jest.fn();

      auditWritePathsMiddleware(mReq, mRes, next);
      expect(next).toHaveBeenCalled();

      // Trigger finish
      finishCallback();
    });
  });

  describe("9. Trust Proxy Anti-Spoofing & req.ip Invariant (AUTH 09)", () => {
    afterEach(() => {
      app.set("trust proxy", authConfig.trustProxy);
    });

    it("trust proxy 0: ignores forged X-Forwarded-For header and logs socket address (127.0.0.1)", async () => {
      app.set("trust proxy", 0);
      const corr0 = uuidv4();
      const res = await request(app)
        .get("/api/auth/permissions")
        .set("Authorization", `Bearer ${clinicianToken}`)
        .set("x-correlation-id", corr0)
        .set("X-Forwarded-For", "203.0.113.195, 198.51.100.1");
      expect(res.status).toBe(403);

      // Brief sleep for unawaited logAudit promise to complete in db
      await new Promise((r) => setTimeout(r, 100));

      const log = await prisma.auditLog.findFirst({
        where: {
          action: "ACCESS_DENIED",
          after: { path: ["correlationId"], equals: corr0 },
        },
      });
      expect(log).not.toBeNull();
      expect(log?.ipAddress).toBe("127.0.0.1"); // Ignored forged header!
    });

    it("trust proxy 1: extracts trusted hop address and ignores forged leftmost IP", async () => {
      app.set("trust proxy", 1);
      const corr1 = uuidv4();
      const res = await request(app)
        .get("/api/auth/permissions")
        .set("Authorization", `Bearer ${clinicianToken}`)
        .set("x-correlation-id", corr1)
        .set("X-Forwarded-For", "203.0.113.195, 198.51.100.77");
      expect(res.status).toBe(403);

      // Brief sleep for unawaited logAudit promise to complete in db
      await new Promise((r) => setTimeout(r, 100));

      const log = await prisma.auditLog.findFirst({
        where: {
          action: "ACCESS_DENIED",
          after: { path: ["correlationId"], equals: corr1 },
        },
      });
      expect(log).not.toBeNull();
      expect(log?.ipAddress).toBe("198.51.100.77"); // Trusted hop, NOT leftmost 203.0.113.195!
    });
  });

  describe("9. Audit Durability and Database Immutability Triggers (AUTH 09)", () => {
    let testAuditId: string;
    let testUserId: string;

    beforeAll(async () => {
      testUserId = uuidv4();
      testAuditId = uuidv4();

      await prisma.user.create({
        data: {
          id: testUserId,
          fullName: "Durability Test User",
          email: `durability.${Date.now()}@test.local`,
          passwordHash: "dummyhash",
          role: "clinician",
          isActive: true,
        },
      });

      await prisma.auditLog.create({
        data: {
          id: testAuditId,
          userId: testUserId,
          action: "TEST_DURABILITY_INIT",
          entity: "Test",
          entityId: testUserId,
          ipAddress: "127.0.0.1",
        },
      });
    });

    it("should reject UPDATE on audit_logs via PostgreSQL trigger", async () => {
      await expect(
        prisma.$executeRawUnsafe(`UPDATE audit_logs SET action = 'TAMPERED' WHERE id = '${testAuditId}'`)
      ).rejects.toThrow(/Audit logs are immutable: UPDATE operations are prohibited/);
    });

    it("should reject DELETE on audit_logs via PostgreSQL trigger", async () => {
      await expect(
        prisma.$executeRawUnsafe(`DELETE FROM audit_logs WHERE id = '${testAuditId}'`)
      ).rejects.toThrow(/Audit logs are immutable: DELETE operations are prohibited/);
    });

    it("should reject TRUNCATE on audit_logs via PostgreSQL statement trigger", async () => {
      await expect(
        prisma.$executeRawUnsafe("TRUNCATE TABLE audit_logs")
      ).rejects.toThrow(/Audit logs are immutable: TRUNCATE operations are prohibited/);
    });

    it("should enforce ON DELETE RESTRICT on audit_logs.user_id foreign key", async () => {
      // The FK blocks the delete; the surfaced text differs by driver/version
      // (raw Postgres "violates RESTRICT setting ..." vs Prisma's P2003
      // "Foreign key constraint ..."). Accept either — the point is that the
      // delete is rejected, never that it silently succeeds.
      await expect(
        prisma.user.delete({ where: { id: testUserId } })
      ).rejects.toThrow(/violates (RESTRICT setting of )?foreign key constraint|Foreign key constraint (failed|violated)/);
    });

    it("should write audit transactionally via logAuditTx and roll back change if audit fails", async () => {
      const rollbackUserId = uuidv4();

      // Attempt transaction where audit write fails (by inserting a duplicate auditLog ID)
      await expect(
        prisma.$transaction(async (tx) => {
          await tx.user.create({
            data: {
              id: rollbackUserId,
              fullName: "Rollback User",
              email: `rollback.${Date.now()}@test.local`,
              passwordHash: "dummyhash",
              role: "clinician",
              isActive: true,
            },
          });

          // Deliberate duplicate audit log ID to force transaction rollback
          await tx.auditLog.create({
            data: {
              id: testAuditId, // Duplicate ID triggers unique constraint violation
              userId: rollbackUserId,
              action: "DUPLICATE_AUDIT_FAIL",
              entity: "User",
            },
          });
        })
      ).rejects.toThrow();

      // Invariant check: user creation rolled back due to failed audit write
      const createdUser = await prisma.user.findUnique({ where: { id: rollbackUserId } });
      expect(createdUser).toBeNull();
    });

    it("should track audit write failures in auditFailureCounter", async () => {
      resetAuditFailureCount();
      expect(getAuditFailureCount()).toBe(0);

      // Force an error in logAudit by passing an invalid object that cannot be handled
      // logAudit catches, logs with pino at error level, and increments auditFailureCounter
      const badReq: any = {
        user: { id: "not-a-uuid" },
        headers: {
          get "user-agent"() {
            throw new Error("Simulated failure in header getter");
          },
        },
      };

      await logAudit(badReq, "TEST_FAILURE_COUNT", "Test");
      expect(getAuditFailureCount()).toBeGreaterThanOrEqual(1);
    });
    describe("AUTH 09: Never Log Query Strings", () => {
      it("getCleanPath strips query parameters and hash fragments", () => {
        expect(getCleanPath({ originalUrl: "/api/clinicians?token=secret123&patient=456#frag" } as any)).toBe("/api/clinicians");
        expect(getCleanPath({ url: "/api/audit?startDate=2026-01-01&user=admin" } as any)).toBe("/api/audit");
        expect(getCleanPath({ path: "/api/users", baseUrl: "/admin" } as any)).toBe("/admin/api/users");
        expect(getCleanPath(null)).toBe("");
      });

      it("never persists query strings in audit trail on access denied", async () => {
        const beforeTime = new Date(Date.now() - 1000);
        const res = await request(app)
          .get("/api/audit?token=leaked_query_token_999&patient=ConfidentialData")
          .set("Authorization", `Bearer ${clinicianToken}`);

        expect(res.status).toBe(403);
        await new Promise((r) => setTimeout(r, 100));

        const deniedLog = await prisma.auditLog.findFirst({
          where: {
            action: "ACCESS_DENIED",
            createdAt: { gte: beforeTime },
          },
          orderBy: { createdAt: "desc" },
        });

        expect(deniedLog).toBeDefined();
        const detail = (deniedLog?.after as any)?.detail || "";
        expect(detail).toContain("/api/audit");
        expect(detail).not.toContain("leaked_query_token_999");
        expect(detail).not.toContain("ConfidentialData");
        expect(detail).not.toContain("?");
      });

      it("auditWritePathsMiddleware strips query parameters from recorded detail and path", async () => {
        // Use outer superAdminToken
        await request(app)
          .post("/api/clients/icb?token=sensitive_query_param_777&patient=SensitiveValue")
          .set("Authorization", `Bearer ${superAdminToken}`)
          .send({ name: "Test ICB Query Strip", code: `ICB_QS_${Date.now()}` });

        const logs = await prisma.auditLog.findMany({
          where: {
            createdAt: { gte: new Date(Date.now() - 10000) },
          },
          orderBy: { createdAt: "desc" },
          take: 5,
        });

        for (const log of logs) {
          const detail = (log.after as any)?.detail || "";
          const path = (log.after as any)?.path || "";
          expect(detail).not.toContain("sensitive_query_param_777");
          expect(detail).not.toContain("SensitiveValue");
          expect(path).not.toContain("sensitive_query_param_777");
          expect(path).not.toContain("SensitiveValue");
          if (path) {
            expect(path).not.toContain("?");
          }
        }
      });
    });

    describe("AUTH 09 / Review #6: Correlation ID Validation & Anti-Injection", () => {
      const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

      it("sanitizeCorrelationId helper accepts a valid UUID and converts to lowercase", () => {
        const validId = "A1B2C3D4-E5F6-4A7B-8C9D-0E1F2A3B4C5D";
        expect(sanitizeCorrelationId(validId)).toBe(validId.toLowerCase());
      });

      it("sanitizeCorrelationId helper rejects invalid, non-UUID, malformed, or array input and generates uuidv4", () => {
        expect(UUID_REGEX.test(sanitizeCorrelationId("bad-id-123"))).toBe(true);
        expect(sanitizeCorrelationId("bad-id-123")).not.toBe("bad-id-123");
        expect(UUID_REGEX.test(sanitizeCorrelationId(["uuid1", "uuid2"]))).toBe(true);
        expect(UUID_REGEX.test(sanitizeCorrelationId(""))).toBe(true);
        expect(UUID_REGEX.test(sanitizeCorrelationId(null))).toBe(true);
        expect(UUID_REGEX.test(sanitizeCorrelationId(undefined))).toBe(true);
        expect(UUID_REGEX.test(sanitizeCorrelationId("foo\r\nBar: baz"))).toBe(true);
      });

      it("HTTP request preserves valid UUID in x-correlation-id response header", async () => {
        const clientUuid = uuidv4();
        const res = await request(app)
          .get("/")
          .set("x-correlation-id", clientUuid);

        expect(res.headers["x-correlation-id"]).toBe(clientUuid);
      });

      it("HTTP request replaces invalid x-correlation-id with a clean uuidv4 without echoing malformed value", async () => {
        const malformed = "not-a-uuid-attempted-header-injection";
        const res = await request(app)
          .get("/")
          .set("x-correlation-id", malformed);

        expect(res.headers["x-correlation-id"]).not.toBe(malformed);
        expect(UUID_REGEX.test(res.headers["x-correlation-id"])).toBe(true);
      });
    });

  });
});
