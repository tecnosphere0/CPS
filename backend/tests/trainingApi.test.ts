import dotenv from "dotenv";
dotenv.config();
import { jest } from "@jest/globals";
import fs from "fs";
import path from "path";
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { query } from "../config/db.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import Clinician from "../models/Clinician.js";
import { ukDay } from "../lib/clinicianCompliance.js";
import { trainingLink } from "../lib/trainingFiles.js";
import { periodStart } from "../controllers/supervisionController.js";
import { UPLOADS_DIR, storageService } from "../services/storageService.js";
import { emailServiceDelegate } from "../utils/sendEmail.js";

/**
 * Module 07 / Step 2: the training API. Who may do what (section 4, section 10 pt12), the fields that request
 * validation used to drop, the locks (TRN 05), input checks (AUTH 14) and audit entries (AUTH 09). Test data only.
 */
const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD required");

type Method = "get" | "post" | "put" | "patch" | "delete";
const V1 = "/api/v1/training";
const EMAILS: Record<string, string> = {
  super_admin: "superadmin", director: "director", ops_manager: "ops", finance: "finance",
  compliance_training: "training", workforce: "workforce", clinician: "clinician",
};
const ROLES = Object.keys(EMAILS);
const MANAGERS = ["super_admin", "compliance_training"];
const CONTENT = [...MANAGERS, "director"];
const PDF = { filename: "original.pdf", contentType: "application/pdf" };
const pdf = (text = "test document") => Buffer.from(`%PDF-1.4 ${text}`);
const NOBODY = "00000000-0000-4000-8000-000000000000";
const inDays = (offset: number) => new Date(Date.parse(ukDay()) + offset * 86_400_000).toISOString().slice(0, 10);
/** What the audit log has of a text: how long it is and a hash, never the text. */
const sealed = (text: string) => ({ characters: text.length, hash: expect.stringMatching(/^[0-9a-f]{16,}$/) });

describe("Module 07 / Step 2: training API", () => {
  const tok: Record<string, string> = {};
  const uid: Record<string, string> = {};
  let own = "";    // the test clinician; ops_manager is their ops lead
  let other = "";  // someone else's
  let calls = 0;

  const as = (role: string, method: Method, url: string) =>
    // Every request comes from another address, so that the request limit does not stop the tests.
    request(app)[method](url.startsWith("/api") ? url : `${V1}${url}`)
      .set("Authorization", `Bearer ${tok[role]}`).set("X-Forwarded-For", `10.7.${calls >> 8}.${calls++ & 255}`);
  const ok = async (sent: any, status = 200) => {
    const res = await sent;
    expect([res.status, res.status === status ? "" : res.body]).toEqual([status, ""]);
    return res.body;
  };
  const newSession = async (fields: any = {}, clinician = own) =>
    (await ok(as("compliance_training", "post", `/clinicians/${clinician}/supervisions`).send({ scheduledDate: inDays(-10), type: "monthly", ...fields }), 201)).session;
  const read = async (id: string, role = "compliance_training") => (await ok(as(role, "get", `/supervisions/${id}`))).session;
  const row = async (id: string) => (await query(`SELECT *, scheduled_date::text AS day, reflection_shared_on::text AS shared FROM supervisions WHERE id = $1`, [id])).rows[0];
  const addOriginal = async (id: string, text?: string) =>
    (await ok(as("compliance_training", "post", `/supervisions/${id}/documents`).attach("file", pdf(text), PDF), 201)).document;
  const audits = (action: string, entityId: string) => prisma.auditLog.findMany({ where: { action, entityId }, orderBy: { createdAt: "desc" } }) as Promise<any[]>;
  const openings = async (id: string) =>
    (await query(`SELECT user_id, item, action, document_id FROM supervision_access_log WHERE supervision_id = $1 ORDER BY accessed_at`, [id])).rows;

  /** The files these tests have stored; other test runs can use the same folder at the same time. */
  const storedFiles: string[] = [];
  const store = storageService.uploadBuffer.bind(storageService);
  jest.spyOn(storageService, "uploadBuffer").mockImplementation(async (...args: any[]) => {
    const result = await (store as any)(...args);
    storedFiles.push(result.storedPath);
    return result;
  });

  // A new alert or resource is emailed to the clinicians; what goes to whom is tested in trainingNotices.test.ts.
  jest.spyOn(emailServiceDelegate, "sendTrainingNoticeEmail").mockImplementation(async () => {});

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
    await setupTestDb();
    app.set("trust proxy", 1); // for X-Forwarded-For, see `as`
    for (const [role, name] of Object.entries(EMAILS)) {
      const email = `${name}@coreprescribing.co.uk`;
      tok[role] = (await request(app).post("/api/auth/login").send({ email, password: testPassword })).body.token;
      expect(tok[role]).toBeTruthy();
      uid[role] = (await prisma.user.findFirst({ where: { email } }))!.id;
    }
    own = (await (Clinician as any).create({ fullName: "Own Clinician", clinicianType: "IP", gphcNumber: "2099999", user: uid.clinician, opsLead: uid.ops_manager, supervisor: uid.compliance_training, status: "active" }))._id;
    other = (await (Clinician as any).create({ fullName: "Other Clinician", opsLead: uid.super_admin, supervisor: uid.compliance_training, status: "active" }))._id;
  });
  afterAll(async () => {
    for (const file of storedFiles) fs.rmSync(path.join(UPLOADS_DIR, file), { force: true });
    await prisma.$disconnect();
  });

  describe("who may do what (section 4)", () => {
    const STATUS = [...CONTENT, "ops_manager", "workforce"];
    let own1: any, other1: any, competency: any, alert: any, resource: any, original: any;
    beforeAll(async () => {
      own1 = await newSession({ type: "remote" });
      other1 = await newSession({ type: "remote" }, other);
      original = await addOriginal(own1._id);
      competency = (await ok(as("super_admin", "post", "/competencies").send({ name: "Matrix" }), 201)).competency;
      alert = (await ok(as("super_admin", "post", "/mhra-alerts").field("title", "Matrix").field("alertDate", inDays(0)).attach("file", pdf(), PDF), 201)).alert;
      resource = (await ok(as("super_admin", "post", "/resources").field("title", "Matrix").field("category", "SOP").attach("file", pdf(), PDF), 201)).resource;
    });

    /** Each request with the roles that may make it; every other role gets 403. */
    const cases: Array<[string, Method, () => string, any, string[]]> = [
      ["list sessions",                      "get",    () => `/supervisions`,                                   undefined, STATUS],
      ["see the tracker",                    "get",    () => `/supervision-tracker`,                            undefined, STATUS],
      ["list the supervisors",               "get",    () => `/supervisors`,                                   undefined, MANAGERS],
      ["list own staff's sessions",          "get",    () => `/clinicians/${own}/supervisions`,                 undefined, [...STATUS, "clinician"]],
      ["list others' sessions",              "get",    () => `/clinicians/${other}/supervisions`,               undefined, [...CONTENT, "workforce"]],
      ["see a session of own staff",         "get",    () => `/supervisions/${own1._id}`,                       undefined, [...STATUS, "clinician"]],
      ["see a session of others",            "get",    () => `/supervisions/${other1._id}`,                     undefined, [...CONTENT, "workforce"]],
      ["add a session",                      "post",   () => `/clinicians/${own}/supervisions`,                 { scheduledDate: inDays(0), type: "monthly" }, MANAGERS],
      ["change a session and its notes",     "put",    () => `/supervisions/${own1._id}`,                       { notes: "x" }, MANAGERS],
      ["mark a session",                     "patch",  () => `/supervisions/${own1._id}/status`,                { status: "attended" }, MANAGERS],
      ["change the RAG status",              "patch",  () => `/supervisions/${own1._id}/rag`,                   { ragStatus: "red", reason: "Test" }, [...MANAGERS, "workforce"]],
      ["write the reflection",               "put",    () => `/supervisions/${own1._id}/reflection`,            { text: "Draft" }, ["clinician"]],
      ["write another's reflection",         "put",    () => `/supervisions/${other1._id}/reflection`,          { text: "Draft" }, []],
      ["delete a session",                   "delete", () => `/supervisions/${NOBODY}`,                         undefined, ["super_admin"]],
      ["upload an original",                 "post",   () => `/supervisions/${own1._id}/documents`,             undefined, MANAGERS],
      ["ask for the original",               "post",   () => `/supervisions/${own1._id}/documents/${original._id}/file-link`, {}, [...CONTENT, "clinician"]],
      ["archive an original",                "patch",  () => `/supervisions/${own1._id}/documents/${NOBODY}/archive`, {}, ["super_admin"]],
      ["delete an original",                 "delete", () => `/supervisions/${own1._id}/documents/${original._id}`, undefined, ["super_admin"]],
      ["ask for the reflection's file",      "post",   () => `/supervisions/${own1._id}/reflection/file-link`,  {}, [...CONTENT, "clinician"]],
      ["create a form",                      "post",   () => `/supervisions/${own1._id}/form`,                  {}, MANAGERS],
      ["read a form",                        "get",    () => `/supervisions/${own1._id}/form`,                  undefined, [...CONTENT, "clinician"]],
      ["save a form",                        "put",    () => `/supervisions/${own1._id}/form`,                  { clinicalCases: "x" }, MANAGERS],
      ["see the missed log",                 "get",    () => `/missed-log`,                                     undefined, [...CONTENT, "ops_manager"]],
      ["link a rebooking",                   "put",    () => `/missed-log/${own1._id}/rebooking`,               { rebookedSessionId: null }, MANAGERS],
      ["see the master list",                "get",    () => `/competencies`,                                   undefined, CONTENT],
      ["add to the master list",             "post",   () => `/competencies`,                                   {}, MANAGERS],
      ["change the master list",             "put",    () => `/competencies/${competency._id}`,                 { group: "G" }, MANAGERS],
      ["delete from the master list",        "delete", () => `/competencies/${NOBODY}`,                         undefined, ["super_admin"]],
      ["see a clinician's competencies",     "get",    () => `/clinicians/${own}/competencies`,                 undefined, [...CONTENT, "clinician"]],
      ["set a clinician's competency",       "put",    () => `/clinicians/${own}/competencies/${competency._id}`, { status: "not_yet" }, MANAGERS],
      ["ask for the framework",              "post",   () => `/clinicians/${other}/competency-framework`,       {}, MANAGERS],
      ["fill in the framework",              "put",    () => `/clinicians/${own}/competency-framework`,         { answers: [] }, ["clinician"]],
      ["fill in another's framework",        "put",    () => `/clinicians/${other}/competency-framework`,       { answers: [] }, []],
      ["review the framework",               "post",   () => `/clinicians/${own}/competency-framework/review`,  {}, MANAGERS],
      ["see the CPPE list",                  "get",    () => `/cppe`,                                           undefined, STATUS],
      ["see own staff's CPPE",               "get",    () => `/clinicians/${own}/cppe`,                         undefined, [...STATUS, "clinician"]],
      ["see others' CPPE",                   "get",    () => `/clinicians/${other}/cppe`,                       undefined, [...CONTENT, "workforce"]],
      ["see the CPPE limits",                "get",    () => `/cppe/settings`,                                  undefined, STATUS],
      ["change the CPPE limits",             "put",    () => `/cppe/settings`,                                  { maxDays: 28 }, MANAGERS],
      ["change CPPE",                        "put",    () => `/clinicians/${own}/cppe`,                         { enrolled: true }, MANAGERS],
      ["see the MHRA alerts",                "get",    () => `/mhra-alerts`,                                    undefined, [...CONTENT, "clinician"]],
      ["create an MHRA alert",               "post",   () => `/mhra-alerts`,                                    undefined, MANAGERS],
      ["correct an MHRA alert",              "put",    () => `/mhra-alerts/${alert._id}`,                       { title: "Matrix" }, MANAGERS],
      ["delete an MHRA alert",               "delete", () => `/mhra-alerts/${NOBODY}`,                          undefined, ["super_admin"]],
      ["see who acknowledged",               "get",    () => `/mhra-alerts/${alert._id}/acknowledgements`,      undefined, MANAGERS],
      ["acknowledge an alert",               "post",   () => `/mhra-alerts/${alert._id}/acknowledge`,           {}, ["clinician"]],
      ["open an MHRA document",              "post",   () => `/mhra-alerts/${alert._id}/file-link`,             {}, [...CONTENT, "clinician"]],
      ["see the resources",                  "get",    () => `/resources`,                                      undefined, [...STATUS, "clinician"]],
      ["open a resource",                    "post",   () => `/resources/${resource._id}/file-link`,            {}, [...STATUS, "clinician"]],
      ["add a resource",                     "post",   () => `/resources`,                                      undefined, MANAGERS],
      ["change a resource",                  "put",    () => `/resources/${resource._id}`,                      { title: "Matrix" }, MANAGERS],
      ["replace a resource",                 "post",   () => `/resources/${resource._id}/versions`,             undefined, MANAGERS],
      ["delete a resource",                  "delete", () => `/resources/${NOBODY}`,                            undefined, ["super_admin"]],
    ];

    it.each(cases)("%s", async (_what, method, url, body, allowed) => {
      for (const role of ROLES) {
        const res = await as(role, method, url()).send(body);
        // An allowed request may still be answered 400, 404 or 409 for its content; only a refusal is 403.
        expect([role, res.status === 403]).toEqual([role, !allowed.includes(role)]);
        expect(res.status).toBeLessThan(500);
      }
    });

    it("finance is refused on every route, and so is a request with no session", async () => {
      expect(cases.filter(([, , , , allowed]) => allowed.includes("finance"))).toEqual([]);
      for (const [, method, url] of cases) expect((await request(app)[method](`${V1}${url()}`)).status).toBe(401);
    });

    it("the old paths are gone, and no other method exists for a session", async () => {
      for (const url of [`/api/clinicians/${own}/supervision`, `/api/clinicians/${own}/cppe`, `/api/clinicians/${own}/supervision/${own1._id}`]) {
        for (const method of ["get", "post", "put", "delete"] as const) expect((await as("super_admin", method, url).send({})).status).toBe(404);
      }
    });

    it("a refusal leaves an audit entry: the role, another's staff, another clinician", async () => {
      const count = async (userId: string) => prisma.auditLog.count({ where: { userId, action: { in: ["ACCESS_DENIED", "CLINICIAN_IDOR_ATTEMPT"] } } as any });
      for (const [role, url] of [["finance", "/cppe"], ["ops_manager", `/supervisions/${other1._id}`], ["clinician", `/supervisions/${other1._id}`]]) {
        const before = await count(uid[role]);
        expect((await as(role, "get", url)).status).toBe(403);
        await new Promise((r) => setTimeout(r, 100)); // the role check logs without waiting
        expect(await count(uid[role])).toBeGreaterThan(before);
      }
    });
  });

  describe("what each role sees of a session", () => {
    let session: any;
    beforeAll(async () => {
      session = await newSession({ type: "remote", notes: "SECRET-NOTE", actionItems: [{ text: "SECRET-ITEM" }] });
      await ok(as("clinician", "put", `/supervisions/${session._id}/reflection`).send({ text: "SECRET-REFLECTION", submit: true }));
      await ok(as("compliance_training", "patch", `/supervisions/${session._id}/status`).send({ status: "missed", statusReason: "SECRET-REASON" }));
    });

    it("workforce sees the RAG status and nothing written about the session", async () => {
      const seen = await read(session._id, "workforce");
      expect(Object.keys(seen).sort()).toEqual(["_id", "autoConfirmed", "calendarDay", "calendarFailed", "calendarStatus", "clinicianId", "clinicianName", "emptyMonth", "ragManual", "ragStatus", "scheduledDate", "source", "status", "supervisorId", "supervisorName", "type"]);
      const lists = await Promise.all(["/supervisions", `/clinicians/${own}/supervisions`].map((url) => ok(as("workforce", "get", url))));
      expect(JSON.stringify([seen, lists])).not.toContain("SECRET");
    });

    it("an ops_manager also sees the reason and the reflection status, but no notes, action items or reflection", async () => {
      const seen = await read(session._id, "ops_manager");
      expect(seen).toMatchObject({ status: "missed", ragStatus: "red", statusReason: "SECRET-REASON", reflectionStatus: "completed" });
      const lists = await Promise.all(["/supervisions", `/clinicians/${own}/supervisions`].map((url) => ok(as("ops_manager", "get", url))));
      expect(JSON.stringify([seen, lists])).not.toMatch(/SECRET-(NOTE|ITEM|REFLECTION)/);
      expect(await openings(session._id)).toEqual([]); // nothing was opened, so nothing is in the access log
    });

    it.each([...CONTENT, "clinician"])("%s reads the content, and the opening is logged", async (role) => {
      expect(await read(session._id, role)).toMatchObject({
        notes: "SECRET-NOTE", actionItems: [{ text: "SECRET-ITEM" }], reflection: { status: "completed", text: "SECRET-REFLECTION" }, documents: [],
      });
      const mine = (await openings(session._id)).filter((o: any) => o.user_id === uid[role]);
      expect(mine.map((o: any) => o.item).sort()).toEqual(["notes", "reflection"]);
    });

    it("no list has content, for any role", async () => {
      for (const role of [...CONTENT, "clinician"]) {
        const list = await ok(as(role, "get", `/clinicians/${own}/supervisions`));
        expect(list.sessions.find((s: any) => s._id === session._id)).toMatchObject({ hasNotes: true });
        expect(JSON.stringify(list)).not.toMatch(/SECRET-(NOTE|ITEM|REFLECTION)/);
      }
    });

    it("the list has only an ops_manager's own staff, filters, and puts the session added last first on one day", async () => {
      const theirs = await newSession({ scheduledDate: inDays(-40) }, other);
      const first = await newSession({ scheduledDate: inDays(-41) });
      const second = await newSession({ scheduledDate: inDays(-41) });
      const range = `from=${inDays(-41)}&to=${inDays(-40)}`;
      const found = async (role: string, more = "") => (await ok(as(role, "get", `/supervisions?${range}${more}`))).sessions.map((s: any) => s._id);
      expect(await found("ops_manager")).toEqual([second._id, first._id]);
      expect(await found("workforce")).toEqual([theirs._id, second._id, first._id]);
      expect(await found("director", `&clinician=${other}`)).toEqual([theirs._id]);
      expect(await found("director", "&rag=red")).toEqual([]);
      expect((await ok(as("director", "get", `/supervisions?${range}&limit=1`)))).toMatchObject({ total: 3, sessions: [{ _id: theirs._id }] });
      expect((await as("director", "get", "/supervisions?rag=purple")).status).toBe(400);
    });

    it("CPPE notes and the exemption reason do not reach ops_manager and workforce, on any path", async () => {
      await ok(as("compliance_training", "put", `/clinicians/${own}/cppe`).send({ enrolled: false, exempt: true, exemptReason: "SECRET-EXEMPT", notes: "SECRET-CPPE" }));
      for (const role of ["ops_manager", "workforce"]) {
        expect((await ok(as(role, "get", `/clinicians/${own}/cppe`))).cppe).toMatchObject({ exempt: true, maxDays: 28, courseMonths: 18 });
        for (const url of [`/clinicians/${own}/cppe`, "/cppe", "/api/clinicians", `/api/clinicians/${own}`]) {
          const res = await as(role, "get", url);
          expect(res.status).toBe(200);
          expect(JSON.stringify(res.body)).not.toMatch(/SECRET-|cppeStatus/);
        }
      }
      const saved = await as("ops_manager", "put", `/api/clinicians/${own}/availability`).send({ availability: { days: ["Mon"], hours: 5 } });
      expect([saved.status, JSON.stringify(saved.body).includes("SECRET-")]).toEqual([200, false]);
      expect((await ok(as("director", "get", `/clinicians/${own}/cppe`))).cppe).toMatchObject({ exemptReason: "SECRET-EXEMPT", notes: "SECRET-CPPE" });
      // The clinician record is not a way to write CPPE either.
      await as("ops_manager", "put", `/api/clinicians/${own}`).send({ cppeStatus: { completed: true } });
      expect((await ok(as("director", "get", `/clinicians/${own}/cppe`))).cppe.completed).toBe(false);
    });
  });

  /* The screens sent these fields and the request schemas dropped them, so "saved" was shown and nothing was stored. */
  describe("the fields that were lost", () => {
    it("REGRESSION reflection: the text is stored, and only then is the record locked", async () => {
      const { _id } = await newSession({ type: "remote" });
      const url = `/supervisions/${_id}/reflection`;

      // Nothing that fails may lock it.
      expect((await as("clinician", "put", url).send({ submit: true })).status).toBe(400);
      expect((await as("clinician", "put", url).send({ text: "  \n", submit: true })).status).toBe(400);
      expect((await as("clinician", "put", url).send({ reflection: "The old field name", submit: true })).status).toBe(400);
      expect(await row(_id)).toMatchObject({ reflection_status: "pending", reflection_text: null, reflection_submitted_at: null });

      await ok(as("clinician", "put", url).send({ text: "First thoughts" }));
      expect(await row(_id)).toMatchObject({ reflection_status: "in_progress", reflection_text: "First thoughts", reflection_submitted_at: null });
      expect((await read(_id)).reflection).toMatchObject({ status: "in_progress", text: null }); // a draft is its writer's own
      expect((await read(_id, "clinician")).reflection.text).toBe("First thoughts");

      const { session } = await ok(as("clinician", "put", url).send({ text: "What I learned", submit: true }));
      expect(session.reflection).toMatchObject({ status: "completed", text: "What I learned" });
      expect(await row(_id)).toMatchObject({ reflection_status: "completed", reflection_text: "What I learned", reflection_submitted_at: expect.any(Date) });
      expect((await read(_id)).reflection.text).toBe("What I learned");

      for (const change of [{ text: "Changed" }, { text: "Changed", submit: true }]) expect((await as("clinician", "put", url).send(change)).status).toBe(409);
      await ok(as("compliance_training", "put", `/supervisions/${_id}`).send({ notes: "Read and discussed" })); // the notes are not locked
      expect(await row(_id)).toMatchObject({ reflection_text: "What I learned", notes: "Read and discussed" });
    });

    it("REGRESSION RAG status: a change is stored and is not turned back to green", async () => {
      const { _id, ragStatus } = await newSession();
      expect(ragStatus).toBe("green"); // attended
      for (const [role, colour] of [["compliance_training", "red"], ["workforce", "amber"]]) {
        const { session } = await ok(as(role, "patch", `/supervisions/${_id}/rag`).send({ ragStatus: colour, reason: "Agreed by phone" }));
        expect(session).toMatchObject({ ragStatus: colour, ragManual: true });
        expect(await row(_id)).toMatchObject({ rag_status: colour, rag_manual: true });
      }
      await ok(as("compliance_training", "put", `/supervisions/${_id}`).send({ notes: "Edited later" }));
      expect(await row(_id)).toMatchObject({ rag_status: "amber", rag_manual: true });
      // Without a reason, or on the route for the other fields, it is refused and not ignored.
      expect((await as("workforce", "patch", `/supervisions/${_id}/rag`).send({ ragStatus: "green" })).status).toBe(400);
      expect((await as("compliance_training", "put", `/supervisions/${_id}`).send({ ragStatus: "green" })).status).toBe(400);
      expect(await row(_id)).toMatchObject({ rag_status: "amber" });
    });

    it("REGRESSION action items: stored when a session is added and when it is changed", async () => {
      const items = [{ text: "Read the guideline", dueDate: inDays(7), done: false }];
      const { _id, actionItems } = await newSession({ actionItems: items });
      expect(actionItems).toEqual(items);
      const changed = [{ ...items[0], done: true }, { text: "Book the course", dueDate: null, done: false, owner: "kept as sent" }];
      await ok(as("compliance_training", "put", `/supervisions/${_id}`).send({ actionItems: changed }));
      expect((await read(_id)).actionItems).toEqual(changed);
      await ok(as("compliance_training", "put", `/supervisions/${_id}`).send({ notes: "Only the notes" }));
      expect((await read(_id))).toMatchObject({ actionItems: changed, notes: "Only the notes" });
    });

    it.each([["enrolled", "enrolledAt"], ["exempt", null], ["completed", "completedAt"]])("REGRESSION CPPE %s: stored, and stored when it is taken back", async (field, stamp) => {
      const c = (await (Clinician as any).create({ fullName: `CPPE ${field}`, status: "active" }))._id;
      const url = `/clinicians/${c}/cppe`;
      const { cppe } = await ok(as("compliance_training", "put", url).send({ [field]: true, notes: "Spoken to CPPE" }));
      expect(cppe).toMatchObject({ [field]: true, notes: "Spoken to CPPE" });
      if (stamp) expect(Date.parse(cppe[stamp])).toBeGreaterThan(Date.now() - 60_000);
      expect((await query(`SELECT ${field} AS value FROM cppe_records WHERE clinician_id = $1`, [c])).rows).toEqual([{ value: true }]);
      await ok(as("compliance_training", "put", url).send({ [field]: false }));
      expect((await ok(as("director", "get", url))).cppe).toMatchObject({ [field]: false, notes: "Spoken to CPPE" });
    });

    it("REGRESSION CPPE modules, start date and exemption reason", async () => {
      const c = (await (Clinician as any).create({ fullName: "CPPE rest", status: "active" }))._id;
      const modules = [{ name: "A", status: "completed", completedAt: "2026-02-01" }, { name: "B", status: "not_started" }];
      await ok(as("compliance_training", "put", `/clinicians/${c}/cppe`).send({ modules, startDate: "2026-03-29", exemptReason: "Completed an earlier pathway" }));
      expect((await ok(as("compliance_training", "get", `/clinicians/${c}/cppe`))).cppe)
        .toMatchObject({ modules, progressPct: 50, startDate: "2026-03-29", exemptReason: "Completed an earlier pathway", enrolled: false });
      expect((await query(`SELECT exempt_reason, start_date::text AS start, max_days FROM cppe_records WHERE clinician_id = $1`, [c])).rows)
        .toEqual([{ exempt_reason: "Completed an earlier pathway", start: "2026-03-29", max_days: null }]);
    });

    it("the cause: a field a route does not know is refused, and nothing is stored", async () => {
      const { _id } = await newSession({ notes: "Before" });
      const before = await row(_id);
      const wrong: Array<[string, Method, string, any]> = [
        ["compliance_training", "put", `/supervisions/${_id}`, { notes: "After", competencies: [] }],
        ["compliance_training", "post", `/clinicians/${own}/supervisions`, { scheduledDate: inDays(0), type: "monthly", ragStatus: "red" }],
        ["compliance_training", "patch", `/supervisions/${_id}/status`, { status: "attended", ragStatus: "red" }],
        ["compliance_training", "put", `/clinicians/${own}/cppe`, { enroled: true }],
        ["compliance_training", "put", `/clinicians/${own}/cppe`, { cppe: { enrolled: true } }],
        ["compliance_training", "put", `/clinicians/${own}/cppe`, {}],
        ["compliance_training", "put", `/supervisions/${_id}`, { scheduledDate: "2026-02-30" }],
        ["compliance_training", "put", `/supervisions/${_id}`, { scheduledDate: "28/12/2026" }],
      ];
      const count = async () => (await query(`SELECT count(*)::int AS n FROM supervisions`)).rows[0].n;
      const sessions = await count();
      for (const [role, method, url, body] of wrong) {
        const res = await as(role, method, url).send(body);
        expect([body, res.status, res.body.code]).toEqual([body, 400, "VALIDATION_ERROR"]);
      }
      expect(await row(_id)).toEqual(before);
      expect(await count()).toBe(sessions);
    });
  });

  describe("sessions", () => {
    it("the RAG status follows the status: amber booked, green attended, red missed, none cancelled", async () => {
      expect(await newSession({ scheduledDate: inDays(7) })).toMatchObject({ status: "booked", ragStatus: "amber", ragManual: false, supervisorId: uid.compliance_training });
      const { _id } = await newSession();
      const mark = (body: any) => as("compliance_training", "patch", `/supervisions/${_id}/status`).send(body);
      for (const status of ["missed", "cancelled"]) for (const statusReason of [undefined, "  "]) expect((await mark({ status, statusReason })).status).toBe(400);
      expect(await row(_id)).toMatchObject({ status: "attended", rag_status: "green" });
      expect((await ok(mark({ status: "missed", statusReason: "Did not join" }))).session).toMatchObject({ status: "missed", ragStatus: "red", statusReason: "Did not join" });
      expect((await ok(mark({ status: "cancelled", statusReason: "Supervisor ill" }))).session).toMatchObject({ status: "cancelled", ragStatus: null });
      expect((await ok(mark({ status: "attended" }))).session).toMatchObject({ status: "attended", ragStatus: "green", statusReason: null });
    });

    it("a session needs a supervisor who can supervise, and an unknown clinician is 404", async () => {
      const c = (await (Clinician as any).create({ fullName: "No Supervisor" }))._id;
      const add = (id: string, more = {}) => as("super_admin", "post", `/clinicians/${id}/supervisions`).send({ scheduledDate: inDays(1), type: "monthly", ...more });
      expect((await add(c)).status).toBe(400);
      expect((await add(c, { supervisorId: uid.clinician })).status).toBe(400);
      expect((await add(c, { supervisorId: uid.director })).status).toBe(201);
      expect((await add(NOBODY)).status).toBe(404);
      const { supervisors } = await ok(as("compliance_training", "get", "/supervisors"));
      expect(supervisors.map((s: any) => s._id)).toEqual(expect.arrayContaining([uid.compliance_training]));
      expect(supervisors.map((s: any) => s._id)).not.toContain(uid.clinician);
    });

    it("an entry of the old log is shown as it is, and gets a status once it has a date and a type", async () => {
      const { rows } = await query(
        `INSERT INTO supervisions (clinician_id, rag_status, rag_manual, notes, legacy_fields) VALUES ($1, 'red', true, 'Old', '{"supervisor":"Dr Free Text","actionItems":[{"text":"T"}],"sessionDate":"spring"}') RETURNING id`, [own]);
      const _id = rows[0].id;
      expect(await read(_id)).toMatchObject({
        status: null, type: null, ragStatus: "red", supervisorName: "Dr Free Text", actionItems: [{ text: "T" }], legacyFields: { supervisor: "Dr Free Text", sessionDate: "spring" },
      });
      const mark = () => as("compliance_training", "patch", `/supervisions/${_id}/status`).send({ status: "attended" });
      expect((await mark()).status).toBe(409);
      await ok(as("compliance_training", "put", `/supervisions/${_id}`).send({ scheduledDate: "2026-04-01", type: "monthly" }));
      expect(await row(_id)).toMatchObject({ day: "2026-04-01", rag_status: "red", status: null });
      await ok(mark());
      expect(await row(_id)).toMatchObject({ status: "attended", rag_status: "green" });
    });

    it("super_admin deletes a session; one with a locked original stays", async () => {
      const { _id } = await newSession({ notes: "Wrong clinician" });
      await ok(as("super_admin", "delete", `/supervisions/${_id}`));
      expect(await row(_id)).toBeUndefined();
      const [entry] = await audits("DELETE_SUPERVISION", _id);
      expect(entry.before).toMatchObject({ notes: sealed("Wrong clinician"), scheduledDate: inDays(-10) });
      expect(JSON.stringify(entry)).not.toContain("Wrong clinician");
      const kept = await newSession({ type: "remote" });
      await addOriginal(kept._id);
      expect((await as("super_admin", "delete", `/supervisions/${kept._id}`)).status).toBe(409);
      expect(await row(kept._id)).toBeTruthy();
    });

    it("the missed log is written by itself, is limited to own staff, and links the new session", async () => {
      const missed = await newSession({ status: "missed", statusReason: "Did not join", scheduledDate: inDays(-3) });
      const theirs = await newSession({ status: "cancelled", statusReason: "Ill", scheduledDate: inDays(-3) }, other);
      const next = await newSession({ scheduledDate: inDays(5) });
      const log = async (role: string, filter = "") => (await ok(as(role, "get", `/missed-log${filter}`))).entries;
      const mine = (await log("ops_manager", "?period=3m"));
      expect(mine.find((e: any) => e.sessionId === missed._id)).toMatchObject({ date: inDays(-3), clinicianName: "Own Clinician", reason: "Did not join", rebooking: "needs_rebooking" });
      expect(mine.map((e: any) => e.sessionId)).not.toContain(theirs._id);
      expect((await log("director", `?month=${inDays(-3).slice(0, 7)}`)).map((e: any) => e.sessionId)).toEqual(expect.arrayContaining([missed._id, theirs._id]));
      expect((await log("director", "?month=2001-01"))).toEqual([]);
      expect((await as("director", "get", "/missed-log?month=2026-13")).status).toBe(400);

      const link = (id: string, rebookedSessionId: any) => as("compliance_training", "put", `/missed-log/${id}/rebooking`).send({ rebookedSessionId });
      for (const wrong of [missed._id, theirs._id, NOBODY]) expect((await link(missed._id, wrong)).status).toBe(400);
      expect((await link(next._id, missed._id)).status).toBe(404); // not in the log
      await ok(link(missed._id, next._id));
      expect((await log("director", `?clinician=${own}`)).find((e: any) => e.sessionId === missed._id)).toMatchObject({ rebooking: "rebooked", rebookedSessionId: next._id, rebookedDate: inDays(5) });
      await ok(link(missed._id, null));

      await ok(as("compliance_training", "patch", `/supervisions/${missed._id}/status`).send({ status: "attended" })); // marked by mistake
      expect((await log("director")).map((e: any) => e.sessionId)).not.toContain(missed._id);
    });

    it("REGRESSION: what is locked or is evidence is not deleted with its session, by a super_admin or in the database", async () => {
      const remove = (id: string) => as("super_admin", "delete", `/supervisions/${id}`);
      const form = (id: string, method: Method, body: any = {}) => as("compliance_training", method, `/supervisions/${id}/form`).send(body);

      const reflected = await newSession({ type: "remote" });
      await ok(as("clinician", "put", `/supervisions/${reflected._id}/reflection`).send({ text: "Handed in", submit: true }));
      const withCases = await newSession();
      await ok(form(withCases._id, "post"), 201);
      await ok(form(withCases._id, "put", { clinicalCases: "Case" }));
      for (const [s, why] of [[reflected, "submitted reflection"], [withCases, "supervision form"]] as const) {
        const res = await remove(s._id);
        expect([res.status, res.body.message]).toEqual([409, expect.stringContaining(why)]);
        await expect(query(`DELETE FROM supervisions WHERE id = $1`, [s._id])).rejects.toThrow("is locked");
        expect(await row(s._id)).toBeTruthy();
      }
      const missed = await newSession({ status: "missed", statusReason: "Did not join" });
      expect((await remove(missed._id)).status).toBe(409);
      expect((await query(`SELECT 1 FROM supervision_missed_log WHERE supervision_id = $1`, [missed._id])).rows).toHaveLength(1);

      const emptyForm = await newSession();
      await ok(form(emptyForm._id, "post"), 201);
      const draft = await newSession({ type: "remote" });
      await ok(as("clinician", "put", `/supervisions/${draft._id}/reflection`).send({ text: "A draft" }));
      for (const s of [emptyForm, draft]) await ok(remove(s._id));
    });

    it("REGRESSION: a session that is still to come cannot be attended or missed, on any way in", async () => {
      for (const body of [{ status: "attended" }, { status: "missed", statusReason: "Test" }]) {
        expect((await as("compliance_training", "post", `/clinicians/${own}/supervisions`).send({ scheduledDate: inDays(1), type: "monthly", ...body })).status).toBe(409);
        const next = await newSession({ scheduledDate: inDays(1) });
        expect((await as("compliance_training", "patch", `/supervisions/${next._id}/status`).send(body)).status).toBe(409);
        expect(await row(next._id)).toMatchObject({ status: "booked", rag_status: "amber" });
        const today = await newSession({ scheduledDate: inDays(0), ...body });
        expect(today.status).toBe(body.status);
        expect((await as("compliance_training", "put", `/supervisions/${today._id}`).send({ scheduledDate: inDays(1) })).status).toBe(409);
      }
      const cancelled = await newSession({ scheduledDate: inDays(1), status: "cancelled", statusReason: "Away" });
      expect(cancelled).toMatchObject({ status: "cancelled", ragStatus: null });
    });

    it("REGRESSION: a past session added without a status counts as attended and says that nobody confirmed it", async () => {
      const assumed = await newSession();
      expect(assumed).toMatchObject({ status: "attended", ragStatus: "green", autoConfirmed: true });
      expect((await newSession({ status: "attended" })).autoConfirmed).toBe(false);
      const { session } = await ok(as("compliance_training", "patch", `/supervisions/${assumed._id}/status`).send({ status: "attended" }));
      expect(session.autoConfirmed).toBe(false);
    });

    it("REGRESSION: another status leaves a colour that was set by hand, unless it is taken away on purpose, which is audited", async () => {
      const { _id } = await newSession();
      await ok(as("workforce", "patch", `/supervisions/${_id}/rag`).send({ ragStatus: "red", reason: "Left after 5 minutes" }));
      const mark = async (body: any) => (await ok(as("compliance_training", "patch", `/supervisions/${_id}/status`).send(body))).session;
      expect(await mark({ status: "missed", statusReason: "Left early" })).toMatchObject({ status: "missed", ragStatus: "red", ragManual: true });
      expect(await mark({ status: "attended" })).toMatchObject({ status: "attended", ragStatus: "red", ragManual: true });
      expect(await audits("MANUAL_OVERRIDE", _id)).toHaveLength(1);
      expect(await mark({ status: "attended", resetRag: true })).toMatchObject({ status: "attended", ragStatus: "green", ragManual: false });
      expect((await audits("MANUAL_OVERRIDE", _id))[0]).toMatchObject({ userId: uid.compliance_training, before: { ragStatus: "red", ragManual: true }, after: { ragStatus: "green", ragManual: false } });
    });

    it("REGRESSION: a period of the missed log ends today, and a rebooking is a later session that is booked or was held", async () => {
      const ahead = await newSession({ scheduledDate: inDays(5), status: "cancelled", statusReason: "Away" });
      const log = async (filter: string) => (await ok(as("director", "get", `/missed-log?${filter}`))).entries.map((e: any) => e.sessionId);
      for (const period of ["3m", "ytd"]) expect([period, (await log(`period=${period}`)).includes(ahead._id)]).toEqual([period, false]);
      for (const filter of [`clinician=${own}`, `month=${inDays(5).slice(0, 7)}`]) expect(await log(filter)).toContain(ahead._id);

      const missed = await newSession({ scheduledDate: inDays(-6), status: "missed", statusReason: "Test" });
      const link = (rebookedSessionId: string) => as("compliance_training", "put", `/missed-log/${missed._id}/rebooking`).send({ rebookedSessionId });
      const earlier = await newSession({ scheduledDate: inDays(-7), status: "attended" });
      const alsoMissed = await newSession({ scheduledDate: inDays(-2), status: "missed", statusReason: "Test" });
      expect((await link(earlier._id)).body.message).toContain("earlier");
      expect((await link(alsoMissed._id)).body.message).toContain("booked or attended");
      for (const good of [await newSession({ scheduledDate: inDays(-6), status: "attended" }), await newSession({ scheduledDate: inDays(3) })]) await ok(link(good._id));
    });

    it("the views of the missed log start on the right day; the year starts on 1 December", () => {
      expect(["3m", "6m", "9m", "12m", "ytd"].map((p) => periodStart(p, "2026-12-28"))).toEqual(["2026-09-28", "2026-06-28", "2026-03-28", "2025-12-28", "2026-12-01"]);
      expect(["3m", "ytd"].map((p) => periodStart(p, "2027-05-31"))).toEqual(["2027-02-28", "2026-12-01"]);
    });
  });

  describe("the locked original and its versions (TRN 05, TRN 12, TRN 16)", () => {
    const openFile = async (role: string, link: string, body = {}) => {
      const { url } = await ok(as(role, "post", link).send(body), 201);
      return as(role, "get", `/api${url}`);
    };

    it("a change is a new version, the earlier one stays, and nobody can delete it", async () => {
      const { _id } = await newSession({ type: "remote" });
      const [v1, v2] = [await addOriginal(_id, "one"), await addOriginal(_id, "two")];
      expect([v1.version, v2.version]).toEqual([1, 2]);
      expect(JSON.stringify([v1, await read(_id)])).not.toMatch(/fileUrl|storagePath|bucket|training\//);
      const docUrl = (d: any) => `/supervisions/${_id}/documents/${d._id}`;
      expect((await openFile("director", `${docUrl(v1)}/file-link`)).body.toString()).toBe(pdf("one").toString());

      expect((await as("super_admin", "delete", docUrl(v1))).body.code).toBe("DOCUMENT_LOCKED");
      const { document } = await ok(as("super_admin", "patch", `${docUrl(v1)}/archive`).send({}));
      expect(document).toMatchObject({ archivedBy: uid.super_admin, version: 1 });
      expect((await as("super_admin", "patch", `${docUrl(v1)}/archive`).send({})).status).toBe(404); // already archived
      const versions = async (role: string) => (await read(_id, role)).documents.map((d: any) => d.version);
      expect([await versions("compliance_training"), await versions("clinician")]).toEqual([[2, 1], [2]]);
      expect((await as("clinician", "post", `${docUrl(v1)}/file-link`).send({})).status).toBe(404);
      expect((await query(`SELECT version, archived_at IS NOT NULL AS archived FROM supervision_documents WHERE supervision_id = $1 ORDER BY version`, [_id])).rows)
        .toEqual([{ version: 1, archived: true }, { version: 2, archived: false }]);
    });

    it("the first upload is the day the original is shared, and a new version does not start the 7 days again", async () => {
      const { _id } = await newSession({ type: "reflection_incident" });
      expect((await row(_id)).shared).toBeNull();
      await addOriginal(_id);
      expect(await row(_id)).toMatchObject({ shared: ukDay(), reflection_status: "pending" });
      await query(`UPDATE supervisions SET reflection_shared_on = '2026-12-01' WHERE id = $1`, [_id]);
      await addOriginal(_id);
      expect((await row(_id)).shared).toBe("2026-12-01");
      const monthly = await newSession();
      await addOriginal(monthly._id);
      expect(await row(monthly._id)).toMatchObject({ shared: null, reflection_status: null });
    });

    it("a file is opened with the user's own link, each opening is logged, and /uploads refuses it", async () => {
      const { _id } = await newSession({ type: "remote" });
      const doc = await addOriginal(_id);
      const link = `/supervisions/${_id}/documents/${doc._id}/file-link`;
      const opened = await openFile("clinician", link, { download: true });
      expect([opened.status, opened.headers["content-type"], opened.headers["content-disposition"]]).toEqual([200, "application/pdf", expect.stringContaining("attachment")]);
      expect(await openings(_id)).toEqual([{ user_id: uid.clinician, item: "original", action: "download", document_id: doc._id }]);

      const { url } = await ok(as("director", "post", link).send({}), 201);
      expect((await as("super_admin", "get", `/api${url}`)).body.code).toBe("LINK_EXPIRED"); // someone else's link
      expect((await as("director", "get", `/api${url}x`)).status).toBe(403);
      // A link of a role that may not open it does not work either, however it was made.
      const forged = trainingLink({ kind: "original", id: _id, documentId: doc._id, userId: uid.ops_manager }, "original.pdf").url;
      expect((await as("ops_manager", "get", `/api${forged}`)).status).toBe(403);
      expect(await openings(_id)).toHaveLength(1);

      const stored = (await query(`SELECT storage_path FROM supervision_documents WHERE id = $1`, [doc._id])).rows[0].storage_path;
      expect(stored).toMatch(/^training\//);
      const direct = await request(app).get(`/uploads/${stored}`).set("Authorization", `Bearer ${tok.super_admin}`);
      expect([direct.status, direct.body.message]).toEqual([403, "Training files are opened from the training screens"]);
    });

    it("a reflection can have a file; a draft's file is replaced, a submitted one is locked", async () => {
      const { _id } = await newSession({ type: "remote" });
      const url = `/supervisions/${_id}/reflection`;
      const send = (text: string, submit: boolean) => as("clinician", "put", url).field("text", text).field("submit", String(submit)).attach("file", pdf(text), { ...PDF, filename: `${text}.pdf` });
      await ok(send("draft", false));
      const first = (await row(_id)).reflection_storage_path;
      expect((await as("director", "post", `${url}/file-link`).send({})).status).toBe(404); // still a draft
      await ok(send("final", true));
      expect(fs.existsSync(path.join(UPLOADS_DIR, first))).toBe(false);
      const { reflection_storage_path: kept } = await row(_id);
      expect((await openFile("director", `${url}/file-link`)).body.toString()).toBe(pdf("final").toString());
      const files = storedFiles.length;
      expect((await send("later", true)).status).toBe(409);
      expect(storedFiles.length).toBe(files); // refused before anything is stored
      expect((await row(_id)).reflection_storage_path).toBe(kept);
    });

    it("only the agreed file types, by content, and a file that is refused is not kept", async () => {
      const { _id } = await newSession({ type: "remote" });
      const url = `/supervisions/${_id}/documents`;
      expect((await as("super_admin", "post", url)).status).toBe(400);
      expect((await as("super_admin", "post", url).attach("file", Buffer.from("MZ not a pdf"), PDF)).status).toBe(400);
      expect((await as("super_admin", "post", url).attach("file", Buffer.from("a,b"), { filename: "x.csv", contentType: "text/csv" })).status).toBe(400);
      expect((await as("super_admin", "post", `/resources/${NOBODY}/versions`).attach("file", pdf(), PDF)).status).toBe(404);
      expect(fs.existsSync(path.join(UPLOADS_DIR, storedFiles[storedFiles.length - 1]))).toBe(false);
    });
  });

  describe("the monthly form and competencies (TRN 03, TRN 04)", () => {
    it("a new form is pre-filled, has no clinical cases, and moves what was achieved to reviewed", async () => {
      const [first, second] = [await newSession({ scheduledDate: inDays(-35) }), await newSession()];
      const { competency } = await ok(as("compliance_training", "post", "/competencies").send({ name: "Inhaler technique", group: "Clinical" }), 201);
      const formUrl = (s: any) => `/supervisions/${s._id}/form`;
      const { form } = await ok(as("compliance_training", "post", formUrl(first)).send({}), 201);
      expect(form).toMatchObject({ clinician: { fullName: "Own Clinician", clinicianType: "IP", gphcNumber: "2099999" }, answers: {}, clinicalCases: "" });
      await ok(as("compliance_training", "put", formUrl(first)).send({ answers: { wellbeing: "Good", hours: 30 }, clinicalCases: "SECRET-CASE" }));
      expect((await as("compliance_training", "post", formUrl(first)).send({})).status).toBe(409);

      const set = (body: any) => as("compliance_training", "put", `/clinicians/${own}/competencies/${competency._id}`).send(body);
      const status = async (role = "clinician") => (await ok(as(role, "get", `/clinicians/${own}/competencies`))).competencies.find((c: any) => c.competencyId === competency._id);
      expect((await set({ status: "achieved_this_session" })).status).toBe(400); // no date
      expect((await set({ status: "achieved_this_session", dateDemonstrated: inDays(-35), sessionId: NOBODY })).status).toBe(400);
      await ok(set({ status: "achieved_this_session", dateDemonstrated: inDays(-35), sessionId: first._id }));
      expect(await status()).toMatchObject({ status: "achieved_this_session", group: "Clinical" });

      expect((await ok(as("compliance_training", "post", formUrl(second)).send({}), 201)).form.clinicalCases).toBe("");
      expect(await status("director")).toMatchObject({ status: "reviewed_previously", dateDemonstrated: inDays(-35), sessionId: first._id });

      expect((await ok(as("director", "get", formUrl(first)))).form).toMatchObject({ clinicalCases: "SECRET-CASE", answers: { wellbeing: "Good", hours: 30 } });
      expect((await openings(first._id)).map((o: any) => [o.user_id, o.item])).toEqual([[uid.director, "form"]]);
      const [entry] = await audits("UPDATE_SUPERVISION_FORM", first._id);
      expect(entry.after).toMatchObject({ clinicalCases: sealed("SECRET-CASE") });
      expect(JSON.stringify(entry)).not.toMatch(/SECRET-CASE|Good/);
      const [created] = await audits("CREATE_SUPERVISION_FORM", first._id);
      expect(JSON.stringify(created)).not.toMatch(/2099999|Own Clinician","/); // REGRESSION: not the GPhC number, nor the details around it
      expect((await as("super_admin", "delete", `/competencies/${competency._id}`)).status).toBe(409); // in use

      const remote = await newSession({ type: "remote" });
      expect((await as("compliance_training", "post", formUrl(remote)).send({})).status).toBe(409);
      expect((await as("compliance_training", "put", `/supervisions/${first._id}`).send({ type: "remote" })).status).toBe(409);
    });

    it("REGRESSION rule 10: only what was achieved in an earlier session becomes reviewed, also when nobody said which session it was", async () => {
      const c = (await (Clinician as any).create({ fullName: "Rule 10", supervisor: uid.compliance_training, status: "active" }))._id;
      const [early, late] = [await newSession({ scheduledDate: inDays(-40) }, c), await newSession({ scheduledDate: inDays(-10) }, c)];
      const make = async (name: string, dateDemonstrated: string) => {
        const { competency } = await ok(as("compliance_training", "post", "/competencies").send({ name }), 201);
        await ok(as("compliance_training", "put", `/clinicians/${c}/competencies/${competency._id}`).send({ status: "achieved_this_session", dateDemonstrated }));
        return competency._id;
      };
      const [inEarly, inLate, between] = [await make("Rule 10 early", inDays(-40)), await make("Rule 10 late", inDays(-10)), await make("Rule 10 between", inDays(-20))];
      const seen = async () => {
        const { competencies } = await ok(as("director", "get", `/clinicians/${c}/competencies`));
        return [inEarly, inLate, between].map((id) => competencies.find((k: any) => k.competencyId === id)).map((k: any) => [k.status, k.sessionId]);
      };
      expect(await seen()).toEqual([["achieved_this_session", early._id], ["achieved_this_session", late._id], ["achieved_this_session", null]]);
      // The form of the later session first: what was achieved in that very session stays.
      await ok(as("compliance_training", "post", `/supervisions/${late._id}/form`).send({}), 201);
      const after = [["reviewed_previously", early._id], ["achieved_this_session", late._id], ["reviewed_previously", null]];
      expect(await seen()).toEqual(after);
      // A form for the earlier session, made afterwards, does not touch what came later.
      await ok(as("compliance_training", "post", `/supervisions/${early._id}/form`).send({}), 201);
      expect(await seen()).toEqual(after);
    });

    it("the master list has no doubles, and an unused entry can be deleted", async () => {
      const add = () => as("compliance_training", "post", "/competencies").send({ name: "Audit skills", group: "G" });
      const { competency } = await ok(add(), 201);
      expect((await add()).status).toBe(409);
      expect((await ok(as("compliance_training", "put", `/competencies/${competency._id}`).send({ active: false }))).competency).toMatchObject({ name: "Audit skills", active: false });
      await ok(as("super_admin", "delete", `/competencies/${competency._id}`));
    });

    it("a new starter answers the framework once, and it is reviewed once", async () => {
      const { competency } = await ok(as("compliance_training", "post", "/competencies").send({ name: "Self-assessed" }), 201);
      const url = `/clinicians/${own}/competency-framework`;
      const answers = [{ competencyId: competency._id, selfAssessment: "Confident" }];
      const answer = (body: any) => as("clinician", "put", url).send(body);
      expect((await answer({ answers, submit: true })).status).toBe(409); // nothing was asked for
      const { frameworkRequest } = await ok(as("compliance_training", "post", url).send({}), 201);
      expect(frameworkRequest).toMatchObject({ requestedOn: ukDay(), submittedAt: null });
      expect((await as("compliance_training", "post", url).send({})).status).toBe(409);
      expect((await as("compliance_training", "post", `${url}/review`).send({})).status).toBe(409);
      expect((await answer({ answers: [{ competencyId: NOBODY, selfAssessment: "x" }] })).status).toBe(400);
      expect((await ok(answer({ answers }))).frameworkRequest.submittedAt).toBeNull();
      const done = await ok(answer({ submit: true }));
      expect(done.frameworkRequest.submittedAt).toBeTruthy();
      expect(done.competencies.find((c: any) => c.competencyId === competency._id)).toMatchObject({ selfAssessment: "Confident", status: "not_yet" });
      expect((await answer({ answers })).status).toBe(409);
      expect((await ok(as("compliance_training", "post", `${url}/review`).send({}))).frameworkRequest.reviewedBy).toBe(uid.compliance_training);
      expect((await as("compliance_training", "post", `${url}/review`).send({})).status).toBe(409);
      expect((await audits("SUBMIT_COMPETENCY_FRAMEWORK", frameworkRequest._id))[0]).toMatchObject({ before: { submittedAt: null }, after: { answers: { characters: expect.any(Number), hash: expect.any(String) } } });
      expect(JSON.stringify(await audits("SUBMIT_COMPETENCY_FRAMEWORK", frameworkRequest._id))).not.toContain("Confident");
    });
  });

  describe("MHRA alerts and resources (TRN 06, TRN 07)", () => {
    it("an alert goes to every current clinician, and an acknowledgement keeps its first time", async () => {
      const left = (await (Clinician as any).create({ fullName: "Left Clinician", status: "inactive" }))._id;
      const { alert } = await ok(as("compliance_training", "post", "/mhra-alerts").field("title", "Recall of batch 7").field("alertDate", "2026-12-20").attach("file", pdf("mhra"), PDF), 201);
      const url = `/mhra-alerts/${alert._id}`;
      const people = async () => (await ok(as("compliance_training", "get", `${url}/acknowledgements`))).acknowledgements;
      const ids = (await people()).map((a: any) => a.clinicianId);
      expect(ids).toEqual(expect.arrayContaining([own, other]));
      expect(ids).not.toContain(left);
      expect(alert).toMatchObject({ sentTo: ids.length, alertDate: "2026-12-20" });
      expect(JSON.stringify(alert)).not.toMatch(/fileUrl|storagePath|bucket/);

      const { acknowledgedAt } = await ok(as("clinician", "post", `${url}/acknowledge`).send({}));
      expect((await ok(as("clinician", "post", `${url}/acknowledge`).send({}))).acknowledgedAt).toBe(acknowledgedAt);
      expect(await audits("ACKNOWLEDGE_MHRA_ALERT", alert._id)).toHaveLength(1);
      const seen = async (role: string) => (await ok(as(role, "get", "/mhra-alerts"))).alerts.find((a: any) => a._id === alert._id);
      expect(await seen("director")).toMatchObject({ acknowledged: 1, sentTo: ids.length, acknowledgedPct: Math.round(100 / ids.length) });
      expect(await seen("clinician")).toMatchObject({ acknowledgedAt, title: "Recall of batch 7" });
      expect(await seen("clinician")).not.toHaveProperty("acknowledgedPct");

      // REGRESSION: that acknowledgement is evidence, so the alert and the clinician's line in it stay.
      expect((await as("super_admin", "delete", url)).body.message).toContain("1 clinician has acknowledged");
      await expect(query(`DELETE FROM mhra_alerts WHERE id = $1`, [alert._id])).rejects.toThrow("is locked");
      expect(await seen("clinician")).toMatchObject({ acknowledgedAt });

      const { alert: wrong } = await ok(as("compliance_training", "post", "/mhra-alerts").field("title", "Sent by mistake").field("alertDate", "2026-12-20").attach("file", pdf("mhra"), PDF), 201);
      await query(`DELETE FROM mhra_acknowledgements WHERE alert_id = $1 AND clinician_id = $2`, [wrong._id, own]); // not sent to them
      for (const path of ["acknowledge", "file-link"]) expect((await as("clinician", "post", `/mhra-alerts/${wrong._id}/${path}`).send({})).status).toBe(404);
      await ok(as("super_admin", "delete", `/mhra-alerts/${wrong._id}`));
      expect((await audits("DELETE_MHRA_ALERT", wrong._id))[0].before.acknowledgements).toHaveLength(ids.length - 1);
      expect((await as("compliance_training", "post", "/mhra-alerts").field("title", "No document").field("alertDate", "2026-12-20")).status).toBe(400);
    });

    it("replacing a resource keeps the earlier version", async () => {
      const { resource } = await ok(as("compliance_training", "post", "/resources").field("title", "Repeat prescribing SOP").field("category", "SOP").attach("file", pdf("v1"), PDF), 201);
      const url = `/resources/${resource._id}`;
      await ok(as("compliance_training", "post", `${url}/versions`).attach("file", pdf("v2"), { ...PDF, filename: "new.pdf" }), 201);
      await ok(as("compliance_training", "put", url).send({ category: "Prescribing" }));
      const [found] = (await ok(as("clinician", "get", "/resources?category=prescribing&search=repeat"))).resources;
      expect(found).toMatchObject({ _id: resource._id, versions: [{ version: 2, fileName: "new.pdf" }, { version: 1, fileName: "original.pdf" }] });
      const open = async (body: any) => (await as("clinician", "get", `/api${(await ok(as("clinician", "post", `${url}/file-link`).send(body), 201)).url}`)).body.toString();
      expect([await open({}), await open({ version: 1 })]).toEqual([pdf("v2").toString(), pdf("v1").toString()]);
      expect((await as("clinician", "post", `${url}/file-link`).send({ version: 3 })).status).toBe(404);
      const paths = (await query(`SELECT storage_path FROM resource_versions WHERE resource_id = $1`, [resource._id])).rows.map((r: any) => r.storage_path);
      await ok(as("super_admin", "delete", url));
      for (const file of paths) expect(fs.existsSync(path.join(UPLOADS_DIR, file))).toBe(false);
    });
  });

  describe("the audit entry has the values before and after (AUTH 09, TRN 16)", () => {
    it("a session's own status is not written over by the outcome of the request", async () => {
      const { _id } = await newSession({ scheduledDate: inDays(0) });
      expect((await audits("CREATE_SUPERVISION", _id))[0]).toMatchObject({ entity: "Supervision", userId: uid.compliance_training, after: { status: "booked", ragStatus: "amber" } });
      await ok(as("compliance_training", "patch", `/supervisions/${_id}/status`).send({ status: "missed", statusReason: "Did not join" }));
      expect((await audits("SET_SUPERVISION_STATUS", _id))[0]).toMatchObject({
        before: { status: "booked", ragStatus: "amber", statusReason: null, scheduledDate: inDays(0) },
        after: { status: "missed", ragStatus: "red", statusReason: "Did not join", clinician_id: own },
      });
    });

    it("a manual RAG change is an override with its reason", async () => {
      const { _id } = await newSession();
      await ok(as("workforce", "patch", `/supervisions/${_id}/rag`).send({ ragStatus: "red", reason: "Left after 5 minutes" }));
      expect((await audits("MANUAL_OVERRIDE", _id))).toEqual([expect.objectContaining({
        userId: uid.workforce, entity: "Supervision", before: { ragStatus: "green", ragManual: false },
        after: expect.objectContaining({ ragStatus: "red", ragManual: true, overrideReason: "Left after 5 minutes", status: "override", clinicianId: own }),
      })]);
    });

    it("REGRESSION: no note, reflection or action item is in the audit log or in a personal data export of it, draft or submitted", async () => {
      const { _id } = await newSession({ type: "remote", notes: "PRIVATE-NOTE 1", actionItems: [{ text: "PRIVATE-ITEM" }] });
      await ok(as("clinician", "put", `/supervisions/${_id}/reflection`).send({ text: "PRIVATE-DRAFT" }));
      await ok(as("compliance_training", "put", `/supervisions/${_id}`).send({ notes: "PRIVATE-NOTE 2" }));
      await ok(as("clinician", "put", `/supervisions/${_id}/reflection`).send({ text: "PRIVATE-TEXT", submit: true }));
      const entries = await prisma.auditLog.findMany({ where: { entityId: _id } }) as any[];
      expect(entries.map((e) => e.action).sort()).toEqual(["CREATE_SUPERVISION", "SAVE_REFLECTION_DRAFT", "SUBMIT_REFLECTION", "UPDATE_SUPERVISION"]);
      expect(JSON.stringify(entries)).not.toContain("PRIVATE-");
      expect((await audits("SUBMIT_REFLECTION", _id))[0]).toMatchObject({ before: { reflectionStatus: "in_progress" }, after: { reflectionStatus: "completed", reflectionText: sealed("PRIVATE-TEXT") } });
      const [{ before, after }] = await audits("UPDATE_SUPERVISION", _id);
      expect([before.notes, after.notes]).toEqual([sealed("PRIVATE-NOTE 1"), sealed("PRIVATE-NOTE 2")]);
      expect(before.notes.hash).not.toBe(after.notes.hash); // so a change can be seen
      // The export of the supervisor has what they did, and not what is in the clinician's session.
      const exported = await ok(as("super_admin", "get", `/api/auth/users/${uid.compliance_training}/export`));
      expect(JSON.stringify(exported)).not.toContain("PRIVATE-");
    });

    it("CPPE and documents, without the place a file is stored", async () => {
      await ok(as("compliance_training", "put", `/clinicians/${other}/cppe`).send({ enrolled: true }));
      expect((await audits("UPDATE_CLINICIAN_CPPE", other))[0]).toMatchObject({ before: { enrolled: false }, after: { enrolled: true, clinician_id: other } });
      const { _id } = await newSession({ type: "remote" });
      const doc = await addOriginal(_id);
      const [entry] = await audits("ADD_SUPERVISION_DOCUMENT", doc._id);
      expect(entry.after).toMatchObject({ version: 1, fileName: "original.pdf", clinician_id: own });
      expect(JSON.stringify(entry)).not.toMatch(/fileUrl|storagePath|training\//);
    });
  });
});
