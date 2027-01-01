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
import PCN from "../models/PCN.js";
import User from "../models/User.js";
import { periodStart } from "../controllers/supervisionController.js";
import { CalendarError, MockCalendarClient, type CalendarMeeting } from "../integrations/microsoft/microsoft.client.js";
import { syncCalendars } from "../integrations/microsoft/microsoft.sync.js";
import { ukDay, ukHour } from "../lib/clinicianCompliance.js";
import { addMonths } from "../lib/cppe.js";
import { leaveModule } from "../lib/leaveModule.js";
import { lastEndedMonth } from "../lib/supervisionStatus.js";
import { ensureClinicianRow } from "../lib/syncClinicianStub.js";
import { sendTrainingNotices, type TrainingEvent } from "../lib/trainingNotices.js";
import { UPLOADS_DIR, storageService } from "../services/storageService.js";
import { emailServiceDelegate } from "../utils/sendEmail.js";

/**
 * Module 07 / Step 7: the acceptance table of section 8, one test for each row and in its order. The details of each
 * requirement are tested in the other training, supervision and cppe test files. Test data only; no mail is sent.
 *
 * What another module or CPS still has to supply is named in the title of the row:
 *   - calendars come from the mock, not from Microsoft 365 (section 10 pt24); supervisionCalendar.test.ts reads the same from a local server that answers as Microsoft Graph does;
 *   - approved CPPE days are given to `leaveModule` by the test, because Module 08 is not there;
 *   - absences come from the leave log of Module 03 until Module 08 is there.
 */
const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD required");

type Method = "get" | "post" | "put" | "patch" | "delete";
const V1 = "/api/v1/training";
const EMAILS: Record<string, string> = {
  super_admin: "superadmin", compliance_training: "training", director: "director", ops_manager: "ops", workforce: "workforce", finance: "finance", clinician: "clinician",
};
const ROLES = Object.keys(EMAILS);
let NOW = Date.now();
/** Wednesday 9 December 2026. The colour is that of this month, so the rows about it have a day in the middle of one. */
const MID_MONTH = Date.parse("2026-12-09T12:00:00Z");
const day = (offset: number) => new Date(Date.parse(ukDay(NOW)) + offset * 86_400_000).toISOString().slice(0, 10);
const at = (offset: number) => Date.parse(`${day(offset)}T12:00:00Z`);
const before = (date: string) => new Date(Date.parse(date) - 86_400_000).toISOString().slice(0, 10);
const PDF = { filename: "original.pdf", contentType: "application/pdf" };
const pdf = (text: string) => Buffer.from(`%PDF-1.4 ${text}`);

describe("Module 07 / Step 7: section 8 acceptance", () => {
  interface Person { id: string; email: string; name: string }
  const tok: Record<string, string> = {};
  const uid: Record<string, string> = {};
  const saved = { cron: process.env.CRON_SECRET, mailboxes: process.env.MICROSOFT_CALENDAR_MAILBOXES };
  const storedFiles: string[] = [];
  let own: Person; // the clinician of the test login; ops_manager is their ops lead
  let mail: any;
  let [n, calls, event] = [0, 0, 0];

  const as = (role: string, method: Method, url: string) =>
    request(app)[method](url.startsWith("/api") ? url : V1 + url).set("Authorization", `Bearer ${tok[role]}`).set("X-Forwarded-For", `10.14.${calls >> 8}.${calls++ & 255}`);
  const ok = async (sent: any, status = 200) => { const res = await sent; expect([res.status, res.status === status ? "" : res.body]).toEqual([status, ""]); return res.body; };
  const training = (method: Method, url: string) => as("compliance_training", method, url);
  const cron = (name: string, method: "get" | "post" = "post") => request(app)[method](`${V1}/cron/${name}`).set("Authorization", `Bearer ${process.env.CRON_SECRET}`);

  const person = async (fields: any = {}): Promise<Person> => {
    const email = `accept7.${++n}@example.test`;
    const c = await (Clinician as any).create({ fullName: `Acceptance ${n}.`, clinicianType: "IP", status: "active", startDate: "2020-01-01", opsLead: uid.ops_manager, supervisor: uid.compliance_training, email, ...fields });
    await ensureClinicianRow(c._id);
    return { id: c._id, email, name: c.fullName };
  };
  const staff = async (role: string): Promise<Person> => {
    const email = `accept7.${role}.${++n}@example.test`;
    const user = await (User as any).create({ fullName: `Acceptance ${role} ${n}`, email, role, isActive: true });
    return { id: user._id, email, name: user.fullName };
  };
  const addSession = async (c: Person, scheduledDate: string, fields: any = {}) =>
    (await ok(training("post", `/clinicians/${c.id}/supervisions`).send({ scheduledDate, type: "monthly", ...fields }), 201)).session;
  const session = async (id: string, role = "compliance_training") => (await ok(as(role, "get", `/supervisions/${id}`))).session;
  const tracked = async (c: Person, role = "director") => (await ok(as(role, "get", "/supervision-tracker"))).clinicians.find((r: any) => r.clinicianId === c.id);
  const addOriginal = async (id: string, text: string) => (await ok(training("post", `/supervisions/${id}/documents`).attach("file", pdf(text), PDF), 201)).document;
  const missedLog = async (search: string) => (await ok(as("director", "get", `/missed-log?${search}`))).entries;
  const openings = async (id: string) => (await query(`SELECT user_id, item FROM supervision_access_log WHERE supervision_id = $1 ORDER BY accessed_at`, [id])).rows;
  const lastAudit = (action: string, entityId: string) => prisma.auditLog.findFirst({ where: { action, entityId }, orderBy: { createdAt: "desc" } }) as Promise<any>;

  /** The lines about `what` in the emails of this kind to this address. */
  const told = (kind: TrainingEvent, email: string, what: string): string[] =>
    mail.mock.calls.map((c: any) => c[0]).filter((m: any) => m.event === kind && m.email === email).flatMap((m: any) => m.lines).filter((l: string) => l.includes(what));
  /** The days, counted from today, on which this address is told about `what`. */
  const toldOn = async (kind: TrainingEvent, email: string, what: string, days: number[]) => {
    const on: number[] = [];
    for (const d of days) {
      const had = told(kind, email, what).length;
      await sendTrainingNotices(at(d), [kind]);
      if (told(kind, email, what).length > had) on.push(d);
    }
    return on;
  };
  const TRAINING = `${EMAILS.compliance_training}@coreprescribing.co.uk`;
  const OPS = `${EMAILS.ops_manager}@coreprescribing.co.uk`;

  const meeting = (offset: number, people: Array<Person | string>, fields: Partial<CalendarMeeting> = {}): CalendarMeeting => ({
    eventId: `accept-${++event}`, seriesId: null, startsAt: `${day(offset)}T10:00:00.000Z`, endsAt: `${day(offset)}T11:00:00.000Z`, cancelled: false,
    people: people.map((p) => (typeof p === "string" ? p : p.email)), ...fields,
  });
  const sync = async (owner: Person, calendar: CalendarMeeting[] | CalendarError) => {
    process.env.MICROSOFT_CALENDAR_MAILBOXES = owner.email;
    const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
    try { return await syncCalendars(NOW, new MockCalendarClient({ [owner.email]: calendar })); } finally { quiet.mockRestore(); }
  };
  /** From here to the end of the test it is that day. */
  const midMonth = () => { NOW = MID_MONTH; jest.spyOn(Date, "now").mockReturnValue(NOW); };
  const imported = async (owner: Person) => (await query(`SELECT clinician_id, day::text FROM calendar_meetings WHERE supervisor_id = $1 AND removed_at IS NULL ORDER BY day`, [owner.id])).rows;
  /** Module 08 answers with these days of this clinician. */
  const approveDays = (c: Person, dates: string[]) => jest.spyOn(leaveModule, "approvedCppeDays").mockImplementation(async () => dates.map((date) => ({ clinicianId: c.id, date, hours: null })));
  const enrol = (c: Person, startDate: string) => ok(training("put", `/clinicians/${c.id}/cppe`).send({ enrolled: true, startDate, daysUsedBefore: 0 }));

  beforeAll(async () => {
    process.env.CRON_SECRET = "cps_test_cron_secret_32_characters_ok_123";
    await setupTestDb();
    await query(`DELETE FROM supervision_months_checked`); // so the job looks at one month, whenever this runs
    app.set("trust proxy", 1);
    for (const role of ROLES) {
      const email = `${EMAILS[role]}@coreprescribing.co.uk`;
      tok[role] = (await request(app).post("/api/auth/login").send({ email, password: testPassword })).body.token;
      expect(tok[role]).toBeTruthy();
      uid[role] = (await prisma.user.findFirst({ where: { email } }))!.id;
    }
    own = await person({ fullName: "Own Clinician", user: uid.clinician, gphcNumber: "2099999" });
  });
  beforeEach(() => {
    mail = jest.spyOn(emailServiceDelegate, "sendTrainingNoticeEmail").mockImplementation(async () => {});
    const store = storageService.uploadBuffer.bind(storageService);
    jest.spyOn(storageService, "uploadBuffer").mockImplementation(async (...args: any[]) => {
      const result = await (store as any)(...args);
      storedFiles.push(result.storedPath);
      return result;
    });
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    NOW = Date.now();
    await query(`DELETE FROM supervisor_calendar_sync`);
    await query(`DELETE FROM calendar_meetings`);
  });
  afterAll(async () => {
    for (const [name, value] of [["CRON_SECRET", saved.cron], ["MICROSOFT_CALENDAR_MAILBOXES", saved.mailboxes]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    for (const file of storedFiles) fs.rmSync(path.join(UPLOADS_DIR, file), { force: true });
    await prisma.$disconnect();
  });

  it.each(["attended", "missed", null])("row 1 (TRN 01): a supervision booked for next week is amber, recorded here or only in the calendar; last month: %s [calendar: mock]", async (lastMonth) => {
    midMonth();
    const boss = await staff("compliance_training");
    const [c, onlyInCalendar] = [await person({ supervisor: boss.id }), await person({ supervisor: boss.id })];
    if (lastMonth) for (const p of [c, onlyInCalendar]) await addSession(p, day(-30), { status: lastMonth, ...(lastMonth === "missed" && { statusReason: "Test" }) });
    expect([(await tracked(c)).ragStatus, (await tracked(onlyInCalendar)).ragStatus]).toEqual([null, null]);
    const { _id } = await addSession(c, day(7), { supervisorId: boss.id });
    await sync(boss, [meeting(7, [boss, c]), meeting(7, [boss, onlyInCalendar])]);
    expect(await session(_id)).toMatchObject({ status: "booked", ragStatus: "amber", calendarStatus: "in_calendar", source: "person" });
    for (const p of [c, onlyInCalendar]) expect(await tracked(p)).toMatchObject({ ragStatus: "amber", nextSession: { scheduledDate: day(7), status: "booked" } });
    expect((await tracked(onlyInCalendar)).nextSession.source).toBe("calendar");
  });

  it("row 2 (TRN 01): the meeting date passes, not cancelled: green automatically, marked as not confirmed by a person", async () => {
    midMonth();
    const c = await person();
    const { _id } = await addSession(c, day(-1), { status: "booked" });
    expect((await session(_id)).ragStatus).toBe("amber");
    await ok(cron("daily"));
    expect(await session(_id)).toMatchObject({ status: "attended", ragStatus: "green", autoConfirmed: true });
    expect(await tracked(c)).toMatchObject({ ragStatus: "green" });
  });

  it("row 3 (TRN 01, TRN 08): missed without a reason is refused; with one it is red and in the missed log", async () => {
    midMonth();
    const c = await person();
    const { _id } = await addSession(c, day(-2), { status: "booked" });
    const mark = (body: any) => training("patch", `/supervisions/${_id}/status`).send(body);
    expect((await mark({ status: "missed" })).status).toBe(400);
    expect(await missedLog(`clinician=${c.id}`)).toEqual([]);
    expect((await ok(mark({ status: "missed", statusReason: "Did not join" }))).session).toMatchObject({ status: "missed", ragStatus: "red" });
    expect(await missedLog(`clinician=${c.id}`)).toEqual([expect.objectContaining({ sessionId: _id, date: day(-2), reason: "Did not join", rebooking: "needs_rebooking" })]);
    expect((await tracked(c)).ragStatus).toBe("red");
  });

  it("row 4 (TRN 01): a month that ends with no event is red", async () => {
    const c = await person();
    await ok(cron("daily"));
    expect(await tracked(c)).toMatchObject({ ragStatus: "red" });
    expect(await missedLog(`clinician=${c.id}`)).toEqual([expect.objectContaining({ emptyMonth: lastEndedMonth(ukDay(NOW)).from.slice(0, 7), status: "missed" })]);
  });

  it("row 5 (TRN 01): workforce changes RAG with a reason, with an audit entry; ops_manager is refused", async () => {
    const { _id } = await addSession(own, day(-3), { status: "attended" });
    const change = (role: string, body: any) => as(role, "patch", `/supervisions/${_id}/rag`).send(body);
    expect((await change("ops_manager", { ragStatus: "red", reason: "Test" })).status).toBe(403);
    expect((await change("workforce", { ragStatus: "red" })).status).toBe(400);
    expect((await ok(change("workforce", { ragStatus: "red", reason: "Left after five minutes" }))).session.ragStatus).toBe("red");
    const entry = await prisma.auditLog.findFirst({ where: { entityId: _id, userId: uid.workforce }, orderBy: { createdAt: "desc" } }) as any;
    expect([entry.before.ragStatus, entry.after.ragStatus]).toEqual(["green", "red"]);
    expect(JSON.stringify(entry)).toContain("Left after five minutes");
  });

  it("row 6 (TRN 02): each occurrence of a recurring weekly series is recognised [calendar: mock]", async () => {
    const [boss, c] = [await staff("compliance_training"), await person()];
    await sync(boss, [7, 14, 21, 28].map((d) => meeting(d, [boss, c], { seriesId: "weekly" })));
    expect(await imported(boss)).toEqual([7, 14, 21, 28].map((d) => ({ clinician_id: c.id, day: day(d) })));
  });

  it("row 7 (TRN 02): Microsoft unavailable: the last status stays, the record is flagged, compliance_training is alerted [calendar: mock]", async () => {
    midMonth();
    const [boss, c] = [await staff("compliance_training"), await person()];
    const { _id } = await addSession(c, day(5), { supervisorId: boss.id });
    await sync(boss, [meeting(5, [boss, c])]);
    await sync(boss, new CalendarError("Microsoft is not available (HTTP 503)"));
    expect(await session(_id)).toMatchObject({ status: "booked", ragStatus: "amber", calendarStatus: "in_calendar", calendarFailed: true });
    expect(await tracked(c)).toMatchObject({ ragStatus: "amber", calendarFailed: true });
    expect((await ok(training("get", "/supervision-tracker"))).calendarSync.calendars).toEqual([expect.objectContaining({ supervisorId: boss.id, status: "failed", error: expect.stringContaining("not available") })]);
    await sendTrainingNotices(NOW, ["calendar_sync_failed"]);
    expect(told("calendar_sync_failed", TRAINING, boss.name)).toHaveLength(1);
  });

  it("row 8 (TRN 02): the calendar and a manual change disagree: the manual change stays [calendar: mock]", async () => {
    midMonth();
    const [boss, c] = [await staff("compliance_training"), await person()];
    const { _id } = await addSession(c, day(-1), { supervisorId: boss.id, status: "missed", statusReason: "Did not join" });
    const byHand = await addSession(c, day(-2), { supervisorId: boss.id, status: "booked" });
    await ok(as("workforce", "patch", `/supervisions/${byHand._id}/rag`).send({ ragStatus: "red", reason: "Concern" }));
    await sync(boss, [meeting(-1, [boss, c]), meeting(-2, [boss, c])]);
    await ok(cron("daily"));
    expect(await session(_id)).toMatchObject({ status: "missed", ragStatus: "red", autoConfirmed: false });
    expect(await session(byHand._id)).toMatchObject({ ragStatus: "red", ragManual: true });
  });

  it("row 9 (TRN 02): a client meeting in the calendar is not imported, and mail is never read [calendar: mock]", async () => {
    const [boss, c] = [await staff("compliance_training"), await person()];
    await sync(boss, [meeting(1, [boss, "manager@practice.example"]), meeting(2, [boss, c, "manager@practice.example"])]);
    expect(await imported(boss)).toEqual([]);
    const client = fs.readFileSync(path.join(process.cwd(), "integrations/microsoft/microsoft.client.ts"), "utf8");
    expect(client).toMatch(/calendarView/);
    expect(client).not.toMatch(/\/messages|mailFolders|Mail\.Read/);
  });

  it("row 10 (TRN 03): a new form is pre-filled and its clinical cases are empty", async () => {
    const [first, second] = [await addSession(own, day(-40), { status: "attended" }), await addSession(own, day(-10), { status: "attended" })];
    await ok(training("post", `/supervisions/${first._id}/form`).send({}), 201);
    await ok(training("put", `/supervisions/${first._id}/form`).send({ clinicalCases: "Case of last month" }));
    const { form } = await ok(training("post", `/supervisions/${second._id}/form`).send({}), 201);
    expect(form).toMatchObject({ clinician: { fullName: "Own Clinician", clinicianType: "IP", gphcNumber: "2099999" }, clinicalCases: "" });
  });

  it("row 11 (TRN 04): a competency achieved this session becomes reviewed previously with the next form", async () => {
    const c = await person();
    const [first, second] = [await addSession(c, day(-40), { status: "attended" }), await addSession(c, day(-10), { status: "attended" })];
    const { competency } = await ok(training("post", "/competencies").send({ name: "Acceptance competency", group: "Clinical" }), 201);
    const status = async () => (await ok(as("director", "get", `/clinicians/${c.id}/competencies`))).competencies.find((k: any) => k.competencyId === competency._id);
    await ok(training("post", `/supervisions/${first._id}/form`).send({}), 201);
    await ok(training("put", `/clinicians/${c.id}/competencies/${competency._id}`).send({ status: "achieved_this_session", dateDemonstrated: day(-40), sessionId: first._id }));
    expect((await status()).status).toBe("achieved_this_session");
    await ok(training("post", `/supervisions/${second._id}/form`).send({}), 201);
    expect(await status()).toMatchObject({ status: "reviewed_previously", dateDemonstrated: day(-40) });
  });

  it("row 12 (TRN 04): a new starter's framework is not submitted at 14 days: compliance_training is alerted [requested by hand until Module 11]", async () => {
    const c = await person({ status: "onboarding", startDate: day(30) });
    await ok(training("post", `/clinicians/${c.id}/competency-framework`).send({}), 201);
    expect(await toldOn("framework_not_submitted", TRAINING, c.name, [13, 14, 15])).toEqual([14]);
  });

  it("row 13 (TRN 05): a locked original cannot be edited or deleted; a new version is allowed", async () => {
    const { _id } = await addSession(own, day(-1), { type: "remote", status: "attended" });
    const first = await addOriginal(_id, "one");
    const url = `/supervisions/${_id}/documents/${first._id}`;
    expect((await as("super_admin", "put", url).attach("file", pdf("other"), PDF)).status).toBe(404); // there is no way to edit one
    expect((await training("delete", url)).status).toBe(403);
    expect((await as("super_admin", "delete", url)).body.code).toBe("DOCUMENT_LOCKED");
    await expect(query(`UPDATE supervision_documents SET file_name = 'x' WHERE id = $1`, [first._id])).rejects.toThrow(); // the database refuses it as well
    await expect(query(`DELETE FROM supervision_documents WHERE id = $1`, [first._id])).rejects.toThrow();
    expect((await addOriginal(_id, "two")).version).toBe(2);
    expect((await session(_id)).documents.map((d: any) => d.version)).toEqual([2, 1]);
  });

  it("row 14 (TRN 05): a submitted reflection is a separate copy and is then locked", async () => {
    const { _id } = await addSession(own, day(-1), { type: "remote", status: "attended" });
    await addOriginal(_id, "original");
    const write = (body: any) => as("clinician", "put", `/supervisions/${_id}/reflection`).send(body);
    await ok(write({ text: "What I learned", submit: true }));
    expect((await write({ text: "Something else", submit: true })).status).toBe(409);
    const read = await session(_id, "director");
    expect(read.reflection).toMatchObject({ status: "completed", text: "What I learned" });
    expect(read.documents).toEqual([expect.objectContaining({ version: 1, fileName: "original.pdf" })]);
  });

  it("row 15 (TRN 05): reminders on day 3 and day 6; on day 7 overdue, and compliance_training and the ops_manager are told", async () => {
    const c = await person();
    const { _id } = await addSession(c, day(0), { type: "remote", status: "attended" });
    await addOriginal(_id, "shared today");
    expect(await toldOn("reflection_reminder", c.email, "remote supervision", [1, 2, 3, 4, 5, 6])).toEqual([3, 6]);
    expect(await toldOn("reflection_overdue", TRAINING, c.name, [5, 6, 7, 8])).toEqual([7]);
    expect(told("reflection_overdue", OPS, c.name)).toHaveLength(1);
    expect(mail.mock.calls.map((m: any) => m[0]).find((m: any) => m.event === "reflection_overdue" && m.email === OPS).note).toContain("KPI");
    const statusWhenSharedOn = async (date: string) => {
      await query(`UPDATE supervisions SET reflection_shared_on = $2 WHERE id = $1`, [_id, date]);
      return (await session(_id)).reflectionStatus;
    };
    expect([await statusWhenSharedOn(day(-6)), await statusWhenSharedOn(day(-7))]).toEqual(["pending", "overdue"]);
  });

  const newAlert = async (title: string) => (await ok(training("post", "/mhra-alerts").field("title", title).field("alertDate", day(0)).attach("file", pdf("mhra"), PDF), 201)).alert;

  it("row 16 (TRN 06): a new MHRA alert goes by email to every active clinician and is on their own page [notification: Module 12]", async () => {
    const [c, gone] = [await person(), await person({ status: "inactive" })];
    const { _id } = await newAlert("Acceptance alert");
    const active = (await (Clinician as any).find({ status: "active" }).lean()).map((x: any) => x._id);
    const sentTo = (await ok(training("get", `/mhra-alerts/${_id}/acknowledgements`))).acknowledgements.map((a: any) => a.clinicianId);
    expect(sentTo).toEqual(expect.arrayContaining(active));
    expect(sentTo).not.toContain(gone.id);
    for (const to of [c, own]) expect(told("mhra_alert", to.email, "Acceptance alert")).toHaveLength(1);
    expect(told("mhra_alert", gone.email, "Acceptance alert")).toEqual([]);
    expect((await ok(as("clinician", "get", "/mhra-alerts"))).alerts).toContainEqual(expect.objectContaining({ _id, acknowledgedAt: null }));
  });

  it("row 17 (TRN 06): an acknowledgement has its time, and the percentage follows", async () => {
    const { _id, sentTo } = await newAlert("Acknowledged alert");
    const percentage = async () => (await ok(as("director", "get", "/mhra-alerts"))).alerts.find((a: any) => a._id === _id).acknowledgedPct;
    expect(await percentage()).toBe(0);
    const { acknowledgedAt } = await ok(as("clinician", "post", `/mhra-alerts/${_id}/acknowledge`).send({}));
    expect(Math.abs(Date.parse(acknowledgedAt) - Date.now())).toBeLessThan(60_000);
    expect(await percentage()).toBe(Math.round(100 / sentTo));
  });

  it("row 18 (TRN 06): not acknowledged in 7 days: compliance_training is told, and the clinician is reminded every day", async () => {
    const c = await person();
    await newAlert("Unread alert");
    expect(await toldOn("mhra_reminder", c.email, "Unread alert", [6, 7, 8, 9])).toEqual([7, 8, 9]);
    expect(await toldOn("mhra_not_acknowledged", TRAINING, "Unread alert", [6, 7, 8])).toEqual([7]);
  });

  it.todo("row 19 (TRN 06): an alert is sent to surgeries through Module 02 [deferred: Module 02 has no message type MHRA alert]");

  it("row 20 (TRN 07): a new resource is told to all clinicians; when it is replaced the earlier version is kept", async () => {
    const { resource } = await ok(training("post", "/resources").field("title", "Acceptance SOP").field("category", "SOP").attach("file", pdf("v1"), PDF), 201);
    const active = await (Clinician as any).find({ status: "active" }).lean();
    for (const c of active.filter((x: any) => x.email)) expect([c.email, told("new_resource", c.email, "Acceptance SOP").length]).toEqual([c.email, 1]);
    await ok(training("post", `/resources/${resource._id}/versions`).attach("file", pdf("v2"), PDF), 201);
    const { url } = await ok(as("clinician", "post", `/resources/${resource._id}/file-link`).send({ version: 1 }), 201);
    expect((await as("clinician", "get", `/api${url}`)).body.toString()).toBe(pdf("v1").toString());
  });

  it("row 21 (TRN 08): the missed log of the last 6 months and of the year to date, which starts on 1 December", async () => {
    const c = await person();
    const today = ukDay(NOW);
    const starts = { "6m": periodStart("6m", today), ytd: periodStart("ytd", today) };
    expect(starts.ytd).toMatch(/-12-01$/);
    const dates = [...new Set(Object.values(starts).flatMap((d) => [d, before(d)]))];
    for (const date of dates) await addSession(c, date, { status: "missed", statusReason: "Test" });
    for (const [period, start] of Object.entries(starts)) {
      const shown = (await missedLog(`period=${period}&clinician=${c.id}`)).map((e: any) => e.date);
      expect([period, shown.sort()]).toEqual([period, dates.filter((d) => d >= start).sort()]);
    }
  });

  it("row 22 (TRN 09): an approved CPPE day counts toward the 28 [days given by the test; request, approval and rota: Module 08]", async () => {
    const c = await person();
    await enrol(c, day(-60));
    approveDays(c, [day(-30), day(-20), day(10)]);
    expect((await ok(as("director", "get", `/clinicians/${c.id}/cppe`))).cppe).toMatchObject({ maxDays: 28, daysUsed: 2, daysBooked: 1, daysLeft: 25 });
  });

  it("row 23 (TRN 09): more than 28 CPPE days is flagged [days given by the test: Module 08]", async () => {
    const c = await person();
    await enrol(c, day(-60));
    const flagged = async (count: number) => {
      approveDays(c, Array.from({ length: count }, (_, i) => day(-50 + i)));
      return (await ok(as("director", "get", "/cppe"))).records.find((r: any) => r.clinicianId === c.id).overLimit;
    };
    expect([await flagged(28), await flagged(29)]).toEqual([false, true]);
  });

  it("row 24 (TRN 10): the dashboard filtered by months remaining has only the matching clinicians", async () => {
    const [soon, later] = [await person(), await person()];
    await enrol(soon, addMonths(day(0), -15));
    await enrol(later, addMonths(day(0), -5));
    const { records } = await ok(as("director", "get", "/cppe?maxMonthsRemaining=3"));
    expect(records.map((r: any) => r.clinicianId)).toContain(soon.id);
    expect(records.map((r: any) => r.clinicianId)).not.toContain(later.id);
    for (const r of records) expect(r.monthsRemaining).toBeLessThanOrEqual(3);
  });

  it("row 25 (TRN 10): no CPPE date for more than a month: compliance_training is alerted [days given by the test: Module 08]", async () => {
    const c = await person();
    await enrol(c, day(0));
    approveDays(c, []);
    expect(await toldOn("cppe_no_dates", TRAINING, c.name, [20, 28, 35, 36])).toEqual([35]);
  });

  /** On approved leave today, with a meeting with a director. */
  const absentWithMeeting = async () => {
    const [director, c] = [await staff("director"), await person()];
    await query(`INSERT INTO app_records (model, id, data) VALUES ('ClinicianLeaveEntry', gen_random_uuid()::text, $1::jsonb)`,
      [JSON.stringify({ clinician: c.id, leaveType: "annual", startDate: day(-1), endDate: day(1), approved: true })]);
    await sync(director, [meeting(0, [director, c])]);
    return { director, c };
  };

  it("row 26 (TRN 11): on approved leave with a meeting with a director that day: the director is told at 07:00 [leave: Module 03 until Module 08; calendar: mock]", async () => {
    const { director, c } = await absentWithMeeting();
    const callAt = async (hour: number) => {
      const time = Array.from({ length: 30 }, (_, h) => Date.parse(`${day(0)}T00:00:00Z`) + (h - 3) * 3_600_000).find((t) => ukDay(t) === day(0) && ukHour(t) === hour)!;
      const clock = jest.spyOn(Date, "now").mockReturnValue(time);
      try { await ok(cron("absence-notices", "get")); } finally { clock.mockRestore(); }
      return told("absence_meeting", director.email, c.name).length;
    };
    expect([await callAt(6), await callAt(7), await callAt(8)]).toEqual([0, 1, 1]);
    expect(mail.mock.calls.map((m: any) => m[0]).filter((m: any) => m.lines.some((l: string) => l.includes(c.name))).map((m: any) => m.email)).toEqual([director.email]);
  });

  it("row 27 (TRN 11): the same, but the sync has failed: no notice, and the failure is shown [calendar: mock]", async () => {
    const { director, c } = await absentWithMeeting();
    await sync(director, new CalendarError("Microsoft is not available"));
    expect(await ok(cron("absence-notices"))).toMatchObject({ calendarsNotRead: 1 });
    expect(told("absence_meeting", director.email, c.name)).toEqual([]);
    expect((await ok(as("director", "get", "/supervision-tracker"))).calendarSync.calendars).toEqual([expect.objectContaining({ supervisorId: director.id, status: "failed" })]);
  });

  it("row 28 (TRN 12): ops_manager and workforce cannot open a supervision document", async () => {
    const { _id } = await addSession(own, day(-1), { type: "remote", status: "attended" });
    const doc = await addOriginal(_id, "original");
    for (const role of ["ops_manager", "workforce"]) expect([role, (await as(role, "post", `/supervisions/${_id}/documents/${doc._id}/file-link`).send({})).status]).toEqual([role, 403]);
    expect(await openings(_id)).toEqual([]);
  });

  it("row 29 (TRN 12): a director opens a supervision document, and it is in the access log", async () => {
    const { _id } = await addSession(own, day(-1), { type: "remote", status: "attended" });
    const doc = await addOriginal(_id, "original");
    const { url } = await ok(as("director", "post", `/supervisions/${_id}/documents/${doc._id}/file-link`).send({}), 201);
    expect((await as("director", "get", `/api${url}`)).body.toString()).toBe(pdf("original").toString());
    expect(await openings(_id)).toEqual([{ user_id: uid.director, item: "original" }]);
  });

  it("row 30 (TRN 13): a clinician cannot open another clinician's reflection", async () => {
    const c = await person();
    const { _id } = await addSession(c, day(-1), { type: "remote", status: "attended" });
    await query(`UPDATE supervisions SET reflection_status = 'completed', reflection_text = 'Not yours', reflection_submitted_at = now() WHERE id = $1`, [_id]);
    for (const refused of [as("clinician", "get", `/supervisions/${_id}`), as("clinician", "post", `/supervisions/${_id}/reflection/file-link`).send({}), as("clinician", "get", `/clinicians/${c.id}/supervisions`)]) {
      const res = await refused;
      expect(res.status).toBe(403);
      expect(JSON.stringify(res.body)).not.toContain("Not yours");
    }
  });

  it("row 31 (TRN 12): a supervision record does not appear on the client screen by itself", async () => {
    const pcn = await (PCN as any).create({ name: "Acceptance PCN", activeClinicians: [own.id] });
    const url = `/api/clients/pcn/${pcn._id}/front-screen`;
    const screen = await ok(as("super_admin", "get", url));
    const { _id } = await addSession(own, day(-1), { status: "attended", notes: "INTERNAL-NOTE" });
    await addOriginal(_id, "INTERNAL");
    expect(await ok(as("super_admin", "get", url))).toEqual(screen);
  });

  it("row 32 (Module 01 AUTH 06): finance is refused by the training API", async () => {
    const id = own.id;
    const calls: [Method, string][] = [
      ...["/supervision-tracker", "/supervisions", "/supervisors", "/missed-log", "/competencies", "/cppe", "/mhra-alerts", "/resources", `/clinicians/${id}/supervisions`, `/clinicians/${id}/competencies`, `/clinicians/${id}/cppe`].map((url): [Method, string] => ["get", url]),
      ["post", `/clinicians/${id}/supervisions`], ["put", `/clinicians/${id}/cppe`], ["post", "/competencies"], ["post", "/mhra-alerts"], ["post", "/resources"],
    ];
    for (const [method, url] of calls) expect([method, url, (await as("finance", method, url)).status]).toEqual([method, url, 403]);
  });

  it("row 33 (TRN 16): super_admin cannot delete a locked original; it is archived instead", async () => {
    const { _id } = await addSession(own, day(-1), { type: "remote", status: "attended" });
    const doc = await addOriginal(_id, "original");
    const url = `/supervisions/${_id}/documents/${doc._id}`;
    const refused = await as("super_admin", "delete", url);
    expect([refused.status, refused.body.code]).toEqual([409, "DOCUMENT_LOCKED"]);
    expect((await ok(as("super_admin", "patch", `${url}/archive`).send({}))).document.archivedBy).toBe(uid.super_admin);
    expect((await query(`SELECT archived_at IS NOT NULL AS archived FROM supervision_documents WHERE id = $1`, [doc._id])).rows).toEqual([{ archived: true }]);
  });

  it("row 34 (TRN 16): with 100 clinicians the tracker and the CPPE dashboard load in under 1 second each", async () => {
    for (let i = 0; i < 100; i++) {
      const c = await person();
      await query(`INSERT INTO supervisions (clinician_id, supervisor_id, scheduled_date, type, status, rag_status)
        SELECT $1, $2, d::date, 'monthly', 'attended', 'green' FROM generate_series($3::date - 350, $3::date - 1, interval '1 month') d`, [c.id, uid.compliance_training, day(0)]);
      await query(`INSERT INTO cppe_records (clinician_id, enrolled, start_date, days_used_before) VALUES ($1, true, $2, 3) ON CONFLICT (clinician_id) DO UPDATE SET enrolled = true, start_date = $2, days_used_before = 3`, [c.id, day(-i)]);
    }
    for (const [url, list] of [["/supervision-tracker", "clinicians"], ["/cppe", "records"]]) {
      const start = performance.now();
      const body = await ok(as("director", "get", url));
      const ms = performance.now() - start;
      expect(body[list].length).toBeGreaterThanOrEqual(100);
      expect([url, ms < 1000 || Math.round(ms)]).toEqual([url, true]);
    }
  });
});
