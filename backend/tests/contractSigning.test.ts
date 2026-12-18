import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import PCN from "../models/PCN.js";

/**
 * Module 04 / Step 4 — CON 03 DocuSign signing via the MOCK provider driver.
 *   - send sets status=sent + stores an envelopeId; RBAC refuses finance/clinician (A-pt13).
 *   - a retried send never creates a second envelope (idempotency).
 *   - a simulated outage returns a clear message: one short outage recovers via retry with a
 *     single envelope; a sustained outage fails cleanly (503) leaving the contract unsent.
 *   - the poll cron reconciles sent→completed and stores the signed-copy ref (CRON_SECRET guarded).
 * No real DocuSign account is used. cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");
const login = (email: string) =>
  request(app).post("/api/auth/login").send({ email, password: testPassword });

describe("Module 04 / Step 4 — DocuSign signing (mock driver)", () => {
  let sa = "", fin = "", clin = "";
  let clientId = "";
  const CRON = "test-docusign-cron-secret";

  const makeContract = async (title: string): Promise<string> => {
    const res = await request(app).post("/api/contracts").set("Authorization", bearer(sa)).send({
      title, clientType: "PCN", client: clientId, contractType: "Direct", service: "Signing",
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
    // keep mock deterministic by default; individual tests toggle these
    delete process.env.DOCUSIGN_MOCK_FAIL_TIMES;
    delete process.env.DOCUSIGN_MOCK_COMPLETE;
    await setupTestDb();

    sa   = (await login("superadmin@coreprescribing.co.uk")).body.token;
    fin  = (await login("finance@coreprescribing.co.uk")).body.token;
    clin = (await login("clinician@coreprescribing.co.uk")).body.token;
    expect(sa && fin && clin).toBeTruthy();

    const client = await (PCN as any).create({ name: "Signing Test PCN", isActive: true });
    clientId = idOf(client);
    expect(clientId).toBeTruthy();
  });

  afterAll(async () => {
    delete process.env.DOCUSIGN_MOCK_FAIL_TIMES;
    delete process.env.DOCUSIGN_MOCK_COMPLETE;
    await prisma.$disconnect();
  });

  /* ── RBAC (A-pt13) ──────────────────────────────────────────────── */

  it("finance and clinician cannot send a contract for signature → 403", async () => {
    const id = await makeContract("RBAC send");
    expect((await request(app).post(`/api/contracts/${id}/send-for-signature`).set("Authorization", bearer(fin))).status).toBe(403);
    expect((await request(app).post(`/api/contracts/${id}/send-for-signature`).set("Authorization", bearer(clin))).status).toBe(403);
  });

  /* ── send sets status=sent + envelopeId ─────────────────────────── */

  it("CON 03: send sets docusignStatus=sent and stores an envelopeId", async () => {
    const id = await makeContract("Send OK");
    const res = await request(app).post(`/api/contracts/${id}/send-for-signature`).set("Authorization", bearer(sa));
    expect(res.status).toBe(201);
    expect(res.body.idempotent).toBe(false);
    expect(res.body.docusignStatus).toBe("sent");
    expect(res.body.envelopeId).toBeTruthy();

    const get = await request(app).get(`/api/contracts/${id}`).set("Authorization", bearer(sa));
    expect(get.body.contract.docusignStatus).toBe("sent");
    expect(get.body.contract.docusignEnvelope.envelopeId).toBe(res.body.envelopeId);
    expect(get.body.contract.docusignEnvelope.sentAt).toBeTruthy();
  });

  /* ── idempotency: a retried send does NOT create a second envelope ─ */

  it("IDEMPOTENCY: re-sending returns the SAME envelope and never duplicates it", async () => {
    const id = await makeContract("Idempotent send");
    const first = await request(app).post(`/api/contracts/${id}/send-for-signature`).set("Authorization", bearer(sa));
    expect(first.status).toBe(201);
    const envelope = first.body.envelopeId;

    const second = await request(app).post(`/api/contracts/${id}/send-for-signature`).set("Authorization", bearer(sa));
    expect(second.status).toBe(200);
    expect(second.body.idempotent).toBe(true);
    expect(second.body.envelopeId).toBe(envelope);
  });

  /* ── outage: short outage recovers via retry with a single envelope ─ */

  it("OUTAGE (transient): a one-off outage recovers via retry and still yields one envelope", async () => {
    process.env.DOCUSIGN_MOCK_FAIL_TIMES = "1"; // fail once, then the retry succeeds
    try {
      const id = await makeContract("Outage recover");
      const res = await request(app).post(`/api/contracts/${id}/send-for-signature`).set("Authorization", bearer(sa));
      expect(res.status).toBe(201);
      expect(res.body.docusignStatus).toBe("sent");
      expect(res.body.envelopeId).toBeTruthy();
    } finally {
      delete process.env.DOCUSIGN_MOCK_FAIL_TIMES;
    }
  });

  it("OUTAGE (sustained): exhausted retries return a clear 503 and leave the contract unsent", async () => {
    process.env.DOCUSIGN_MOCK_FAIL_TIMES = "9"; // exceeds retry attempts → never succeeds
    let id = "";
    try {
      id = await makeContract("Outage sustained");
      const res = await request(app).post(`/api/contracts/${id}/send-for-signature`).set("Authorization", bearer(sa));
      expect(res.status).toBe(503);
      expect(res.body.retryable).toBe(true);
      expect(String(res.body.message)).toMatch(/unavailable/i);
    } finally {
      delete process.env.DOCUSIGN_MOCK_FAIL_TIMES;
    }
    const get = await request(app).get(`/api/contracts/${id}`).set("Authorization", bearer(sa));
    expect(get.body.contract.docusignStatus).toBe("unsent");
    expect(get.body.contract.docusignEnvelope.envelopeId).toBeFalsy();
  });

  /* ── poll cron: sent → completed stores the signed-copy ref ─────── */

  it("cron requires the CRON_SECRET bearer → 401 without it", async () => {
    expect((await request(app).get("/api/contracts/cron/docusign-status")).status).toBe(401);
    expect(
      (await request(app).get("/api/contracts/cron/docusign-status").set("Authorization", bearer("wrong"))).status
    ).toBe(401);
  });

  it("CON 03: poll cron reconciles sent→completed and stores the signed copy", async () => {
    const id = await makeContract("Complete via poll");
    const send = await request(app).post(`/api/contracts/${id}/send-for-signature`).set("Authorization", bearer(sa));
    expect(send.status).toBe(201);

    process.env.DOCUSIGN_MOCK_COMPLETE = "1"; // the mock now reports the envelope completed
    try {
      const cron = await request(app).get("/api/contracts/cron/docusign-status").set("Authorization", bearer(CRON));
      expect(cron.status).toBe(200);
      expect(cron.body.success).toBe(true);
      expect(cron.body.completed).toBeGreaterThanOrEqual(1);
    } finally {
      delete process.env.DOCUSIGN_MOCK_COMPLETE;
    }

    const get = await request(app).get(`/api/contracts/${id}`).set("Authorization", bearer(sa));
    expect(get.body.contract.docusignStatus).toBe("completed");
    expect(get.body.contract.signedDate).toBeTruthy();
    const signedDoc = (get.body.documents || []).find(
      (d: any) => d.docType === "Signed Contract" && d.signingStatus === "completed"
    );
    expect(signedDoc).toBeTruthy();
    expect(signedDoc.docusignEnvelopeId).toBe(send.body.envelopeId);
  });

  /* ── webhook stub stays inert until CPS configures a secret ─────── */

  it("webhook stub is inert (not processed) when no DocuSign secret is configured", async () => {
    const prev = process.env.DOCUSIGN_WEBHOOK_SECRET;
    delete process.env.DOCUSIGN_WEBHOOK_SECRET;
    try {
      const res = await request(app).post("/api/contracts/webhook/docusign").send({ event: "envelope-completed" });
      expect(res.status).toBe(200);
      expect(res.body.processed).toBe(false);
    } finally {
      if (prev !== undefined) process.env.DOCUSIGN_WEBHOOK_SECRET = prev;
    }
  });
});
