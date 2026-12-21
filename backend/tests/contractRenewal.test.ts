import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import PCN from "../models/PCN.js";
import { mapDocusignStatus } from "../config/contractConfig.js";

/**
 * Module 04 / Step 5 — renewals & alerts (CON 04/05) + CON 03 enum mapping.
 *   - docusign-native → canonical (§6.1) mapping is exact.
 *   - renewal cron enters `renewing` within 120 days, EXACTLY ONCE; windows bucket 25/55/85/115 → 30/60/90/120.
 *   - A-pt5: the cron NEVER auto-sends; a renewal is sent ONLY after approval (idempotent).
 *   - RBAC refused (finance/clinician); renewal cron requires the CRON_SECRET bearer.
 * Mock DocuSign driver; no real account. cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");
const DAY = 86_400_000;
const inDays = (n: number) => new Date(Date.now() + n * DAY).toISOString();
const login = (email: string) =>
  request(app).post("/api/auth/login").send({ email, password: testPassword });

describe("Module 04 / Step 5 — renewals & alerts", () => {
  let sa = "", director = "", ops = "", fin = "", clin = "";
  let clientId = "";
  const CRON = "test-renewal-cron-secret";

  const makeContract = async (title: string, over: any = {}): Promise<string> => {
    const res = await request(app).post("/api/contracts").set("Authorization", bearer(sa)).send({
      title, clientType: "PCN", client: clientId, contractType: "Direct", service: "Renewal", status: "active", ...over,
    });
    expect(res.status).toBe(201);
    return idOf(res.body.contract);
  };

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL || process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    process.env.CRON_SECRET = CRON;
    delete process.env.DOCUSIGN_MOCK_FAIL_TIMES;
    delete process.env.DOCUSIGN_MOCK_COMPLETE;
    await setupTestDb();

    sa       = (await login("superadmin@coreprescribing.co.uk")).body.token;
    director = (await login("director@coreprescribing.co.uk")).body.token;
    ops      = (await login("ops@coreprescribing.co.uk")).body.token;
    fin      = (await login("finance@coreprescribing.co.uk")).body.token;
    clin     = (await login("clinician@coreprescribing.co.uk")).body.token;
    expect(sa && director && ops && fin && clin).toBeTruthy();

    const client = await (PCN as any).create({ name: "Renewal Test PCN", isActive: true });
    clientId = idOf(client);
    expect(clientId).toBeTruthy();
  });

  afterAll(async () => { await prisma.$disconnect(); });

  /* ── (0) enum mapping: native → canonical (§6.1) ────────────────── */

  it("CON 03: DocuSign-native states map to the canonical spec set", () => {
    expect(mapDocusignStatus("unsent")).toBe("pending");
    expect(mapDocusignStatus("created")).toBe("pending");
    expect(mapDocusignStatus("sent")).toBe("sent");
    expect(mapDocusignStatus("delivered")).toBe("sent");
    expect(mapDocusignStatus("completed")).toBe("signed");
    expect(mapDocusignStatus("declined")).toBe("expired");
    expect(mapDocusignStatus("voided")).toBe("expired");
    expect(mapDocusignStatus("expired")).toBe("expired");
    expect(mapDocusignStatus("")).toBe("pending");
    expect(mapDocusignStatus(undefined)).toBe("pending");
  });

  /* ── renewal cron: enters `renewing` within 120 days, exactly once ─ */

  it("CON 04: a contract 120 days out enters `renewing` exactly once", async () => {
    const id = await makeContract("Renew in 120d", { renewalDate: inDays(120) });

    const run1 = await request(app).get("/api/contracts/cron/renewals").set("Authorization", bearer(CRON));
    expect(run1.status).toBe(200);
    expect(run1.body.success).toBe(true);

    const after1 = await request(app).get(`/api/contracts/${id}`).set("Authorization", bearer(sa));
    expect(after1.body.contract.status).toBe("renewing");
    const enteredAt = after1.body.contract.renewalEnteredAt;
    expect(enteredAt).toBeTruthy();

    // Second run must NOT re-enter it (already renewing) → renewalEnteredAt unchanged.
    const run2 = await request(app).get("/api/contracts/cron/renewals").set("Authorization", bearer(CRON));
    expect(run2.status).toBe(200);
    const after2 = await request(app).get(`/api/contracts/${id}`).set("Authorization", bearer(sa));
    expect(after2.body.contract.status).toBe("renewing");
    expect(after2.body.contract.renewalEnteredAt).toBe(enteredAt);
  });

  it("a contract well outside 120 days is NOT entered into renewing", async () => {
    const id = await makeContract("Renew in 200d", { renewalDate: inDays(200) });
    await request(app).get("/api/contracts/cron/renewals").set("Authorization", bearer(CRON));
    const get = await request(app).get(`/api/contracts/${id}`).set("Authorization", bearer(sa));
    expect(get.body.contract.status).toBe("active");
  });

  /* ── CON 05: 30/60/90/120 window bucketing ──────────────────────── */

  it("CON 05: contracts at 25/55/85/115 days land in the 30/60/90/120 buckets", async () => {
    const c25 = await makeContract("Due 25d", { renewalDate: inDays(25) });
    const c55 = await makeContract("Due 55d", { renewalDate: inDays(55) });
    const c85 = await makeContract("Due 85d", { renewalDate: inDays(85) });
    const c115 = await makeContract("Due 115d", { renewalDate: inDays(115) });

    const res = await request(app).get("/api/contracts/renewals/windows").set("Authorization", bearer(sa));
    expect(res.status).toBe(200);
    const has = (bucket: string, id: string) => (res.body.buckets[bucket] || []).some((x: any) => x.id === id);
    expect(has("30", c25)).toBe(true);
    expect(has("60", c55)).toBe(true);
    expect(has("90", c85)).toBe(true);
    expect(has("120", c115)).toBe(true);
    // and not in the wrong bucket
    expect(has("30", c55)).toBe(false);
  });

  /* ── A-pt5: auto-send ONLY after approval (never before) ────────── */

  it("A-pt5: entering renewing does NOT send; the contract stays unsent until approved", async () => {
    const id = await makeContract("Approval gate", { renewalDate: inDays(90) });
    await request(app).get("/api/contracts/cron/renewals").set("Authorization", bearer(CRON));
    const beforeApprove = await request(app).get(`/api/contracts/${id}`).set("Authorization", bearer(sa));
    expect(beforeApprove.body.contract.status).toBe("renewing");
    expect(beforeApprove.body.contract.docusignStatus).toBe("pending");
    expect(beforeApprove.body.contract.docusignEnvelope.envelopeId).toBeFalsy();
  });

  it("A-pt5: approval sends via the DocuSign seam and is idempotent", async () => {
    const id = await makeContract("Approve + send", { renewalDate: inDays(90) });
    // FIX 2 — approval is only valid once the contract is `renewing`; enter it via the cron first.
    await request(app).get("/api/contracts/cron/renewals").set("Authorization", bearer(CRON));

    const approve = await request(app).post(`/api/contracts/${id}/renewal/approve`)
      .set("Authorization", bearer(sa)).send({ note: "Reviewed and approved" });
    expect(approve.status).toBe(200);
    expect(approve.body.approval.approved).toBe(true);
    expect(approve.body.signing.docusignStatus).toBe("sent");
    const envelope = approve.body.signing.envelopeId;
    expect(envelope).toBeTruthy();

    const get = await request(app).get(`/api/contracts/${id}`).set("Authorization", bearer(sa));
    expect(get.body.contract.docusignStatus).toBe("sent");

    // Re-approve → idempotent: same envelope, never a second.
    const again = await request(app).post(`/api/contracts/${id}/renewal/approve`)
      .set("Authorization", bearer(sa)).send({});
    expect(again.status).toBe(200);
    expect(again.body.signing.idempotent).toBe(true);
    expect(again.body.signing.envelopeId).toBe(envelope);
  });

  it("CON 04 (regression): a contract SIGNED in its prior term re-sends FRESH on renewal (not blocked by idempotency)", async () => {
    // Prior term — send then mock-complete so the contract is genuinely `signed`.
    const id = await makeContract("Signed prior term then renew", { renewalDate: inDays(90) });
    const send = await request(app).post(`/api/contracts/${id}/send-for-signature`).set("Authorization", bearer(sa));
    expect(send.status).toBe(201);
    const priorEnvelope = send.body.envelopeId;
    expect(priorEnvelope).toBeTruthy();

    process.env.DOCUSIGN_MOCK_COMPLETE = "1";
    try {
      const poll = await request(app).get("/api/contracts/cron/docusign-status").set("Authorization", bearer(CRON));
      expect(poll.status).toBe(200);
    } finally {
      delete process.env.DOCUSIGN_MOCK_COMPLETE;
    }
    const signed = await request(app).get(`/api/contracts/${id}`).set("Authorization", bearer(sa));
    expect(signed.body.contract.docusignStatus).toBe("signed");

    // Entering the renewal round must RESET the prior-term signing state (fresh round).
    const renewCron = await request(app).get("/api/contracts/cron/renewals").set("Authorization", bearer(CRON));
    expect(renewCron.status).toBe(200);
    const entered = await request(app).get(`/api/contracts/${id}`).set("Authorization", bearer(sa));
    expect(entered.body.contract.status).toBe("renewing");
    expect(entered.body.contract.docusignStatus).toBe("pending"); // reset from "signed"
    expect(entered.body.contract.docusignEnvelope.envelopeId).toBeFalsy(); // prior envelope cleared

    // Approval must send a FRESH signature — before the fix the idempotency guard saw the stale
    // `signed` state and silently sent nothing while reporting success.
    const approve = await request(app).post(`/api/contracts/${id}/renewal/approve`)
      .set("Authorization", bearer(sa)).send({ note: "Renewal approved" });
    expect(approve.status).toBe(200);
    expect(approve.body.signing.idempotent).toBe(false); // NOT a silent no-op
    expect(approve.body.signing.docusignStatus).toBe("sent");
    expect(approve.body.signing.envelopeId).toBeTruthy();
  });

  /* ── FIX 2 (CON 04): approval requires `renewing` status ────────── */

  it("FIX 2: approving a NON-renewing (active) contract is refused (409) and does not send", async () => {
    const id = await makeContract("Approve while active", { renewalDate: inDays(90) });
    const before = await request(app).get(`/api/contracts/${id}`).set("Authorization", bearer(sa));
    expect(before.body.contract.status).toBe("active"); // not entered into renewing

    const approve = await request(app).post(`/api/contracts/${id}/renewal/approve`)
      .set("Authorization", bearer(sa)).send({ note: "too early" });
    expect(approve.status).toBe(409);
    expect(approve.body.code).toBe("NOT_RENEWING");

    // Nothing approved, nothing sent.
    const after = await request(app).get(`/api/contracts/${id}`).set("Authorization", bearer(sa));
    expect(after.body.contract.renewalApproval?.approved).toBeFalsy();
    expect(after.body.contract.docusignStatus).toBe("pending");
    expect(after.body.contract.docusignEnvelope?.envelopeId).toBeFalsy();
  });

  it("FIX 2: approving a `renewing` contract succeeds (200) and sends", async () => {
    const id = await makeContract("Approve while renewing", { renewalDate: inDays(90) });
    await request(app).get("/api/contracts/cron/renewals").set("Authorization", bearer(CRON));
    const entered = await request(app).get(`/api/contracts/${id}`).set("Authorization", bearer(sa));
    expect(entered.body.contract.status).toBe("renewing");

    const approve = await request(app).post(`/api/contracts/${id}/renewal/approve`)
      .set("Authorization", bearer(sa)).send({ note: "approved on time" });
    expect(approve.status).toBe(200);
    expect(approve.body.approval.approved).toBe(true);
    expect(approve.body.signing.docusignStatus).toBe("sent");
  });

  /* ── CON 10 (M04 side): renewal discussion date + presentation ──── */

  it("CON 10: set + get renewal discussion date and presentation status", async () => {
    const id = await makeContract("CON10", { renewalDate: inDays(60) });
    const put = await request(app).put(`/api/contracts/${id}/renewal-presentation`).set("Authorization", bearer(sa))
      .send({ renewalDiscussionDate: inDays(30), renewalPresentationStatus: "in_preparation", notes: "Prep deck" });
    expect(put.status).toBe(200);
    expect(put.body.renewalPresentationStatus).toBe("in_preparation");

    const get = await request(app).get(`/api/contracts/${id}/renewal-presentation`).set("Authorization", bearer(sa));
    expect(get.status).toBe(200);
    expect(get.body.renewalPresentationStatus).toBe("in_preparation");
    expect(get.body.renewalDiscussionDate).toBeTruthy();
  });

  /* ── RBAC + CRON_SECRET ─────────────────────────────────────────── */

  it("RBAC §10 pt13: finance/clinician/ops cannot approve a renewal; finance cannot read windows → 403", async () => {
    const id = await makeContract("RBAC renewal", { renewalDate: inDays(90) });
    expect((await request(app).post(`/api/contracts/${id}/renewal/approve`).set("Authorization", bearer(fin))).status).toBe(403);
    expect((await request(app).post(`/api/contracts/${id}/renewal/approve`).set("Authorization", bearer(clin))).status).toBe(403);
    // ops_manager manages contracts but renewal approval is director/super_admin only (pt13)
    expect((await request(app).post(`/api/contracts/${id}/renewal/approve`).set("Authorization", bearer(ops))).status).toBe(403);
    expect((await request(app).get("/api/contracts/renewals/windows").set("Authorization", bearer(fin))).status).toBe(403);
  });

  it("RBAC §10 pt13: director CAN approve a renewal → 200 (role passes the guard)", async () => {
    const id = await makeContract("Director approves renewal", { renewalDate: inDays(90) });
    // enter `renewing` first so approval has something to act on
    const cron = await request(app).get("/api/contracts/cron/renewals").set("Authorization", bearer(CRON));
    expect(cron.status).toBe(200);
    const approve = await request(app).post(`/api/contracts/${id}/renewal/approve`)
      .set("Authorization", bearer(director)).send({ note: "Director approved" });
    expect(approve.status).toBe(200);
    expect(approve.body.approval.approved).toBe(true);
  });

  it("the renewal cron requires the CRON_SECRET bearer → 401 without it", async () => {
    expect((await request(app).get("/api/contracts/cron/renewals")).status).toBe(401);
    expect((await request(app).get("/api/contracts/cron/renewals").set("Authorization", bearer("wrong"))).status).toBe(401);
  });
});
