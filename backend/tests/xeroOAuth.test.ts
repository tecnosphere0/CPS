import { jest } from "@jest/globals";
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import jwt from "jsonwebtoken";
import * as xeroController from "../controllers/xeroController.js";
import { hashEmail } from "../lib/crypto.js";

describe("Review #15: Xero OAuth State, Nonce, and User-Binding Security", () => {
  let superAdminUser: any;
  let superAdminToken: any;
  let regularUser: any;
  let regularToken: any;

  beforeAll(async () => {
    // Ensure test environment variables for Xero
    process.env.XERO_CLIENT_ID = "test-xero-client-id";
    process.env.XERO_CLIENT_SECRET = "test-xero-client-secret";

    // Create super_admin user
    const saEmail = `sa.xero.${Date.now()}@test.local`;
    superAdminUser = await prisma.user.create({
      data: {
        fullName: "Xero Super Admin",
        email: saEmail,
        emailHash: hashEmail(saEmail),
        passwordHash: "$2a$10$dummy",
        role: "super_admin",
        isActive: true,
      },
    });

    superAdminToken = jwt.sign(
      { id: superAdminUser.id, role: "super_admin", tv: superAdminUser.tokenVersion },
      process.env.JWT_SECRET as string,
      { expiresIn: "1h" }
    );

    // Create clinician user
    const clinEmail = `clin.xero.${Date.now()}@test.local`;
    regularUser = await prisma.user.create({
      data: {
        fullName: "Xero Regular User",
        email: clinEmail,
        emailHash: hashEmail(clinEmail),
        passwordHash: "$2a$10$dummy",
        role: "clinician",
        isActive: true,
      },
    });

    regularToken = jwt.sign(
      { id: regularUser.id, role: "clinician", tv: regularUser.tokenVersion },
      process.env.JWT_SECRET as string,
      { expiresIn: "1h" }
    );
  });

  afterAll(async () => {
    if (superAdminUser) {
      await prisma.user.update({ where: { id: superAdminUser.id }, data: { isActive: false } }).catch(() => {});
    }
    if (regularUser) {
      await prisma.user.update({ where: { id: regularUser.id }, data: { isActive: false } }).catch(() => {});
    }
  });

  describe("1. GET /api/xero/connect", () => {
    it("should reject unauthenticated request with 401", async () => {
      const res = await request(app).get("/api/xero/connect");
      expect(res.status).toBe(401);
    });

    it("should reject non-super_admin request with 403", async () => {
      const res = await request(app)
        .get("/api/xero/connect")
        .set("Authorization", `Bearer ${regularToken}`);
      expect(res.status).toBe(403);
    });

    it("should generate signed state with nonce and 10min exp, and set signed httpOnly cookie", async () => {
      const res = await request(app)
        .get("/api/xero/connect")
        .set("Authorization", `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.url).toContain("login.xero.com");
      expect(res.body.state).toBeDefined();

      // Check cookie
      const cookies = res.headers["set-cookie"];
      expect(cookies).toBeDefined();
      const nonceCookie = cookies.find((c: string) => c.startsWith("xero_oauth_nonce="));
      expect(nonceCookie).toBeDefined();
      expect(nonceCookie).toContain("HttpOnly");

      // Verify state payload
      const decoded: any = jwt.verify(res.body.state, process.env.JWT_SECRET as string);
      expect(decoded.nonce).toBeDefined();
      expect(decoded.userId).toBe(superAdminUser.id);
      expect(decoded.type).toBe("xero_oauth");
      // Expiration roughly 10 minutes (600 seconds)
      const diffSecs = decoded.exp - decoded.iat;
      expect(diffSecs).toBe(600);
    });
  });

  describe("2. GET /api/xero/callback", () => {
    let validNonce: string;
    let validState: string;
    let validCookieHeader: string;

    beforeEach(async () => {
      // Initiate a fresh connect flow to get genuine state and cookie
      const res = await request(app)
        .get("/api/xero/connect")
        .set("Authorization", `Bearer ${superAdminToken}`);

      validState = res.body.state;
      const cookies = res.headers["set-cookie"];
      const cookieStr = cookies.find((c: string) => c.startsWith("xero_oauth_nonce="));
      validCookieHeader = cookieStr.split(";")[0];

      const decoded: any = jwt.verify(validState, process.env.JWT_SECRET as string);
      validNonce = decoded.nonce;
    });

    it("should reject callback when state query param is missing (403)", async () => {
      const res = await request(app)
        .get("/api/xero/callback?code=mock_xero_code")
        .set("Cookie", validCookieHeader);

      expect(res.status).toBe(403);
      expect(res.body.message).toContain("Missing OAuth state");
    });

    it("should reject callback when state signature is forged or invalid (403)", async () => {
      const forgedState = jwt.sign(
        { nonce: validNonce, userId: superAdminUser.id, type: "xero_oauth" },
        "wrong-secret-key",
        { expiresIn: "10m" }
      );

      const res = await request(app)
        .get(`/api/xero/callback?code=mock_code&state=${forgedState}`)
        .set("Cookie", validCookieHeader);

      expect(res.status).toBe(403);
      expect(res.body.message).toContain("Invalid or expired OAuth state");
    });

    it("should reject callback when state has expired (403)", async () => {
      const expiredState = jwt.sign(
        { nonce: validNonce, userId: superAdminUser.id, type: "xero_oauth" },
        process.env.JWT_SECRET as string,
        { expiresIn: "-1s" }
      );

      const res = await request(app)
        .get(`/api/xero/callback?code=mock_code&state=${expiredState}`)
        .set("Cookie", validCookieHeader);

      expect(res.status).toBe(403);
      expect(res.body.message).toContain("Invalid or expired OAuth state");
    });

    it("should reject callback when nonce cookie is missing or mismatch (403)", async () => {
      // Request without Cookie header
      const resNoCookie = await request(app)
        .get(`/api/xero/callback?code=mock_code&state=${validState}`);

      expect(resNoCookie.status).toBe(403);
      expect(resNoCookie.body.message).toContain("OAuth state nonce mismatch");

      // Request with different nonce in cookie
      const resWrongCookie = await request(app)
        .get(`/api/xero/callback?code=mock_code&state=${validState}`)
        .set("Cookie", "xero_oauth_nonce=s%3Awrongnonce.signature");

      expect(resWrongCookie.status).toBe(403);
      expect(resWrongCookie.body.message).toContain("OAuth state nonce mismatch");
    });

    it("should reject callback when flow is bound to a different logged-in user (403)", async () => {
      const res = await request(app)
        .get(`/api/xero/callback?code=mock_code&state=${validState}`)
        .set("Cookie", validCookieHeader)
        .set("Authorization", `Bearer ${regularToken}`); // regularUser != superAdminUser

      expect(res.status).toBe(403);
      expect(res.body.message).toContain("OAuth flow bound to a different user");
    });

    it("should reject replayed state after first successful use (403)", async () => {
      const exchangeSpy = jest.spyOn(xeroController.xeroClientDelegate, "exchangeCode").mockResolvedValue({} as any);

      try {
        // First request should succeed
        const firstRes = await request(app)
          .get(`/api/xero/callback?code=mock_code&state=${validState}`)
          .set("Cookie", validCookieHeader);

        expect(firstRes.status).toBe(302);

        // Replay attempt with same state and cookie (replay attack)
        const replayRes = await request(app)
          .get(`/api/xero/callback?code=mock_code_replay&state=${validState}`)
          .set("Cookie", validCookieHeader);

        expect(replayRes.status).toBe(403);
        expect(replayRes.body.message).toContain("replay detected");
      } finally {
        exchangeSpy.mockRestore();
      }
    });

    it("should exchange code, clear cookie, and redirect to dashboard when state and nonce are valid", async () => {
      const exchangeSpy = jest.spyOn(xeroController.xeroClientDelegate, "exchangeCode").mockResolvedValue({} as any);

      try {
        const res = await request(app)
          .get(`/api/xero/callback?code=mock_valid_code&state=${validState}`)
          .set("Cookie", validCookieHeader);

        expect(res.status).toBe(302);
        expect(res.headers.location).toContain("/dashboard/xero");
        expect(exchangeSpy).toHaveBeenCalledWith("mock_valid_code", superAdminUser.id);

        // Confirm cookie was cleared
        const cookies = res.headers["set-cookie"];
        const clearedCookie = cookies?.find((c: string) => c.startsWith("xero_oauth_nonce=;"));
        expect(clearedCookie).toBeDefined();
      } finally {
        exchangeSpy.mockRestore();
      }
    });
  });
});
