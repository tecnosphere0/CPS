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

  it("4 failures = no captcha required; 5 failures = captcha required (rejected with 400, not 429); valid token accepted; 10 failures = 429", async () => {
    // 1. Attempts 1 to 4: Failures must return 401 without requiring CAPTCHA
    for (let i = 1; i <= 4; i++) {
      const res = await request(app)
        .post("/api/auth/login")
        .set("X-Forwarded-For", testIp)
        .send({ email: superAdminUser.email, password: wrongPassword });

      expect(res.status).toBe(401);
      expect(await isCaptchaRequired(testIp, emailHash)).toBe(false);
    }

    // After 4 failures, captcha is NOT required
    const configAfter4 = await request(app)
      .get("/api/auth/captcha-config")
      .set("X-Forwarded-For", testIp);
    expect(configAfter4.body.required).toBe(false);

    // 2. 5th failure: Attempt with wrong password
    const res5 = await request(app)
      .post("/api/auth/login")
      .set("X-Forwarded-For", testIp)
      .send({ email: superAdminUser.email, password: wrongPassword });
    expect(res5.status).toBe(401);

    // Now threshold of 5 is reached -> isCaptchaRequired is true
    expect(await isCaptchaRequired(testIp, emailHash)).toBe(true);
    const configAfter5 = await request(app)
      .get("/api/auth/captcha-config")
      .set("X-Forwarded-For", testIp);
    expect(configAfter5.body.required).toBe(true);

    // 3. Attempt without token must be rejected as CAPTCHA-REQUIRED (400, NOT 429)
    const resWithoutToken = await request(app)
      .post("/api/auth/login")
      .set("X-Forwarded-For", testIp)
      .send({ email: superAdminUser.email, password: testPassword });

    expect(resWithoutToken.status).toBe(400);
    expect(resWithoutToken.body.code).toBe("CAPTCHA_REQUIRED");
    expect(resWithoutToken.body.captchaRequired).toBe(true);

    // 4. Attempt with invalid captcha token is rejected with 400 CAPTCHA_INVALID
    const resInvalidToken = await request(app)
      .post("/api/auth/login")
      .set("X-Forwarded-For", testIp)
      .send({
        email: superAdminUser.email,
        password: testPassword,
        recaptchaToken: "invalid-captcha-token",
      });

    expect(resInvalidToken.status).toBe(400);
    expect(resInvalidToken.body.code).toBe("CAPTCHA_INVALID");

    // 5. Attempt with VALID mock token and correct password SUCCEEDS (200)
    const resValidToken = await request(app)
      .post("/api/auth/login")
      .set("X-Forwarded-For", testIp)
      .send({
        email: superAdminUser.email,
        password: testPassword,
        recaptchaToken: "valid-mock-token",
      });

    expect(resValidToken.status).toBe(200);
    expect(resValidToken.body.success).toBe(true);
    expect(resValidToken.body.token).toBeDefined();

    // 6. Push past maxFailedAttempts (10 failures) leads to temporary block (429)
    for (let i = 1; i <= 10; i++) {
      await request(app)
        .post("/api/auth/login")
        .set("X-Forwarded-For", testIp)
        .send({
          email: superAdminUser.email,
          password: wrongPassword,
          recaptchaToken: "valid-mock-token",
        });
    }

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
