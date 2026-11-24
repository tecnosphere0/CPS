import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

/**
 * Module 02 / §10.2 (CLI 02) — ICB contacts / decision makers / finance contacts.
 * One shape { name, role, email, phone, type }; CRUD + validation + RBAC
 * (ops own/other, finance read-only, compliance none). cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");
const SAMPLE = { name: "Dr Jane Doe", role: "Chair", email: "jane@example.com", phone: "0123", type: "primary" };

describe("Module 02 / §10.2: ICB contacts, decision makers, finance contacts", () => {
  const tok: Record<string, string> = {};
  let adminIcb = "";  // owned by super_admin
  let opsIcb = "";    // owned by ops_manager

  const login = (email: string) => request(app).post("/api/auth/login").send({ email, password: testPassword });
  const createICB = (token: string, name: string) =>
    request(app).post("/api/clients/icb").set("Authorization", bearer(token)).send({ name });

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL || process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    await setupTestDb();

    for (const [role, email] of Object.entries({
      super_admin: "superadmin@coreprescribing.co.uk",
      ops_manager: "ops@coreprescribing.co.uk",
      finance: "finance@coreprescribing.co.uk",
      compliance_training: "training@coreprescribing.co.uk",
    })) tok[role] = (await login(email)).body.token;

    adminIcb = idOf((await createICB(tok.super_admin, "Contacts ICB (admin-owned)")).body.icb);
    opsIcb = idOf((await createICB(tok.ops_manager, "Contacts ICB (ops-owned)")).body.icb);
  });

  afterAll(async () => { await prisma.$disconnect(); });

  // ── Decision makers (dedicated endpoint) ────────────────────────────────────
  it("sets and reads ICB decision makers with the full shape", async () => {
    const put = await request(app).put(`/api/clients/icb/${adminIcb}/decision-makers`)
      .set("Authorization", bearer(tok.super_admin)).send({ decisionMakers: [SAMPLE] });
    expect(put.status).toBe(200);

    const get = await request(app).get(`/api/clients/icb/${adminIcb}/decision-makers`)
      .set("Authorization", bearer(tok.super_admin));
    expect(get.status).toBe(200);
    const dm = get.body.decisionMakers[0];
    expect(dm).toMatchObject({ name: "Dr Jane Doe", role: "Chair", email: "jane@example.com", phone: "0123", type: "primary" });
  });

  it("sets and reads ICB finance contacts", async () => {
    const put = await request(app).put(`/api/clients/icb/${adminIcb}/finance-contacts`)
      .set("Authorization", bearer(tok.super_admin)).send({ financeContacts: [{ ...SAMPLE, role: "Finance Lead" }] });
    expect(put.status).toBe(200);
    const get = await request(app).get(`/api/clients/icb/${adminIcb}/finance-contacts`)
      .set("Authorization", bearer(tok.super_admin));
    expect(get.body.financeContacts[0].role).toBe("Finance Lead");
  });

  // ── Contacts (via the ICB record update) ────────────────────────────────────
  it("adds, edits and deletes ICB contacts via the record update", async () => {
    const add = await request(app).put(`/api/clients/icb/${adminIcb}`)
      .set("Authorization", bearer(tok.super_admin)).send({ contacts: [{ ...SAMPLE, _id: "c1" }] });
    expect(add.status).toBe(200);
    let get = await request(app).get(`/api/clients/icb/${adminIcb}`).set("Authorization", bearer(tok.super_admin));
    expect((get.body.icb.contacts || []).length).toBe(1);
    expect(get.body.icb.contacts[0]).toMatchObject({ name: "Dr Jane Doe", type: "primary" });

    const edit = await request(app).put(`/api/clients/icb/${adminIcb}`)
      .set("Authorization", bearer(tok.super_admin)).send({ contacts: [{ _id: "c1", name: "Dr Jane Doe", role: "Updated", email: "jane@example.com", phone: "0123", type: "primary" }] });
    expect(edit.status).toBe(200);
    get = await request(app).get(`/api/clients/icb/${adminIcb}`).set("Authorization", bearer(tok.super_admin));
    expect(get.body.icb.contacts[0].role).toBe("Updated");

    const del = await request(app).put(`/api/clients/icb/${adminIcb}`)
      .set("Authorization", bearer(tok.super_admin)).send({ contacts: [] });
    expect(del.status).toBe(200);
    get = await request(app).get(`/api/clients/icb/${adminIcb}`).set("Authorization", bearer(tok.super_admin));
    expect((get.body.icb.contacts || []).length).toBe(0);
  });

  // ── Validation (name required, email format) ─────────────────────────────────
  it("rejects a decision maker without a name (400)", async () => {
    const res = await request(app).put(`/api/clients/icb/${adminIcb}/decision-makers`)
      .set("Authorization", bearer(tok.super_admin)).send({ decisionMakers: [{ role: "x", email: "a@b.com" }] });
    expect(res.status).toBe(400);
  });

  it("rejects a contact with an invalid email (400)", async () => {
    const res = await request(app).put(`/api/clients/icb/${adminIcb}`)
      .set("Authorization", bearer(tok.super_admin)).send({ contacts: [{ name: "Bad", email: "not-an-email" }] });
    expect(res.status).toBe(400);
  });

  // ── RBAC on the new endpoints ────────────────────────────────────────────────
  it("ops_manager can manage decision makers on OWN ICB (200) but not another's (403)", async () => {
    const own = await request(app).put(`/api/clients/icb/${opsIcb}/decision-makers`)
      .set("Authorization", bearer(tok.ops_manager)).send({ decisionMakers: [SAMPLE] });
    expect(own.status).toBe(200);
    const other = await request(app).put(`/api/clients/icb/${adminIcb}/decision-makers`)
      .set("Authorization", bearer(tok.ops_manager)).send({ decisionMakers: [SAMPLE] });
    expect(other.status).toBe(403);
  });

  it("ops_manager can READ another owner's ICB contacts (200)", async () => {
    const res = await request(app).get(`/api/clients/icb/${adminIcb}/decision-makers`)
      .set("Authorization", bearer(tok.ops_manager));
    expect(res.status).toBe(200);
  });

  it("finance is read-only: can GET decision makers (200) but not PUT (403); cannot edit contacts (403)", async () => {
    expect((await request(app).get(`/api/clients/icb/${adminIcb}/decision-makers`).set("Authorization", bearer(tok.finance))).status).toBe(200);
    expect((await request(app).put(`/api/clients/icb/${adminIcb}/decision-makers`).set("Authorization", bearer(tok.finance)).send({ decisionMakers: [SAMPLE] })).status).toBe(403);
    expect((await request(app).put(`/api/clients/icb/${adminIcb}`).set("Authorization", bearer(tok.finance)).send({ contacts: [SAMPLE] })).status).toBe(403);
  });

  it("compliance_training has no access to ICB contacts (403 on read and write)", async () => {
    expect((await request(app).get(`/api/clients/icb/${adminIcb}/decision-makers`).set("Authorization", bearer(tok.compliance_training))).status).toBe(403);
    expect((await request(app).put(`/api/clients/icb/${adminIcb}/decision-makers`).set("Authorization", bearer(tok.compliance_training)).send({ decisionMakers: [SAMPLE] })).status).toBe(403);
  });

  // ── ICB status (Active | Inactive) ──────────────────────────────────────────
  it("sets and reads the ICB status, and rejects an invalid value", async () => {
    const set = await request(app).put(`/api/clients/icb/${opsIcb}`)
      .set("Authorization", bearer(tok.ops_manager)).send({ status: "Inactive" });
    expect(set.status).toBe(200);
    const get = await request(app).get(`/api/clients/icb/${opsIcb}`).set("Authorization", bearer(tok.ops_manager));
    expect(get.body.icb.status).toBe("Inactive");

    const bad = await request(app).put(`/api/clients/icb/${opsIcb}`)
      .set("Authorization", bearer(tok.ops_manager)).send({ status: "Archived" });
    expect(bad.status).toBe(400);
  });

  // ── Federation (exists as a record type) — same shape works ──────────────────
  it("Federation decision makers use the same endpoint/shape", async () => {
    const fed = await request(app).post("/api/clients/federation")
      .set("Authorization", bearer(tok.super_admin)).send({ name: "Contacts Fed" });
    expect(fed.status).toBe(201);
    const fedId = idOf(fed.body.federation);
    const put = await request(app).put(`/api/clients/federation/${fedId}/decision-makers`)
      .set("Authorization", bearer(tok.super_admin)).send({ decisionMakers: [SAMPLE] });
    expect(put.status).toBe(200);
    const get = await request(app).get(`/api/clients/federation/${fedId}/decision-makers`)
      .set("Authorization", bearer(tok.super_admin));
    expect(get.body.decisionMakers[0].name).toBe("Dr Jane Doe");
  });
});
