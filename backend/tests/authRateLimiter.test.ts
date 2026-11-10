import request from "supertest";
import app from "../server.js";
import { query } from "../config/db.js";
import authConfig from "../config/authConfig.js";
import {
  normalizeIp,
  recordFailedAttempt,
  getLockStatus,
  clearFailedLogin,
  resetAllFailedLogins,
  authRateLimiter,
} from "../middleware/authRateLimiter.js";

describe("AUTH 05 / Review #8: Advanced Rate Limiting, IPv6 Normalization & Shared Store", () => {
  let origMaxAttempts: number;

  beforeAll(async () => {
    origMaxAttempts = authConfig.rateLimiting.maxFailedAttempts;
    authConfig.rateLimiting.maxFailedAttempts = 5;
    app.set("trust proxy", 1);
    await query(`
      CREATE TABLE IF NOT EXISTS auth_rate_limits (
        key VARCHAR(255) PRIMARY KEY,
        target_type VARCHAR(20) NOT NULL,
        count INTEGER NOT NULL DEFAULT 1,
        first_attempt_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
        blocked_until TIMESTAMPTZ(6) NULL,
        updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_blocked_until ON auth_rate_limits(blocked_until);
      CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_updated_at ON auth_rate_limits(updated_at);
    `);
    await resetAllFailedLogins();
  });

  afterAll(async () => {
    authConfig.rateLimiting.maxFailedAttempts = origMaxAttempts;
    app.set("trust proxy", authConfig.trustProxy);
    await resetAllFailedLogins();
  });

  beforeEach(async () => {
    await resetAllFailedLogins();
  });

  describe("1. IPv6 Normalization to /64 Subnet Prefix", () => {
    it("should preserve standard IPv4 addresses unchanged", () => {
      expect(normalizeIp("192.168.1.50")).toBe("192.168.1.50");
      expect(normalizeIp("10.0.0.1")).toBe("10.0.0.1");
    });

    it("should strip IPv4-mapped IPv6 prefix to standard IPv4", () => {
      expect(normalizeIp("::ffff:192.168.1.1")).toBe("192.168.1.1");
      expect(normalizeIp("::ffff:10.20.30.40")).toBe("10.20.30.40");
    });

    it("should normalize IPv6 addresses to their /64 subnet prefix", () => {
      const ip1 = "2001:0db8:85a3:0001:0000:8a2e:0370:7334";
      const ip2 = "2001:db8:85a3:1:ffff:0000:1111:2222";
      const normalized1 = normalizeIp(ip1);
      const normalized2 = normalizeIp(ip2);

      expect(normalized1).toBe("2001:0db8:85a3:0001::/64");
      expect(normalized2).toBe("2001:0db8:85a3:0001::/64");
      expect(normalized1).toBe(normalized2);
    });

    it("should normalize shorthand IPv6 like ::1", () => {
      expect(normalizeIp("::1")).toBe("0000:0000:0000:0000::/64");
    });
  });

  describe("2. Shared PostgreSQL Storage & Atomic Block Window (No Extension)", () => {
    it("should record failed attempts into auth_rate_limits table atomically", async () => {
      const testKey = `ip:test-atomicity-${Date.now()}`;

      // First attempt
      const res1 = await recordFailedAttempt(testKey, "ip");
      expect(res1.blocked).toBe(false);
      expect(res1.attemptsLeft).toBe(4);

      // Verify row in database
      const dbRow = await query(`SELECT count, blocked_until FROM auth_rate_limits WHERE key = $1`, [testKey]);
      expect(dbRow.rows.length).toBe(1);
      expect(dbRow.rows[0].count).toBe(1);
      expect(dbRow.rows[0].blocked_until).toBeNull();

      // Attempts 2 to 5
      await recordFailedAttempt(testKey, "ip");
      await recordFailedAttempt(testKey, "ip");
      await recordFailedAttempt(testKey, "ip");
      const res5 = await recordFailedAttempt(testKey, "ip");

      expect(res5.blocked).toBe(true);
      expect(res5.attemptsLeft).toBe(0);
      expect(res5.blockedUntil).toBeDefined();
      const initialBlockedUntil = new Date(res5.blockedUntil!).getTime();

      // Repeat attempt while blocked: must NOT extend blockedUntil
      const res6 = await recordFailedAttempt(testKey, "ip");
      expect(res6.blocked).toBe(true);
      expect(res6.attemptsLeft).toBe(0);
      const secondBlockedUntil = new Date(res6.blockedUntil!).getTime();
      expect(secondBlockedUntil).toBe(initialBlockedUntil);
    });
  });

  describe("3. Per-IP Rate Limiting (Spraying passwords across multiple accounts from 1 IP)", () => {
    it("should block the IP after 5 failed attempts across different accounts", async () => {
      const attackerIp = "198.51.100.99";

      // 5 attempts targeting 5 different accounts
      for (let i = 1; i <= 5; i++) {
        const res = await request(app)
          .post("/api/auth/login")
          .set("x-forwarded-for", attackerIp)
          .send({
            email: `target-user-${i}@example.com`,
            password: "WrongPassword123!",
          });
        expect(res.status).toBe(401);
      }

      // 6th attempt from the same IP (even targeting a 6th account) must return 429
      const blockedRes = await request(app)
        .post("/api/auth/login")
        .set("x-forwarded-for", attackerIp)
        .send({
          email: "target-user-6@example.com",
          password: "WrongPassword123!",
        });

      expect(blockedRes.status).toBe(429);
      expect(blockedRes.body.code).toBe("ACCOUNT_TEMPORARILY_BLOCKED");
      expect(blockedRes.body.message).toContain("Too many failed login attempts");
      expect(blockedRes.headers["retry-after"]).toBeDefined();
    });
  });

  describe("4. Per-Account Rate Limiting (Distributed spray on 1 account from multiple IPs)", () => {
    it("should lock the account after 5 failed attempts from 5 different IPs", async () => {
      const targetEmail = `victim-${Date.now()}@test.local`;

      // 5 attempts from 5 distinct IP addresses
      for (let i = 1; i <= 5; i++) {
        const ip = `203.0.113.${i}`;
        const res = await request(app)
          .post("/api/auth/login")
          .set("x-forwarded-for", ip)
          .send({
            email: targetEmail,
            password: "WrongPassword123!",
          });
        expect(res.status).toBe(401);
      }

      // 6th attempt targeting the same account from a 6th fresh IP must return 429 (ACCOUNT_TEMPORARILY_BLOCKED)
      const freshIp = "192.0.2.254";
      const blockedRes = await request(app)
        .post("/api/auth/login")
        .set("x-forwarded-for", freshIp)
        .send({
          email: targetEmail,
          password: "WrongPassword123!",
        });

      expect(blockedRes.status).toBe(429);
      expect(blockedRes.body.code).toBe("ACCOUNT_TEMPORARILY_BLOCKED");
      expect(blockedRes.body.message).toContain("Too many failed login attempts");
      expect(blockedRes.headers["retry-after"]).toBeDefined();
    });
  });

  describe("5. IPv6 /64 Rotation Bypass Prevention", () => {
    it("should block attempts from rotating IPs within the same /64 subnet prefix", async () => {
      const subnetBase = "2001:db8:beef:cafe";

      // 5 failed attempts from 5 different IPs within the same /64 subnet
      for (let i = 1; i <= 5; i++) {
        const ipv6 = `${subnetBase}:${i}:0:0:${i}`;
        const res = await request(app)
          .post("/api/auth/login")
          .set("x-forwarded-for", ipv6)
          .send({
            email: `ipv6-user-${i}@example.com`,
            password: "WrongPassword123!",
          });
        expect(res.status).toBe(401);
      }

      // 6th attempt from a new IPv6 address in the same /64 subnet must return 429
      const rotatingIpv6 = `${subnetBase}:9999:aaaa:bbbb:cccc`;
      const blockedRes = await request(app)
        .post("/api/auth/login")
        .set("x-forwarded-for", rotatingIpv6)
        .send({
          email: "another-user@example.com",
          password: "WrongPassword123!",
        });

      expect(blockedRes.status).toBe(429);
      expect(blockedRes.body.code).toBe("ACCOUNT_TEMPORARILY_BLOCKED");
    });
  });
});
