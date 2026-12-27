import { jest } from "@jest/globals";
import dotenv from "dotenv";
dotenv.config();
import request from "supertest";

/**
 * Module 02 / CLI 06 + CLI 08 — mass-email REAL send.
 * Proves the validated mass-email route actually SUCCEEDS with { name, email }
 * object recipients (previously it always 400'd), that the transporter is invoked,
 * that the send is logged to ContactHistory, and that {{contactName}} is resolved
 * PER RECIPIENT at send time. Uses a mocked nodemailer transporter. cps_test only.
 */

// Mock nodemailer BEFORE importing the app (server.js → clientController creates the
// transporter at module load). createTransport returns a stub with a spy sendMail.
const sendMail = jest.fn(async () => ({ messageId: "mock-id" }));
jest.unstable_mockModule("nodemailer", () => ({
  __esModule: true,
  default: { createTransport: jest.fn(() => ({ sendMail })) },
  createTransport: jest.fn(() => ({ sendMail })),
}));

const { default: app } = await import("../server.js");
const { prisma } = await import("../lib/prisma.js");
const { setupTestDb } = await import("../scripts/setup-test-db.js");

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) {
  throw new Error("TEST_PASSWORD environment variable is required for tests");
}

const bearer = (token: string) => `Bearer ${token}`;
const idOf = (entity: any): string => String(entity?._id ?? entity?.id ?? "");

describe("Module 02 / CLI 06: mass-email real send (object recipients + mocked transporter)", () => {
  let adminToken: string;
  let icbId: string;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

    await setupTestDb();

    adminToken = (await request(app).post("/api/auth/login")
      .send({ email: "superadmin@coreprescribing.co.uk", password: testPassword })).body.token;
    expect(adminToken).toBeDefined();

    const icb = await request(app).post("/api/clients/icb")
      .set("Authorization", bearer(adminToken)).send({ name: "Mass Send ICB" });
    expect(icb.status).toBe(201);
    icbId = idOf(icb.body.icb);
  });

  beforeEach(() => sendMail.mockClear());
  afterAll(async () => { await prisma.$disconnect(); });

  it("sends to object recipients → 200, transporter called, ContactHistory logged", async () => {
    const res = await request(app).post(`/api/clients/icb/${icbId}/mass-email`)
      .set("Authorization", bearer(adminToken))
      .send({
        subject: "Quarterly update",
        body: "<p>Hello from CPS</p>",
        recipients: [{ name: "Dr Smith", email: "dr.smith@example.com" }],
      });

    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/sent to 1 recipient/i);

    // transporter actually called with the recipient
    expect(sendMail).toHaveBeenCalledTimes(1);
    const arg: any = (sendMail.mock.calls[0] as any[])[0];
    expect(arg.to).toContain("dr.smith@example.com");
    expect(String(arg.html)).toContain("Hello from CPS");

    // logged to ContactHistory as a [Mass Email] entry
    const hist = await request(app).get(`/api/clients/icb/${icbId}/history`).set("Authorization", bearer(adminToken));
    expect(hist.status).toBe(200);
    const entry = (hist.body.logs || []).find((l: any) => l.isMassEmail && /Quarterly update/.test(l.subject));
    expect(entry).toBeDefined();
    expect(entry.recipients.some((r: any) => r.email === "dr.smith@example.com")).toBe(true);
    expect(entry.emailTracking?.trackingId).toBeTruthy();
  });

  it("resolves {{contactName}} PER RECIPIENT at send time (personalization)", async () => {
    const res = await request(app).post(`/api/clients/icb/${icbId}/mass-email`)
      .set("Authorization", bearer(adminToken))
      .send({
        subject: "Hi {{contactName}}",
        body: "<p>Dear {{contactName}}, your update is ready.</p>",
        recipients: [
          { name: "Alice Jones", email: "alice@example.com" },
          { name: "Bob Lee", email: "bob@example.com" },
        ],
      });

    expect(res.status).toBe(200);
    expect(sendMail).toHaveBeenCalledTimes(2);

    const byTo = (needle: string) =>
      (sendMail.mock.calls as any[]).map((c) => c[0]).find((a: any) => String(a.to).includes(needle));

    const alice = byTo("alice@example.com");
    const bob = byTo("bob@example.com");
    expect(String(alice.subject)).toBe("Hi Alice Jones");
    expect(String(alice.html)).toContain("Dear Alice Jones,");
    expect(String(alice.html)).not.toContain("{{contactName}}");
    expect(String(bob.subject)).toBe("Hi Bob Lee");
    expect(String(bob.html)).toContain("Dear Bob Lee,");
  });

  it("strips any unresolved supported token at send time (recipient never sees {{pcnName}})", async () => {
    const res = await request(app).post(`/api/clients/icb/${icbId}/mass-email`)
      .set("Authorization", bearer(adminToken))
      .send({
        // {{pcnName}} + {{clientName}} + {{date}} are NOT resolvable here (no entity
        // context); {{contactName}} IS resolved per recipient. None must leak raw.
        subject: "Update for {{clientName}} on {{date}}",
        body: "<p>Hi {{contactName}}, from {{pcnName}}.</p>",
        recipients: [{ name: "Carol Ng", email: "carol@example.com" }],
      });

    expect(res.status).toBe(200);
    expect(sendMail).toHaveBeenCalledTimes(1);
    const arg: any = (sendMail.mock.calls[0] as any[])[0];

    // {{contactName}} personalized; every other supported token stripped to empty.
    expect(String(arg.html)).toContain("Hi Carol Ng,");
    for (const sent of [String(arg.subject), String(arg.html)]) {
      expect(sent).not.toContain("{{");
      expect(sent).not.toContain("}}");
      expect(sent).not.toContain("pcnName");
      expect(sent).not.toContain("clientName");
      expect(sent).not.toContain("date}}");
    }
  });

  it("rejects malformed recipients (missing email) with 400", async () => {
    const res = await request(app).post(`/api/clients/icb/${icbId}/mass-email`)
      .set("Authorization", bearer(adminToken))
      .send({ subject: "x", body: "y", recipients: [{ name: "No Email" }] });
    expect(res.status).toBe(400);
  });

  // ── Review F8: true send status + per-recipient history granularity ───────────
  it("F8: a recipient whose send FAILS is recorded as failed, not sent (partial batch)", async () => {
    // First recipient's send throws; second succeeds.
    sendMail.mockImplementationOnce(async () => { throw new Error("smtp down"); });

    const res = await request(app).post(`/api/clients/icb/${icbId}/mass-email`)
      .set("Authorization", bearer(adminToken))
      .send({
        subject: "F8 partial batch",
        body: "<p>hello</p>",
        recipients: [
          { name: "Fail One", email: "fail@example.com" },
          { name: "Ok Two", email: "ok@example.com" },
        ],
      });

    expect(res.status).toBe(200);
    expect(res.body.sentCount).toBe(1);
    expect(res.body.failedCount).toBe(1);
    expect(res.body.message).toMatch(/1 failed/i);

    const hist = await request(app).get(`/api/clients/icb/${icbId}/history`).set("Authorization", bearer(adminToken));
    const entry = (hist.body.logs || []).find((l: any) => l.isMassEmail && /F8 partial batch/.test(l.subject));
    expect(entry).toBeDefined();
    const failed = entry.recipients.find((r: any) => r.email === "fail@example.com");
    const ok = entry.recipients.find((r: any) => r.email === "ok@example.com");
    expect(failed.status).toBe("failed");   // previously would have been recorded as sent
    expect(ok.status).toBe("sent");
    expect(entry.emailTracking.sent).toBe(true);      // at least one succeeded
    expect(entry.emailTracking.sentCount).toBe(1);
    expect(entry.emailTracking.failedCount).toBe(1);
  });

  it("F8: when ALL recipients fail, the entry is NOT marked sent", async () => {
    sendMail.mockImplementationOnce(async () => { throw new Error("smtp down"); });

    const res = await request(app).post(`/api/clients/icb/${icbId}/mass-email`)
      .set("Authorization", bearer(adminToken))
      .send({
        subject: "F8 all failed",
        body: "<p>hello</p>",
        recipients: [{ name: "Only One", email: "only@example.com" }],
      });

    expect(res.status).toBe(200);
    expect(res.body.sentCount).toBe(0);
    expect(res.body.failedCount).toBe(1);

    const hist = await request(app).get(`/api/clients/icb/${icbId}/history`).set("Authorization", bearer(adminToken));
    const entry = (hist.body.logs || []).find((l: any) => l.isMassEmail && /F8 all failed/.test(l.subject));
    expect(entry).toBeDefined();
    expect(entry.emailTracking.sent).toBe(false);     // nothing delivered → not "sent"
    expect(entry.recipients[0].status).toBe("failed");
  });
});
