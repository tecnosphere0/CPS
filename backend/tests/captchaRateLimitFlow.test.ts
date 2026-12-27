import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import {
  clearFailedLogin,
  isCaptchaRequired,
} from "../middleware/authRateLimiter.js";
import { hashEmail } from "../lib/crypto.js";
import authConfig from "../config/authConfig.js";

const testPassword = process.env.TEST_PASSWORD || "TestPassword123!";
const wrongPassword = "WrongPassword999!";

describe("R7: CAPTCHA Threshold & Rate Limiting Flow", () => {
  let superAdminUser: any;
  let emailHash: string;
  const testIp = "192.168.10.42";

  beforeAll(async () => {
    superAdminUser = await prisma.user.findFirst({
      where: { role: "super_admin" },
    });
    emailHash = hashEmail(superAdminUser.email);
  });

  beforeEach(async () => {
    await clearFailedLogin(`ip:${testIp}`);
    await clearFailedLogin(`account:${emailHash}`);
  });

  afterEach(async () => {
    await clearFailedLogin(`ip:${testIp}`);
    await clearFailedLogin(`account:${emailHash}`);
  });

  it("GET /api/auth/captcha-config returns provider, siteKey and required status", async () => {
    const res = await request(app)
      .get("/api/auth/captcha-config")
      .set("X-Forwarded-For", testIp);

    expect(res.status).toBe(200);
    expect(res.body.provider).toBeDefined();
    expect(res.body.siteKey).toBeDefined();
    expect(res.body.required).toBe(false);
  });

  // NOTE: this test deliberately does NOT override authConfig.rateLimiting.maxFailedAttempts.
  // It exercises the REAL configured default so a regression that silently restores the old
  // block-at-10 value is caught (review F5 / spec B1: CAPTCHA + temporary block both at 5).
  it("exercises the REAL default: <5 failures = no captcha/block; the 5th failure applies the temporary block AND requires CAPTCHA (spec B1)", async () => {
    // Guard the default directly: the live config must be 5, not the superseded 10.
    expect(authConfig.rateLimiting.maxFailedAttempts).toBe(5);
    expect(authConfig.rateLimiting.captchaThreshold).toBe(5);

    // 1. Attempts 1 to 4: failures return 401 without requiring CAPTCHA and without a block
    for (let i = 1; i <= 4; i++) {
      const res = await request(app)
        .post("/api/auth/login")
        .set("X-Forwarded-For", testIp)
        .send({ email: superAdminUser.email, password: wrongPassword });

      expect(res.status).toBe(401);
      expect(res.body.blocked).toBe(false);
      expect(await isCaptchaRequired(testIp, emailHash)).toBe(false);
    }

    // After 4 failures, captcha is NOT required
    const configAfter4 = await request(app)
      .get("/api/auth/captcha-config")
      .set("X-Forwarded-For", testIp);
    expect(configAfter4.body.required).toBe(false);

    // 2. 5th failure: still 401, but the temporary block is now applied (proves default = 5, not 10)
    const res5 = await request(app)
      .post("/api/auth/login")
      .set("X-Forwarded-For", testIp)
      .send({ email: superAdminUser.email, password: wrongPassword });
    expect(res5.status).toBe(401);
    expect(res5.body.blocked).toBe(true);
    expect(res5.body.blockedUntil).toBeDefined();

    // 3. The 5-failure threshold also makes CAPTCHA required (shown together with the block)
    expect(await isCaptchaRequired(testIp, emailHash)).toBe(true);
    const configAfter5 = await request(app)
      .get("/api/auth/captcha-config")
      .set("X-Forwarded-For", testIp);
    expect(configAfter5.body.required).toBe(true);

    // 4. The next attempt (even with a valid CAPTCHA + correct password) is temporarily blocked (429)
    const blockedRes = await request(app)
      .post("/api/auth/login")
      .set("X-Forwarded-For", testIp)
      .send({
        email: superAdminUser.email,
        password: testPassword,
        recaptchaToken: "valid-mock-token",
      });

    expect(blockedRes.status).toBe(429);
    expect(blockedRes.body.code).toBe("ACCOUNT_TEMPORARILY_BLOCKED");
    // The 429 response signals CAPTCHA is required too — CAPTCHA + block shown together at 5 (spec B1)
    expect(blockedRes.body.captchaRequired).toBe(true);
  });
});
