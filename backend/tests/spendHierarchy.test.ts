import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

/**
 * Module 02 — §10.12 annual spend (typed-in on PCN/INT) + §10.1 hierarchy
 * (Federation optional: a PCN may sit under a Federation OR directly under an ICB;
 * Practice must link to an existing PCN). cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");

describe("Module 02 — annual spend + hierarchy", () => {
  let token = "";
  let icbId = "";
  let fedId = "";

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL || process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    await setupTestDb();

    token = (await request(app).post("/api/auth/login")
      .send({ email: "superadmin@coreprescribing.co.uk", password: testPassword })).body.token;

    icbId = idOf((await request(app).post("/api/clients/icb").set("Authorization", bearer(token)).send({ name: "Spend/Hier ICB" })).body.icb);
    fedId = idOf((await request(app).post("/api/clients/federation").set("Authorization", bearer(token)).send({ name: "Spend/Hier Fed", icb: icbId })).body.federation);
  });

  afterAll(async () => { await prisma.$disconnect(); });

  const createPCN = (body: any) =>
    request(app).post("/api/clients/pcn").set("Authorization", bearer(token)).send(body);

  // ── PART A: annual spend ─────────────────────────────────────────────────────
  it("accepts a typed-in annualSpend on create and returns it", async () => {
    const res = await createPCN({ name: "Spend PCN", icb: icbId, annualSpend: 125000 });
    expect(res.status).toBe(201);
    expect(Number(res.body.pcn.annualSpend)).toBe(125000);
  });

  it("sets annualSpend via update without affecting hourlyRate", async () => {
    const pcnId = idOf((await createPCN({ name: "Spend Update PCN", icb: icbId })).body.pcn);
    const upd = await request(app).put(`/api/clients/pcn/${pcnId}`)
      .set("Authorization", bearer(token)).send({ annualSpend: 90000 });
    expect(upd.status).toBe(200);

    const get = await request(app).get(`/api/clients/pcn/${pcnId}`).set("Authorization", bearer(token));
    expect(Number(get.body.pcn.annualSpend)).toBe(90000);
    // hourlyRate is a distinct field and is left untouched (still null/unset).
    expect(get.body.pcn.hourlyRate == null || get.body.pcn.hourlyRate === "").toBe(true);
    expect("hourlyRate" in get.body.pcn).toBe(true);
  });

  it("rejects a negative annualSpend (400)", async () => {
    const pcnId = idOf((await createPCN({ name: "Neg Spend PCN", icb: icbId })).body.pcn);
    const res = await request(app).put(`/api/clients/pcn/${pcnId}`)
      .set("Authorization", bearer(token)).send({ annualSpend: -5 });
    expect(res.status).toBe(400);
  });

  // ── PART B: hierarchy (Federation optional) ──────────────────────────────────
  it("accepts a PCN linked directly to an ICB (no Federation)", async () => {
    const res = await createPCN({ name: "Direct-to-ICB PCN", icb: icbId });
    expect(res.status).toBe(201);
    expect(idOf(res.body.pcn.icb)).toBe(icbId);
    expect(res.body.pcn.federation == null || res.body.pcn.federation === "").toBe(true);
  });

  it("accepts a PCN parented by a Federation", async () => {
    const res = await createPCN({ name: "Fed-parented PCN", icb: icbId, federation: fedId });
    expect(res.status).toBe(201);
    expect(idOf(res.body.pcn.federation)).toBe(fedId);
  });

  it("does not require a Federation parent (PCN with neither is still accepted)", async () => {
    const res = await createPCN({ name: "Orphan-allowed PCN" });
    expect(res.status).toBe(201);
  });

  it("still refuses a Practice linked to an ICB id instead of a PCN (400)", async () => {
    const res = await request(app).post("/api/clients/practice")
      .set("Authorization", bearer(token)).send({ name: "Bad Parent Practice", pcn: icbId });
    expect(res.status).toBe(400);
  });

  it("accepts a Practice linked to an existing PCN", async () => {
    const pcnId = idOf((await createPCN({ name: "Parent PCN for Practice", icb: icbId })).body.pcn);
    const res = await request(app).post("/api/clients/practice")
      .set("Authorization", bearer(token)).send({ name: "Good Practice", pcn: pcnId });
    expect(res.status).toBe(201);
  });
});
