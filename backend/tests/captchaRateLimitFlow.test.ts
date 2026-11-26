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

  // Guard: this suite exercises the REAL configured default (it never overrides
  // maxFailedAttempts). AUTH 05 requires the block at 5 failed attempts per IP, so a
  // silent regression of the default back to 10 must fail here.
  it("uses the real configured lockout default of 5 (no local override)", () => {
    expect(authConfig.rateLimiting.maxFailedAttempts).toBe(5);
  });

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

  it("4 failed logins in the window: NOT blocked and CAPTCHA not required", async () => {
    // Attempts 1 to 4: failures return 401, no CAPTCHA required, no block.
    for (let i = 1; i <= 4; i++) {
      const res = await request(app)
        .post("/api/auth/login")
        .set("X-Forwarded-For", testIp)
        .send({ email: superAdminUser.email, password: wrongPassword });

      expect(res.status).toBe(401);
      expect(await isCaptchaRequired(testIp, emailHash)).toBe(false);
    }

    // After 4 failures, CAPTCHA is NOT required…
    const configAfter4 = await request(app)
      .get("/api/auth/captcha-config")
      .set("X-Forwarded-For", testIp);
    expect(configAfter4.body.required).toBe(false);

    // …and the IP is NOT blocked: a correct-password login still succeeds (200).
    const resOk = await request(app)
      .post("/api/auth/login")
      .set("X-Forwarded-For", testIp)
      .send({ email: superAdminUser.email, password: testPassword });
    expect(resOk.status).toBe(200);
    expect(resOk.body.success).toBe(true);
  });

  it("5 failed logins in 15m from one IP: CAPTCHA required AND temporarily blocked (429)", async () => {
    // AUTH 05 (Appendix A Module 01 + SOW §9): the 5th failure triggers BOTH the
    // CAPTCHA and the temporary block (same trigger). maxFailedAttempts = 5.
    for (let i = 1; i <= 5; i++) {
      const res = await request(app)
        .post("/api/auth/login")
        .set("X-Forwarded-For", testIp)
        .send({ email: superAdminUser.email, password: wrongPassword });
      expect(res.status).toBe(401); // the 5th failure is still recorded as a 401
    }

    // CAPTCHA is now shown (config.required = true).
    expect(await isCaptchaRequired(testIp, emailHash)).toBe(true);
    const configAfter5 = await request(app)
      .get("/api/auth/captcha-config")
      .set("X-Forwarded-For", testIp);
    expect(configAfter5.body.required).toBe(true);

    // AND the IP is temporarily blocked: the next attempt is 429 even with a VALID
    // CAPTCHA token and the CORRECT password (the block middleware runs first).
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
  });
});
