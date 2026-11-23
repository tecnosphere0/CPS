import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import crypto from "crypto";
import app from "../server.js";
import { query } from "../config/db.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

/**
 * Module 02 / CLI 13 — in-app notification read API visibility.
 * Admin-audience alerts (hubspot_sync_failure) surface to admin roles; userId-targeted
 * notifications surface only to that user; mark-as-read is caller-scoped. cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const bearer = (token: string) => `Bearer ${token}`;

const seedNotification = async (data: Record<string, any>): Promise<string> => {
  const id = crypto.randomUUID();
  await query(
    `INSERT INTO app_records (model, id, data, created_at, updated_at)
     VALUES ('notification', $1, $2::jsonb, NOW(), NOW())`,
    [id, JSON.stringify({ read: false, createdAt: new Date().toISOString(), ...data })]
  );
  return id;
};

const userIdByEmail = async (email: string): Promise<string> => {
  const r = await query(`SELECT id FROM users WHERE email = $1`, [email]);
  return String(r.rows[0].id);
};

describe("Module 02 / CLI 13: notification read API", () => {
  let adminToken: string;    // super_admin — in the admin roles list
  let clinicianToken: string;// clinician — NOT in the admin roles list
  let directorToken: string;
  let clinicianId: string;
  let directorId: string;

  const login = (email: string) =>
    request(app).post("/api/auth/login").send({ email, password: testPassword });

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL || process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    await setupTestDb();

    adminToken     = (await login("superadmin@coreprescribing.co.uk")).body.token;
    clinicianToken = (await login("clinician@coreprescribing.co.uk")).body.token;
    directorToken  = (await login("director@coreprescribing.co.uk")).body.token;
    expect(adminToken && clinicianToken && directorToken).toBeTruthy();

    clinicianId = await userIdByEmail("clinician@coreprescribing.co.uk");
    directorId  = await userIdByEmail("director@coreprescribing.co.uk");
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it("surfaces an admin-audience hubspot_sync_failure alert to an admin user", async () => {
    const id = await seedNotification({
      type: "hubspot_sync_failure",
      audience: "admin",
      roles: ["super_admin", "director", "ops_manager"],
      entityType: "pcn", entityId: "pcn-1", operation: "upsert_company",
      reason: "HubSpot 500", message: "HubSpot sync failed for pcn pcn-1",
    });

    const res = await request(app).get("/api/notifications").set("Authorization", bearer(adminToken));
    expect(res.status).toBe(200);
    const found = res.body.notifications.find((n: any) => n.id === id);
    expect(found).toBeDefined();
    expect(found.type).toBe("hubspot_sync_failure");
    expect(found.entityType).toBe("pcn");
    expect(res.body.unreadCount).toBeGreaterThanOrEqual(1);
  });

  it("does NOT surface an admin-audience alert to a non-admin role (clinician)", async () => {
    const id = await seedNotification({
      type: "hubspot_sync_failure", audience: "admin",
      roles: ["super_admin", "director", "ops_manager"], message: "admin-only",
    });
    const res = await request(app).get("/api/notifications").set("Authorization", bearer(clinicianToken));
    expect(res.status).toBe(200);
    expect(res.body.notifications.some((n: any) => n.id === id)).toBe(false);
  });

  it("does NOT leak a userId-targeted notification to another user", async () => {
    const id = await seedNotification({ type: "absence_alert", userId: clinicianId, message: "for clinician only" });

    const mine = await request(app).get("/api/notifications").set("Authorization", bearer(clinicianToken));
    expect(mine.body.notifications.some((n: any) => n.id === id)).toBe(true);

    const other = await request(app).get("/api/notifications").set("Authorization", bearer(directorToken));
    expect(other.body.notifications.some((n: any) => n.id === id)).toBe(false);
  });

  it("marks a visible notification read (caller-scoped) and flips read:true", async () => {
    const id = await seedNotification({
      type: "hubspot_sync_failure", audience: "admin",
      roles: ["super_admin", "director", "ops_manager"], message: "mark me",
    });
    const res = await request(app).patch(`/api/notifications/${id}/read`).set("Authorization", bearer(adminToken));
    expect(res.status).toBe(200);
    expect(res.body.notification.read).toBe(true);

    const row = await query(`SELECT data FROM app_records WHERE model='notification' AND id=$1`, [id]);
    expect(row.rows[0].data.read).toBe(true);
  });

  it("returns 404 when a user tries to mark another user's notification read (no leak)", async () => {
    const id = await seedNotification({ type: "absence_alert", userId: clinicianId, message: "clinician's own" });
    // director cannot see or mark clinician's userId-targeted notification
    const res = await request(app).patch(`/api/notifications/${id}/read`).set("Authorization", bearer(directorToken));
    expect(res.status).toBe(404);

    const row = await query(`SELECT data FROM app_records WHERE model='notification' AND id=$1`, [id]);
    expect(row.rows[0].data.read).toBe(false); // untouched
  });

  it("rejects an unauthenticated list with 401", async () => {
    const res = await request(app).get("/api/notifications");
    expect(res.status).toBe(401);
  });

  it("mark-all-read marks the caller's visible unread notifications", async () => {
    await seedNotification({ type: "hubspot_sync_failure", audience: "admin", roles: ["super_admin"], message: "a" });
    await seedNotification({ type: "hubspot_sync_failure", audience: "admin", roles: ["super_admin"], message: "b" });

    const res = await request(app).patch("/api/notifications/read-all").set("Authorization", bearer(adminToken));
    expect(res.status).toBe(200);
    expect(res.body.count).toBeGreaterThanOrEqual(2);

    const after = await request(app).get("/api/notifications?unread=true").set("Authorization", bearer(adminToken));
    expect(after.body.notifications.length).toBe(0);
  });
});
