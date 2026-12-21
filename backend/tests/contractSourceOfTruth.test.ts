import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

/**
 * Module 04 — §10 pt2 ONE-SOURCE-OF-TRUTH (confirmed 16 Dec).
 * The contracts store is the only place for contract TYPE / DATES / DOCUMENTS. Module 02
 * (PCN/Practice) no longer persists them, and the PCN/Practice detail read surfaces the ACTIVE
 * contract from the contracts store. cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");
const login = (email: string) =>
  request(app).post("/api/auth/login").send({ email, password: testPassword });

describe("Module 04 / §10 pt2 — contract is the single source of truth", () => {
  let sa = "";
  let pcnId = "";

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL || process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    await setupTestDb();
    sa = (await login("superadmin@coreprescribing.co.uk")).body.token;
    expect(sa).toBeTruthy();
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it("creating a PCN does NOT persist contract type/dates on the client record", async () => {
    const res = await request(app).post("/api/clients/pcn").set("Authorization", bearer(sa)).send({
      name: "Source-of-truth PCN",
      // these are intentionally sent — they must NOT be stored on the PCN (§10 pt2)
      contractType: "ARRS",
      contractRenewalDate: "2027-01-01",
      contractExpiryDate: "2027-03-31",
    });
    expect(res.status).toBe(201);
    pcnId = idOf(res.body.pcn);
    expect(pcnId).toBeTruthy();
    expect(res.body.pcn.contractType || "").toBe("");
    expect(res.body.pcn.contractRenewalDate ?? null).toBeNull();
    expect(res.body.pcn.contractExpiryDate ?? null).toBeNull();
  });

  it("the PCN detail read surfaces the ACTIVE contract from the contracts store", async () => {
    // no contract yet → activeContract is null
    const before = await request(app).get(`/api/clients/pcn/${pcnId}`).set("Authorization", bearer(sa));
    expect(before.status).toBe(200);
    expect(before.body.pcn.activeContract ?? null).toBeNull();

    // create an active contract for this PCN via the Module 04 API
    const made = await request(app).post("/api/contracts").set("Authorization", bearer(sa)).send({
      title: "SoT PCN ARRS", clientType: "PCN", client: pcnId, contractType: "ARRS",
      service: "Clinical Pharmacy", status: "active",
      startDate: "2026-04-01", endDate: "2027-03-31", renewalDate: "2027-01-01",
    });
    expect(made.status).toBe(201);

    // detail read now shows it, sourced from `contracts`
    const after = await request(app).get(`/api/clients/pcn/${pcnId}`).set("Authorization", bearer(sa));
    expect(after.status).toBe(200);
    expect(after.body.pcn.activeContract).toBeTruthy();
    expect(after.body.pcn.activeContract.contractType).toBe("ARRS");
    expect(after.body.pcn.activeContract.renewalDate).toBeTruthy();
    expect(after.body.pcn.activeContract.source).toBe("contracts");
    // the client record itself is still NOT a source of truth for the type
    expect(after.body.pcn.contractType || "").toBe("");
  });

  it("the PCN LIST view shows contract type/dates repointed from the contracts store", async () => {
    const list = await request(app).get("/api/clients/pcn").set("Authorization", bearer(sa));
    expect(list.status).toBe(200);
    const mine = (list.body.pcns || []).find((p: any) => idOf(p) === pcnId);
    expect(mine).toBeTruthy();
    // original column still present (prior behaviour preserved) + now filled from the contract
    expect(mine.contractType).toBe("ARRS");
    expect(mine.contractRenewalDate).toBeTruthy();
    expect(mine.activeContract?.source).toBe("contracts");
  });

  it("the rate-summary view shows contract type/dates from contracts, hourly rate from the client", async () => {
    const res = await request(app).get("/api/clients/pcn/rate-history/summary").set("Authorization", bearer(sa));
    expect(res.status).toBe(200);
    const row = (res.body.clients || []).find((c: any) => idOf(c) === pcnId);
    expect(row).toBeTruthy();
    expect(row.contractType).toBe("ARRS"); // from the contracts store
    expect(row.contractRenewalDate).toBeTruthy();
    expect(row).toHaveProperty("hourlyRate"); // still sourced from the client record
  });
});
