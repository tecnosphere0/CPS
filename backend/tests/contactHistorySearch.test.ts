import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

/**
 * Module 02 / CLI 05 — Contact History server-side search & filter.
 * search (subject/notes/outcome), dateFrom/dateTo and type/starred must apply across the
 * ENTITY'S FULL history before pagination. cps_test DB only; bearer auth bypasses CSRF.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) {
  throw new Error("TEST_PASSWORD environment variable is required for tests");
}

const bearer = (token: string) => `Bearer ${token}`;
const idOf = (entity: any): string => String(entity?._id ?? entity?.id ?? "");

describe("Module 02 / CLI 05: Contact History search & filter (server-side, full history)", () => {
  let adminToken: string;
  let icbId: string;
  let escalationCallLogId: string;

  const addEntry = (body: any) =>
    request(app)
      .post(`/api/clients/icb/${icbId}/history`)
      .set("Authorization", bearer(adminToken))
      .send(body);

  const getHistory = (qs: string) =>
    request(app)
      .get(`/api/clients/icb/${icbId}/history${qs}`)
      .set("Authorization", bearer(adminToken));

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

    await setupTestDb();

    const loginRes = await request(app)
      .post("/api/auth/login")
      .send({ email: "superadmin@coreprescribing.co.uk", password: testPassword });
    expect(loginRes.status).toBe(200);
    adminToken = loginRes.body.token;

    const icbRes = await request(app)
      .post("/api/clients/icb")
      .set("Authorization", bearer(adminToken))
      .send({ name: "History Search Test ICB" });
    expect(icbRes.status).toBe(201);
    icbId = idOf(icbRes.body.icb);

    // 6 recent "Routine" filler entries (so pagination with limit=5 pushes old entries to page 2).
    for (let i = 0; i < 6; i++) {
      const r = await addEntry({
        subject: `Routine check ${String.fromCharCode(65 + i)}`,
        type: i % 2 === 0 ? "call" : "email",
        date: `2026-11-0${i + 1}`,
      });
      expect(r.status).toBe(201);
    }

    // Target 1: OLDEST entry (by date) -> would be on page 2 without a search filter.
    const t1 = await addEntry({
      subject: "Unique escalation marker",
      notes: "urgent escalation to ops",
      type: "call",
      date: "2026-01-10",
    });
    expect(t1.status).toBe(201);
    escalationCallLogId = idOf(t1.body.log);

    // Target 2: a second "escalation" entry of a DIFFERENT type.
    expect((await addEntry({ subject: "Escalation via email", type: "email", date: "2026-03-10" })).status).toBe(201);
    // Mid-year entry for date-range test.
    expect((await addEntry({ subject: "Mid year review", type: "email", date: "2026-06-15" })).status).toBe(201);
    // One more non-matching entry.
    expect((await addEntry({ subject: "Early February note", type: "call", date: "2026-02-10" })).status).toBe(201);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("returns all entries with no filters", async () => {
    const res = await getHistory("");
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(10);
  });

  it("search finds matching entries INCLUDING ones beyond the first page", async () => {
    // limit=5: without server-side search the oldest escalation entry sits on page 2.
    const res = await getHistory("?search=escalation&limit=5&page=1");
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    const subjects = res.body.logs.map((l: any) => l.subject);
    expect(subjects).toContain("Unique escalation marker"); // oldest, would be page 2 by date
    expect(subjects).toContain("Escalation via email");
    expect(subjects.some((s: string) => s.startsWith("Routine"))).toBe(false);
  });

  it("date-range narrows results correctly (inclusive)", async () => {
    const res = await getHistory("?dateFrom=2026-05-01&dateTo=2026-07-01");
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.logs[0].subject).toBe("Mid year review");
  });

  it("search combines with the type filter", async () => {
    const res = await getHistory("?search=escalation&type=call");
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.logs[0].subject).toBe("Unique escalation marker");
  });

  it("search combines with the starred filter", async () => {
    // Star only the escalation-call entry.
    const star = await request(app)
      .patch(`/api/clients/history/${escalationCallLogId}/star`)
      .set("Authorization", bearer(adminToken));
    expect(star.status).toBe(200);

    const res = await getHistory("?search=escalation&starred=true");
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.logs[0].subject).toBe("Unique escalation marker");
  });

  it("rejects an invalid dateFrom format (400)", async () => {
    const res = await getHistory("?dateFrom=notadate");
    expect(res.status).toBe(400);
  });
});
