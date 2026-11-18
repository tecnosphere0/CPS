import dotenv from "dotenv";
dotenv.config();
import { v4 as uuidv4 } from "uuid";
import bcrypt from "bcryptjs";
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { hashEmail, encryptEmail } from "../lib/crypto.js";
import { resetAllFailedLogins } from "../middleware/authRateLimiter.js";

const initialPassword = "LifecyclePassword123!";
const updatedPassword = "UpdatedPassword456!";

describe("End-to-End Session Lifecycle Integration Test", () => {
  const uniqueId = uuidv4();
  const testEmail = `session-lifecycle-${uniqueId}@example.com`;
  const testIp = "198.51.100.77";
  let userId: string;

  beforeAll(async () => {
    await resetAllFailedLogins();

    userId = uuidv4();
    const passwordHash = await bcrypt.hash(initialPassword, 10);
    const emailHash = hashEmail(testEmail);
    const emailEncrypted = encryptEmail(testEmail);

    await prisma.$executeRawUnsafe(
      `INSERT INTO users (id, full_name, email, password_hash, role, is_active, email_hash, email_encrypted, last_login_at, token_version, created_at)
       VALUES ($1::uuid, $2, $3, $4, 'clinician', true, $5, $6, NOW(), 0, NOW())`,
      userId,
      "Session Lifecycle User",
      testEmail,
      passwordHash,
      emailHash,
      emailEncrypted
    );
  });

  afterAll(async () => {
    await resetAllFailedLogins();
    await prisma.$executeRawUnsafe(`UPDATE users SET is_active = false WHERE id = $1::uuid`, userId);
  });

  it("completes full lifecycle: login -> mutation with returned CSRF -> change password without re-login -> logout session 1 -> old token 401 -> session 2 remains valid", async () => {
    // 1. Session 1: Login
    const loginRes1 = await request(app)
      .post("/api/auth/login")
      .set("X-Forwarded-For", testIp)
      .send({ email: testEmail, password: initialPassword });

    expect(loginRes1.status).toBe(200);
    expect(loginRes1.body.success).toBe(true);
    expect(loginRes1.body.token).toBeDefined();
    expect(loginRes1.body.csrfToken).toBeDefined();

    const session1Token = loginRes1.body.token;
    const session1Csrf = loginRes1.body.csrfToken;
    const session1Cookies = loginRes1.headers["set-cookie"];

    // 2. First mutation succeeds immediately using the CSRF token returned at login
    const changePwdRes = await request(app)
      .put("/api/auth/change-password")
      .set("Authorization", `Bearer ${session1Token}`)
      .set("Cookie", session1Cookies)
      .set("x-csrf-token", session1Csrf)
      .send({
        currentPassword: initialPassword,
        newPassword: updatedPassword,
      });

    expect(changePwdRes.status).toBe(200);
    expect(changePwdRes.body.success).toBe(true);
    expect(changePwdRes.body.token).toBeDefined();
    expect(changePwdRes.body.csrfToken).toBeDefined();

    const session1NewToken = changePwdRes.body.token;
    const session1NewCsrf = changePwdRes.body.csrfToken;
    const session1NewCookies = changePwdRes.headers["set-cookie"];
    expect(session1NewToken).not.toBe(session1Token);

    // 3. User continues without re-login: requests with updated session token succeed
    const meResAfterPwdChange = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${session1NewToken}`)
      .set("Cookie", session1NewCookies);

    expect(meResAfterPwdChange.status).toBe(200);
    expect(meResAfterPwdChange.body.user.id).toBe(userId);

    // Pre-password-change token is invalidated by tokenVersion bump
    const preChangeTokenRes = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${session1Token}`);

    expect(preChangeTokenRes.status).toBe(401);
    expect(preChangeTokenRes.body.code).toBe("TOKEN_INVALID");

    // 4. Concurrently log in Session 2 (e.g. from second device/browser)
    const loginRes2 = await request(app)
      .post("/api/auth/login")
      .set("X-Forwarded-For", "198.51.100.88")
      .send({ email: testEmail, password: updatedPassword });

    expect(loginRes2.status).toBe(200);
    expect(loginRes2.body.success).toBe(true);
    const session2Token = loginRes2.body.token;
    const session2Csrf = loginRes2.body.csrfToken;
    const session2Cookies = loginRes2.headers["set-cookie"];

    // Verify Session 2 works
    const session2MeRes = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${session2Token}`)
      .set("Cookie", session2Cookies);

    expect(session2MeRes.status).toBe(200);
    expect(session2MeRes.body.user.id).toBe(userId);

    // 5. Session 1 logs out
    const logoutRes1 = await request(app)
      .post("/api/auth/logout")
      .set("Authorization", `Bearer ${session1NewToken}`)
      .set("Cookie", session1NewCookies)
      .set("x-csrf-token", session1NewCsrf);

    expect(logoutRes1.status).toBe(200);

    // 6. Copied old token from Session 1 returns 401 TOKEN_INVALID (jti revoked)
    const loggedOutSession1Req = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${session1NewToken}`);

    expect(loggedOutSession1Req.status).toBe(401);
    expect(loggedOutSession1Req.body.code).toBe("TOKEN_INVALID");

    // 7. Second session remains valid and continues to work!
    const session2ActiveReq = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${session2Token}`)
      .set("Cookie", session2Cookies);

    expect(session2ActiveReq.status).toBe(200);
    expect(session2ActiveReq.body.user.id).toBe(userId);

    // Session 2 can also perform logout cleanly
    const logoutRes2 = await request(app)
      .post("/api/auth/logout")
      .set("Authorization", `Bearer ${session2Token}`)
      .set("Cookie", session2Cookies)
      .set("x-csrf-token", session2Csrf);

    expect(logoutRes2.status).toBe(200);
  });
});
