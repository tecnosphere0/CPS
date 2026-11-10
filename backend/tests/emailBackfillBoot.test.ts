import { jest } from "@jest/globals";
import dotenv from "dotenv";
dotenv.config();
import { v4 as uuidv4 } from "uuid";
import bcrypt from "bcryptjs";
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { verifyEmailHashBootGuard } from "../lib/bootGuard.js";
import { runBackfill } from "../scripts/backfill-email-hashes.js";

const testPassword = process.env.TEST_PASSWORD || "TestPass123!";

describe("R1: Email Hash Backfill & Boot Guard", () => {
  const uniqueId = uuidv4();
  const testEmail = `nullhash-${uniqueId}@example.com`;
  let userId: string;

  const testDbUrl =
    process.env.TEST_DATABASE_URL ||
    (process.env.DATABASE_URL ? process.env.DATABASE_URL.replace("/cps-dev", "/cps_test") : "");

  beforeAll(async () => {
    const passwordHash = await bcrypt.hash(testPassword, 10);
    userId = uuidv4();

    // Insert user with NULL email_hash directly to simulate an un-backfilled legacy user
    await prisma.$executeRawUnsafe(
      `INSERT INTO users (id, full_name, email, password_hash, role, is_active, email_hash, created_at)
       VALUES ($1::uuid, $2, $3, $4, 'clinician', true, NULL, NOW())`,
      userId,
      "Legacy Null-Hash User",
      testEmail,
      passwordHash
    );
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`UPDATE users SET is_active = false WHERE id = $1::uuid`, userId);
  });

  it("boot guard triggers when null hashes exist in production", async () => {
    const prevEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "production";
      await expect(verifyEmailHashBootGuard(prisma)).rejects.toThrow(/Refusing to start/);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  it("boot guard warns and does not throw in development", async () => {
    const prevEnv = process.env.NODE_ENV;
    const consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      process.env.NODE_ENV = "development";
      const result = await verifyEmailHashBootGuard(prisma);
      expect(result.ok).toBe(false);
      expect(result.nullCount).toBeGreaterThan(0);
      expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining("[BOOT GUARD] Refusing to start"));
    } finally {
      consoleErrorSpy.mockRestore();
      process.env.NODE_ENV = prevEnv;
    }
  });

  it("login fails before backfill because lookup is by emailHash", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: testEmail, password: testPassword });

    expect(res.status).toBe(401);
  });

  it("run backfill populates email_hash and allows login to succeed", async () => {
    await runBackfill(testDbUrl);

    // Verify database record has email_hash populated
    const userRows: any[] = await prisma.$queryRawUnsafe(
      `SELECT email_hash, email_encrypted FROM users WHERE id = $1::uuid`,
      userId
    );
    expect(userRows.length).toBe(1);
    expect(userRows[0].email_hash).toBeTruthy();
    expect(userRows[0].email_encrypted).toBeTruthy();

    // Boot guard now passes
    const guardResult = await verifyEmailHashBootGuard(prisma);
    expect(guardResult.ok).toBe(true);
    expect(guardResult.nullCount).toBe(0);

    // Login now works
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: testEmail, password: testPassword });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.token).toBeDefined();
  });
});
