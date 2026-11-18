import dotenv from "dotenv";
dotenv.config();
import { v4 as uuidv4 } from "uuid";
import bcrypt from "bcryptjs";
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { hashEmail, encryptEmail } from "../lib/crypto.js";

const testPassword = "OriginalPassword123!";
const newPassword = "NewStrongPassword456!";

describe("R5: changePassword Fresh Session & mustChangePassword Flow", () => {
  const uniqueId = uuidv4();
  const testEmail = `firstlogin-${uniqueId}@example.com`;
  let userId: string;

  beforeAll(async () => {
    userId = uuidv4();
    const passwordHash = await bcrypt.hash(testPassword, 10);
    const emailHash = hashEmail(testEmail);
    const emailEncrypted = encryptEmail(testEmail);

    // Create user with last_login_at = NULL to simulate first-login state
    await prisma.$executeRawUnsafe(
      `INSERT INTO users (id, full_name, email, password_hash, role, is_active, email_hash, email_encrypted, last_login_at, token_version, created_at)
       VALUES ($1::uuid, $2, $3, $4, 'clinician', true, $5, $6, NULL, 0, NOW())`,
      userId,
      "First Login User",
      testEmail,
      passwordHash,
      emailHash,
      emailEncrypted
    );
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`UPDATE users SET is_active = false WHERE id = $1::uuid`, userId);
  });

  it("mustChangePassword first-login flow works end to end", async () => {
    // 1. Initial login: mustChangePassword must be true because lastLoginAt was null
    const loginRes = await request(app)
      .post("/api/auth/login")
      .send({ email: testEmail, password: testPassword });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.success).toBe(true);
    expect(loginRes.body.user.mustChangePassword).toBe(true);
    expect(loginRes.body.token).toBeDefined();

    const oldToken = loginRes.body.token;
    const initialCsrfToken = loginRes.body.csrfToken;
    const loginCookies = loginRes.headers["set-cookie"];

    // 2. User changes password using their active session
    const changeRes = await request(app)
      .put("/api/auth/change-password")
      .set("Authorization", `Bearer ${oldToken}`)
      .set("Cookie", loginCookies)
      .set("x-csrf-token", initialCsrfToken || "")
      .send({
        currentPassword: testPassword,
        newPassword: newPassword,
      });

    expect(changeRes.status).toBe(200);
    expect(changeRes.body.success).toBe(true);
    expect(changeRes.body.token).toBeDefined();
    expect(changeRes.body.csrfToken).toBeDefined();

    const newToken = changeRes.body.token;
    const newCookies = changeRes.headers["set-cookie"];
    expect(newToken).not.toBe(oldToken);

    // 3. Next authenticated request with the new cookie / token SUCCEEDS
    const nextAuthReq = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${newToken}`)
      .set("Cookie", newCookies);

    expect(nextAuthReq.status).toBe(200);
    expect(nextAuthReq.body.user.id).toBe(userId);

    // 4. Copied OLD token now fails with 401 TOKEN_INVALID
    const oldTokenReq = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${oldToken}`);

    expect(oldTokenReq.status).toBe(401);
    expect(oldTokenReq.body.code).toBe("TOKEN_INVALID");

    // 5. Subsequent login with new password succeeds and mustChangePassword is false
    const secondLoginRes = await request(app)
      .post("/api/auth/login")
      .send({ email: testEmail, password: newPassword });

    expect(secondLoginRes.status).toBe(200);
    expect(secondLoginRes.body.user.mustChangePassword).toBe(false);
  });
});
