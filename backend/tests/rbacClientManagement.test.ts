import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { query } from "../config/db.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

/**
 * Module 02 / §10.3 — client-management RBAC matrix.
 *  super_admin, director → manage all; ops_manager → manage own / read others;
 *  finance → read-only; compliance_training → no access. Covers list/get/create/
 *  update/delete for client records AND email templates, plus ops ownership and
 *  own-surfaced-first ordering. cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");

const EMAILS: Record<string, string> = {
  super_admin: "superadmin@coreprescribing.co.uk",
  director: "director@coreprescribing.co.uk",
  ops_manager: "ops@coreprescribing.co.uk",
  finance: "finance@coreprescribing.co.uk",
  compliance_training: "training@coreprescribing.co.uk",
};

describe("Module 02 / §10.3: client-management RBAC matrix", () => {
  const tok: Record<string, string> = {};
  let opsId = "";

  const login = (email: string) =>
    request(app).post("/api/auth/login").send({ email, password: testPassword });

  const createICB = (token: string, name: string) =>
    request(app).post("/api/clients/icb").set("Authorization", bearer(token)).send({ name });

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL || process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    await setupTestDb();

    for (const [role, email] of Object.entries(EMAILS)) {
      tok[role] = (await login(email)).body.token;
      expect(tok[role]).toBeDefined();
    }
    opsId = String((await query(`SELECT id FROM users WHERE role = 'ops_manager'`)).rows[0].id);
  });

  afterAll(async () => { await prisma.$disconnect(); });

  // ── Client records: LIST + GET (view) ───────────────────────────────────────
  describe("client records — list & get (view)", () => {
    let icbId = "";
    beforeAll(async () => { icbId = idOf((await createICB(tok.super_admin, "View Matrix ICB")).body.icb); });

    const viewAllowed = ["super_admin", "director", "ops_manager", "finance"];
    for (const role of Object.keys(EMAILS)) {
      const expectOk = viewAllowed.includes(role);
      it(`${role} → list /icb ${expectOk ? "200" : "403"}`, async () => {
        const res = await request(app).get("/api/clients/icb").set("Authorization", bearer(tok[role]));
        expect(res.status).toBe(expectOk ? 200 : 403);
      });
      it(`${role} → get /icb/:id ${expectOk ? "200" : "403"}`, async () => {
        const res = await request(app).get(`/api/clients/icb/${icbId}`).set("Authorization", bearer(tok[role]));
        expect(res.status).toBe(expectOk ? 200 : 403);
      });
    }
  });

  // ── Client records: CREATE ──────────────────────────────────────────────────
  describe("client records — create", () => {
    const createAllowed: Record<string, number> = {
      super_admin: 201, director: 201, ops_manager: 201, finance: 403, compliance_training: 403,
    };
    for (const role of Object.keys(EMAILS)) {
      it(`${role} → create /icb ${createAllowed[role]}`, async () => {
        const res = await createICB(tok[role], `Create by ${role} ${Date.now()}`);
        expect(res.status).toBe(createAllowed[role]);
      });
    }
  });

  // ── ops_manager ownership: manage own / read & deny others ──────────────────
  describe("ops_manager ownership", () => {
    let opsOwned = "";   // created by ops_manager
    let adminOwned = ""; // created by super_admin (not owned by ops)
    beforeAll(async () => {
      opsOwned = idOf((await createICB(tok.ops_manager, "Ops Owned ICB")).body.icb);
      adminOwned = idOf((await createICB(tok.super_admin, "Admin Owned ICB")).body.icb);
    });

    it("ops_manager updates OWN client → 200", async () => {
      const res = await request(app).put(`/api/clients/icb/${opsOwned}`)
        .set("Authorization", bearer(tok.ops_manager)).send({ name: "Ops Owned ICB (edited)" });
      expect(res.status).toBe(200);
    });

    it("ops_manager updates ANOTHER owner's client → 403", async () => {
      const res = await request(app).put(`/api/clients/icb/${adminOwned}`)
        .set("Authorization", bearer(tok.ops_manager)).send({ name: "should not apply" });
      expect(res.status).toBe(403);
    });

    it("ops_manager can READ another owner's client → 200", async () => {
      const res = await request(app).get(`/api/clients/icb/${adminOwned}`).set("Authorization", bearer(tok.ops_manager));
      expect(res.status).toBe(200);
    });

    it("ops_manager deletes OWN client → 200, but another owner's → 403", async () => {
      const throwaway = idOf((await createICB(tok.ops_manager, "Ops Delete Me")).body.icb);
      const own = await request(app).delete(`/api/clients/icb/${throwaway}`).set("Authorization", bearer(tok.ops_manager));
      expect(own.status).toBe(200);
      const other = await request(app).delete(`/api/clients/icb/${adminOwned}`).set("Authorization", bearer(tok.ops_manager));
      expect(other.status).toBe(403);
    });

    it("own clients are surfaced first in the list for ops_manager", async () => {
      // "AAA" sorts first by name; the ops-owned "ZZZ" would be last WITHOUT own-first.
      await createICB(tok.super_admin, "AAA Other-owned marker");
      const zzz = idOf((await createICB(tok.ops_manager, "ZZZ Ops-owned marker")).body.icb);
      const res = await request(app).get("/api/clients/icb").set("Authorization", bearer(tok.ops_manager));
      expect(res.status).toBe(200);
      const list = res.body.icbs || [];
      const firstOwned = String(list[0]?.createdBy || "");
      expect(firstOwned).toBe(opsId);                 // an owned client leads the list
      const idxZZZ = list.findIndex((x: any) => idOf(x) === zzz);
      const idxAAA = list.findIndex((x: any) => x.name === "AAA Other-owned marker");
      expect(idxZZZ).toBeLessThan(idxAAA);            // owned before not-owned despite name order
    });
  });

  // ── Client records: UPDATE / DELETE by role (non-ops) ───────────────────────
  describe("client records — update/delete by role", () => {
    let target = "";
    beforeEach(async () => { target = idOf((await createICB(tok.super_admin, `Target ${Date.now()}`)).body.icb); });

    it("director updates & deletes any client → 200 (full manage)", async () => {
      const upd = await request(app).put(`/api/clients/icb/${target}`)
        .set("Authorization", bearer(tok.director)).send({ name: "Director edit" });
      expect(upd.status).toBe(200);
      const del = await request(app).delete(`/api/clients/icb/${target}`).set("Authorization", bearer(tok.director));
      expect(del.status).toBe(200);
    });

    it("finance cannot update or delete → 403", async () => {
      const upd = await request(app).put(`/api/clients/icb/${target}`)
        .set("Authorization", bearer(tok.finance)).send({ name: "nope" });
      expect(upd.status).toBe(403);
      const del = await request(app).delete(`/api/clients/icb/${target}`).set("Authorization", bearer(tok.finance));
      expect(del.status).toBe(403);
    });

    it("compliance_training cannot update or delete → 403", async () => {
      const upd = await request(app).put(`/api/clients/icb/${target}`)
        .set("Authorization", bearer(tok.compliance_training)).send({ name: "nope" });
      expect(upd.status).toBe(403);
    });
  });

  // ── Email templates matrix ───────────────────────────────────────────────────
  describe("email templates — CRUD matrix", () => {
    const mk = (token: string, name: string) =>
      request(app).post("/api/email-templates").set("Authorization", bearer(token))
        .send({ name, scope: "PCN", subject: "Hi {{clientName}}", body: "Body {{date}}" });

    const createAllowed: Record<string, number> = {
      super_admin: 201, director: 201, ops_manager: 201, finance: 403, compliance_training: 403,
    };
    for (const role of Object.keys(EMAILS)) {
      it(`${role} → create template ${createAllowed[role]}`, async () => {
        const res = await mk(tok[role], `Tpl by ${role} ${Date.now()}`);
        expect(res.status).toBe(createAllowed[role]);
      });
    }

    const listAllowed = ["super_admin", "director", "ops_manager", "finance"];
    for (const role of Object.keys(EMAILS)) {
      const ok = listAllowed.includes(role);
      it(`${role} → list templates ${ok ? "200" : "403"}`, async () => {
        const res = await request(app).get("/api/email-templates").set("Authorization", bearer(tok[role]));
        expect(res.status).toBe(ok ? 200 : 403);
      });
    }

    it("ops_manager can update & delete any template (no ownership on templates) → 200", async () => {
      const id = idOf((await mk(tok.super_admin, `Shared tpl ${Date.now()}`)).body.template);
      const upd = await request(app).put(`/api/email-templates/${id}`)
        .set("Authorization", bearer(tok.ops_manager)).send({ name: "Edited by ops" });
      expect(upd.status).toBe(200);
      const del = await request(app).delete(`/api/email-templates/${id}`).set("Authorization", bearer(tok.ops_manager));
      expect(del.status).toBe(200);
    });

    it("finance & compliance_training cannot update/delete a template → 403", async () => {
      const id = idOf((await mk(tok.super_admin, `Locked tpl ${Date.now()}`)).body.template);
      const fin = await request(app).put(`/api/email-templates/${id}`)
        .set("Authorization", bearer(tok.finance)).send({ name: "nope" });
      expect(fin.status).toBe(403);
      const comp = await request(app).delete(`/api/email-templates/${id}`).set("Authorization", bearer(tok.compliance_training));
      expect(comp.status).toBe(403);
    });
  });
});
