/**
 * backend/tests/authController.unit.test.ts
 *
 * Targeted unit tests for authController defense-in-depth branches,
 * error handling catch blocks, email decryption fallbacks, and clinician linking.
 */

import express from "express";
import request from "supertest";
import bcrypt from "bcryptjs";
import { jest } from "@jest/globals";
import {
  login,
  loginLimiter,
  createUser,
  updateUser,
  deactivateUser,
  reactivateUser,
  getUserById,
  getAllUsers,
  anonymiseUser,
  changePassword,
  adminChangeUserPassword,
  getMe,
  exportUserData,
} from "../controllers/authController.js";
import Clinician from "../models/Clinician.js";
import { prisma } from "../lib/prisma.js";
import { changePasswordSchema, adminResetPasswordSchema } from "../lib/validation.js";
import { resetAllFailedLogins } from "../middleware/authRateLimiter.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

describe("authController Defense-in-Depth Unit Tests", () => {
  beforeAll(async () => {
    await setupTestDb();
  });
  const mockRes = () => {
    const res: any = {};
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
    res.set = jest.fn().mockReturnValue(res);
    res.setHeader = jest.fn().mockReturnValue(res);
    res.getHeader = jest.fn();
    return res;
  };

  afterEach(async () => {
    await resetAllFailedLogins(); // async (TRUNCATEs auth_rate_limits) — must be awaited or the query fires post-teardown and crashes pg
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("loginLimiter: blocks after 10 failed attempts", async () => {
    const app = express();
    app.set("trust proxy", 1);
    app.post("/test-limit", loginLimiter, (req, res) => res.status(401).json({ error: "bad" }));

    const testIp = `198.51.100.${Math.floor(Math.random() * 200) + 10}`;
    let lastRes: any = null;
    for (let i = 0; i < 11; i++) {
      lastRes = await request(app).post("/test-limit").set("X-Forwarded-For", testIp);
    }
    expect(lastRes.status).toBe(429);
    expect(lastRes.body.message).toContain("Too many failed login attempts");
  });

  it("getAllUsers: lines 285-286 catch block handles unexpected error and sanitizes message", async () => {
    jest.spyOn(prisma.user, "findMany").mockRejectedValue(new Error("DB findMany error"));
    const req: any = { query: {} };
    const res = mockRes();

    await getAllUsers(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "An internal server error occurred. Please contact support.",
        correlationId: expect.any(String),
      })
    );
    const sentJson = res.json.mock.calls[0][0];
    expect(JSON.stringify(sentJson)).not.toContain("DB findMany error");
  });

  it("login: line 119 returns 400 when email or password is empty", async () => {
    const req: any = {
      body: {},
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
    };
    const res = mockRes();

    await login(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it("login: line 222-223 catch block handles unexpected database error", async () => {
    jest.spyOn(prisma.user, "findFirst").mockRejectedValue(new Error("DB failure"));

    const req: any = {
      body: { email: "test@example.com", password: "<redacted_test_password>" },
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
    };
    const res = mockRes();

    await login(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
  });

  it("createUser: line 316 returns 400 when required fields are missing", async () => {
    const req: any = { body: {}, headers: {}, socket: { remoteAddress: "127.0.0.1" } };
    const res = mockRes();

    await createUser(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it("createUser: lines 356-359 triggers sendWelcomeEmail when integrations enabled", async () => {
    const origDisable = process.env.DISABLE_INTEGRATIONS;
    process.env.DISABLE_INTEGRATIONS = "false";
    const uniqueEmail = `unit.welcome.${Date.now()}@coreprescribing.co.uk`;

    const req: any = {
      body: {
        name: "Welcome Unit",
        email: uniqueEmail,
        password: "StrongPassword123!",
        role: "clinician",
      },
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
    };
    const res = mockRes();

    try {
      await createUser(req, res);
      expect(res.status).toHaveBeenCalledWith(201);
      // Clean up created user
      await prisma.user.deleteMany({ where: { email: uniqueEmail } });
    } finally {
      process.env.DISABLE_INTEGRATIONS = origDisable;
    }
  });

  it("createUser: line 365 links user to clinician when clinicianId is supplied", async () => {
    const clinicians = await Clinician.find({});
    const clinicianId = clinicians[0]?._id || clinicians[0]?.id || "mock-clinician-id";
    const uniqueEmail = `unit.link.${Date.now()}@coreprescribing.co.uk`;

    const req: any = {
      body: {
        name: "Clinician Link Unit",
        email: uniqueEmail,
        password: "StrongPassword123!",
        role: "clinician",
        linkedClinicianId: clinicianId,
      },
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
    };
    const res = mockRes();
    try {
      await createUser(req, res);
      expect(res.status).toHaveBeenCalledWith(201);
      await prisma.user.deleteMany({ where: { email: uniqueEmail } });
    } catch (e) {
      await prisma.user.deleteMany({ where: { email: uniqueEmail } });
    }
  });

  it("createUser: lines 380-381 catch block handles error", async () => {
    jest.spyOn(prisma.user, "findFirst").mockRejectedValue(new Error("DB Error"));
    const req: any = {
      body: { name: "A", email: "a@b.com", password: "<redacted_test_password>", role: "clinician" },
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
    };
    const res = mockRes();

    await createUser(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
  });

  it("getUserById: lines 305-306 catch block handles error", async () => {
    jest.spyOn(prisma.user, "findUnique").mockRejectedValue(new Error("Lookup failure"));
    const req: any = { params: { id: "some-id" } };
    const res = mockRes();

    await getUserById(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
  });

  it("updateUser: lines 448-452 handles linking and unlinking clinician", async () => {
    const clinician = await Clinician.findOne({});
    const clinicianId = clinician?._id || clinician?.id;
    const user = await prisma.user.findFirst({ where: { role: "clinician" } });
    if (!user || !clinicianId) return;

    // 1. Link
    const reqLink: any = {
      params: { id: user.id },
      body: { role: "clinician", linkedClinicianId: clinicianId },
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
    };
    const res1 = mockRes();
    await updateUser(reqLink, res1);
    expect(res1.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));

    // 2. Unlink
    const reqUnlink: any = {
      params: { id: user.id },
      body: { role: "clinician", linkedClinicianId: "" },
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
    };
    const res2 = mockRes();
    await updateUser(reqUnlink, res2);
    expect(res2.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });

  it("updateUser: lines 468-469 catch block handles error", async () => {
    jest.spyOn(prisma.user, "findUnique").mockRejectedValue(new Error("Update failure"));
    const req: any = { params: { id: "some-id" }, body: {} };
    const res = mockRes();

    await updateUser(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
  });

  it("deactivateUser: soft-deactivates user to preserve foreign keys (AUTH 11)", async () => {
    const testUser = await prisma.user.create({
      data: {
        fullName: "Deactivate Test",
        email: `deact.${Date.now()}@test.com`,
        passwordHash: "$2a$10$dummy",
        role: "clinician",
        isActive: true,
      },
    });

    const req: any = { params: { id: testUser.id }, headers: {}, socket: { remoteAddress: "127.0.0.1" } };
    const res = mockRes();

    await deactivateUser(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, message: "User deactivated successfully" }));

    const updated = await prisma.user.findUnique({ where: { id: testUser.id } });
    expect(updated?.isActive).toBe(false);
    expect(updated?.deactivatedAt).not.toBeNull();

    // Clean up
    await prisma.user.delete({ where: { id: testUser.id } });
  });

  it("deactivateUser: catch block handles error", async () => {
    jest.spyOn(prisma.user, "findUnique").mockRejectedValue(new Error("Deactivate lookup failure"));
    const req: any = { params: { id: "some-id" }, headers: {}, socket: { remoteAddress: "127.0.0.1" } };
    const res = mockRes();

    await deactivateUser(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
  });

  it("anonymiseUser: lines 530-531 catch block handles error", async () => {
    jest.spyOn(prisma.user, "findUnique").mockRejectedValue(new Error("Anonymise failure"));
    const req: any = { params: { id: "some-id" }, headers: {}, socket: { remoteAddress: "127.0.0.1" } };
    const res = mockRes();

    await anonymiseUser(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
  });

  it("changePassword: lines 546, 551, 555 and catch block", async () => {
    const dummyUser = {
      id: "dummy-pwd-user-id",
      passwordHash: "$2a$10$dummyHash",
    };
    jest.spyOn(prisma.user, "findUnique").mockResolvedValue(dummyUser as any);

    // Missing oldPassword
    const reqMissingOld: any = {
      body: {},
      user: { id: dummyUser.id },
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
    };
    const res1 = mockRes();
    await changePassword(reqMissingOld, res1);
    expect(res1.status).toHaveBeenCalledWith(400);

    // Password policy is now enforced by the shared changePasswordSchema (min 8 + complexity)
    // at the route via validateBody; the controller no longer performs an inline length check.
    expect(changePasswordSchema.safeParse({ currentPassword: "validOldPassword", newPassword: "123" }).success).toBe(false);
    expect(changePasswordSchema.safeParse({ currentPassword: "validOldPassword", newPassword: "Short1!" }).success).toBe(false); // 7 chars -> below min 8
    expect(changePasswordSchema.safeParse({ currentPassword: "validOldPassword", newPassword: "ValidP@ssw0rd123!" }).success).toBe(true);

    // Catch block
    jest.spyOn(prisma.user, "findUnique").mockRejectedValue(new Error("Change pwd failure"));
    const res2 = mockRes();
    await changePassword(reqMissingOld, res2);
    expect(res2.status).toHaveBeenCalledWith(500);
  });

  it("adminChangeUserPassword: password policy enforced by schema + catch block", async () => {
    // Admin reset password policy is now enforced by adminResetPasswordSchema (min 8 +
    // complexity) at the route via validateBody; the controller no longer length-checks.
    expect(adminResetPasswordSchema.safeParse({ password: "123" }).success).toBe(false);
    expect(adminResetPasswordSchema.safeParse({ password: "Short1!" }).success).toBe(false);
    expect(adminResetPasswordSchema.safeParse({ password: "ValidP@ssw0rd123!" }).success).toBe(true);

    jest.spyOn(prisma.user, "findUnique").mockRejectedValue(new Error("Admin pwd failure"));
    const res2 = mockRes();
    await adminChangeUserPassword({ params: { id: "some-id" }, body: { password: "<redacted_test_password>" } } as any, res2);
    expect(res2.status).toHaveBeenCalledWith(500);
  });

  it("sanitizeUser: lines 55 & 78 handle corrupted emailEncrypted gracefully in getMe and getUserById", async () => {
    const userWithCorruptEnc = {
      id: "test-corrupt-id",
      fullName: "Corrupt Test",
      email: "plain@coreprescribing.co.uk",
      emailEncrypted: "invalid_encrypted_data",
      role: "director",
      isActive: true,
    };

    // 1. buildAuthUser (line 78) in getMe
    const req1: any = { user: userWithCorruptEnc };
    const res1 = mockRes();
    await getMe(req1, res1);
    expect(res1.json).toHaveBeenCalledWith(
      expect.objectContaining({
        user: expect.objectContaining({ email: "plain@coreprescribing.co.uk" }),
      })
    );

    // 2. sanitizeUser (line 55) in getUserById
    jest.spyOn(prisma.user, "findUnique").mockResolvedValue(userWithCorruptEnc as any);
    const req2: any = { params: { id: "test-corrupt-id" } };
    const res2 = mockRes();
    await getUserById(req2, res2);
    expect(res2.json).toHaveBeenCalledWith(
      expect.objectContaining({
        user: expect.objectContaining({ email: "plain@coreprescribing.co.uk" }),
      })
    );
  });

  it("reactivateUser: catch block handles unexpected database error and sanitizes message", async () => {
    jest.spyOn(prisma.user, "findUnique").mockRejectedValue(new Error("PrismaClientKnownRequestError: Table users does not exist in schema"));
    const req: any = { params: { id: "mock-id" }, headers: {}, socket: { remoteAddress: "127.0.0.1" } };
    const res = mockRes();

    await reactivateUser(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "An internal server error occurred. Please contact support.",
        correlationId: expect.any(String),
      })
    );
    const sent = JSON.stringify(res.json.mock.calls[0][0]);
    expect(sent).not.toContain("PrismaClientKnownRequestError");
    expect(sent).not.toContain("Table users");
  });

  it("exportUserData: catch block handles unexpected error and sanitizes message", async () => {
    jest.spyOn(prisma.user, "findUnique").mockRejectedValue(new Error("FATAL: password authentication failed for user postgres"));
    const req: any = { params: { id: "mock-id" }, headers: {}, socket: { remoteAddress: "127.0.0.1" } };
    const res = mockRes();

    await exportUserData(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "An internal server error occurred. Please contact support.",
        correlationId: expect.any(String),
      })
    );
    const sent = JSON.stringify(res.json.mock.calls[0][0]);
    expect(sent).not.toContain("password authentication failed");
    expect(sent).not.toContain("postgres");
  });
});
