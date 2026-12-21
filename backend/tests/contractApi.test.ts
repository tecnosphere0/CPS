import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import bcrypt from "bcryptjs";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import { hashEmail, encryptEmail } from "../lib/crypto.js";
import PCN from "../models/PCN.js";
import ContactHistory from "../models/ContactHistory.js";

/**
 * Module 04 / Step 2 — Contract API (CON 01–11), RBAC, validation, audit, contact history.
 *   §10 pt13 RBAC (CONFIRMED 16 Dec): super_admin = all; ops_manager = view all + create + edit
 *   only contracts they are responsible for (pt14); director = view all + approve renewals only
 *   (no create/edit/delete); finance = READ-ONLY (list/detail 200, all writes 403);
 *   compliance/workforce/clinician = no access (403). AUTH 14 validation (bad type / unknown client
 *   refused, nothing saved). AUTH 09 audit before/after + entity_id. CON 11 contact history.
 *   A-money pence. cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");
const login = (email: string) =>
  request(app).post("/api/auth/login").send({ email, password: testPassword });

describe("Module 04 / Step 2 — contract API", () => {
  let sa = "", director = "", ops = "", ops2 = "", fin = "", clin = "";
  let clientId = "";          // an existing PCN client to link contracts to
  let opsContractId = "";     // contract owned by `ops`
  let saContractId = "";      // contract owned by `sa`

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL || process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    await setupTestDb();

    // A second ops_manager, to prove ops cannot touch another ops manager's contract.
    const ops2Email = "ops2@coreprescribing.co.uk";
    await prisma.user.create({
      data: {
        fullName: "OPS_MANAGER_2",
        email: ops2Email,
        emailHash: hashEmail(ops2Email),
        emailEncrypted: encryptEmail(ops2Email),
        passwordHash: await bcrypt.hash(testPassword!, 10),
        role: "ops_manager" as any,
        isActive: true,
      },
    });

    sa       = (await login("superadmin@coreprescribing.co.uk")).body.token;
    director = (await login("director@coreprescribing.co.uk")).body.token;
    ops      = (await login("ops@coreprescribing.co.uk")).body.token;
    ops2     = (await login(ops2Email)).body.token;
    fin      = (await login("finance@coreprescribing.co.uk")).body.token;
    clin     = (await login("clinician@coreprescribing.co.uk")).body.token;
    expect(sa && director && ops && ops2 && fin && clin).toBeTruthy();

    const client = await (PCN as any).create({ name: "Contract Test PCN", isActive: true });
    clientId = idOf(client);
    expect(clientId).toBeTruthy();
  });

  afterAll(async () => { await prisma.$disconnect(); });

  const makeBody = (over: any = {}) => ({
    title: "ARRS Pharmacist Agreement",
    clientType: "PCN",
    client: clientId,
    contractType: "ARRS",
    service: "Clinical Pharmacy",
    contractValue: 1000.5,
    hourlyRate: 55,
    ...over,
  });

  /* ── RBAC: §10 pt13 role matrix (CONFIRMED 16 Dec) ──────────────── */

  it("finance has READ-ONLY contract access → list 200, create 403", async () => {
    expect((await request(app).get("/api/contracts").set("Authorization", bearer(fin))).status).toBe(200);
    expect(
      (await request(app).post("/api/contracts").set("Authorization", bearer(fin)).send(makeBody())).status
    ).toBe(403);
  });

  it("a clinician has no contract access → 403 on list and create", async () => {
    expect((await request(app).get("/api/contracts").set("Authorization", bearer(clin))).status).toBe(403);
    expect(
      (await request(app).post("/api/contracts").set("Authorization", bearer(clin)).send(makeBody())).status
    ).toBe(403);
  });

  it("director views all but cannot create → list 200, create 403", async () => {
    expect((await request(app).get("/api/contracts").set("Authorization", bearer(director))).status).toBe(200);
    expect(
      (await request(app).post("/api/contracts").set("Authorization", bearer(director)).send(makeBody())).status
    ).toBe(403);
  });

  /* ── CON 01 create + money in pence (A-money) ───────────────────── */

  it("CON 01: super_admin creates a contract; money stored as integer pence", async () => {
    const res = await request(app).post("/api/contracts").set("Authorization", bearer(sa)).send(makeBody());
    expect(res.status).toBe(201);
    saContractId = idOf(res.body.contract);
    expect(saContractId).toBeTruthy();
    expect(res.body.contract.contractValuePence).toBe(100050); // £1000.50 → 100050p
    expect(res.body.contract.hourlyRatePence).toBe(5500);
    expect(res.body.contract.money.contractValue).toBe(1000.5);
    expect(res.body.contract.money.unit).toBe("pence"); // §10 Q2 — unit stated on every money response
    expect(res.body.contract.money.storedAs).toBe("integer_pence");
    expect(res.body.contract.clientName).toBe("Contract Test PCN");
  });

  /* ── AUTH 14: refused inputs save nothing ───────────────────────── */

  it("create with an unknown contractType → 400, nothing saved", async () => {
    const before = (await request(app).get("/api/contracts").set("Authorization", bearer(sa))).body.total;
    const res = await request(app).post("/api/contracts").set("Authorization", bearer(sa))
      .send(makeBody({ contractType: "BOGUS" }));
    expect(res.status).toBe(400);
    const after = (await request(app).get("/api/contracts").set("Authorization", bearer(sa))).body.total;
    expect(after).toBe(before);
  });

  it("create with a non-existent client_id → 400, nothing saved", async () => {
    const before = (await request(app).get("/api/contracts").set("Authorization", bearer(sa))).body.total;
    const res = await request(app).post("/api/contracts").set("Authorization", bearer(sa))
      .send(makeBody({ client: "00000000-0000-0000-0000-000000000000" }));
    expect(res.status).toBe(400);
    const after = (await request(app).get("/api/contracts").set("Authorization", bearer(sa))).body.total;
    expect(after).toBe(before);
  });

  /* ── §10 pt13/pt14: ops_manager VIEWS ALL, EDITS only responsible ── */

  it("ops_manager creates a contract (becomes responsible) and VIEWS ALL contracts", async () => {
    const res = await request(app).post("/api/contracts").set("Authorization", bearer(ops))
      .send(makeBody({ title: "Ops Owned EA Contract", contractType: "EA" }));
    expect(res.status).toBe(201);
    opsContractId = idOf(res.body.contract);
    expect(res.body.contract.responsibleOpsManager).toBeTruthy(); // pt14: creator becomes responsible

    const list = await request(app).get("/api/contracts").set("Authorization", bearer(ops));
    expect(list.status).toBe(200);
    const ids = (list.body.contracts || []).map((c: any) => idOf(c));
    expect(ids).toContain(opsContractId);
    expect(ids).toContain(saContractId); // pt13: ops views ALL now, not only their own
  });

  it("the responsible ops_manager CAN edit their own contract → 200", async () => {
    const res = await request(app).put(`/api/contracts/${opsContractId}`).set("Authorization", bearer(ops))
      .send({ notes: "owner edit" });
    expect(res.status).toBe(200);
  });

  it("a different ops_manager can READ another's contract (200) but cannot EDIT it (403)", async () => {
    expect(
      (await request(app).get(`/api/contracts/${opsContractId}`).set("Authorization", bearer(ops2))).status
    ).toBe(200); // pt13: view all
    const put = await request(app).put(`/api/contracts/${opsContractId}`).set("Authorization", bearer(ops2))
      .send({ notes: "trying to edit" });
    expect(put.status).toBe(403); // pt14: not the responsible ops manager
  });

  it("finance can READ a contract record but cannot edit it → GET 200, PUT 403", async () => {
    expect(
      (await request(app).get(`/api/contracts/${saContractId}`).set("Authorization", bearer(fin))).status
    ).toBe(200);
    const put = await request(app).put(`/api/contracts/${saContractId}`).set("Authorization", bearer(fin))
      .send({ notes: "finance edit" });
    expect(put.status).toBe(403);
  });

  it("director can read a contract but cannot edit or delete it → GET 200, PUT 403, DELETE 403", async () => {
    expect(
      (await request(app).get(`/api/contracts/${saContractId}`).set("Authorization", bearer(director))).status
    ).toBe(200);
    expect(
      (await request(app).put(`/api/contracts/${saContractId}`).set("Authorization", bearer(director)).send({ notes: "x" })).status
    ).toBe(403);
    expect(
      (await request(app).delete(`/api/contracts/${saContractId}`).set("Authorization", bearer(director))).status
    ).toBe(403);
  });

  /* ── AUTH 09 audit + CON 11 contact history on create/edit/delete ─ */

  it("AUTH 09: create wrote an audit entry with before/after + entity_id; CON 11 contact history", async () => {
    const audit = await prisma.auditLog.findFirst({
      where: { action: "CREATE_CONTRACT", entityId: saContractId },
      orderBy: { createdAt: "desc" },
    });
    expect(audit).toBeTruthy();
    expect(audit?.entityId).toBe(saContractId);
    expect(audit?.after).toBeTruthy();

    const history = await (ContactHistory as any).find({ entityId: clientId, type: "contract" }).lean();
    expect(history.length).toBeGreaterThan(0);
  });

  it("AUTH 09 / CON 11: edit wrote an audit entry with before AND after + a contact-history entry", async () => {
    const before = await (ContactHistory as any).find({ entityId: clientId, type: "contract" }).lean();
    const res = await request(app).put(`/api/contracts/${saContractId}`).set("Authorization", bearer(sa))
      .send({ status: "active", spendToDate: 250 });
    expect(res.status).toBe(200);
    expect(res.body.contract.status).toBe("active");
    expect(res.body.contract.spendToDatePence).toBe(25000);
    const audit = await prisma.auditLog.findFirst({
      where: { action: "UPDATE_CONTRACT", entityId: saContractId },
      orderBy: { createdAt: "desc" },
    });
    expect(audit?.before).toBeTruthy();
    expect(audit?.after).toBeTruthy();
    // CON 11 — an edit also appends a contract-type contact-history entry for the client.
    const after = await (ContactHistory as any).find({ entityId: clientId, type: "contract" }).lean();
    expect(after.length).toBeGreaterThan(before.length);
  });

  /* ── CON 06: adjustment recorded separately; base contract unchanged ─ */

  it("CON 06: an adjustment is a separate record and does NOT mutate the base contract", async () => {
    const beforeGet = await request(app).get(`/api/contracts/${saContractId}`).set("Authorization", bearer(sa));
    const beforeSpend = beforeGet.body.contract.spendToDatePence;
    const beforeValue = beforeGet.body.contract.contractValuePence;

    const adj = await request(app).post(`/api/contracts/${saContractId}/adjustments`).set("Authorization", bearer(sa))
      .send({ type: "increase", valueChange: 500, reason: "Scope increase" });
    expect(adj.status).toBe(201);
    expect(adj.body.adjustment.valueChangePence).toBe(50000); // £500 → 50000p (§10 pt7)

    const afterGet = await request(app).get(`/api/contracts/${saContractId}`).set("Authorization", bearer(sa));
    expect(afterGet.body.contract.spendToDatePence).toBe(beforeSpend);   // unchanged
    expect(afterGet.body.contract.contractValuePence).toBe(beforeValue); // unchanged
    expect(afterGet.body.adjustments.length).toBe(1);
  });

  /* ── CON 07: required skills (structured) ───────────────────────── */

  it("CON 07: set + list structured required skills", async () => {
    const put = await request(app).put(`/api/contracts/${saContractId}/required-skills`).set("Authorization", bearer(sa))
      .send({ requiredSkills: [{ skill: "Diabetes", minExperienceYears: 3, clinicianType: "pharmacist" }], minClinicians: 2 });
    expect(put.status).toBe(200);
    const get = await request(app).get(`/api/contracts/${saContractId}/required-skills`).set("Authorization", bearer(sa));
    expect(get.status).toBe(200);
    expect(get.body.requiredSkills[0]).toMatchObject({ skill: "Diabetes", minExperienceYears: 3, clinicianType: "pharmacist" });
    expect(get.body.minClinicians).toBe(2);
    expect(get.body.requiredSystemsSource).toBe("pcn_record"); // §10 pt8 — systems come from the PCN
  });

  /* ── CON 02: document add + access log ──────────────────────────── */

  it("CON 02: add a repository document, list it, and log an open", async () => {
    const add = await request(app).post(`/api/contracts/${saContractId}/documents`).set("Authorization", bearer(sa))
      .send({ docName: "Signed Contract", docType: "Signed Contract", fileUrl: "https://x/c.pdf", fileName: "c.pdf" });
    expect(add.status).toBe(201);
    const docId = add.body.document._id;

    const list = await request(app).get(`/api/contracts/${saContractId}/documents`).set("Authorization", bearer(sa));
    expect(list.body.documents.length).toBe(1);

    const access = await request(app).post(`/api/contracts/${saContractId}/documents/${docId}/access`)
      .set("Authorization", bearer(sa)).send({ documentName: "Signed Contract" });
    expect(access.status).toBe(201);
  });

  /* ── CON 08: suitable-clinicians route returns the matching envelope ── */

  it("CON 08: suitable-clinicians returns the requirements + matching envelope", async () => {
    const res = await request(app).get(`/api/contracts/${saContractId}/suitable-clinicians`).set("Authorization", bearer(sa));
    expect(res.status).toBe(200);
    // Matching is implemented (Step 6); experience level is not matched yet (§10 pt8).
    expect(res.body.matchingImplemented).toBe(true);
    expect(res.body.experienceMatching.implemented).toBe(false);
    expect(Array.isArray(res.body.requiredSkills)).toBe(true);
    expect(Array.isArray(res.body.suitable)).toBe(true);
    expect(Array.isArray(res.body.gaps)).toBe(true);
  });

  /* ── CON 01: delete writes audit + contact history ──────────────── */

  it("AUTH 09: delete soft-deletes and writes an audit entry", async () => {
    const del = await request(app).delete(`/api/contracts/${saContractId}`).set("Authorization", bearer(sa));
    expect(del.status).toBe(200);
    const audit = await prisma.auditLog.findFirst({
      where: { action: "DELETE_CONTRACT", entityId: saContractId },
      orderBy: { createdAt: "desc" },
    });
    expect(audit).toBeTruthy();
    expect(audit?.before).toBeTruthy();
  });
});
