/**
 * backend/tests/userActivity.test.ts
 *
 * AUTH 10: User Activity Tracking Integration Tests
 *
 * Verifies:
 * 1. last_login_at timestamp is updated on successful login.
 * 2. last_login_at timestamp does NOT update on token verification / /api/auth/me.
 * 3. last_login_at timestamp does NOT update on failed login attempts.
 * 4. Super Admin can query the complete chronological activity trail of any user via GET /api/audit?userId=...
 * 5. Non-super_admin roles are forbidden from querying user audit activity.
 */

import request from "supertest";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { testOnlyCleanUsers } from "./testDbHelper.js";
import { hashEmail, encryptEmail } from "../lib/crypto.js";

const JWT_SECRET = process.env.JWT_SECRET || "cps_jwt_secret_dev_key_2026";
const testPassword = process.env.TEST_PASSWORD || "<redacted_test_password>";

function makeToken(role: string, id: string, tv: number = 0): string {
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

describe("AUTH 10: User Activity Tracking and Audit History", () => {
  let superAdminToken: string;
  let superAdminUser: any;
  let testUser: any;
  const testUserEmail = `activity.tracker.${Date.now()}@coreprescribing.co.uk`;

  beforeAll(async () => {
    superAdminUser = await prisma.user.findFirst({ where: { role: "super_admin" } });
    superAdminToken = superAdminUser
      ? makeToken("super_admin", superAdminUser.id, superAdminUser.tokenVersion ?? 0)
      : makeToken("super_admin", "00000000-0000-0000-0000-000000000001", 0);

    // Create an isolated test user with known password and initial null lastLoginAt
    const passwordHash = await bcrypt.hash(testPassword, 10);
    testUser = await prisma.user.create({
      data: {
        fullName: "Activity Tracking Test User",
        email: testUserEmail,
        emailHash: hashEmail(testUserEmail),
        emailEncrypted: encryptEmail(testUserEmail),
        passwordHash,
        role: "clinician",
        isActive: true,
        lastLoginAt: null,
      },
    });
  });

  afterAll(async () => {
    await testOnlyCleanUsers([testUser?.id]);
  });

  describe("1. last_login_at State Transitions", () => {
    it("should start with null last_login_at prior to any successful login", async () => {
      const u = await prisma.user.findUnique({ where: { id: testUser.id } });
      expect(u?.lastLoginAt).toBeNull();
    });

    it("should NOT update last_login_at on failed login attempts (wrong password)", async () => {
      const failedRes = await request(app)
        .post("/api/auth/login")
        .send({
          email: testUserEmail,
          password: "wrong_password_12345",
        });

      expect(failedRes.status).toBe(401);

      const uAfterFailure = await prisma.user.findUnique({ where: { id: testUser.id } });
      expect(uAfterFailure?.lastLoginAt).toBeNull();
    });

    it("should update last_login_at on successful login", async () => {
      const beforeLogin = Date.now();

      const loginRes = await request(app)
        .post("/api/auth/login")
        .send({
          email: testUserEmail,
          password: testPassword,
        });

      expect(loginRes.status).toBe(200);
      expect(loginRes.body.token).toBeDefined();

      const uAfterSuccess = await prisma.user.findUnique({ where: { id: testUser.id } });
      expect(uAfterSuccess?.lastLoginAt).not.toBeNull();
      const loginTime = uAfterSuccess?.lastLoginAt?.getTime() || 0;
      expect(loginTime).toBeGreaterThanOrEqual(beforeLogin - 2000);
    });

    it("should NOT update last_login_at on token verification or /api/auth/me", async () => {
      const userRecord = await prisma.user.findUnique({ where: { id: testUser.id } });
      const recordedLoginAt = userRecord?.lastLoginAt?.toISOString();

      const userToken = makeToken("clinician", testUser.id, userRecord?.tokenVersion ?? 0);

      // Call /api/auth/me
      const meRes = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${userToken}`);

      expect(meRes.status).toBe(200);

      const userRecordAfter = await prisma.user.findUnique({ where: { id: testUser.id } });
      expect(userRecordAfter?.lastLoginAt?.toISOString()).toBe(recordedLoginAt);
    });
  });

  describe("2. Chronological User Activity in Audit Trail", () => {
    it("should allow Super Admin to query chronological events for a specific user via GET /api/audit?userId=...", async () => {
      // 1. Generate an explicit audit activity for the user
      const currentUser = await prisma.user.findUnique({ where: { id: testUser.id } });
      const userToken = makeToken("clinician", testUser.id, currentUser?.tokenVersion ?? 0);
      await request(app)
        .put("/api/auth/change-password")
        .set("Authorization", `Bearer ${userToken}`)
        .send({
          oldPassword: testPassword,
          newPassword: "NewSecurePassword123!",
        });

      // 2. Super Admin queries audit log for this user
      const res = await request(app)
        .get(`/api/audit?userId=${testUser.id}`)
        .set("Authorization", `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.logs)).toBe(true);
      expect(res.body.logs.length).toBeGreaterThanOrEqual(1);

      // Verify all returned records belong strictly to the requested user
      for (const log of res.body.logs) {
        expect(log.userId).toBe(testUser.id);
      }

      // Verify chronological ordering (descending)
      for (let i = 0; i < res.body.logs.length - 1; i++) {
        const t1 = new Date(res.body.logs[i].createdAt).getTime();
        const t2 = new Date(res.body.logs[i + 1].createdAt).getTime();
        expect(t1).toBeGreaterThanOrEqual(t2);
      }
    });

    it("should refuse non-super_admin roles from accessing user activity audit trail", async () => {
      const currentUser = await prisma.user.findUnique({ where: { id: testUser.id } });
      const clinicianToken = makeToken("clinician", testUser.id, currentUser?.tokenVersion ?? 0);

      const res = await request(app)
        .get(`/api/audit?userId=${testUser.id}`)
        .set("Authorization", `Bearer ${clinicianToken}`);

      expect(res.status).toBe(403);
    });
  });
});
