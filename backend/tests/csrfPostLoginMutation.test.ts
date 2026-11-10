import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";

const testPassword = process.env.TEST_PASSWORD || "TestPassword123!";

describe("R6: CSRF Re-issuance on Login & Immediate Mutation without 403 Retry", () => {
  let superAdminUser: any;

  beforeAll(async () => {
    superAdminUser = await prisma.user.findFirst({
      where: { role: "super_admin" },
    });
  });

  it("login returns fresh user-bound csrfToken and immediate mutation succeeds on first try", async () => {
    // 1. Pre-auth visitor gets initial pre-login CSRF token (bound to visitor ID)
    const visitorCsrfRes = await request(app).get("/api/auth/csrf-token");
    expect(visitorCsrfRes.status).toBe(200);
    expect(visitorCsrfRes.body.csrfToken).toBeDefined();
    const visitorCsrfToken = visitorCsrfRes.body.csrfToken;
    const visitorCookies = visitorCsrfRes.headers["set-cookie"];

    // 2. Perform login carrying visitor cookies
    const loginRes = await request(app)
      .post("/api/auth/login")
      .set("Cookie", visitorCookies)
      .set("x-csrf-token", visitorCsrfToken)
      .send({ email: superAdminUser.email, password: testPassword });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.success).toBe(true);
    expect(loginRes.body.csrfToken).toBeDefined();

    const postLoginCsrfToken = loginRes.body.csrfToken;
    const loginCookies = loginRes.headers["set-cookie"];

    // The post-login CSRF token must be distinct from the pre-login visitor CSRF token
    expect(postLoginCsrfToken).not.toBe(visitorCsrfToken);

    // 3. Immediately execute a mutation (e.g. POST /api/auth/logout or PUT /api/auth/change-password)
    // using the returned csrfToken and cookies from the login response.
    // MUST succeed on the first try (200), proving it is properly bound to the authenticated user ID.
    const mutationRes = await request(app)
      .post("/api/auth/logout")
      .set("Cookie", loginCookies)
      .set("x-csrf-token", postLoginCsrfToken);

    expect(mutationRes.status).toBe(200);
    expect(mutationRes.body.success).toBe(true);
    expect(mutationRes.body.message).toContain("Logged out successfully");
  });
});
