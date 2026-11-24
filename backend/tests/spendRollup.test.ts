import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

/**
 * Module 02 — §10.1 / CLI 01 spend roll-up (rule b: own + children).
 *  PCN total        = PCN.annualSpend + Σ its practices
 *  ICB total        = Σ its PCN totals + Σ its Direct practices
 *  Federation total = Σ its PCNs' totals
 * Computed at read time. RBAC: finance read 200, compliance_training 403. cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");

const EMAILS: Record<string, string> = {
  super_admin: "superadmin@coreprescribing.co.uk",
  finance: "finance@coreprescribing.co.uk",
  compliance_training: "training@coreprescribing.co.uk",
};

describe("Module 02 — §10.1 spend roll-up", () => {
  const tok: Record<string, string> = {};

  const login = (email: string) => request(app).post("/api/auth/login").send({ email, password: testPassword });
  const auth = () => ({ Authorization: bearer(tok.super_admin) });
  const createICB = (name: string) => request(app).post("/api/clients/icb").set(auth()).send({ name });
  const createFed = (name: string, icb: string) => request(app).post("/api/clients/federation").set(auth()).send({ name, icb });
  const createPCN = (body: any) => request(app).post("/api/clients/pcn").set(auth()).send(body);
  const createPractice = (body: any) => request(app).post("/api/clients/practice").set(auth()).send(body);
  const getICB = (id: string, token = tok.super_admin) => request(app).get(`/api/clients/icb/${id}`).set("Authorization", bearer(token));
  const getPCN = (id: string) => request(app).get(`/api/clients/pcn/${id}`).set(auth());
  const getFeds = (icb: string) => request(app).get(`/api/clients/federation?icb=${icb}`).set(auth());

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
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it("PCN roll-up = PCN own spend + Σ its practices", async () => {
    const icbId = idOf((await createICB("RU ICB 1")).body.icb);
    const pcnId = idOf((await createPCN({ name: "RU PCN 1", icb: icbId, annualSpend: 100000 })).body.pcn);
    await createPractice({ name: "P1", pcn: pcnId, annualSpend: 30000 });
    await createPractice({ name: "P2", pcn: pcnId, annualSpend: 20000 });

    const res = await getPCN(pcnId);
    expect(res.status).toBe(200);
    expect(Number(res.body.pcn.spendRollup)).toBe(150000); // 100000 + 30000 + 20000
  });

  it("ICB total = Σ PCN totals + Σ Direct practices", async () => {
    const icbId = idOf((await createICB("RU ICB 2")).body.icb);
    const pcnId = idOf((await createPCN({ name: "RU PCN 2", icb: icbId, annualSpend: 100000 })).body.pcn);
    await createPractice({ name: "P3", pcn: pcnId, annualSpend: 30000 });
    await createPractice({ name: "P4", pcn: pcnId, annualSpend: 20000 });
    // Direct practice attaches straight to the ICB
    const direct = await createPractice({ name: "Direct Surgery", contractType: "Direct", icb: icbId, annualSpend: 40000 });
    expect(direct.status).toBe(201);

    const res = await getICB(icbId);
    expect(res.status).toBe(200);
    // PCN total 150000 + Direct 40000
    expect(Number(res.body.icb.spendRollup)).toBe(190000);
    expect(Array.isArray(res.body.icb.directPractices)).toBe(true);
    expect(res.body.icb.directPractices.length).toBe(1);
    expect(Number(res.body.icb.pcns[0].spendRollup)).toBe(150000);
  });

  it("PCN with no practices → roll-up equals its own spend (0 when unset)", async () => {
    const icbId = idOf((await createICB("RU ICB 3")).body.icb);
    const emptyPcn = idOf((await createPCN({ name: "RU Empty PCN", icb: icbId })).body.pcn);
    const res = await getPCN(emptyPcn);
    expect(Number(res.body.pcn.spendRollup)).toBe(0);
  });

  it("ICB with no children → roll-up 0", async () => {
    const icbId = idOf((await createICB("RU ICB Empty")).body.icb);
    const res = await getICB(icbId);
    expect(Number(res.body.icb.spendRollup)).toBe(0);
    expect(res.body.icb.directPractices.length).toBe(0);
  });

  it("Federation total = Σ its PCNs' totals", async () => {
    const icbId = idOf((await createICB("RU ICB 4")).body.icb);
    const fedId = idOf((await createFed("RU Fed", icbId)).body.federation);
    const pcnId = idOf((await createPCN({ name: "RU Fed PCN", icb: icbId, federation: fedId, annualSpend: 50000 })).body.pcn);
    await createPractice({ name: "FP1", pcn: pcnId, annualSpend: 10000 });

    const res = await getFeds(icbId);
    expect(res.status).toBe(200);
    const fed = (res.body.federations || []).find((f: any) => idOf(f) === fedId);
    expect(fed).toBeDefined();
    expect(Number(fed.spendRollup)).toBe(60000); // 50000 + 10000
  });

  // ── RBAC read matrix ─────────────────────────────────────────────────────────
  it("finance can read the roll-up (200), compliance_training cannot (403)", async () => {
    const icbId = idOf((await createICB("RU ICB RBAC")).body.icb);
    const fin = await getICB(icbId, tok.finance);
    expect(fin.status).toBe(200);
    expect(fin.body.icb.spendRollup).toBeDefined();
    const comp = await getICB(icbId, tok.compliance_training);
    expect(comp.status).toBe(403);
  });
});
