import { jest } from "@jest/globals";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../server.js";
import prisma from "../lib/prisma.js";
import { authConfig } from "../config/authConfig.js";
import { validateSecurityConfig } from "../lib/crypto.js";
import { validateCsrfSecret, getSessionIdentifier, VISITOR_COOKIE_NAME } from "../middleware/csrf.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

const JWT_SECRET = process.env.JWT_SECRET || "default_test_jwt_secret_must_be_at_least_32_chars";
const testPassword = process.env.TEST_PASSWORD || "TestPassword123!";

describe("AUTH 04: Secure Session Defaults, Cookie Auth, CSRF & tokenVersion Revocation", () => {
  let superAdminUser: any;
  let clinicianUser: any;

  beforeAll(async () => {
    await setupTestDb();
    superAdminUser = await prisma.user.findFirst({
      where: { role: "super_admin" },
    });
    clinicianUser = await prisma.user.findFirst({
      where: { role: "clinician" },
    });
  });

  describe("1. validateSecurityConfig() Production Fail-Safe", () => {
    const origEnv = process.env.NODE_ENV;
    const origCaptchaProvider = process.env.CAPTCHA_PROVIDER;
    const origCaptchaSecret = process.env.CAPTCHA_SECRET_KEY;
    const origCookieAuth = authConfig.features.enableCookieAuth;
    const origCsrf = authConfig.features.enableCsrfValidation;
    const origSecure = authConfig.cookies.secure;

    beforeEach(() => {
      process.env.CAPTCHA_PROVIDER = "google_recaptcha_v3";
      process.env.CAPTCHA_SECRET_KEY = "dummy_recaptcha_secret_for_test";
    });

    afterEach(() => {
      process.env.NODE_ENV = origEnv;
      process.env.CAPTCHA_PROVIDER = origCaptchaProvider;
      process.env.CAPTCHA_SECRET_KEY = origCaptchaSecret;
      authConfig.features.enableCookieAuth = origCookieAuth;
      authConfig.features.enableCsrfValidation = origCsrf;
      authConfig.cookies.secure = origSecure;
    });

    it("throws if enableCookieAuth is false in production", () => {
      process.env.NODE_ENV = "production";
      authConfig.features.enableCookieAuth = false;
      authConfig.features.enableCsrfValidation = true;
      authConfig.cookies.secure = true;
      expect(() => validateSecurityConfig()).toThrow(/enableCookieAuth must be true/);
    });

    it("throws if enableCsrfValidation is false in production", () => {
      process.env.NODE_ENV = "production";
      authConfig.features.enableCookieAuth = true;
      authConfig.features.enableCsrfValidation = false;
      authConfig.cookies.secure = true;
      expect(() => validateSecurityConfig()).toThrow(/enableCsrfValidation must be true/);
    });

    it("throws if cookies.secure is false in production", () => {
      process.env.NODE_ENV = "production";
      authConfig.features.enableCookieAuth = true;
      authConfig.features.enableCsrfValidation = true;
      authConfig.cookies.secure = false;
      expect(() => validateSecurityConfig()).toThrow(/cookies.secure must be true/);
    });

    it("passes when all secure defaults are active in production", () => {
      process.env.NODE_ENV = "production";
      authConfig.features.enableCookieAuth = true;
      authConfig.features.enableCsrfValidation = true;
      authConfig.cookies.secure = true;
      expect(() => validateSecurityConfig()).not.toThrow();
    });
  });

  describe("2. Cookie Attributes & Remember Me Behavior", () => {
    it("sets httpOnly SameSite=lax cookie on login", async () => {
      const res = await request(app)
        .post("/api/auth/login")
        .send({ email: "superadmin@coreprescribing.co.uk", password: testPassword });

      expect(res.status).toBe(200);
      const cookies = res.headers["set-cookie"] || [];
      const authCookie = cookies.find((c: string) => c.startsWith(`${authConfig.cookies.name}=`));
      expect(authCookie).toBeDefined();
      expect(authCookie).toContain("HttpOnly");
      expect(authCookie).toContain("SameSite=Lax");
      expect(authCookie).toContain("Path=/");
    });

    it("sets session cookie (no Max-Age or Expires) when rememberMe is false", async () => {
      const res = await request(app)
        .post("/api/auth/login")
        .send({ email: "superadmin@coreprescribing.co.uk", password: testPassword, rememberMe: false });

      expect(res.status).toBe(200);
      const cookies = res.headers["set-cookie"] || [];
      const authCookie = cookies.find((c: string) => c.startsWith(`${authConfig.cookies.name}=`));
      expect(authCookie).toBeDefined();
      expect(authCookie).not.toContain("Max-Age=");
      expect(authCookie).not.toContain("Expires=");
    });

    it("sets persistent cookie with 8-hour Max-Age when rememberMe is true", async () => {
      const res = await request(app)
        .post("/api/auth/login")
        .send({ email: "superadmin@coreprescribing.co.uk", password: testPassword, rememberMe: true });

      expect(res.status).toBe(200);
      const cookies = res.headers["set-cookie"] || [];
      const authCookie = cookies.find((c: string) => c.startsWith(`${authConfig.cookies.name}=`));
      expect(authCookie).toBeDefined();
      expect(authCookie).toContain("Max-Age=28800");
    });

    it("omits token from response body when returnTokenInBody is false", async () => {
      const origReturn = authConfig.returnTokenInBody;
      try {
        authConfig.returnTokenInBody = false;
        const res = await request(app)
          .post("/api/auth/login")
          .send({ email: "superadmin@coreprescribing.co.uk", password: testPassword });

        expect(res.status).toBe(200);
        expect(res.body.token).toBeUndefined();
        expect(res.body.user).toBeDefined();
      } finally {
        authConfig.returnTokenInBody = origReturn;
      }
    });
  });

  describe("3. Double-Submit CSRF Protection via csrf-csrf", () => {
    it("require CSRF_SECRET at boot (throws if missing or shorter than 32 chars) (N1)", () => {
      const orig = process.env.CSRF_SECRET;
      try {
        delete process.env.CSRF_SECRET;
        expect(() => validateCsrfSecret()).toThrow(/CSRF_SECRET environment variable is required/);

        process.env.CSRF_SECRET = "short_secret";
        expect(() => validateCsrfSecret()).toThrow(/at least 32 characters long/);

        process.env.CSRF_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        expect(() => validateCsrfSecret()).not.toThrow();
      } finally {
        process.env.CSRF_SECRET = orig;
      }
    });

    it("rejects CSRF_SECRET containing placeholder values (e.g. 'your_', 'changeme', 'placeholder')", () => {
      expect(() => validateCsrfSecret("your_csrf_secret_min_32_characters_here")).toThrow(/placeholder/);
      expect(() => validateCsrfSecret("changeme_0123456789abcdef0123456789")).toThrow(/placeholder/);
      expect(() => validateCsrfSecret("my_secret_change_me_0123456789abcdef")).toThrow(/placeholder/);
      expect(() => validateCsrfSecret("placeholder_secret_0123456789abcdef0")).toThrow(/placeholder/);
    });

    it("getSessionIdentifier never returns empty string, binds authenticated user ID or visitor ID cookie (N1)", () => {
      const reqAuth: any = { user: { id: "user-uuid-123" }, cookies: {} };
      expect(getSessionIdentifier(reqAuth)).toBe("user-uuid-123");

      const reqVisitor: any = { cookies: { [VISITOR_COOKIE_NAME]: "visitor-uuid-456" } };
      expect(getSessionIdentifier(reqVisitor)).toBe("visitor-uuid-456");

      const res: any = {
        headersSent: false,
        cookie: jest.fn(),
      };
      const reqEmpty: any = { cookies: {}, res };
      const generatedId = getSessionIdentifier(reqEmpty);
      expect(generatedId).toBeDefined();
      expect(generatedId.length).toBeGreaterThan(0);
      expect(generatedId).not.toBe("");
      expect(res.cookie).toHaveBeenCalledWith(
        VISITOR_COOKIE_NAME,
        generatedId,
        expect.objectContaining({ httpOnly: true, path: "/" })
      );
    });

    it("GET /api/auth/csrf-token returns csrfToken and sets CSRF cookie", async () => {
      const res = await request(app).get("/api/auth/csrf-token");
      expect(res.status).toBe(200);
      expect(res.body.csrfToken).toBeDefined();
      expect(typeof res.body.csrfToken).toBe("string");

      const cookies = res.headers["set-cookie"] || [];
      const xsrfCookie = cookies.find((c: string) => c.startsWith(`${authConfig.csrf.cookieName}=`));
      expect(xsrfCookie).toBeDefined();
      expect(xsrfCookie).toContain("SameSite=Lax");
      expect(xsrfCookie).toContain("Path=/");
    });

    it("rejects mutating request with auth cookie when x-csrf-token is missing (403)", async () => {
      const agent = request.agent(app);
      await agent
        .post("/api/auth/login")
        .send({ email: "superadmin@coreprescribing.co.uk", password: testPassword });

      // Attempt mutating request without x-csrf-token header
      const res = await agent.post("/api/auth/logout");
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("CSRF_TOKEN_INVALID");
    });

    it("rejects mutating request with auth cookie when x-csrf-token is invalid (403)", async () => {
      const agent = request.agent(app);
      await agent
        .post("/api/auth/login")
        .send({ email: "superadmin@coreprescribing.co.uk", password: testPassword });

      const res = await agent
        .post("/api/auth/logout")
        .set("x-csrf-token", "tampered_csrf_token_value_12345");

      expect(res.status).toBe(403);
      expect(res.body.code).toBe("CSRF_TOKEN_INVALID");
    });

    it("accepts mutating request with auth cookie when valid x-csrf-token matches cookie", async () => {
      const agent = request.agent(app);
      const loginRes = await agent
        .post("/api/auth/login")
        .send({ email: "superadmin@coreprescribing.co.uk", password: testPassword });

      const cookies = loginRes.headers["set-cookie"] || [];
      const xsrfCookie = cookies.find((c: string) => c.startsWith(`${authConfig.csrf.cookieName}=`));
      const xsrfToken = xsrfCookie ? xsrfCookie.split(";")[0].split("=")[1] : "";

      const res = await agent
        .post("/api/auth/logout")
        .set("x-csrf-token", xsrfToken);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    it("pure Bearer requests without auth cookie bypass CSRF validation", async () => {
      const user = await prisma.user.findFirst({ where: { role: "super_admin" } });
      const validBearer = jwt.sign(
        { id: user!.id, role: user!.role, email: user!.email, tv: user!.tokenVersion },
        JWT_SECRET,
        { expiresIn: "1h" }
      );

      // Mutating request with pure Bearer and no cookies
      const res = await request(app)
        .post("/api/auth/logout")
        .set("Authorization", `Bearer ${validBearer}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });
  });

  describe("4. Session Invalidation via tokenVersion", () => {
    it("rejects token missing tv claim with 401 TOKEN_INVALID", async () => {
      const user = await prisma.user.findFirst({ where: { role: "super_admin" } });
      const tokenWithoutTv = jwt.sign(
        { id: user!.id, role: user!.role, email: user!.email },
        JWT_SECRET,
        { expiresIn: "1h" }
      );

      const res = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${tokenWithoutTv}`);

      expect(res.status).toBe(401);
      expect(res.body.code).toBe("TOKEN_INVALID");
    });

    it("preserves tokenVersion on normal logout and clears cookies (does not invalidate concurrent sessions)", async () => {
      const user = await prisma.user.findFirst({ where: { role: "super_admin" } });
      const initialTv = user!.tokenVersion;
      const preLogoutToken = jwt.sign(
        { id: user!.id, tv: user!.tokenVersion },
        JWT_SECRET,
        { expiresIn: "1h" }
      );

      // Perform logout
      const logoutRes = await request(app)
        .post("/api/auth/logout")
        .set("Authorization", `Bearer ${preLogoutToken}`);
      expect(logoutRes.status).toBe(200);

      // Verify tokenVersion was NOT incremented on user record
      const refreshedUser = await prisma.user.findUnique({ where: { id: user!.id } });
      expect(refreshedUser!.tokenVersion).toBe(initialTv);

      // Token remains valid across other sessions / devices
      const meRes = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${preLogoutToken}`);
      expect(meRes.status).toBe(200);
    });

    it("rejects token issued before user password change", async () => {
      const user = await prisma.user.findFirst({ where: { role: "clinician" } });
      const preChangeToken = jwt.sign(
        { id: user!.id, role: user!.role, email: user!.email, tv: user!.tokenVersion },
        JWT_SECRET,
        { expiresIn: "1h" }
      );

      // Change password
      const changeRes = await request(app)
        .put("/api/auth/change-password")
        .set("Authorization", `Bearer ${preChangeToken}`)
        .send({ currentPassword: testPassword, newPassword: "NewSecurePassword123!" });
      expect(changeRes.status).toBe(200);

      // Old token must fail
      const meRes = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${preChangeToken}`);

      expect(meRes.status).toBe(401);
      expect(meRes.body.code).toBe("TOKEN_INVALID");
    });

    it("rejects token issued before admin changes user password", async () => {
      const admin = await prisma.user.findFirst({ where: { role: "super_admin" } });
      const clinician = await prisma.user.findFirst({ where: { role: "clinician" } });

      const adminToken = jwt.sign(
        { id: admin!.id, role: admin!.role, email: admin!.email, tv: admin!.tokenVersion },
        JWT_SECRET,
        { expiresIn: "1h" }
      );
      const clinicianToken = jwt.sign(
        { id: clinician!.id, role: clinician!.role, email: clinician!.email, tv: clinician!.tokenVersion },
        JWT_SECRET,
        { expiresIn: "1h" }
      );

      // Admin resets clinician password
      const resetRes = await request(app)
        .put(`/api/auth/users/${clinician!.id}/password`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ password: "ResetPassword123!" });
      expect(resetRes.status).toBe(200);

      // Clinician's old token must fail immediately
      const meRes = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${clinicianToken}`);

      expect(meRes.status).toBe(401);
      expect(meRes.body.code).toBe("TOKEN_INVALID");
    });

    it("rejects token issued before user deactivation with 403 AUTH_ACCOUNT_DEACTIVATED", async () => {
      const admin = await prisma.user.findFirst({ where: { role: "super_admin" } });
      const clinician = await prisma.user.findFirst({ where: { role: "clinician" } });

      const adminToken = jwt.sign(
        { id: admin!.id, role: admin!.role, email: admin!.email, tv: admin!.tokenVersion },
        JWT_SECRET,
        { expiresIn: "1h" }
      );
      const clinicianToken = jwt.sign(
        { id: clinician!.id, role: clinician!.role, email: clinician!.email, tv: clinician!.tokenVersion },
        JWT_SECRET,
        { expiresIn: "1h" }
      );

      // Deactivate user
      const deactRes = await request(app)
        .patch(`/api/auth/users/${clinician!.id}/deactivate`)
        .set("Authorization", `Bearer ${adminToken}`);
      expect(deactRes.status).toBe(200);

      // Deactivated user request fails with 403
      const meRes = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${clinicianToken}`);

      expect(meRes.status).toBe(403);
      expect(meRes.body.code).toBe("AUTH_ACCOUNT_DEACTIVATED");

      // Reactivate user to keep test DB clean
      await request(app)
        .patch(`/api/auth/users/${clinician!.id}/reactivate`)
        .set("Authorization", `Bearer ${adminToken}`);
    });

    it("rejects token issued before user role change", async () => {
      const admin = await prisma.user.findFirst({ where: { role: "super_admin" } });
      const clinician = await prisma.user.findFirst({ where: { role: "clinician" } });

      const adminToken = jwt.sign(
        { id: admin!.id, role: admin!.role, email: admin!.email, tv: admin!.tokenVersion },
        JWT_SECRET,
        { expiresIn: "1h" }
      );
      const clinicianToken = jwt.sign(
        { id: clinician!.id, role: clinician!.role, email: clinician!.email, tv: clinician!.tokenVersion },
        JWT_SECRET,
        { expiresIn: "1h" }
      );

      // Admin updates clinician role to ops_manager
      const updateRes = await request(app)
        .put(`/api/auth/users/${clinician!.id}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ role: "ops_manager" });
      expect(updateRes.status).toBe(200);

      // Old token must fail
      const meRes = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${clinicianToken}`);

      expect(meRes.status).toBe(401);
      expect(meRes.body.code).toBe("TOKEN_INVALID");

      // Restore role
      await request(app)
        .put(`/api/auth/users/${clinician!.id}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ role: "clinician" });
    });
  });
});
