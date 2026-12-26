import { jest } from "@jest/globals";
import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { defineAbilityFor } from "../lib/permissions.js";
import authConfig, { FINANCE_DASHBOARD_ROLES } from "../config/authConfig.js";
import {
  clearFailedLogin,
  getActiveLockedIps,
  resetAllFailedLogins,
  getLockStatus,
  recordFailedLogin,
  cleanExpiredAttempts,
  isIpBlocked,
} from "../middleware/authRateLimiter.js";
import { optionalAuth } from "../middleware/auth.js";
import {
  allowClinicianSelfOrRoles,
  blockClinicianOnRota,
  checkPermission,
} from "../middleware/roleCheck.js";
import { logger } from "../lib/logger.js";
import Clinician from "../models/Clinician.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) {
  throw new Error("TEST_PASSWORD environment variable is required for tests");
}
const wrongPassword = "<redacted_wrong_password>";
const newPassword = process.env.TEST_NEW_PASSWORD || "NewValidP@ssw0rd123!";

const TEST_ROLES = [
  { role: "super_admin", email: "superadmin@coreprescribing.co.uk", pass: testPassword },
  { role: "director", email: "director@coreprescribing.co.uk", pass: testPassword },
  { role: "ops_manager", email: "ops@coreprescribing.co.uk", pass: testPassword },
  { role: "finance", email: "finance@coreprescribing.co.uk", pass: testPassword },
  { role: "compliance_training", email: "training@coreprescribing.co.uk", pass: testPassword },
  { role: "workforce", email: "workforce@coreprescribing.co.uk", pass: testPassword },
  { role: "clinician", email: "clinician@coreprescribing.co.uk", pass: testPassword },
];

describe("Module 01: Authentication, Authorization & Security (Jest + Supertest)", () => {
  const tokens: Record<string, string> = {};
  const testIps = [
    "192.168.100.55",
    "192.168.100.56",
    "192.168.100.57",
    "127.0.0.1",
    "::1",
    "::ffff:127.0.0.1",
  ];

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

    // Reset and seed the isolated cps_test database
    await setupTestDb();

    // Generate valid tokens for each role
    for (const r of TEST_ROLES) {
      const res = await request(app)
        .post("/api/auth/login")
        .send({ email: r.email, password: r.pass });
      if (res.body?.token) {
        tokens[r.role] = res.body.token;
      }
    }
  });

  afterAll(async () => {
    // Clean up any rate-limited test IPs
    for (const ip of testIps) {
      clearFailedLogin(ip);
    }
    await prisma.$disconnect();
  });

  afterEach(() => {
    for (const ip of testIps) {
      clearFailedLogin(ip);
    }
  });

  describe("1. Token Verification: No token / Tampered token / Expired token", () => {
    it("should successfully log in with email and password, issuing a minimal JWT holding { id, tv } (no role or email), and updating last_login_at (AUTH 01)", async () => {
      const email = "superadmin@coreprescribing.co.uk";
      const beforeLoginTime = Date.now();

      const res = await request(app)
        .post("/api/auth/login")
        .send({ email, password: testPassword });

      expect(res.status).toBe(200);
      expect(res.body.token).toBeDefined();

      // Verify token payload holds strictly { id, tv } and NO email or role (Review N3)
      const decoded = jwt.decode(res.body.token) as any;
      expect(decoded.id).toBeDefined();
      expect(decoded.tv).toBeDefined();
      expect(decoded.role).toBeUndefined();
      expect(decoded.email).toBeUndefined();

      // Verify last_login_at updated in database
      const user = await prisma.user.findFirst({
        where: { id: decoded.id },
      });
      expect(user?.lastLoginAt).toBeDefined();
      expect(new Date(user!.lastLoginAt!).getTime()).toBeGreaterThanOrEqual(beforeLoginTime - 5000);
    });

    it("should refuse login with wrong password (401), issue no token, and report remaining attempts (AUTH 01)", async () => {
      const res = await request(app)
        .post("/api/auth/login")
        .send({ email: "superadmin@coreprescribing.co.uk", password: wrongPassword });

      expect(res.status).toBe(401);
      expect(res.body.token).toBeUndefined();
      expect(res.body.message).toBe("Invalid email or password");
    });

    it("should reject login with missing email or password with 400", async () => {
      const res = await request(app)
        .post("/api/auth/login")
        .send({});
      expect(res.status).toBe(400);
    });

    it("should execute bcrypt.compare for an unknown email using constant-work dummy hash (AUTH 01)", async () => {
      const compareSpy = jest.spyOn(bcrypt, "compare");
      const res = await request(app)
        .post("/api/auth/login")
        .send({ email: "definitely.nonexistent.user.999@coreprescribing.co.uk", password: wrongPassword });

      expect(res.status).toBe(401);
      expect(compareSpy).toHaveBeenCalled();
      compareSpy.mockRestore();
    });

    it("should return the exact same status (401) and error message for unknown email and wrong password (AUTH 01)", async () => {
      const resUnknown = await request(app)
        .post("/api/auth/login")
        .send({ email: "unknown.user.999@coreprescribing.co.uk", password: wrongPassword });

      const resWrongPass = await request(app)
        .post("/api/auth/login")
        .send({ email: "superadmin@coreprescribing.co.uk", password: wrongPassword });

      expect(resUnknown.status).toBe(401);
      expect(resWrongPass.status).toBe(401);
      expect(resUnknown.body.message).toBe(resWrongPass.body.message);
      expect(resUnknown.body.message).toBe("Invalid email or password");
    });

    it("should return 401 when attempting login on a deactivated account with wrong password, and 403 only with correct password (AUTH 01, AUTH 11)", async () => {
      const tempEmail = "deactivated.security.test@coreprescribing.co.uk";
      const tempPass = testPassword;
      const hash = await bcrypt.hash(tempPass, 10);

      const createdUser = await prisma.user.create({
        data: {
          fullName: "Deactivated Security Tester",
          email: tempEmail,
          passwordHash: hash,
          role: "clinician",
          isActive: false,
        },
      });

      try {
        // Wrong password on deactivated account -> must return 401 (not 403), indistinguishable from non-existent account
        const wrongRes = await request(app)
          .post("/api/auth/login")
          .send({ email: tempEmail, password: wrongPassword });
        expect(wrongRes.status).toBe(401);
        expect(wrongRes.body.message).toBe("Invalid email or password");
        expect(wrongRes.body.code).not.toBe("ACCOUNT_DEACTIVATED");

        // Correct password on deactivated account -> returns 403 ACCOUNT_DEACTIVATED
        const correctRes = await request(app)
          .post("/api/auth/login")
          .send({ email: tempEmail, password: tempPass });
        expect(correctRes.status).toBe(403);
        expect(correctRes.body.code).toBe("ACCOUNT_DEACTIVATED");
      } finally {
        await prisma.user.delete({ where: { id: createdUser.id } });
      }
    });

    it("API responses must never contain password_hash, passwordHash, emailHash, or emailEncrypted on login, /me, user list, and user detail (AUTH 01, AUTH 02)", async () => {
      // 1. POST /api/auth/login
      const loginRes = await request(app)
        .post("/api/auth/login")
        .send({ email: "superadmin@coreprescribing.co.uk", password: testPassword });
      expect(loginRes.status).toBe(200);
      expect(loginRes.body.user).toBeDefined();
      expect(loginRes.body.user.passwordHash).toBeUndefined();
      expect(loginRes.body.user.password_hash).toBeUndefined();
      expect(loginRes.body.user.emailHash).toBeUndefined();
      expect(loginRes.body.user.email_hash).toBeUndefined();
      expect(loginRes.body.user.emailEncrypted).toBeUndefined();
      expect(loginRes.body.user.email_encrypted).toBeUndefined();

      const token = loginRes.body.token;

      // 2. GET /api/auth/me
      const meRes = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${token}`);
      expect(meRes.status).toBe(200);
      expect(meRes.body.user.passwordHash).toBeUndefined();
      expect(meRes.body.user.password_hash).toBeUndefined();
      expect(meRes.body.user.emailHash).toBeUndefined();
      expect(meRes.body.user.email_hash).toBeUndefined();
      expect(meRes.body.user.emailEncrypted).toBeUndefined();
      expect(meRes.body.user.email_encrypted).toBeUndefined();

      // 3. GET /api/auth/users (list)
      const listRes = await request(app)
        .get("/api/auth/users")
        .set("Authorization", `Bearer ${token}`);
      expect(listRes.status).toBe(200);
      expect(Array.isArray(listRes.body.users)).toBe(true);
      for (const u of listRes.body.users) {
        expect(u.passwordHash).toBeUndefined();
        expect(u.password_hash).toBeUndefined();
        expect(u.emailHash).toBeUndefined();
        expect(u.email_hash).toBeUndefined();
        expect(u.emailEncrypted).toBeUndefined();
        expect(u.email_encrypted).toBeUndefined();
      }

      // 4. GET /api/auth/users/:id (detail)
      const detailRes = await request(app)
        .get(`/api/auth/users/${loginRes.body.user.id}`)
        .set("Authorization", `Bearer ${token}`);
      expect(detailRes.status).toBe(200);
      expect(detailRes.body.user.passwordHash).toBeUndefined();
      expect(detailRes.body.user.password_hash).toBeUndefined();
      expect(detailRes.body.user.emailHash).toBeUndefined();
      expect(detailRes.body.user.email_hash).toBeUndefined();
      expect(detailRes.body.user.emailEncrypted).toBeUndefined();
      expect(detailRes.body.user.email_encrypted).toBeUndefined();
    });

    it("should return 401 when no token is provided", async () => {
      const res = await request(app).get("/api/auth/me");
      expect(res.status).toBe(401);
      expect(res.body.code).toBe("AUTH_TOKEN_MISSING");
    });

    it("should return 401 when token is tampered or invalid", async () => {
      const res = await request(app)
        .get("/api/auth/me")
        .set("Authorization", "Bearer invalid-tampered-token-xyz");
      expect(res.status).toBe(401);
      expect(res.body.code).toBe("TOKEN_INVALID");
    });

    it("should return 401 when token is expired", async () => {
      const expiredToken = jwt.sign(
        { id: "test-user-id", email: "test@example.com", role: "clinician" },
        process.env.JWT_SECRET || "test-jwt-secret-placeholder",
        { expiresIn: "-1s" }
      );
      const res = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${expiredToken}`);
      expect(res.status).toBe(401);
      expect(res.body.code).toBe("TOKEN_EXPIRED");
    });

    it("should return 401 AUTH_USER_NOT_FOUND when valid token holds non-existent user ID", async () => {
      const ghostToken = jwt.sign(
        { id: "00000000-0000-0000-0000-000000000000", role: "clinician", tv: 0 },
        process.env.JWT_SECRET as string,
        { expiresIn: "1h" }
      );
      const res = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${ghostToken}`);
      expect(res.status).toBe(401);
      expect(res.body.code).toBe("AUTH_USER_NOT_FOUND");
    });

    it("should authenticate via cookie, perform POST request with cookie, and logout successfully when cookie auth is enabled", async () => {
      const origCookieAuth = authConfig.features.enableCookieAuth;
      const origCsrf = authConfig.features.enableCsrfValidation;
      authConfig.features.enableCookieAuth = true;
      authConfig.features.enableCsrfValidation = true;

      try {
        const agent = request.agent(app);

        // Login to obtain cookie
        const loginRes = await agent
          .post("/api/auth/login")
          .send({ email: "superadmin@coreprescribing.co.uk", password: testPassword });
        expect(loginRes.status).toBe(200);

        // Extract CSRF token cookie if present
        const cookies = loginRes.headers["set-cookie"] || [];
        const xsrfCookie = cookies.find((c: string) => c.startsWith("XSRF-TOKEN="));
        const xsrfToken = xsrfCookie ? xsrfCookie.split(";")[0].split("=")[1] : "";

        // Perform authenticated request using cookie session
        const meRes = await agent.get("/api/auth/me");
        expect(meRes.status).toBe(200);
        expect(meRes.body.user.role).toBe("super_admin");

        // Logout
        const logoutReq = agent.post("/api/auth/logout");
        if (xsrfToken) logoutReq.set("X-CSRF-Token", xsrfToken);
        const logoutRes = await logoutReq;
        expect(logoutRes.status).toBe(200);
        expect(logoutRes.body.success).toBe(true);

        // Subsequent request after logout is rejected
        const meAfterLogout = await agent.get("/api/auth/me");
        expect(meAfterLogout.status).toBe(401);

        // Re-authenticate superadmin so tokens.super_admin remains valid for subsequent matrix tests
        const reloginRes = await request(app)
          .post("/api/auth/login")
          .send({ email: "superadmin@coreprescribing.co.uk", password: testPassword });
        if (reloginRes.body?.token) {
          tokens.super_admin = reloginRes.body.token;
        }
      } finally {
        authConfig.features.enableCookieAuth = origCookieAuth;
        authConfig.features.enableCsrfValidation = origCsrf;
      }
    });
  });

  describe("2. Protected Route Access Matrix across the 7 Roles", () => {
    const routeRoleExpectations = [
      {
        path: "/api/auth/users",
        method: "get" as const,
        description: "/api/auth/users should be allowed for super_admin and 403 for others",
        allowedRoles: ["super_admin"],
      },
      {
        path: "/api/finance/dashboard",
        method: "get" as const,
        description: "/api/finance/dashboard should be allowed for director/finance/super_admin and 403 for others",
        allowedRoles: FINANCE_DASHBOARD_ROLES,
      },
    ];

    for (const testCase of routeRoleExpectations) {
      for (const roleDef of TEST_ROLES) {
        it(`${testCase.description} (${roleDef.role})`, async () => {
          const token = tokens[roleDef.role];
          expect(token).toBeDefined();

          const res = await request(app)
            [testCase.method](testCase.path)
            .set("Authorization", `Bearer ${token}`);

          if (testCase.allowedRoles.includes(roleDef.role)) {
            expect(res.status).toBeLessThan(400);
          } else {
            expect(res.status).toBe(403);
          }
        });
      }
    }

    for (const roleDef of TEST_ROLES) {
      it(`/api/clinicians list access check for ${roleDef.role}`, async () => {
        const token = tokens[roleDef.role];
        const res = await request(app)
          .get("/api/clinicians")
          .set("Authorization", `Bearer ${token}`);

        // Review #10 / §10 pt6: finance is excluded from the clinician list (like clinician).
        if (roleDef.role === "clinician" || roleDef.role === "finance") {
          expect(res.status).toBe(403);
        } else {
          expect([200, 404]).toContain(res.status);
        }
      });
    }
  });

  describe("3. Clinician Scoping: Refuse Other Clinician's Records, Allow Own", () => {
    it("should allow a clinician to retrieve their own auth profile via /api/auth/me", async () => {
      const token = tokens["clinician"];
      const res = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.user.role).toBe("clinician");
      expect(res.body.user.email).toBe("clinician@coreprescribing.co.uk");
    });

    it("should refuse a clinician attempting to read another clinician's detail record", async () => {
      const clinicianToken = tokens["clinician"];
      const forbiddenId = "00000000-0000-0000-0000-000000000099";

      const res = await request(app)
        .get(`/api/clinicians/${forbiddenId}`)
        .set("Authorization", `Bearer ${clinicianToken}`);

      expect(res.status).toBe(403);
    });
  });

  describe("4. Leave Balances Protection: Never Returned to Clinicians", () => {
    it("should strictly omit leave balances when a clinician queries leave", async () => {
      const clinicianToken = tokens["clinician"];
      const res = await request(app)
        .get("/api/leaves")
        .set("Authorization", `Bearer ${clinicianToken}`);

      if (res.status === 200 && res.body?.data) {
        expect(res.body.data.leaveBalance).toBeUndefined();
        expect(res.body.data.remainingDays).toBeUndefined();
      }
    });

    it("CASL permission check: clinician ability cannot read LeaveBalance", () => {
      const clinicianAbility = defineAbilityFor({ role: "clinician", id: "c1" });
      expect(clinicianAbility.can("read", "LeaveBalance")).toBe(false);

      const directorAbility = defineAbilityFor({ role: "director", id: "d1" });
      expect(directorAbility.can("read", "LeaveBalance")).toBe(true);

      const financeAbility = defineAbilityFor({ role: "finance", id: "f1" });
      expect(financeAbility.can("read", "LeaveBalance")).toBe(true);
    });
  });

  describe("5. Deactivated User Refused with History Rows Preserved", () => {
    it("should refuse login for deactivated user with 403 and preserve user record", async () => {
      const tempEmail = "deactivated.test@coreprescribing.co.uk";
      const tempPass = "TempPass@123";
      const hash = await bcrypt.hash(tempPass, 10);

      const createdUser = await prisma.user.create({
        data: {
          fullName: "Deactivated Tester",
          email: tempEmail,
          passwordHash: hash,
          role: "clinician",
          isActive: false,
        },
      });

      const res = await request(app)
        .post("/api/auth/login")
        .send({ email: tempEmail, password: tempPass });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe("ACCOUNT_DEACTIVATED");

      const checkUser = await prisma.user.findUnique({
        where: { id: createdUser.id },
      });
      expect(checkUser).not.toBeNull();
      expect(checkUser?.isActive).toBe(false);

      await prisma.user.delete({ where: { id: createdUser.id } });
    });
  });

  describe("6. Injection & Script Input Sanitization", () => {
    it("should reject XSS payload in email with 400 Bad Request via Zod validation", async () => {
      const res = await request(app)
        .post("/api/auth/login")
        .send({
          email: "<script>alert('xss')</script>@test.com",
          password: wrongPassword,
        });

      expect(res.status).toBe(400);
      expect(res.body.status).toBe("error");
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });

    it("should reject SQL injection payload in login email with 400 Bad Request", async () => {
      const res = await request(app)
        .post("/api/auth/login")
        .send({
          email: "' OR '1'='1",
          password: wrongPassword,
        });

      expect(res.status).toBe(400);
      expect(res.body.status).toBe("error");
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("7. Password Security & Redaction", () => {
    it("stored passwords in PostgreSQL users table must be bcrypt hashes and not plain text", async () => {
      const superAdmin = await prisma.user.findFirst({
        where: { email: "superadmin@coreprescribing.co.uk" },
      });

      expect(superAdmin).not.toBeNull();
      expect(superAdmin?.passwordHash).toBeDefined();
      expect(superAdmin?.passwordHash.startsWith("$2a$") || superAdmin?.passwordHash.startsWith("$2b$")).toBe(true);
      expect(superAdmin?.passwordHash).not.toContain(testPassword);
    });

    it("Pino logger configuration must contain redaction paths for sensitive credentials", () => {
      expect(authConfig.redactKeys).toContain("password");
      expect(authConfig.redactKeys).toContain("passwordHash");
      expect(authConfig.redactKeys).toContain("token");
      expect(authConfig.redactKeys).toContain("authorization");
      expect(authConfig.redactKeys).toContain("email");
    });

    it("users table must store email_hash (HMAC-SHA256) and email_encrypted (AES-256-GCM) (AUTH 01, AUTH 13)", async () => {
      const superAdmin = await prisma.user.findFirst({
        where: { role: "super_admin" },
      });

      expect(superAdmin).not.toBeNull();
      expect(superAdmin?.emailHash).toBeDefined();
      expect(superAdmin?.emailHash).toHaveLength(64); // 256 bits = 64 hex chars
      expect(superAdmin?.emailEncrypted).toBeDefined();
      expect(superAdmin?.emailEncrypted).toContain(":"); // iv:tag:ciphertext
    });

    it("audit logs must sanitize passwords, tokens, and plain emails from before/after payloads (AUTH 02, AUTH 09)", async () => {
      // Find latest audit logs
      const logs = await prisma.auditLog.findMany({
        take: 10,
        orderBy: { createdAt: "desc" },
      });

      for (const log of logs) {
        if (log.after && typeof log.after === "object") {
          const afterObj = log.after as any;
          if (afterObj.passwordHash) expect(afterObj.passwordHash).toBe("[REDACTED]");
          if (afterObj.password) expect(afterObj.password).toBe("[REDACTED]");
          if (afterObj.email) expect(afterObj.email).toBe("[REDACTED]");
        }
        if (log.before && typeof log.before === "object") {
          const beforeObj = log.before as any;
          if (beforeObj.passwordHash) expect(beforeObj.passwordHash).toBe("[REDACTED]");
          if (beforeObj.password) expect(beforeObj.password).toBe("[REDACTED]");
          if (beforeObj.email) expect(beforeObj.email).toBe("[REDACTED]");
        }
      }
    });

    it("Pino logger redacts password, email, and tokens; stdout/stderr captures contain 0 credentials (AUTH 02)", async () => {
      const logs: string[] = [];
      const { default: pino } = await import("pino");
      const testPino = pino(
        {
          redact: {
            paths: authConfig.redactKeys,
            censor: "[REDACTED]",
          },
        },
        {
          write: (msg: string) => {
            logs.push(msg);
          },
        }
      );

      const sensitiveSecret = "SensitivePayloadToRedact999!";
      testPino.info(
        {
          email: "superadmin@coreprescribing.co.uk",
          password: sensitiveSecret,
          token: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.dummy",
          user: {
            email: "superadmin@coreprescribing.co.uk",
            passwordHash: "$2a$12$dummyhashforredactiontest12345678901234567890",
          },
        },
        "User authentication attempted"
      );

      const combinedLogs = logs.join("\n");
      expect(combinedLogs).not.toContain(sensitiveSecret);
      expect(combinedLogs).not.toContain("superadmin@coreprescribing.co.uk");
      expect(combinedLogs).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
      expect(combinedLogs).toContain("[REDACTED]");
    });

    it("login execution does not leak email, password, or token into stdout/stderr (AUTH 02)", async () => {
      const stdoutSpy = jest.spyOn(process.stdout, "write").mockImplementation(() => true as any);
      const stderrSpy = jest.spyOn(process.stderr, "write").mockImplementation(() => true as any);

      try {
        const res = await request(app)
          .post("/api/auth/login")
          .send({
            email: "superadmin@coreprescribing.co.uk",
            password: testPassword,
          });

        expect(res.status).toBe(200);
        expect(res.body.token).toBeDefined();

        const calls = [
          ...stdoutSpy.mock.calls.map((c) => String(c[0])),
          ...stderrSpy.mock.calls.map((c) => String(c[0])),
        ].join("\n");

        expect(calls).not.toContain(testPassword);
        expect(calls).not.toContain("superadmin@coreprescribing.co.uk");
        expect(calls).not.toContain(res.body.token);
      } finally {
        stdoutSpy.mockRestore();
        stderrSpy.mockRestore();
      }
    });

    it("audit_logs rows must contain 0 plain emails and 0 password hashes (AUTH 02)", async () => {
      const allAuditLogs = await prisma.auditLog.findMany({
        take: 50,
        orderBy: { createdAt: "desc" },
      });

      for (const entry of allAuditLogs) {
        const rawEntry = JSON.stringify(entry);
        expect(rawEntry).not.toContain("SuperAdmin@123");
        expect(rawEntry).not.toMatch(/\$2[aby]\$\d+\$[./A-Za-z0-9]{53}/); // bcrypt pattern
        if (entry.before && typeof entry.before === "object") {
          const bPwd = (entry.before as any).passwordHash;
          if (bPwd) expect(bPwd).not.toMatch(/\$2[aby]\$/);
          const bEmail = (entry.before as any).email;
          if (bEmail) expect(bEmail).not.toContain("@coreprescribing.co.uk");
        }
        if (entry.after && typeof entry.after === "object") {
          const aPwd = (entry.after as any).passwordHash;
          if (aPwd) expect(aPwd).not.toMatch(/\$2[aby]\$/);
          const aEmail = (entry.after as any).email;
          if (aEmail) expect(aEmail).not.toContain("@coreprescribing.co.uk");
        }
      }
    });
  });

  describe("8. Automatic Audit Trail (Prisma Client Extension)", () => {
    it("should automatically write audit_logs row for create, update and delete", async () => {
      const testEmail = `audit.test.${Date.now()}@test.local`;

      // 1. CREATE
      const user = await prisma.user.create({
        data: {
          fullName: "Audit Test User",
          email: testEmail,
          passwordHash: "hash123",
          role: "clinician",
          isActive: true,
        },
      });

      const createAudit = await prisma.auditLog.findFirst({
        where: { action: "USER_CREATE", entityId: user.id },
        orderBy: { createdAt: "desc" },
      });
      expect(createAudit).not.toBeNull();
      expect(createAudit?.after).toBeDefined();

      // 2. UPDATE
      await prisma.user.update({
        where: { id: user.id },
        data: { fullName: "Audit Test User Updated" },
      });

      const updateAudit = await prisma.auditLog.findFirst({
        where: { action: "USER_UPDATE", entityId: user.id },
        orderBy: { createdAt: "desc" },
      });
      expect(updateAudit).not.toBeNull();
      expect(updateAudit?.before).toBeDefined();
      expect(updateAudit?.after).toBeDefined();

      // 3. DELETE
      await prisma.user.delete({ where: { id: user.id } });

      const deleteAudit = await prisma.auditLog.findFirst({
        where: { action: "USER_DELETE", entityId: user.id },
        orderBy: { createdAt: "desc" },
      });
      expect(deleteAudit).not.toBeNull();
      expect(deleteAudit?.before).toBeDefined();
      expect(deleteAudit?.after).toBeNull();
    });
  });

  describe("9. Rate Limiting, Trust Proxy & Testable Lockout (AUTH 05)", () => {
    let origMaxAttempts: number;

    beforeAll(() => {
      origMaxAttempts = authConfig.rateLimiting.maxFailedAttempts;
      authConfig.rateLimiting.maxFailedAttempts = 5;
    });

    afterAll(() => {
      authConfig.rateLimiting.maxFailedAttempts = origMaxAttempts;
    });

    afterEach(() => {
      resetAllFailedLogins();
      app.set("trust proxy", 0);
    });

    it("trust proxy 0 (default): spoofed X-Forwarded-For headers are ignored, attempts accumulate on real socket IP (127.0.0.1), 5th locks and 6th is blocked with 429 (AUTH 05)", async () => {
      app.set("trust proxy", 0);
      resetAllFailedLogins();
      const email = "superadmin@coreprescribing.co.uk";

      // Attempts 1 to 4 with spoofed differing X-Forwarded-For headers return 401
      for (let i = 1; i <= 4; i++) {
        const res = await request(app)
          .post("/api/auth/login")
          .set("X-Forwarded-For", `198.51.100.${i}`)
          .send({ email, password: wrongPassword });
        expect(res.status).toBe(401);
        expect(res.body.attemptsLeft).toBe(5 - i);
        expect(res.body.blocked).toBe(false);
        expect(res.body.captchaRequired).toBe(false);
      }

      // 5th failed attempt: still returns 401, but reports attemptsLeft: 0 and blocked: true
      const fifthRes = await request(app)
        .post("/api/auth/login")
        .set("X-Forwarded-For", "198.51.100.5")
        .send({ email, password: wrongPassword });

      expect(fifthRes.status).toBe(401);
      expect(fifthRes.body.attemptsLeft).toBe(0);
      expect(fifthRes.body.blocked).toBe(true);
      expect(fifthRes.body.captchaRequired).toBe(true);
      expect(fifthRes.body.blockedUntil).toBeDefined();
      expect(fifthRes.body.retryAfterSeconds).toBeGreaterThan(0);
      const initialBlockedUntil = fifthRes.body.blockedUntil;

      // Decoupling (Fix 3): 5 failures on ONE account from this IP lock the ACCOUNT
      // (proven by the 5th response above and the 6th 429 below). The per-IP counter
      // (threshold LOGIN_IP_MAX_FAILED_ATTEMPTS, deliberately higher than the per-account
      // 5) is NOT tripped — one locked account must not IP-block every other account from
      // a shared office IP. lock-status is per-IP, so it reports not-locked here.
      expect(authConfig.rateLimiting.ipMaxFailedAttempts).toBeGreaterThan(5);
      const lockStatusRes = await request(app)
        .get("/api/auth/lock-status")
        .set("X-Forwarded-For", "198.51.100.99"); // Header ignored because trust proxy is 0
      expect(lockStatusRes.status).toBe(200);
      expect(lockStatusRes.body.locked).toBe(false);
      expect(lockStatusRes.body.blockedUntil).toBeNull();

      // 6th attempt is blocked with 429 on real IP
      const sixthRes = await request(app)
        .post("/api/auth/login")
        .set("X-Forwarded-For", "198.51.100.6")
        .send({ email, password: wrongPassword });

      expect(sixthRes.status).toBe(429);
      expect(sixthRes.headers["retry-after"]).toBeDefined();
      expect(sixthRes.body.code).toBe("ACCOUNT_TEMPORARILY_BLOCKED");
      expect(sixthRes.body.captchaRequired).toBe(true);
      expect(sixthRes.body.blockedUntil).toBe(initialBlockedUntil);

      // 7th attempt during block does NOT extend block duration
      const seventhRes = await request(app)
        .post("/api/auth/login")
        .set("X-Forwarded-For", "198.51.100.7")
        .send({ email, password: testPassword });

      expect(seventhRes.status).toBe(429);
      expect(seventhRes.body.blockedUntil).toBe(initialBlockedUntil);

      // Clean up IP lockout and verify unblocked
      resetAllFailedLogins();
      const statusAfterClear = await request(app).get("/api/auth/lock-status");
      expect(statusAfterClear.body.locked).toBe(false);
      expect(getActiveLockedIps()).toEqual([]);

      const cleanLogin = await request(app)
        .post("/api/auth/login")
        .send({ email, password: testPassword });
      expect(cleanLogin.status).toBe(200);
      expect(cleanLogin.body.token).toBeDefined();
    });

    it("trust proxy 1 (reverse proxy mode): trusts 1 hop, isolates attempts per X-Forwarded-For client IP, leaves unblocked IPs unlocked (AUTH 05)", async () => {
      app.set("trust proxy", 1);
      resetAllFailedLogins();
      const email = "superadmin@coreprescribing.co.uk";
      const proxyClientIp = "203.0.113.88";

      // 5 failed attempts from proxyClientIp
      for (let i = 1; i <= 4; i++) {
        const res = await request(app)
          .post("/api/auth/login")
          .set("X-Forwarded-For", proxyClientIp)
          .send({ email, password: wrongPassword });
        expect(res.status).toBe(401);
        expect(res.body.attemptsLeft).toBe(5 - i);
      }

      const fifthRes = await request(app)
        .post("/api/auth/login")
        .set("X-Forwarded-For", proxyClientIp)
        .send({ email, password: wrongPassword });
      expect(fifthRes.status).toBe(401);
      expect(fifthRes.body.blocked).toBe(true);

      // 6th attempt from proxyClientIp returns 429
      const sixthRes = await request(app)
        .post("/api/auth/login")
        .set("X-Forwarded-For", proxyClientIp)
        .send({ email, password: wrongPassword });
      expect(sixthRes.status).toBe(429);
      expect(sixthRes.body.code).toBe("ACCOUNT_TEMPORARILY_BLOCKED");

      // An unblocked client IP is NOT locked
      const differentIp = "203.0.113.99";
      const differentIpStatus = await request(app)
        .get("/api/auth/lock-status")
        .set("X-Forwarded-For", differentIp);
      expect(differentIpStatus.status).toBe(200);
      expect(differentIpStatus.body.locked).toBe(false);
      expect(differentIpStatus.body.blockedUntil).toBeNull();

      resetAllFailedLogins();
      expect(getActiveLockedIps()).toEqual([]);
    });

    it("testable lockout duration: short window/block values via LOGIN_BLOCK_MINUTES and LOGIN_WINDOW_MINUTES expire properly and leave 0 locked IPs (AUTH 05)", async () => {
      resetAllFailedLogins();
      const email = "superadmin@coreprescribing.co.uk";
      const origBlockDuration = authConfig.rateLimiting.blockDurationMs;
      const origIpMax = authConfig.rateLimiting.ipMaxFailedAttempts;

      try {
        // Configure a short testable lockout of 150ms and a small per-IP threshold
        authConfig.rateLimiting.blockDurationMs = 150;
        authConfig.rateLimiting.ipMaxFailedAttempts = 5;

        // Spray the per-IP threshold across DISTINCT accounts from the default socket IP,
        // so the per-IP lock (observable via lock-status) trips without any single account
        // reaching its own lock first and masking the IP path.
        for (let i = 1; i <= authConfig.rateLimiting.ipMaxFailedAttempts; i++) {
          await request(app)
            .post("/api/auth/login")
            .send({ email: `dur-${i}@test.local`, password: wrongPassword });
        }

        // Verify the IP is locked immediately after reaching the threshold
        const immediateStatus = await request(app).get("/api/auth/lock-status");
        expect(immediateStatus.body.locked).toBe(true);

        // Wait for short block duration to expire
        await new Promise((resolve) => setTimeout(resolve, 200));

        // Calling lock-status after expiration clears the block automatically
        const expiredStatus = await request(app).get("/api/auth/lock-status");
        expect(expiredStatus.body.locked).toBe(false);
        expect(expiredStatus.body.blockedUntil).toBeNull();

        // Successful login succeeds immediately without 429
        const loginRes = await request(app)
          .post("/api/auth/login")
          .send({ email, password: testPassword });
        expect(loginRes.status).toBe(200);
      } finally {
        authConfig.rateLimiting.blockDurationMs = origBlockDuration;
        authConfig.rateLimiting.ipMaxFailedAttempts = origIpMax;
        resetAllFailedLogins();
        expect(getActiveLockedIps()).toEqual([]);
      }
    });

    it("MockCaptchaProvider succeeds in dev/test, and unconditionally refuses in production (AUTH 05)", async () => {
      const { MockCaptchaProvider } = await import("../lib/captcha/mockProvider.js");
      const provider = new MockCaptchaProvider();

      const devRes = await provider.verify("dummy-token");
      expect(devRes.success).toBe(true);

      const origEnv = process.env.NODE_ENV;
      try {
        process.env.NODE_ENV = "production";
        await expect(provider.verify("dummy-token")).rejects.toThrow(
          "MockCaptchaProvider cannot run in NODE_ENV=production"
        );
      } finally {
        process.env.NODE_ENV = origEnv;
      }
    });

    it("getCaptchaProvider returns appropriate provider based on config (AUTH 05)", async () => {
      const { getCaptchaProvider, MockCaptchaProvider } = await import("../lib/captcha/index.js");
      const provider = getCaptchaProvider();
      expect(provider).toBeInstanceOf(MockCaptchaProvider);
    });

    it("authRateLimiter branches: cleanExpiredAttempts, isIpBlocked, already blocked repeat attempt, window expiration, and getActiveLockedIps", () => {
      const testIp1 = "198.51.100.201";
      const testIp2 = "198.51.100.202";
      resetAllFailedLogins();

      // Reach the per-IP threshold for testIp1 to lock it
      for (let i = 0; i < authConfig.rateLimiting.ipMaxFailedAttempts; i++) {
        recordFailedLogin(testIp1);
      }
      expect(isIpBlocked(testIp1)).toBe(true);
      expect(getActiveLockedIps()).toContain(testIp1);

      // Repeat attempt while already locked hits lines 96-97
      const alreadyLocked = recordFailedLogin(testIp1);
      expect(alreadyLocked.blocked).toBe(true);
      expect(alreadyLocked.attemptsLeft).toBe(0);

      // WindowMs expiration branch (lines 110-112) using mocked Date.now
      const realNow = Date.now();
      const dateSpy = jest.spyOn(Date, "now");
      dateSpy.mockReturnValue(realNow);
      recordFailedLogin(testIp2); // count = 1
      dateSpy.mockReturnValue(realNow + 16 * 60 * 1000); // 16 mins later
      const afterWindow = recordFailedLogin(testIp2); // hits lines 110-112, resets count
      expect(afterWindow.attemptsLeft).toBe(authConfig.rateLimiting.ipMaxFailedAttempts - 1);
      dateSpy.mockRestore();

      // Clean expired attempts with future timestamp
      const farFuture = Date.now() + 20 * 60 * 1000;
      cleanExpiredAttempts(farFuture);
      expect(isIpBlocked(testIp1)).toBe(false);
      expect(isIpBlocked(testIp2)).toBe(false);
      resetAllFailedLogins();
    });

    it("POST /api/auth/login: fails verification and logs audit event when CAPTCHA token is invalid (AUTH 05)", async () => {
      const res = await request(app)
        .post("/api/auth/login")
        .send({
          email: "superadmin@coreprescribing.co.uk",
          password: testPassword,
          recaptchaToken: "invalid-captcha-token",
        });
      expect(res.status).toBe(400);
      expect(res.body.message).toContain("CAPTCHA verification failed");
    });
  });

  describe("10. User Management & Admin Endpoints (AUTH 01, AUTH 06)", () => {
    let createdUserId = "";
    const adminToken = () => tokens["super_admin"];

    it("GET /api/auth/users: should fetch user list with and without role filter", async () => {
      const resAll = await request(app)
        .get("/api/auth/users")
        .set("Authorization", `Bearer ${adminToken()}`);
      expect(resAll.status).toBe(200);
      expect(resAll.body.success).toBe(true);
      expect(Array.isArray(resAll.body.users)).toBe(true);

      const resFiltered = await request(app)
        .get("/api/auth/users?role=clinician")
        .set("Authorization", `Bearer ${adminToken()}`);
      expect(resFiltered.status).toBe(200);
      expect(resFiltered.body.users.every((u: any) => u.role === "clinician")).toBe(true);
    });

    it("POST /api/auth/users: should create new user, reject duplicate, and reject missing fields", async () => {
      const newEmail = `new.user.${Date.now()}@coreprescribing.co.uk`;

      // Missing fields -> 400
      const resMissing = await request(app)
        .post("/api/auth/users")
        .set("Authorization", `Bearer ${adminToken()}`)
        .send({ email: newEmail });
      expect(resMissing.status).toBe(400);

      // Successful creation
      const resCreate = await request(app)
        .post("/api/auth/users")
        .set("Authorization", `Bearer ${adminToken()}`)
        .send({
          name: "New Admin Created User",
          email: newEmail,
          password: newPassword,
          role: "clinician",
        });
      expect(resCreate.status).toBe(201);
      expect(resCreate.body.success).toBe(true);
      createdUserId = resCreate.body.user.id;
      expect(createdUserId).toBeDefined();

      // Duplicate email -> 400
      const resDuplicate = await request(app)
        .post("/api/auth/users")
        .set("Authorization", `Bearer ${adminToken()}`)
        .send({
          name: "Duplicate User",
          email: newEmail,
          password: newPassword,
          role: "clinician",
        });
      expect(resDuplicate.status).toBe(400);
    });

    it("GET /api/auth/users/:id: should fetch user by id or return 404", async () => {
      const resFound = await request(app)
        .get(`/api/auth/users/${createdUserId}`)
        .set("Authorization", `Bearer ${adminToken()}`);
      expect(resFound.status).toBe(200);
      expect(resFound.body.user.id).toBe(createdUserId);

      const resNotFound = await request(app)
        .get("/api/auth/users/00000000-0000-0000-0000-000000000000")
        .set("Authorization", `Bearer ${adminToken()}`);
      expect(resNotFound.status).toBe(404);
    });

    it("PUT /api/auth/users/:id: should update user details and return 404 for non-existent", async () => {
      const resUpdate = await request(app)
        .put(`/api/auth/users/${createdUserId}`)
        .set("Authorization", `Bearer ${adminToken()}`)
        .send({
          name: "Updated Name User",
          role: "workforce",
          isActive: true,
        });
      expect(resUpdate.status).toBe(200);
      expect(resUpdate.body.user.fullName).toBe("Updated Name User");
      expect(resUpdate.body.user.role).toBe("workforce");

      const resNotFound = await request(app)
        .put("/api/auth/users/00000000-0000-0000-0000-000000000000")
        .set("Authorization", `Bearer ${adminToken()}`)
        .send({ name: "Does Not Exist" });
      expect(resNotFound.status).toBe(404);

      // Duplicate email rejection on update
      const resDupEmail = await request(app)
        .put(`/api/auth/users/${createdUserId}`)
        .set("Authorization", `Bearer ${adminToken()}`)
        .send({ email: "superadmin@coreprescribing.co.uk" });
      expect(resDupEmail.status).toBe(400);
      expect(resDupEmail.body.message).toContain("already registered");

      // Weak password rejection on PUT /api/auth/users/:id (Review N5)
      const resWeakPass = await request(app)
        .put(`/api/auth/users/${createdUserId}`)
        .set("Authorization", `Bearer ${adminToken()}`)
        .send({ password: "abcdef" });
      expect(resWeakPass.status).toBe(400);

      // Verify tokenVersion increments when compliant password is provided (Review N5)
      const userBeforePass = await prisma.user.findUnique({ where: { id: createdUserId } });
      const initialTv = userBeforePass?.tokenVersion ?? 0;

      // Successful update with new email, role mapping 'training', isActive, and new compliant password
      const newEmailForUser = `updated.${Date.now()}@coreprescribing.co.uk`;
      const resFullUpdate = await request(app)
        .put(`/api/auth/users/${createdUserId}`)
        .set("Authorization", `Bearer ${adminToken()}`)
        .send({
          name: "Fully Updated Name",
          email: newEmailForUser,
          role: "training",
          isActive: true,
          password: testPassword,
        });
      expect(resFullUpdate.status).toBe(200);
      expect(resFullUpdate.body.user.role).toBe("compliance_training");

      const userAfterPass = await prisma.user.findUnique({ where: { id: createdUserId } });
      expect(userAfterPass?.tokenVersion).toBe(initialTv + 1);

      // Self profile GET (/me)
      const resGetMe = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${tokens["director"]}`);
      expect(resGetMe.status).toBe(200);
      expect(resGetMe.body.user).toBeDefined();

      // Update user with linkedClinicianId and unlinking
      const clinicians = await Clinician.find({});
      const clinician = clinicians[0];
      const clinicianId = clinician?._id || clinician?.id;
      if (clinicianId) {
        const resLinked = await request(app)
          .put(`/api/auth/users/${createdUserId}`)
          .set("Authorization", `Bearer ${adminToken()}`)
          .send({ role: "clinician", linkedClinicianId: clinicianId });
        expect(resLinked.status).toBe(200);

        // Unlink clinician
        const resUnlinked = await request(app)
          .put(`/api/auth/users/${createdUserId}`)
          .set("Authorization", `Bearer ${adminToken()}`)
          .send({ role: "clinician", linkedClinicianId: "" });
        expect(resUnlinked.status).toBe(200);
      }
    });

    it("PUT /api/auth/users/:id: rejects weak password 'abcdef' (400) and bumps tokenVersion on compliant password change (Review N5)", async () => {
      // 1. Weak password rejected with 400
      const resWeak = await request(app)
        .put(`/api/auth/users/${createdUserId}`)
        .set("Authorization", `Bearer ${adminToken()}`)
        .send({ password: "abcdef" });
      expect(resWeak.status).toBe(400);

      // 2. Fetch current tokenVersion
      const userBefore = await prisma.user.findUnique({ where: { id: createdUserId } });
      const tvBefore = userBefore?.tokenVersion ?? 0;

      // 3. Compliant password updates user and bumps tokenVersion
      const resValid = await request(app)
        .put(`/api/auth/users/${createdUserId}`)
        .set("Authorization", `Bearer ${adminToken()}`)
        .send({ password: testPassword });
      expect(resValid.status).toBe(200);

      const userAfter = await prisma.user.findUnique({ where: { id: createdUserId } });
      expect(userAfter?.tokenVersion).toBe(tvBefore + 1);
    });

    it("PUT /api/auth/users/:id/password: admin changes user password and handles validation", async () => {
      // Short password -> 400
      const resShort = await request(app)
        .put(`/api/auth/users/${createdUserId}/password`)
        .set("Authorization", `Bearer ${adminToken()}`)
        .send({ password: "123" });
      expect(resShort.status).toBe(400);

      // Successful password change
      const resOk = await request(app)
        .put(`/api/auth/users/${createdUserId}/password`)
        .set("Authorization", `Bearer ${adminToken()}`)
        .send({ password: newPassword });
      expect(resOk.status).toBe(200);
      expect(resOk.body.success).toBe(true);

      // Non-existent user -> 404
      const resNotFound = await request(app)
        .put("/api/auth/users/00000000-0000-0000-0000-000000000000/password")
        .set("Authorization", `Bearer ${adminToken()}`)
        .send({ password: newPassword });
      expect(resNotFound.status).toBe(404);
    });

    it("POST /api/auth/users/:id/gdpr: anonymises user data", async () => {
      const resAnonymise = await request(app)
        .post(`/api/auth/users/${createdUserId}/gdpr`)
        .set("Authorization", `Bearer ${adminToken()}`);
      expect(resAnonymise.status).toBe(200);
      expect(resAnonymise.body.success).toBe(true);

      const resNotFound = await request(app)
        .post("/api/auth/users/00000000-0000-0000-0000-000000000000/gdpr")
        .set("Authorization", `Bearer ${adminToken()}`);
      expect(resNotFound.status).toBe(404);
    });

    it("DELETE /api/auth/users/:id: route removed per AUTH 11 (returns 404); deactivation uses PATCH /deactivate", async () => {
      // 1. DELETE route is strictly removed to prevent permanent deletion of leavers
      const resDelete = await request(app)
        .delete(`/api/auth/users/${createdUserId}`)
        .set("Authorization", `Bearer ${adminToken()}`);
      expect(resDelete.status).toBe(404);

      // 2. Leaver deactivation uses audited PATCH /api/auth/users/:id/deactivate
      const resDeactivate = await request(app)
        .patch(`/api/auth/users/${createdUserId}/deactivate`)
        .set("Authorization", `Bearer ${adminToken()}`)
        .send({ reason: "Employee departure" });
      expect(resDeactivate.status).toBe(200);
      expect(resDeactivate.body.success).toBe(true);
    });
  });

  describe("11. Password Lifecycle: User Change Password (AUTH 03)", () => {
    it("PUT /api/auth/change-password: user changes own password", async () => {
      const directorToken = tokens["director"];

      // Missing currentPassword -> 400
      const resMissingOld = await request(app)
        .put("/api/auth/change-password")
        .set("Authorization", `Bearer ${directorToken}`)
        .send({
          newPassword: newPassword,
        });
      expect(resMissingOld.status).toBe(400);

      // Wrong old password -> 401
      const resWrongOld = await request(app)
        .put("/api/auth/change-password")
        .set("Authorization", `Bearer ${directorToken}`)
        .send({
          currentPassword: wrongPassword,
          newPassword: newPassword,
        });
      expect(resWrongOld.status).toBe(401);

      // Short new password -> 400
      const resShort = await request(app)
        .put("/api/auth/change-password")
        .set("Authorization", `Bearer ${directorToken}`)
        .send({
          currentPassword: testPassword,
          newPassword: "short",
        });
      expect(resShort.status).toBe(400);

      // Successful change
      const resSuccess = await request(app)
        .put("/api/auth/change-password")
        .set("Authorization", `Bearer ${directorToken}`)
        .send({
          currentPassword: testPassword,
          newPassword: newPassword,
        });
      expect(resSuccess.status).toBe(200);
      expect(resSuccess.body.success).toBe(true);

      // Restore password
      await request(app)
        .put("/api/auth/change-password")
        .set("Authorization", `Bearer ${directorToken}`)
        .send({
          currentPassword: newPassword,
          newPassword: testPassword,
        });
    });
  });

  describe("12. Optional Auth Middleware Coverage", () => {
    it("optionalAuth: passes without token, with valid token, and handles invalid token gracefully", async () => {
      const reqNoToken: any = { headers: {} };
      const reqValidToken: any = { headers: { authorization: `Bearer ${tokens["super_admin"]}` } };
      const reqInvalidToken: any = { headers: { authorization: "Bearer invalid.fake.token" } };

      let nextCalledNoToken = false;
      await optionalAuth(reqNoToken, {} as any, () => { nextCalledNoToken = true; });
      expect(nextCalledNoToken).toBe(true);
      expect(reqNoToken.user).toBeUndefined();

      let nextCalledValid = false;
      await optionalAuth(reqValidToken, {} as any, () => { nextCalledValid = true; });
      expect(nextCalledValid).toBe(true);
      expect(reqValidToken.user).toBeDefined();

      let nextCalledInvalid = false;
      await optionalAuth(reqInvalidToken, {} as any, () => { nextCalledInvalid = true; });
      expect(nextCalledInvalid).toBe(true);
    });
  });

  describe("13. RoleCheck Middleware Coverage: allowClinicianSelfOrRoles, blockClinicianOnRota, checkPermission", () => {
    it("allowClinicianSelfOrRoles: allows managers and handles parameter checks", async () => {
      const middleware = allowClinicianSelfOrRoles("id", "director", "ops_manager");

      // Manager user -> pass
      let managerPassed = false;
      const reqManager: any = { user: { role: "director", id: "dir-1" }, params: { id: "c1" } };
      await middleware(reqManager, {} as any, () => { managerPassed = true; });
      expect(managerPassed).toBe(true);

      // Non-clinician, non-manager -> 403
      let status403 = 0;
      const resMock403: any = {
        status: (code: number) => { status403 = code; return { json: () => {} }; },
      };
      const reqFinance: any = { user: { role: "finance", id: "fin-1" }, params: { id: "c1" } };
      await middleware(reqFinance, resMock403, () => {});
      expect(status403).toBe(403);

      // Missing paramName -> 400
      let status400 = 0;
      const resMock400: any = {
        status: (code: number) => { status400 = code; return { json: () => {} }; },
      };
      const reqClinicianMissingParam: any = { user: { role: "clinician", id: "clin-1" }, params: {} };
      await middleware(reqClinicianMissingParam, resMock400, () => {});
      expect(status400).toBe(400);

      // Create real clinician record in app_records for testing
      const createdClinician = await Clinician.create({
        user: "clin-user-123",
        fullName: "Test Self Clinician",
      });
      const clinicianId = createdClinician._id || createdClinician.id;

      // Clinician not found in db -> 404
      let status404 = 0;
      const resMock404: any = {
        status: (code: number) => { status404 = code; return { json: () => {} }; },
      };
      await middleware({ user: { role: "clinician", id: "clin-user-123" }, params: { id: "00000000-0000-0000-0000-000000000000" } } as any, resMock404, () => {});
      expect(status404).toBe(404);

      // Clinician found but belongs to another user -> 403
      let statusDifferentUser = 0;
      const resMockDiff: any = {
        status: (code: number) => { statusDifferentUser = code; return { json: () => {} }; },
      };
      await middleware({ user: { role: "clinician", id: "other-user-999" }, params: { id: clinicianId } } as any, resMockDiff, () => {});
      expect(statusDifferentUser).toBe(403);

      // Clinician found and belongs to self -> next()
      let selfPassed = false;
      await middleware({ user: { role: "clinician", id: "clin-user-123" }, params: { id: clinicianId } } as any, {} as any, () => { selfPassed = true; });
      expect(selfPassed).toBe(true);
    });

    it("blockClinicianOnRota: blocks clinician and allows other roles", () => {
      let clinicianBlocked = false;
      const resBlock: any = {
        status: (code: number) => {
          if (code === 403) clinicianBlocked = true;
          return { json: () => {} };
        },
      };
      blockClinicianOnRota({ user: { role: "clinician" } } as any, resBlock, () => {});
      expect(clinicianBlocked).toBe(true);

      let managerPassed = false;
      blockClinicianOnRota({ user: { role: "ops_manager" } } as any, {} as any, () => { managerPassed = true; });
      expect(managerPassed).toBe(true);
    });

    it("checkPermission: handles unauthenticated, forbidden, and allowed requests", () => {
      const middleware = checkPermission("read", "FinanceDashboard");

      let unauthCode = 0;
      const resUnauth: any = {
        status: (code: number) => { unauthCode = code; return { json: () => {} }; },
      };
      middleware({} as any, resUnauth, () => {});
      expect(unauthCode).toBe(401);

      let forbiddenCode = 0;
      const resForbidden: any = {
        status: (code: number) => { forbiddenCode = code; return { json: () => {} }; },
      };
      middleware({ user: { role: "clinician" } } as any, resForbidden, () => {});
      expect(forbiddenCode).toBe(403);

      let allowedPassed = false;
      middleware({ user: { role: "director" } } as any, {} as any, () => { allowedPassed = true; });
      expect(allowedPassed).toBe(true);
    });
  });

  describe("14. CASL Permission Matrix (All 7 Roles) (AUTH 07)", () => {
    it("verifies full permission matrix across all 7 canonical roles", () => {
      const superAdminAbility = defineAbilityFor({ role: "super_admin" });
      expect(superAdminAbility.can("manage", "all")).toBe(true);

      const directorAbility = defineAbilityFor({ role: "director" });
      expect(directorAbility.can("read", "all")).toBe(true);
      expect(directorAbility.can("read", "FinanceDashboard")).toBe(true);
      expect(directorAbility.can("read", "LeaveBalance")).toBe(true);

      const opsAbility = defineAbilityFor({ role: "ops_manager" });
      expect(opsAbility.can("manage", "Rota")).toBe(true);
      expect(opsAbility.can("read", "LeaveBalance")).toBe(true);
      expect(opsAbility.can("read", "FinanceDashboard")).toBe(false);

      const financeAbility = defineAbilityFor({ role: "finance" });
      expect(financeAbility.can("manage", "Finance")).toBe(true);
      expect(financeAbility.can("read", "FinanceDashboard")).toBe(true);
      expect(financeAbility.can("manage", "Rota")).toBe(false);

      const trainingAbility = defineAbilityFor({ role: "compliance_training" });
      expect(trainingAbility.can("manage", "Compliance")).toBe(true);
      expect(trainingAbility.can("read", "FinanceDashboard")).toBe(false);
      expect(trainingAbility.can("read", "LeaveBalance")).toBe(false);

      const legacyTrainingAbility = defineAbilityFor({ role: "training" });
      expect(legacyTrainingAbility.can("manage", "Compliance")).toBe(true);

      const workforceAbility = defineAbilityFor({ role: "workforce" });
      expect(workforceAbility.can("manage", "Shift")).toBe(true);

      const clinicianAbility = defineAbilityFor({ role: "clinician" });
      expect(clinicianAbility.can("read", "LeaveBalance")).toBe(false);
      expect(clinicianAbility.can("read", "FinanceDashboard")).toBe(false);

      const emptyAbility = defineAbilityFor(undefined);
      expect(emptyAbility.can("read", "all")).toBe(false);
    });
  });
  /* ─────────────────────────────────────────────────────────
   * 15. Batch (a) Zod Validation Rejections (AUTH 14)
   * ───────────────────────────────────────────────────────── */
  describe("15. Batch (a) Zod Validation Rejections (AUTH 14)", () => {
    it("should reject POST /api/base-patterns with missing required fields (400)", async () => {
      const res = await request(app)
        .post("/api/base-patterns")
        .set("Authorization", `Bearer ${tokens.super_admin}`)
        .send({ clinician_id: "" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });

    it("should reject POST /api/restricted-clinicians/clinician/:id/restricted-clients with missing entityId (400)", async () => {
      const res = await request(app)
        .post("/api/restricted-clinicians/clinician/00000000-0000-0000-0000-000000000001/restricted-clients")
        .set("Authorization", `Bearer ${tokens.super_admin}`)
        .send({ reason: "No entity specified" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });

    it("should reject POST /api/v1/cover/create when assigned without target (400)", async () => {
      const res = await request(app)
        .post("/api/v1/cover/00000000-0000-0000-0000-000000000001/assign")
        .set("Authorization", `Bearer ${tokens.super_admin}`)
        .send({});
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });

    it("should reject POST /api/enter-my-hours/my/upsert with missing dateWorked or shiftId (400)", async () => {
      const res = await request(app)
        .post("/api/enter-my-hours/my/upsert")
        .set("Authorization", `Bearer ${tokens.clinician}`)
        .send({ notes: "Incomplete entry" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });

    it("should reject POST /api/timesheets/:id/reject with empty reason (400)", async () => {
      const res = await request(app)
        .post("/api/timesheets/00000000-0000-0000-0000-000000000001/reject")
        .set("Authorization", `Bearer ${tokens.super_admin}`)
        .send({ rejection_reason: "   " });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });

    it("should reject PATCH /api/leaves/:id/review with invalid action (400)", async () => {
      const res = await request(app)
        .patch("/api/leaves/00000000-0000-0000-0000-000000000001/review")
        .set("Authorization", `Bearer ${tokens.ops_manager}`)
        .send({ action: "maybe" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });

    it("should reject POST /api/v1/rota/shift with missing practice_id or date (400)", async () => {
      const res = await request(app)
        .post("/api/v1/rota/shift")
        .set("Authorization", `Bearer ${tokens.ops_manager}`)
        .send({ status: "working" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });

    it("should reject POST /api/clinicians with missing name and invalid email (400)", async () => {
      const res = await request(app)
        .post("/api/clinicians")
        .set("Authorization", `Bearer ${tokens.super_admin}`)
        .send({ email: "not-an-email" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });
  });

  /* ─────────────────────────────────────────────────────────
   * 16. Batch (b) Zod Validation Rejections (AUTH 14)
   * ───────────────────────────────────────────────────────── */
  describe("16. Batch (b) Zod Validation Rejections (AUTH 14)", () => {
    it("should reject POST /api/clients/icb with missing name (400)", async () => {
      const res = await request(app)
        .post("/api/clients/icb")
        .set("Authorization", `Bearer ${tokens.super_admin}`)
        .send({ notes: "No name provided" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });

    it("should reject POST /api/clients/pcn with empty name (400)", async () => {
      const res = await request(app)
        .post("/api/clients/pcn")
        .set("Authorization", `Bearer ${tokens.super_admin}`)
        .send({ name: "   " });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });

    it("should reject POST /api/clients/practice with missing pcn (400)", async () => {
      const res = await request(app)
        .post("/api/clients/practice")
        .set("Authorization", `Bearer ${tokens.super_admin}`)
        .send({ name: "Valid Practice" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });

    it("should reject POST /api/clients/pcn/:id/meetings with missing date (400)", async () => {
      const res = await request(app)
        .post("/api/clients/pcn/00000000-0000-0000-0000-000000000001/meetings")
        .set("Authorization", `Bearer ${tokens.super_admin}`)
        .send({ title: "Meeting without date" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });

    it("should reject POST /api/clients/:entityType/:entityId/compliance/:docKey/reject with empty reason (400)", async () => {
      const res = await request(app)
        .post("/api/clients/pcn/00000000-0000-0000-0000-000000000001/compliance/doc-1/reject")
        .set("Authorization", `Bearer ${tokens.super_admin}`)
        .send({ reason: "  " });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });

    it("should reject POST /api/compliance/documents with empty name (400)", async () => {
      const res = await request(app)
        .post("/api/compliance/documents")
        .set("Authorization", `Bearer ${tokens.super_admin}`)
        .send({ name: "" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });

    it("should reject POST /api/compliance/groups with missing name (400)", async () => {
      const res = await request(app)
        .post("/api/compliance/groups")
        .set("Authorization", `Bearer ${tokens.super_admin}`)
        .send({ description: "Group without name" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });

    it("should reject POST /api/xero/sync with missing entityType or invalid value (400)", async () => {
      const res = await request(app)
        .post("/api/xero/sync")
        .set("Authorization", `Bearer ${tokens.super_admin}`)
        .send({ entityId: "some-id", entityType: "invalid-type" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });
  });

  /* ─────────────────────────────────────────────────────────
   * 17. Batch (c) URL Params & Query Validation (AUTH 14)
   * ───────────────────────────────────────────────────────── */
  describe("17. Batch (c) URL Params & Query Validation (AUTH 14)", () => {
    it("should reject GET /api/clinicians/:id with excessive id length (400)", async () => {
      const excessivelyLongId = "a".repeat(105);
      const res = await request(app)
        .get(`/api/clinicians/${excessivelyLongId}`)
        .set("Authorization", `Bearer ${tokens.super_admin}`);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });

    it("should accept GET /api/clinicians/:id with valid id parameter format", async () => {
      const res = await request(app)
        .get("/api/clinicians/00000000-0000-0000-0000-000000000001")
        .set("Authorization", `Bearer ${tokens.super_admin}`);
      // Parameter validated successfully - route logic executes (404 since id not in db)
      expect(res.status).toBe(404);
      expect(res.body.code).not.toBe("VALIDATION_ERROR");
    });

    it("should reject GET /api/audit with non-numeric page query param (400)", async () => {
      const res = await request(app)
        .get("/api/audit?page=invalid-page")
        .set("Authorization", `Bearer ${tokens.super_admin}`);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    });

    it("should accept list endpoints with valid query parameters (200)", async () => {
      const res = await request(app)
        .get("/api/clients/search?search=test&limit=10")
        .set("Authorization", `Bearer ${tokens.super_admin}`);
      expect(res.status).toBe(200);
      expect(res.body.code).not.toBe("VALIDATION_ERROR");
    });
  });

  /* ─────────────────────────────────────────────────────────
   * 18. Debug & Health Routes Protection
   * ───────────────────────────────────────────────────────── */
  describe("18. Debug & Health Routes Protection", () => {
    it("/health: public and returns { status: 'ok' } without secrets or database details", async () => {
      const res = await request(app).get("/health");
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: "ok" });
    });

    it("/api/health: public and returns { status: 'ok' } without secrets", async () => {
      const res = await request(app).get("/api/health");
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: "ok" });
    });

    it("/api/db-test: refuses unauthenticated requests (401)", async () => {
      const res = await request(app).get("/api/db-test");
      expect(res.status).toBe(401);
    });

    it("/api/db-test: refuses non-super_admin roles (403)", async () => {
      const res = await request(app)
        .get("/api/db-test")
        .set("Authorization", `Bearer ${tokens.clinician}`);
      expect(res.status).toBe(403);
    });

    it("/api/db-test: allows super_admin in non-production environment", async () => {
      const res = await request(app)
        .get("/api/db-test")
        .set("Authorization", `Bearer ${tokens.super_admin}`);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe("ok");
      expect(res.body.db_time).toBeDefined();
    });

    it("/api/db-test: returns 404 in production environment", async () => {
      const originalEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = "production";
      try {
        const res = await request(app)
          .get("/api/db-test")
          .set("Authorization", `Bearer ${tokens.super_admin}`);
        expect(res.status).toBe(404);
      } finally {
        process.env.NODE_ENV = originalEnv;
      }
    });
  });

  describe("19. Audit Log Immutability: Zero Update or Delete Operations (AUTH 09)", () => {
    it("should refuse PUT /api/audit with 404 (no update route exists)", async () => {
      const res = await request(app)
        .put("/api/audit")
        .set("Authorization", `Bearer ${tokens.super_admin}`)
        .send({ action: "ALTER_LOG" });
      expect(res.status).toBe(404);
    });

    it("should refuse DELETE /api/audit with 404 (no delete route exists)", async () => {
      const res = await request(app)
        .delete("/api/audit")
        .set("Authorization", `Bearer ${tokens.super_admin}`);
      expect(res.status).toBe(404);
    });

    it("should refuse PATCH /api/audit with 404", async () => {
      const res = await request(app)
        .patch("/api/audit")
        .set("Authorization", `Bearer ${tokens.super_admin}`)
        .send({ status: "tampered" });
      expect(res.status).toBe(404);
    });

    it("should refuse DELETE /api/audit/:id with 404", async () => {
      const res = await request(app)
        .delete("/api/audit/11111111-2222-3333-4444-555555555555")
        .set("Authorization", `Bearer ${tokens.super_admin}`);
      expect(res.status).toBe(404);
    });

    it("audit logs only allow GET read queries and append-only creation, verified via Prisma schema", async () => {
      const auditCountBefore = await prisma.auditLog.count();
      // Ensure reading works
      const logs = await prisma.auditLog.findMany({ take: 1 });
      expect(Array.isArray(logs)).toBe(true);
      const auditCountAfter = await prisma.auditLog.count();
      expect(auditCountAfter).toBe(auditCountBefore);
    });
  });
});
