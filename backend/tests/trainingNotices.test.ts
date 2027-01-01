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
import User from "../models/User.js";
import { ukDay, ukHour } from "../lib/clinicianCompliance.js";
import { addMonths } from "../lib/cppe.js";
import { trainingNoticeTemplate } from "../lib/emailTemplates.js";
import { leaveModule } from "../lib/leaveModule.js";
import { ensureClinicianRow } from "../lib/syncClinicianStub.js";
import { DAILY_NOTICES, sendTrainingNotices, type TrainingEvent } from "../lib/trainingNotices.js";
import { UPLOADS_DIR, storageService } from "../services/storageService.js";
import { emailServiceDelegate } from "../utils/sendEmail.js";
import { removeTestData } from "./helpers/trainingData.js";

/**
 * Module 07 / Step 4: the daily job, the reminders to clinicians and the alerts to management (TRN 05, TRN 06, TRN 07,
 * TRN 10, TRN 14). Test data only; no mail is sent.
 */
const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD required");

const JOB = "/api/v1/training/cron/daily";
const DAY = 86_400_000;
const NOW = Date.now();
const PDF = { filename: "file.pdf", contentType: "application/pdf" };
/** The UK calendar day `offset` days from today, and midday on it, so a change of the clock does not move it. */
const day = (offset: number) => new Date(Date.parse(ukDay(NOW)) + offset * DAY).toISOString().slice(0, 10);
const at = (offset: number) => Date.parse(`${day(offset)}T12:00:00Z`);
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("Module 07 / Step 4: daily job, reminders and alerts", () => {
  const cronSecret = process.env.CRON_SECRET;
  const tok: Record<string, string> = {};
  let mail: any;
  let training = "", ops = "", otherOps = "", director = "", workforce = ""; // the email address of each
  const idOfUser: Record<string, string> = {};
  let [n, calls] = [0, 0];

  const as = (role: string, method: "get" | "post" | "put" | "patch", url: string) =>
    request(app)[method](`/api/v1/training${url}`).set("Authorization", `Bearer ${tok[role]}`).set("X-Forwarded-For", `10.11.${calls >> 8}.${calls++ & 255}`);
  const ok = async (sent: any, status = 200) => { const res = await sent; expect([res.status, res.status === status ? "" : res.body]).toEqual([status, ""]); return res.body; };
  const makeUser = async (role: string, extra: any = {}) => {
    const email = `step4.${role}.${++n}.${NOW}@example.test`;
    idOfUser[email] = (await (User as any).create({ fullName: `Step4 ${role}`, email, role, isActive: true, ...extra }))._id;
    return email;
  };
  const makeClinician = async (fields: any = {}) => {
    const email = `step4.clinician.${++n}.${NOW}@example.test`;
    const c = await (Clinician as any).create({ fullName: `Notice Clinician ${n}`, status: "active", opsLead: idOfUser[ops], email, ...fields });
    await ensureClinicianRow(c._id);
    return { id: c._id as string, email: fields.email ?? email, name: c.fullName as string };
  };
  type Person = Awaited<ReturnType<typeof makeClinician>>;
  const addSession = async (c: Person, fields: any = {}) => {
    const row = { clinician_id: c.id, scheduled_date: day(-1), type: "remote", status: "attended", rag_status: "green", ...fields };
    return (await query(`INSERT INTO supervisions (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, Object.values(row))).rows[0].id as string;
  };
  const addReflection = (c: Person, sharedOn: string, fields: any = {}) => addSession(c, { reflection_status: "pending", reflection_shared_on: sharedOn, ...fields });
  const addAlert = async (sentDaysAgo: number, ...people: Person[]) => {
    const title = `Alert ${++n}`;
    const { id } = (await query(`INSERT INTO mhra_alerts (title, alert_date, file_url, file_name, storage_path, bucket) VALUES ($1, $2, 'x', 'x.pdf', 'none/x.pdf', 'local') RETURNING id`, [title, day(-sentDaysAgo)])).rows[0];
    for (const c of people) await query(`INSERT INTO mhra_acknowledgements (alert_id, clinician_id, circulated_at) VALUES ($1, $2, $3)`, [id, c.id, new Date(at(-sentDaysAgo))]);
    return { id: id as string, title };
  };

  /** Where the emails of each kind sent in these tests lead to. */
  const screens: Record<string, string> = {};

  /** The emails of this kind to this address, as the lines in each. */
  const mails = (event: TrainingEvent, email: string): string[][] =>
    mail.mock.calls.map((c: any) => c[0]).filter((m: any) => m.event === event && m.email === email).map((m: any) => m.lines);
  /** Those with this text in one of their lines. */
  const about = (event: TrainingEvent, email: string, what: string) => mails(event, email).filter((lines) => lines.some((l) => l.includes(what)));
  /** Runs these notices twice on each of these days; the days on which one went to this address, which is once at most. */
  const daysSent = async (event: TrainingEvent, email: string, what: string, offsets: number[]) => {
    const sent: number[] = [];
    for (const offset of offsets) {
      const before = about(event, email, what).length;
      for (let run = 0; run < 2; run++) await sendTrainingNotices(at(offset), [event]);
      for (let i = before; i < about(event, email, what).length; i++) sent.push(offset);
    }
    return sent;
  };
  const runJob = () => ok(request(app).post(JOB).set("Authorization", `Bearer ${process.env.CRON_SECRET}`));

  const storedFiles: string[] = [];
  const store = storageService.uploadBuffer.bind(storageService);

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.CRON_SECRET = "cps_test_cron_secret_32_characters_ok_123";
    await setupTestDb();
    await query(`DELETE FROM supervision_months_checked`); // so the job looks at one month, whenever this runs
    app.set("trust proxy", 1);
    for (const [role, name] of Object.entries({ compliance_training: "training", workforce: "workforce", ops_manager: "ops", director: "director" })) {
      tok[role] = (await request(app).post("/api/auth/login").send({ email: `${name}@coreprescribing.co.uk`, password: testPassword })).body.token;
      expect(tok[role]).toBeTruthy();
    }
    training = await makeUser("compliance_training");
    ops = await makeUser("ops_manager");
    otherOps = await makeUser("ops_manager");
    director = await makeUser("director");
    workforce = await makeUser("workforce");
  });
  beforeEach(() => {
    mail = jest.spyOn(emailServiceDelegate, "sendTrainingNoticeEmail").mockImplementation(async () => {});
    jest.spyOn(storageService, "uploadBuffer").mockImplementation(async (...args: any[]) => {
      const result = await (store as any)(...args);
      storedFiles.push(result.storedPath);
      return result;
    });
  });
  // Later tests do not see the records of earlier ones.
  afterEach(async () => {
    for (const [m] of mail.mock.calls) screens[m.event] = m.path;
    jest.restoreAllMocks();
    const mine = `SELECT id::uuid FROM app_records WHERE model = 'Clinician' AND data->>'email' LIKE 'step4.%'`;
    await query(`DELETE FROM resources WHERE title LIKE 'Notice resource%'`);
    for (const table of ["competency_framework_requests", "cppe_records"]) await query(`DELETE FROM ${table} WHERE clinician_id IN (${mine})`);
    // A session with a locked original cannot be deleted; its clinician is no longer active after this.
    await removeTestData(`DELETE FROM mhra_alerts WHERE title LIKE 'Alert %'`,
      `DELETE FROM supervisions s WHERE clinician_id IN (${mine}) AND NOT EXISTS (SELECT 1 FROM supervision_documents d WHERE d.supervision_id = s.id)`);
    await query(`UPDATE app_records SET data = data || '{"status":"inactive"}' WHERE model = 'Clinician' AND data->>'email' LIKE 'step4.%'`);
  });
  afterAll(async () => {
    for (const file of storedFiles) fs.rmSync(path.join(UPLOADS_DIR, file), { force: true });
    await query(`UPDATE users SET is_active = false WHERE email LIKE 'step4.%'`);
    if (cronSecret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = cronSecret;
    await prisma.$disconnect();
  });

  describe("the reflection (TRN 05)", () => {
    it("the clinician is reminded on day 3 and day 6, and every day from day 7", async () => {
      const c = await makeClinician();
      await addReflection(c, day(0));
      expect(await daysSent("reflection_reminder", c.email, "remote supervision", range(0, 10))).toEqual([3, 6, 7, 8, 9, 10]);
      const lines = mails("reflection_reminder", c.email).flat();
      expect(lines[1]).toMatch(/^Your remote supervision of .*: due by /);
      expect(lines[2]).toMatch(/: overdue since /);
    });

    it("a day on which the job did not run is made up for, once", async () => {
      const c = await makeClinician();
      await addReflection(c, day(0));
      expect(await daysSent("reflection_reminder", c.email, "remote", [2, 4, 5, 9])).toEqual([4, 9]);
    });

    it("on day 7 Compliance and Training and the clinician's own ops manager are told, once, with the KPI note", async () => {
      const c = await makeClinician();
      await addReflection(c, day(0), { type: "reflection_incident" });
      expect(await daysSent("reflection_overdue", training, c.name, range(5, 9))).toEqual([7]);
      expect(about("reflection_overdue", ops, c.name)).toHaveLength(1);
      for (const nobody of [otherOps, director, workforce, c.email]) expect(about("reflection_overdue", nobody, c.name)).toEqual([]);
      expect(mail.mock.calls.map((m: any) => m[0]).find((m: any) => m.email === ops)).toMatchObject({ note: expect.stringContaining("KPI"), lines: [expect.stringContaining("reflection on an incident of")] });
    });

    it.each([
      ["submitted", { reflection_status: "completed", reflection_text: "Done", reflection_submitted_at: new Date(NOW) }],
      ["of a cancelled session", { status: "cancelled", status_reason: "Test", rag_status: null }],
      ["of a missed session", { status: "missed", status_reason: "Test", rag_status: "red" }],
      ["whose original was not shared", { reflection_shared_on: null }],
    ])("nothing is sent about a reflection that is %s", async (_what, fields) => {
      const c = await makeClinician();
      const id = await addReflection(c, day(-8), fields);
      await runJob();
      expect([...mails("reflection_reminder", c.email), ...about("reflection_overdue", training, c.name)]).toEqual([]);
      const { session } = await ok(as("compliance_training", "get", `/supervisions/${id}`));
      expect(session.reflectionStatus).not.toBe("overdue");
    });

    it("it is overdue on day 7 and not on day 6, before the job and after it", async () => {
      const c = await makeClinician();
      const [six, seven] = [await addReflection(c, day(-6)), await addReflection(c, day(-7), { reflection_status: "in_progress", reflection_text: "Draft" })];
      const stored = async () => (await query(`SELECT reflection_status AS s FROM supervisions WHERE id = ANY($1) ORDER BY reflection_shared_on DESC`, [[six, seven]])).rows.map((r: any) => r.s);
      const shown = async (search = "") => Object.fromEntries((await ok(as("director", "get", `/supervisions?clinician=${c.id}&type=remote${search}`))).sessions.map((s: any) => [s._id, [s.reflectionStatus, s.reflectionOverdueOn]]));
      expect(await stored()).toEqual(["pending", "in_progress"]);
      const both = { [six]: ["pending", day(1)], [seven]: ["overdue", day(0)] };
      expect(await shown()).toEqual(both);
      expect(await shown("&reflection=overdue")).toEqual({ [seven]: both[seven] });
      expect(await shown("&reflection=in_progress")).toEqual({});

      expect((await runJob()).reflectionsOverdue).toBeGreaterThanOrEqual(1);
      expect(await stored()).toEqual(["pending", "overdue"]);
      expect(await shown()).toEqual(both);
      expect((await runJob()).reflectionsOverdue).toBe(0);
      const entries = await prisma.auditLog.findMany({ where: { action: "MARK_REFLECTION_OVERDUE", entityId: seven } }) as any[];
      expect(entries).toEqual([expect.objectContaining({ before: expect.objectContaining({ reflectionStatus: "in_progress" }), after: expect.objectContaining({ reflectionStatus: "overdue" }) })]);
      expect(JSON.stringify(entries)).not.toContain("Draft");

      // workforce does not see reflections, so it cannot search on them.
      expect((await as("workforce", "get", "/supervisions?reflection=overdue")).status).toBe(403);
      expect((await as("director", "get", "/supervisions?reflection=late")).status).toBe(400);
    });

    it("a session that becomes remote starts its 7 days when the original is already there, and an unwritten one can be taken back", async () => {
      const c = await makeClinician();
      const id = await addSession(c, { type: "monthly" });
      const change = async (type: string) => (await ok(as("compliance_training", "put", `/supervisions/${id}`).send({ type }))).session;
      expect(await change("remote")).toMatchObject({ reflectionStatus: "pending", reflectionSharedOn: null, reflectionOverdueOn: null });
      await change("monthly");
      await ok(as("compliance_training", "post", `/supervisions/${id}/documents`).attach("file", Buffer.from("%PDF-1.4 x"), PDF), 201);
      expect(await change("remote")).toMatchObject({ reflectionStatus: "pending", reflectionSharedOn: ukDay(), reflectionOverdueOn: new Date(Date.parse(ukDay()) + 7 * DAY).toISOString().slice(0, 10) });
      await query(`UPDATE supervisions SET reflection_shared_on = $2, reflection_status = 'overdue' WHERE id = $1`, [id, day(-9)]);
      expect(await change("monthly")).toMatchObject({ reflectionStatus: null, reflectionSharedOn: null });
    });
  });

  describe("MHRA alerts (TRN 06)", () => {
    const create = (title: string) =>
      ok(as("compliance_training", "post", "/mhra-alerts").field("title", title).field("alertDate", day(0)).attach("file", Buffer.from("%PDF-1.4 x"), PDF), 201);

    it("a new alert is emailed to every current clinician at once, and the job does not send it again", async () => {
      const [a, b] = [await makeClinician(), await makeClinician({ status: "onboarding", startDate: day(-1) })];
      const noAddress = await makeClinician({ email: "" });
      const { alert, emailed } = await create("Alert by email");
      for (const c of [a, b]) expect(mails("mhra_alert", c.email)).toEqual([[expect.stringContaining("Alert by email (")]]);
      expect(emailed).toMatchObject({ failed: 0, postponed: 0 });
      expect(emailed.sent).toBeGreaterThanOrEqual(2);
      expect(emailed.noRecipient).toBeGreaterThanOrEqual(1);
      expect((await ok(as("compliance_training", "get", `/mhra-alerts/${alert._id}/acknowledgements`))).acknowledgements.map((k: any) => k.clinicianId)).toEqual(expect.arrayContaining([a.id, b.id, noAddress.id]));
      await runJob();
      expect(mails("mhra_alert", a.email)).toHaveLength(1);
    });

    it("the alert is there when the mail server is not, and the job sends it later", async () => {
      const c = await makeClinician();
      mail.mockImplementation(async () => { throw new Error("connection refused"); });
      const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
      const { alert, emailed } = await create("Alert without mail");
      expect(alert._id).toBeTruthy();
      expect(emailed.sent).toBe(0);
      expect(emailed.failed).toBeGreaterThanOrEqual(1);
      expect((await query(`SELECT count(*)::int AS n FROM training_notices_sent WHERE subject_id = $1`, [alert._id])).rows[0].n).toBe(0);
      quiet.mockRestore();
      mail.mockClear();
      mail.mockImplementation(async () => {});
      await runJob();
      expect(about("mhra_alert", c.email, "Alert without mail")).toHaveLength(1);
    });

    it("who has not acknowledged is reminded every day from day 7, and Compliance and Training is told once, with the names", async () => {
      const [late, done] = [await makeClinician(), await makeClinician()];
      const { id, title } = await addAlert(0, late, done);
      await query(`UPDATE mhra_acknowledgements SET acknowledged_at = now() WHERE alert_id = $1 AND clinician_id = $2`, [id, done.id]);
      expect(await daysSent("mhra_reminder", late.email, title, range(5, 9))).toEqual([7, 8, 9]);
      expect(await daysSent("mhra_not_acknowledged", training, title, range(5, 9))).toEqual([7]);
      expect(about("mhra_not_acknowledged", training, title)[0].find((l) => l.includes(title))).toMatch(new RegExp(`1 of 2 have not acknowledged it: ${late.name}$`));
      for (const nobody of [ops, director, workforce, late.email]) expect(mails("mhra_not_acknowledged", nobody)).toEqual([]);
      expect(mails("mhra_reminder", done.email)).toEqual([]);

      await query(`UPDATE mhra_acknowledgements SET acknowledged_at = now() WHERE alert_id = $1`, [id]);
      expect(await daysSent("mhra_reminder", late.email, title, [10, 11])).toEqual([]);
    });

    it("REGRESSION: who starts later gets the alerts of the last 90 days, once, with 7 days of their own; older ones and leavers do not", async () => {
      const [recent, old] = [await addAlert(0), await addAlert(0)];
      const created = (id: string, daysAgo: number) => query(`UPDATE mhra_alerts SET created_at = $2 WHERE id = $1`, [id, new Date(at(-daysAgo))]);
      await created(recent.id, 89);
      await created(old.id, 90);
      const [starter, later, left] = [await makeClinician({ startDate: day(0) }), await makeClinician({ startDate: day(1) }), await makeClinician({ status: "inactive" })];
      expect((await runJob()).alertsToStarters).toBeGreaterThanOrEqual(1);
      const given = async (c: Person) => (await query(`SELECT alert_id FROM mhra_acknowledgements WHERE clinician_id = $1 AND alert_id = ANY($2::uuid[])`, [c.id, [recent.id, old.id]])).rows.map((r: any) => r.alert_id);
      expect([await given(starter), await given(later), await given(left)]).toEqual([[recent.id], [], []]);
      expect(about("mhra_alert", starter.email, recent.title)).toHaveLength(1);
      expect(about("mhra_reminder", starter.email, recent.title)).toEqual([]);
      const [entry] = await prisma.auditLog.findMany({ where: { action: "CIRCULATE_MHRA_ALERT", entityId: recent.id } }) as any[];
      expect(entry.after.clinicians).toContain(starter.id);
      expect((await runJob()).alertsToStarters).toBe(0);
      expect(about("mhra_alert", starter.email, recent.title)).toHaveLength(1);
      await query(`UPDATE mhra_acknowledgements SET circulated_at = $2 WHERE clinician_id = $1`, [starter.id, new Date(at(0))]); // the clock of these tests
      expect(await daysSent("mhra_reminder", starter.email, recent.title, [6, 7])).toEqual([7]);
    });

    it("on one day a clinician gets the alert or the reminder, never both", async () => {
      const c = await makeClinician();
      const { title } = await addAlert(0, c);
      expect(await daysSent("mhra_alert", c.email, title, [6])).toEqual([6]);
      const d = await makeClinician();
      const other = await addAlert(0, d);
      expect(await daysSent("mhra_alert", d.email, other.title, [7])).toEqual([]);
      expect(await daysSent("mhra_reminder", d.email, other.title, [7])).toEqual([7]);
    });
  });

  it("a new resource goes to every clinician once; a replaced file and an old resource do not (TRN 07)", async () => {
    const c = await makeClinician();
    const { resource, emailed } = await ok(as("compliance_training", "post", "/resources").field("title", "Notice resource").field("category", "SOP").attach("file", Buffer.from("%PDF-1.4 1"), PDF), 201);
    expect(emailed.sent).toBeGreaterThanOrEqual(1);
    expect(about("new_resource", c.email, "Notice resource (SOP)")).toHaveLength(1);
    await ok(as("compliance_training", "post", `/resources/${resource._id}/versions`).attach("file", Buffer.from("%PDF-1.4 2"), PDF), 201);
    await ok(as("compliance_training", "put", `/resources/${resource._id}`).send({ title: "Notice resource 2" }));
    await runJob();
    expect(mails("new_resource", c.email)).toHaveLength(1);
    for (const staff of [training, ops, director]) expect(mails("new_resource", staff)).toEqual([]);

    await query(`INSERT INTO resources (title, category, created_at) VALUES ('Notice resource old', 'SOP', $1), ('Notice resource recent', 'SOP', $2)`, [new Date(at(-7)), new Date(at(-6))]);
    await runJob();
    expect(about("new_resource", c.email, "old")).toEqual([]);
    expect(about("new_resource", c.email, "recent")).toHaveLength(1);
  });

  describe("missed supervision (TRN 01, TRN 08, TRN 14)", () => {
    const missed = { type: "monthly", status: "missed", status_reason: "PRIVATE-REASON", rag_status: "red" };

    it("Compliance and Training, the clinician's ops manager and the director are told once, without the reason", async () => {
      const c = await makeClinician();
      await addSession(c, missed);
      expect(await daysSent("supervision_missed", training, c.name, [0, 1, 2])).toEqual([0]);
      for (const told of [ops, director]) expect(about("supervision_missed", told, c.name)).toHaveLength(1);
      for (const nobody of [otherOps, workforce, c.email]) expect(about("supervision_missed", nobody, c.name)).toEqual([]);
      expect(JSON.stringify(mail.mock.calls)).not.toContain("PRIVATE-REASON");
    });

    it("a month without a session is told in the same way, by the job that finds it", async () => {
      const c = await makeClinician({ startDate: "2020-01-01" });
      expect((await runJob()).emptyMonths.marked).toBeGreaterThanOrEqual(1);
      const month = new Date(`${addMonths(ukDay(), -1).slice(0, 7)}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
      for (const told of [training, ops, director]) expect(about("supervision_missed", told, `${c.name}: no supervision in ${month}`)).toHaveLength(1);
      await runJob();
      expect(about("supervision_missed", training, c.name)).toHaveLength(1);
    });

    it("a cancelled session, one that is long ago and one that was corrected are not told", async () => {
      const [cancelled, old, recent, corrected] = [await makeClinician(), await makeClinician(), await makeClinician(), await makeClinician()];
      await addSession(cancelled, { ...missed, status: "cancelled", rag_status: null });
      await addSession(old, { ...missed, scheduled_date: day(-32) });
      await addSession(recent, { ...missed, scheduled_date: day(-31) });
      const id = await addSession(corrected, missed);
      await query(`UPDATE supervisions SET status = 'attended', rag_status = 'green' WHERE id = $1`, [id]);
      await sendTrainingNotices(at(0), ["supervision_missed"]);
      expect([cancelled, old, recent, corrected].map((c) => about("supervision_missed", training, c.name).length)).toEqual([0, 0, 1, 0]);
    });

    it("one email for each kind of notice, with a line for each clinician", async () => {
      const [a, b] = [await makeClinician(), await makeClinician()];
      for (const c of [a, b]) await addSession(c, missed);
      await sendTrainingNotices(at(0), ["supervision_missed"]);
      expect(mails("supervision_missed", ops)).toEqual([[expect.stringContaining(a.name), expect.stringContaining(b.name)]]);
      // Later on the same day only what is new.
      const c = await makeClinician();
      await addSession(c, missed);
      await sendTrainingNotices(at(0), ["supervision_missed"]);
      expect(mails("supervision_missed", ops)[1]).toEqual([expect.stringContaining(c.name)]);
    });
  });

  it("a framework not submitted in 14 days is told to Compliance and Training once, also before the first day (TRN 04)", async () => {
    const [c, done] = [await makeClinician({ status: "onboarding", startDate: day(60) }), await makeClinician()];
    await query(`INSERT INTO competency_framework_requests (clinician_id, requested_on, submitted_at) VALUES ($1, $3, NULL), ($2, $3, now())`, [c.id, done.id, day(0)]);
    expect(await daysSent("framework_not_submitted", training, c.name, range(12, 16))).toEqual([14]);
    expect(about("framework_not_submitted", training, done.name)).toEqual([]);
    for (const nobody of [ops, director, c.email]) expect(mails("framework_not_submitted", nobody)).toEqual([]);
  });

  describe("CPPE (TRN 10, TRN 14)", () => {
    const enrol = (c: Person, startDate: string, fields: any = {}) =>
      ok(as("compliance_training", "put", `/clinicians/${c.id}/cppe`).send({ enrolled: true, startDate, daysUsedBefore: 0, ...fields }));
    const approve = (c: Person, ...offsets: number[]) =>
      jest.spyOn(leaveModule, "approvedCppeDays").mockImplementation(async () => offsets.map((o) => ({ clinicianId: c.id, date: day(o), hours: null })));

    it("without Module 08 nobody is called behind or without dates", async () => {
      const c = await makeClinician();
      await enrol(c, addMonths(day(0), -6));
      await runJob();
      for (const event of ["cppe_behind", "cppe_no_dates"] as const) expect(about(event, training, c.name)).toEqual([]);
    });

    it("behind is told once, on the first day of it, and again only after they had caught up", async () => {
      const c = await makeClinician();
      await enrol(c, day(0));
      approve(c, 30);
      // One day is expected from day 20 and two from day 40 at the latest.
      const sent = await daysSent("cppe_behind", training, c.name, [10, 18, 21, 22, 29, 31, 38, 41, 42]);
      expect(sent).toEqual([21, 41]);
      for (const nobody of [ops, director, c.email]) expect(mails("cppe_behind", nobody)).toEqual([]);
    });

    it("no CPPE date for more than a month is told once", async () => {
      const c = await makeClinician();
      await enrol(c, day(0));
      approve(c, 2);
      expect(await daysSent("cppe_no_dates", training, c.name, [29, 30, 34, 35, 40])).toEqual([34]);
    });

    it("the end of the 18 months is told once, on the day itself, and not when it was completed", async () => {
      const start = addMonths(day(0), -18);
      const [c, done] = [await makeClinician(), await makeClinician()];
      await enrol(c, start);
      await enrol(done, start, { completed: true });
      const last = (Date.parse(addMonths(start, 18)) - Date.parse(day(0))) / DAY;
      expect(await daysSent("cppe_course_over", training, c.name, [last - 1, last, last + 1])).toEqual([last]);
      expect(about("cppe_course_over", training, done.name)).toEqual([]);
    });
  });

  describe("who gets nothing", () => {
    it.each([
      ["inactive",                         { status: "inactive" }],
      ["switched off",                     { isActive: false }],
      ["gone since yesterday",             { endDate: day(-1) }],
      ["starting tomorrow",                { startDate: day(1) }],
      ["in onboarding without a start date", { status: "onboarding" }],
    ])("a clinician who is %s, and nobody is alerted about them", async (_what, fields) => {
      const c = await makeClinician(fields);
      await addReflection(c, day(-8));
      await addSession(c, { type: "monthly", status: "missed", status_reason: "Test", rag_status: "red" });
      await addAlert(8, c);
      await addAlert(0, c);
      await query(`INSERT INTO resources (title, category) VALUES ('Notice resource for all', 'SOP')`);
      await runJob();
      const sent = mail.mock.calls.map((m: any) => m[0]);
      expect(sent.filter((m: any) => m.email === c.email)).toEqual([]);
      expect(sent.filter((m: any) => m.lines.some((l: string) => l.includes(c.name)))).toEqual([]);
    });

    it("on the first day and on the last day a clinician does get theirs", async () => {
      const [first, last] = [await makeClinician({ startDate: day(0) }), await makeClinician({ endDate: day(0) })];
      for (const c of [first, last]) await addAlert(1, c);
      await runJob();
      for (const c of [first, last]) expect(mails("mhra_alert", c.email)).toHaveLength(1);
    });

    it("a clinician who is away gets theirs on their return; until Module 08 is there the job says that it did not check", async () => {
      const [away, here] = [await makeClinician(), await makeClinician()];
      for (const c of [away, here]) await addReflection(c, day(-8));
      const leave = jest.spyOn(leaveModule, "absentThroughout").mockImplementation(async () => [away.id]);
      const during = await sendTrainingNotices(at(0), DAILY_NOTICES);
      expect(during.leaveChecked).toBe(true);
      expect([away, here].map((c) => mails("reflection_reminder", c.email).length)).toEqual([0, 1]);
      expect(about("reflection_overdue", training, away.name)).toHaveLength(1); // the record is overdue all the same
      leave.mockRestore();
      expect((await sendTrainingNotices(at(1), DAILY_NOTICES)).leaveChecked).toBe(false);
      expect(mails("reflection_reminder", away.email)).toHaveLength(1);
    });

    it("someone on the staff who left, or who changed role, is not told", async () => {
      const [gone, moved] = [await makeUser("ops_manager", { isActive: false }), await makeUser("finance")];
      const people = [await makeClinician({ opsLead: idOfUser[gone] }), await makeClinician({ opsLead: idOfUser[moved] })];
      for (const c of people) await addReflection(c, day(-7));
      await sendTrainingNotices(at(0), ["reflection_overdue"]);
      for (const nobody of [gone, moved]) expect(mails("reflection_overdue", nobody)).toEqual([]);
      for (const c of people) expect(about("reflection_overdue", training, c.name)).toHaveLength(1);
    });
  });

  describe("the job", () => {
    it("twice on the same day sends nothing twice, and neither do two runs at the same time", async () => {
      const c = await makeClinician();
      await addReflection(c, day(-7));
      await addAlert(7, c);
      await addSession(c, { type: "monthly", status: "missed", status_reason: "Test", rag_status: "red" });
      await Promise.all([runJob(), runJob()]);
      const first = mail.mock.calls.length;
      for (const event of ["reflection_reminder", "mhra_reminder"] as const) expect(mails(event, c.email)).toHaveLength(1);
      for (const event of ["reflection_overdue", "mhra_not_acknowledged", "supervision_missed"] as const) expect(about(event, training, c.name)).toHaveLength(1);
      const again = await runJob();
      expect(mail.mock.calls.length).toBe(first);
      expect(Object.values(again.notices.sent).map((s: any) => s.sent + s.failed)).toEqual(Object.values(again.notices.sent).map(() => 0));
      expect(again.notices.leaveChecked).toBe(false);
    });

    it("a failed email goes with the next run, and only that one", async () => {
      const [a, b] = [await makeClinician(), await makeClinician()];
      for (const c of [a, b]) await addReflection(c, day(-3));
      const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
      mail.mockImplementation(async (m: any) => { if (m.email === a.email) throw new Error("mailbox unavailable"); });
      const run = await sendTrainingNotices(at(0), ["reflection_reminder"]);
      quiet.mockRestore();
      expect(run.sent.reflection_reminder).toMatchObject({ failed: 1 });
      mail.mockClear();
      mail.mockImplementation(async () => {});
      await sendTrainingNotices(at(0), ["reflection_reminder"]);
      expect([a, b].map((c) => mails("reflection_reminder", c.email).length)).toEqual([1, 0]);
    });

    it("REGRESSION: an email that was started and not finished goes again after some minutes, and one that was sent does not", async () => {
      const [stopped, busy, sent] = [await makeClinician(), await makeClinician(), await makeClinician()];
      for (const c of [stopped, busy, sent]) await addReflection(c, day(-3));
      const run = () => sendTrainingNotices(at(0), ["reflection_reminder"]);
      await run();
      const claimed = (c: Person, minutesAgo: number, done: boolean) => query(
        `UPDATE training_notices_sent SET sent_at = now() - make_interval(mins => $2), done_at = CASE WHEN $3 THEN now() END WHERE recipient_id = $1`, [c.id, minutesAgo, done]);
      await claimed(stopped, 11, false); // the server stopped while it was sending
      await claimed(busy, 5, false);     // another server is sending it
      await claimed(sent, 11, true);
      mail.mockClear();
      await run();
      await run();
      expect([stopped, busy, sent].map((c) => mails("reflection_reminder", c.email).length)).toEqual([1, 0, 0]);
    });

    it("what there was no time for is counted, and goes with the next run", async () => {
      const c = await makeClinician();
      await addAlert(0, c);
      const run = await sendTrainingNotices(at(0), ["mhra_alert"], -1);
      expect(run.sent.mhra_alert!.postponed).toBeGreaterThanOrEqual(1);
      expect(mail).not.toHaveBeenCalled();
      await sendTrainingNotices(at(0), ["mhra_alert"]);
      expect(mails("mhra_alert", c.email)).toHaveLength(1);
    });

    it("the scheduler's call before 06:00 UK time does nothing, in winter and in summer", async () => {
      const crons = JSON.parse(fs.readFileSync(path.join(process.cwd(), "vercel.json"), "utf8")).crons.filter((c: any) => c.path === JOB).map((c: any) => c.schedule).sort();
      expect(crons).toEqual(["0 5 * * *", "0 6 * * *"]);
      expect(["2027-01-15T05:00:00Z", "2027-01-15T06:00:00Z", "2027-07-15T05:00:00Z"].map((t) => ukHour(Date.parse(t)))).toEqual([5, 6, 6]);
      const c = await makeClinician();
      await addReflection(c, day(-3));
      const hourly = range(-3, 26).map((h) => Date.parse(`${day(0)}T00:00:00Z`) + h * 3_600_000).filter((t) => ukDay(t) === day(0));
      const call = async (hour: number) => {
        const clock = jest.spyOn(Date, "now").mockReturnValue(hourly.find((t) => ukHour(t) === hour)!);
        try { return (await request(app).get(JOB).set("Authorization", `Bearer ${process.env.CRON_SECRET}`)).body; } finally { clock.mockRestore(); }
      };
      expect(await call(5)).toEqual({ success: true, skipped: expect.any(String) });
      expect(mails("reflection_reminder", c.email)).toEqual([]);
      expect((await call(6)).skipped).toBeUndefined();
      await call(7);
      expect(mails("reflection_reminder", c.email)).toHaveLength(1);
    });

    it("needs the secret", async () => {
      expect((await request(app).get(JOB)).status).toBe(401);
      expect((await request(app).post(JOB).set("Authorization", "Bearer wrong")).status).toBe(401);
    });
  });

  it("each email leads to the screen where it is dealt with (TRN 14)", () => {
    expect(Object.keys(screens).length).toBeGreaterThan(0);
    expect({
      supervision_missed: "/dashboard/supervision-cancellations",
      reflection_reminder: "/portal/clinician/remote-supervision",
      reflection_overdue: "/dashboard/remote-supervision?reflection=overdue",
      mhra_alert: "/portal/clinician/mhra",
      mhra_reminder: "/portal/clinician/mhra",
      mhra_not_acknowledged: "/dashboard/mhra",
      new_resource: "/portal/clinician/resources",
      framework_not_submitted: "/dashboard/clinicians",
      cppe_behind: "/dashboard/cppe?progress=behind",
      cppe_no_dates: "/dashboard/cppe",
      cppe_course_over: "/dashboard/cppe",
      calendar_sync_failed: "/dashboard/supervision",
      absence_meeting: "/dashboard/supervision",
    }).toMatchObject(screens);
  });

  it("the email escapes what people typed, and a long list is cut off", () => {
    const { subject, html, text } = trainingNoticeTemplate({ fullName: "A <b>", subject: "New MHRA alert", intro: "Please read:", lines: ["<script>x</script>", ...range(1, 60).map(String)], note: "Note", url: "https://example.test/?a=1&b=2" });
    expect(subject).toBe("New MHRA alert");
    expect(html).not.toMatch(/<script>|A <b>/);
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("and 11 more");
    expect(text).toContain("- <script>x</script>\n- 1\n");
    expect(text).toContain("\nNote\n");
  });
});
