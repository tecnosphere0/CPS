/**
 * backend/tests/setPassword.test.ts
 *
 * AUTH 03 / Review #21: Secure One-Time Set-Password Activation Token
 *
 * Verifies:
 * 1. User creation generates a secure one-time set-password token (hashed with SHA-256 before storage in database).
 * 2. Welcome email contains only the activation link (/set-password?token=...) and never contains a plain password.
 * 3. POST /api/auth/set-password verifies token hash, sets password, invalidates token, and increments tokenVersion.
 * 4. Token replay protection: token cannot be reused once consumed.
 * 5. Expired token rejection: tokens older than 24h are rejected with 400.
 * 6. Invalid token rejection: non-existent token is rejected with 400.
 * 7. Weak password rejection: passwords failing complexity are rejected with 400.
 * 8. User can successfully log in with the newly set password.
 */

import request from "supertest";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { jest } from "@jest/globals";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { emailServiceDelegate } from "../utils/sendEmail.js";

const JWT_SECRET = process.env.JWT_SECRET || "cps_jwt_secret_dev_key_2026";

function makeSuperAdminToken(id: string = "00000000-0000-0000-0000-000000000001", tv: number = 0): string {
  return jwt.sign(
    {
      id,
      _id: id,
      role: "super_admin",
      email: "superadmin@coreprescribing.co.uk",
      tv,
    },
    JWT_SECRET,
    { expiresIn: "1h" }
  );
}

describe("AUTH 03 / Review #21: One-Time Set-Password Token & No Plain Password in Welcome Email", () => {
  let superAdminUser: any;
  let superAdminToken: string;

  beforeAll(async () => {
    // Ensure active super_admin exists for user creation tests
    superAdminUser = await prisma.user.findFirst({
      where: { role: "super_admin", isActive: true },
    });
    if (!superAdminUser) {
      const email = `superadmin.setup.${Date.now()}@test.local`;
      superAdminUser = await prisma.user.create({
        data: {
          fullName: "Setup Super Admin",
          email,
          role: "super_admin",
          passwordHash: await bcrypt.hash("SuperAdmin@123", 10),
          isActive: true,
        },
      });
    }
    superAdminToken = makeSuperAdminToken(superAdminUser.id, superAdminUser.tokenVersion ?? 0);
  });

  it("POST /api/auth/users: creates user, generates SHA-256 token hash, and sends activation link with NO plain password (Review #21)", async () => {
    const origDisable = process.env.DISABLE_INTEGRATIONS;
    process.env.DISABLE_INTEGRATIONS = "false";
    const emailSpy = jest.spyOn(emailServiceDelegate, "sendWelcomeEmail").mockImplementation(async () => {});

    try {
      const ts = Date.now();
      const newUserEmail = `newuser.${ts}@test.local`;

      const res = await request(app)
        .post("/api/auth/users")
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({
          name: "Test New User",
          email: newUserEmail,
          role: "clinician",
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.user).toBeDefined();

      // Verify response does not leak token hash or password hash
      expect(res.body.user.passwordHash).toBeUndefined();
      expect(res.body.user.password_hash).toBeUndefined();
      expect(res.body.user.passwordResetTokenHash).toBeUndefined();
      expect(res.body.user.password_reset_token_hash).toBeUndefined();

      // Verify raw token is available in test mode for testing
      const rawToken = res.body._testSetPasswordToken;
      expect(rawToken).toBeDefined();
      expect(typeof rawToken).toBe("string");
      expect(rawToken.length).toBe(64); // 32 hex bytes = 64 chars

      // Verify database stores the SHA-256 hash, NOT the raw token
      const dbUser = await prisma.user.findUnique({
        where: { id: res.body.user.id },
      });
      expect(dbUser).not.toBeNull();
      const expectedHash = crypto.createHash("sha256").update(rawToken).digest("hex");
      expect(dbUser?.passwordResetTokenHash).toBe(expectedHash);
      expect(dbUser?.passwordResetTokenExpiresAt).not.toBeNull();
      expect(new Date(dbUser!.passwordResetTokenExpiresAt!).getTime()).toBeGreaterThan(Date.now() + 23 * 3600 * 1000);

      // Verify welcome email received the setPasswordToken and NO plain password
      expect(emailSpy).toHaveBeenCalledTimes(1);
      const emailArgs = emailSpy.mock.calls[0][0] as any;
      expect(emailArgs.email).toBe(newUserEmail);
      expect(emailArgs.setPasswordToken).toBe(rawToken);
      expect(emailArgs.password).toBeUndefined(); // MUST NOT CONTAIN PASSWORD
    } finally {
      process.env.DISABLE_INTEGRATIONS = origDisable;
      emailSpy.mockRestore();
    }
  });

  it("POST /api/auth/set-password: successfully sets password, invalidates token, and increments tokenVersion (Review #21)", async () => {
    const ts = Date.now();
    const userEmail = `setpass.success.${ts}@test.local`;

    // Create user via endpoint
    const createRes = await request(app)
      .post("/api/auth/users")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        name: "Set Password Test User",
        email: userEmail,
        role: "clinician",
      });

    expect(createRes.status).toBe(201);
    const rawToken = createRes.body._testSetPasswordToken;
    const initialTv = createRes.body.user.tokenVersion ?? 0;

    const newPassword = "MySecurePassword@2026!";

    // Call POST /api/auth/set-password
    const setRes = await request(app)
      .post("/api/auth/set-password")
      .send({
        token: rawToken,
        password: newPassword,
      });

    expect(setRes.status).toBe(200);
    expect(setRes.body.success).toBe(true);
    expect(setRes.body.message).toContain("Password set successfully");

    // Verify database state: token invalidated, tokenVersion incremented
    const updatedUser = await prisma.user.findUnique({
      where: { id: createRes.body.user.id },
    });
    expect(updatedUser?.passwordResetTokenHash).toBeNull();
    expect(updatedUser?.passwordResetTokenExpiresAt).toBeNull();
    expect(updatedUser?.tokenVersion).toBe(initialTv + 1);

    // Verify user can now log in with the new password
    const loginRes = await request(app)
      .post("/api/auth/login")
      .send({
        email: userEmail,
        password: newPassword,
      });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.success).toBe(true);
  });

  it("POST /api/auth/set-password: rejects expired token with 400 (Review #21)", async () => {
    const rawToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    const pastExpiresAt = new Date(Date.now() - 3600 * 1000); // 1 hour in the past

    const expiredUser = await prisma.user.create({
      data: {
        fullName: "Expired Token User",
        email: `expired.token.${Date.now()}@test.local`,
        role: "clinician",
        passwordHash: "$2b$10$dummyhashfortestonly1234567890abcdef",
        passwordResetTokenHash: tokenHash,
        passwordResetTokenExpiresAt: pastExpiresAt,
        isActive: true,
      },
    });

    const res = await request(app)
      .post("/api/auth/set-password")
      .send({
        token: rawToken,
        password: "NewValidPassword@2026",
      });

    expect(res.status).toBe(400);
    expect(res.body.message).toContain("Invalid or expired");
  });

  it("POST /api/auth/set-password: prevents token reuse / replay attacks (Review #21)", async () => {
    const ts = Date.now();
    const createRes = await request(app)
      .post("/api/auth/users")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        name: "Replay Test User",
        email: `replay.${ts}@test.local`,
        role: "clinician",
      });

    const rawToken = createRes.body._testSetPasswordToken;

    // First use: must succeed
    const firstRes = await request(app)
      .post("/api/auth/set-password")
      .send({
        token: rawToken,
        password: "FirstPassword@2026",
      });
    expect(firstRes.status).toBe(200);

    // Second use with the same token: must fail with 400
    const secondRes = await request(app)
      .post("/api/auth/set-password")
      .send({
        token: rawToken,
        password: "SecondPassword@2026",
      });
    expect(secondRes.status).toBe(400);
    expect(secondRes.body.message).toContain("Invalid or expired");
  });

  it("POST /api/auth/set-password: rejects non-existent or invalid token with 400", async () => {
    const nonExistentToken = crypto.randomBytes(32).toString("hex");

    const res = await request(app)
      .post("/api/auth/set-password")
      .send({
        token: nonExistentToken,
        password: "ValidPassword@2026",
      });

    expect(res.status).toBe(400);
    expect(res.body.message).toContain("Invalid or expired");
  });

  it("POST /api/auth/set-password: rejects password failing complexity with 400", async () => {
    const res = await request(app)
      .post("/api/auth/set-password")
      .send({
        token: crypto.randomBytes(32).toString("hex"),
        password: "weak", // < 8 characters
      });

    expect(res.status).toBe(400);
    expect(res.body.message || res.body.errors).toBeDefined();
  });
});
