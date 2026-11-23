import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

/**
 * Module 02 / CLI 08 — Email Templates (PCN / Practice / Surgery).
 * CRUD happy-path, provisional-admin RBAC, merge-field render (4 placeholders +
 * unknown-placeholder rejection), and send-flow integration (template render
 * applies AND the existing non-template mass-email still works). cps_test only;
 * bearer auth bypasses CSRF.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) {
  throw new Error("TEST_PASSWORD environment variable is required for tests");
}

const bearer = (token: string) => `Bearer ${token}`;
const idOf = (entity: any): string => String(entity?._id ?? entity?.id ?? "");

describe("Module 02 / CLI 08: Email Templates", () => {
  let adminToken: string;      // super_admin — in the provisional admin group
  let financeToken: string;    // finance — NOT in the admin group (expect 403 on writes)
  let icbId: string;
  let templateId: string;

  const login = (email: string) =>
    request(app).post("/api/auth/login").send({ email, password: testPassword });

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

    await setupTestDb();

    adminToken   = (await login("superadmin@coreprescribing.co.uk")).body.token;
    financeToken = (await login("finance@coreprescribing.co.uk")).body.token;
    expect(adminToken).toBeDefined();
    expect(financeToken).toBeDefined();

    // An ICB so the existing mass-email send flow has a real entity to target.
    const icb = await request(app).post("/api/clients/icb")
      .set("Authorization", bearer(adminToken)).send({ name: "CLI08 Email ICB" });
    expect(icb.status).toBe(201);
    icbId = idOf(icb.body.icb);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // ── CRUD happy-path ────────────────────────────────────────────────────────
  it("creates a template (admin) with all four merge fields", async () => {
    const res = await request(app).post("/api/email-templates")
      .set("Authorization", bearer(adminToken))
      .send({
        name: "Monthly update",
        scope: "PCN",
        subject: "Update for {{clientName}} — {{date}}",
        body: "Hi {{contactName}}, here is the {{pcnName}} monthly update.",
      });
    expect(res.status).toBe(201);
    expect(res.body.template).toBeDefined();
    expect(res.body.template.scope).toBe("PCN");
    expect(res.body.template.createdAt).toBeTruthy();
    templateId = idOf(res.body.template);
    expect(templateId).not.toBe("");
  });

  it("lists templates and filters by scope", async () => {
    await request(app).post("/api/email-templates")
      .set("Authorization", bearer(adminToken))
      .send({ name: "Practice note", scope: "Practice", subject: "Hello", body: "Body text" });

    const all = await request(app).get("/api/email-templates").set("Authorization", bearer(adminToken));
    expect(all.status).toBe(200);
    expect(all.body.total).toBeGreaterThanOrEqual(2);

    const pcnOnly = await request(app).get("/api/email-templates?scope=PCN").set("Authorization", bearer(adminToken));
    expect(pcnOnly.status).toBe(200);
    expect(pcnOnly.body.templates.every((t: any) => t.scope === "PCN")).toBe(true);
    expect(pcnOnly.body.templates.some((t: any) => idOf(t) === templateId)).toBe(true);
  });

  it("gets a single template by id", async () => {
    const res = await request(app).get(`/api/email-templates/${templateId}`).set("Authorization", bearer(adminToken));
    expect(res.status).toBe(200);
    expect(idOf(res.body.template)).toBe(templateId);
  });

  it("updates a template", async () => {
    const res = await request(app).put(`/api/email-templates/${templateId}`)
      .set("Authorization", bearer(adminToken))
      .send({ name: "Monthly update (v2)", subject: "Updated for {{clientName}}" });
    expect(res.status).toBe(200);
    expect(res.body.template.name).toBe("Monthly update (v2)");
    expect(res.body.template.subject).toBe("Updated for {{clientName}}");
  });

  it("returns 404 for a non-existent template", async () => {
    const res = await request(app).get("/api/email-templates/00000000-0000-0000-0000-000000000000")
      .set("Authorization", bearer(adminToken));
    expect(res.status).toBe(404);
  });

  // ── RBAC (provisional admin group) ───────────────────────────────────────────
  it("rejects template create by a non-admin role (finance) with 403", async () => {
    const res = await request(app).post("/api/email-templates")
      .set("Authorization", bearer(financeToken))
      .send({ name: "Nope", scope: "PCN", subject: "x", body: "y" });
    expect(res.status).toBe(403);
  });

  it("rejects an unauthenticated create with 401", async () => {
    const res = await request(app).post("/api/email-templates")
      .send({ name: "Nope", scope: "PCN", subject: "x", body: "y" });
    expect(res.status).toBe(401);
  });

  // ── Merge-field validation ───────────────────────────────────────────────────
  it("rejects a template with an unknown placeholder (400)", async () => {
    const res = await request(app).post("/api/email-templates")
      .set("Authorization", bearer(adminToken))
      .send({ name: "Bad", scope: "Surgery", subject: "Hi {{unknownField}}", body: "ok {{date}}" });
    expect(res.status).toBe(400);
  });

  it("rejects an invalid scope (400)", async () => {
    const res = await request(app).post("/api/email-templates")
      .set("Authorization", bearer(adminToken))
      .send({ name: "Bad scope", scope: "ICB", subject: "Hi", body: "ok" });
    expect(res.status).toBe(400);
  });

  // ── Merge-field render + send integration ────────────────────────────────────
  it("renders the four placeholders from a client/contact context", async () => {
    const res = await request(app).post(`/api/email-templates/${templateId}/render`)
      .set("Authorization", bearer(adminToken))
      .send({ clientName: "Acme PCN", pcnName: "Acme PCN", contactName: "Dr Smith", date: "2026-11-23" });
    expect(res.status).toBe(200);
    // subject was updated to "Updated for {{clientName}}"
    expect(res.body.subject).toBe("Updated for Acme PCN");
    // body still has contactName + pcnName tokens from the original create
    expect(res.body.body).toContain("Dr Smith");
    expect(res.body.body).toContain("Acme PCN");
    expect(res.body.body).not.toContain("{{");
  });

  // Integration: a template selected in the compose flow is rendered to a resolved
  // subject/body (clientName/pcnName/date from the entity; {{contactName}} left for
  // per-recipient resolution at send time) and then feeds the EXISTING mass-email
  // endpoint. Both the template-derived send and a hand-written direct compose
  // succeed (200) — the template integration adds nothing that breaks sending.
  // (Per-recipient {{contactName}} and transporter invocation are asserted in
  // massEmailSend.test.ts with a mocked transporter.)
  it("feeds a rendered template into the EXISTING send flow and both succeed (200)", async () => {
    // Resolve entity-level fields now; leave {{contactName}} for the send step.
    const rendered = await request(app).post(`/api/email-templates/${templateId}/render`)
      .set("Authorization", bearer(adminToken))
      .send({ clientName: "Acme PCN", pcnName: "Acme PCN", date: "2026-11-23" });
    expect(rendered.status).toBe(200);
    expect(rendered.body.subject).toBe("Updated for Acme PCN");
    expect(rendered.body.body).toContain("Acme PCN");          // pcnName resolved
    expect(rendered.body.body).toContain("{{contactName}}");   // left for per-recipient send

    const recipients = [{ name: "Dr Smith", email: "dr.smith@example.com" }];

    const viaTemplate = await request(app).post(`/api/clients/icb/${icbId}/mass-email`)
      .set("Authorization", bearer(adminToken))
      .send({ subject: rendered.body.subject, body: rendered.body.body, recipients });
    expect(viaTemplate.status).toBe(200);
    expect(viaTemplate.body.message).toMatch(/sent/i);

    const viaDirect = await request(app).post(`/api/clients/icb/${icbId}/mass-email`)
      .set("Authorization", bearer(adminToken))
      .send({ subject: "Direct compose, no template", body: "<p>Plain hand-written body</p>", recipients });
    expect(viaDirect.status).toBe(200);
    expect(viaDirect.body.message).toMatch(/sent/i);
  });

  // ── Delete ───────────────────────────────────────────────────────────────────
  it("rejects delete by a non-admin role (finance) with 403", async () => {
    const res = await request(app).delete(`/api/email-templates/${templateId}`)
      .set("Authorization", bearer(financeToken));
    expect(res.status).toBe(403);
  });

  it("lets an admin delete a template; it is then 404", async () => {
    const del = await request(app).delete(`/api/email-templates/${templateId}`)
      .set("Authorization", bearer(adminToken));
    expect(del.status).toBe(200);

    const after = await request(app).get(`/api/email-templates/${templateId}`)
      .set("Authorization", bearer(adminToken));
    expect(after.status).toBe(404);
  });
});
