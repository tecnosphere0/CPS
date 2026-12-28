import dotenv from "dotenv";
dotenv.config();
import { jest } from "@jest/globals";
import fs from "fs";
import http from "http";
import type { AddressInfo } from "net";
import path from "path";
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { query } from "../config/db.js";
import { CalendarError, CalendarMeeting, GraphCalendarClient, MockCalendarClient, calendarClient } from "../integrations/microsoft/microsoft.client.js";
import { syncCalendars } from "../integrations/microsoft/microsoft.sync.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import Clinician from "../models/Clinician.js";
import User from "../models/User.js";
import { ukDay, ukHour } from "../lib/clinicianCompliance.js";
import { confirmPastSessions, supervisionTracker } from "../lib/supervisionStatus.js";
import { ensureClinicianRow } from "../lib/syncClinicianStub.js";
import { sendTrainingNotices, type TrainingEvent } from "../lib/trainingNotices.js";
import { emailServiceDelegate } from "../utils/sendEmail.js";

/**
 * Module 07 / Step 5: past bookings that become green (TRN 01), the supervisors' calendars (TRN 02) and rule 20 (TRN 11).
 * Test data only: the calendars are made up here, nothing contacts Microsoft and no mail is sent.
 */
const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD required");

const V1 = "/api/v1/training";
const NOW = Date.now();
const day = (offset: number) => new Date(Date.parse(ukDay(NOW)) + offset * 86_400_000).toISOString().slice(0, 10);
const at = (offset: number) => Date.parse(`${day(offset)}T12:00:00Z`);

describe("Module 07 / Step 5: automatic confirmation, calendars and rule 20", () => {
  const saved = { cron: process.env.CRON_SECRET, driver: process.env.MICROSOFT_CALENDAR_DRIVER, mailboxes: process.env.MICROSOFT_CALENDAR_MAILBOXES };
  const tok: Record<string, string> = {};
  let mail: any;
  let compliance = "";
  let [n, calls] = [0, 0];

  const as = (role: string, method: "get" | "post" | "put" | "patch", url: string) =>
    request(app)[method](url.startsWith("/api") ? url : V1 + url).set("Authorization", `Bearer ${tok[role]}`).set("X-Forwarded-For", `10.12.${calls >> 8}.${calls++ & 255}`);
  const ok = async (sent: any, status = 200) => { const res = await sent; expect([res.status, res.status === status ? "" : res.body]).toEqual([status, ""]); return res.body; };
  const cron = (name: string, method: "get" | "post" = "post") => request(app)[method](`${V1}/cron/${name}`).set("Authorization", `Bearer ${process.env.CRON_SECRET}`);

  interface Person { id: string; email: string; name: string }
  const makeUser = async (role = "compliance_training"): Promise<Person> => {
    const email = `step5.${role}.${++n}.${NOW}@example.test`;
    const user = await (User as any).create({ fullName: `Step5 ${role} ${n}`, email, role, isActive: true });
    return { id: user._id, email, name: user.fullName };
  };
  const makeClinician = async (fields: any = {}): Promise<Person> => {
    const email = `step5.clinician.${++n}.${NOW}@example.test`;
    const c = await (Clinician as any).create({ fullName: `Calendar Clinician ${n}`, status: "active", email, ...fields });
    await ensureClinicianRow(c._id);
    return { id: c._id, email, name: c.fullName };
  };
  const book = async (c: Person, supervisor: Person | null, offset: number, fields: any = {}): Promise<string> => {
    const row = { clinician_id: c.id, supervisor_id: supervisor?.id ?? null, scheduled_date: day(offset), type: "monthly", status: "booked", rag_status: "amber", ...fields };
    return (await query(`INSERT INTO supervisions (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, Object.values(row))).rows[0].id;
  };
  const stored = async (id: string) => (await query(`SELECT status, rag_status, auto_confirmed_at IS NOT NULL AS auto FROM supervisions WHERE id = $1`, [id])).rows[0];
  const seen = async (id: string, role = "compliance_training") => (await ok(as(role, "get", `/supervisions/${id}`))).session;
  const tracked = async (c: Person) => (await supervisionTracker({ role: "director" }, ukDay(NOW))).find((r) => r.clinicianId === c.id);

  let event = 0;
  const meeting = (offset: number, people: Array<Person | string>, fields: Partial<CalendarMeeting> = {}): CalendarMeeting => ({
    eventId: `event-${++event}`, seriesId: null, startsAt: `${day(offset)}T10:00:00.000Z`, endsAt: `${day(offset)}T11:00:00.000Z`, cancelled: false,
    people: people.map((p) => (typeof p === "string" ? p : p.email)), ...fields,
  });
  /** One sync in which these calendars are read; an error is what reading gives. */
  const sync = async (...calendars: Array<[Person, CalendarMeeting[] | CalendarError]>) => {
    process.env.MICROSOFT_CALENDAR_MAILBOXES = calendars.map(([owner]) => owner.email.toUpperCase()).join(", ");
    const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
    try { return await syncCalendars(NOW, new MockCalendarClient(Object.fromEntries(calendars.map(([owner, c]) => [owner.email, c])))); } finally { quiet.mockRestore(); }
  };
  const meetingsOf = async (owner: Person) =>
    (await query(`SELECT clinician_id, day::text, event_id, series_id FROM calendar_meetings WHERE supervisor_id = $1 AND removed_at IS NULL ORDER BY day, clinician_id`, [owner.id])).rows;
  const mails = (kind: TrainingEvent, to: Person): string[][] => mail.mock.calls.map((c: any) => c[0]).filter((m: any) => m.event === kind && m.email === to.email).map((m: any) => m.lines);

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.CRON_SECRET = "cps_test_cron_secret_32_characters_ok_123";
    await setupTestDb();
    app.set("trust proxy", 1);
    for (const [role, name] of Object.entries({ super_admin: "superadmin", compliance_training: "training", workforce: "workforce", ops_manager: "ops", director: "director" })) {
      tok[role] = (await request(app).post("/api/auth/login").send({ email: `${name}@coreprescribing.co.uk`, password: testPassword })).body.token;
      expect(tok[role]).toBeTruthy();
    }
    compliance = (await makeUser()).email;
  });
  beforeEach(() => { mail = jest.spyOn(emailServiceDelegate, "sendTrainingNoticeEmail").mockImplementation(async () => {}); });
  afterEach(async () => {
    jest.restoreAllMocks();
    delete process.env.MICROSOFT_CALENDAR_DRIVER;
    const mine = `SELECT id FROM app_records WHERE model = 'Clinician' AND data->>'email' LIKE 'step5.%'`;
    await query(`DELETE FROM supervisor_calendar_sync`);
    await query(`DELETE FROM calendar_meetings`);
    await query(`DELETE FROM supervisions WHERE clinician_id::text IN (${mine})`);
    await query(`DELETE FROM app_records WHERE model = 'ClinicianLeaveEntry' AND data->>'clinician' IN (${mine})`);
    await query(`UPDATE app_records SET data = data || '{"status":"inactive"}' WHERE model = 'Clinician' AND data->>'email' LIKE 'step5.%'`);
  });
  afterAll(async () => {
    await query(`UPDATE users SET is_active = false WHERE email LIKE 'step5.%'`);
    for (const [name, value] of [["CRON_SECRET", saved.cron], ["MICROSOFT_CALENDAR_DRIVER", saved.driver], ["MICROSOFT_CALENDAR_MAILBOXES", saved.mailboxes]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await prisma.$disconnect();
  });

  describe("a past booking that was not cancelled is green (TRN 01, section 10 pt3)", () => {
    const confirm = (today = ukDay(NOW)) => confirmPastSessions({ headers: {}, method: "POST" } as any, today);

    it("REGRESSION: the day after, and marked as not confirmed by a person; missed, cancelled and today's stay as they are", async () => {
      const c = await makeClinician();
      const past = await book(c, null, -1);
      const today = await book(c, null, 0);
      const missed = await book(c, null, -2, { status: "missed", status_reason: "Test", rag_status: "red" });
      const cancelled = await book(c, null, -3, { status: "cancelled", status_reason: "Test", rag_status: null });
      const recorded = await book(c, null, -40, { status: "attended", rag_status: "green" });
      expect(await tracked(c)).toMatchObject({ ragStatus: "red", toConfirm: 1, autoConfirmed: 0 });
      await confirm();
      expect(await stored(past)).toEqual({ status: "attended", rag_status: "green", auto: true });
      expect(await stored(recorded)).toEqual({ status: "attended", rag_status: "green", auto: false });
      expect((await Promise.all([today, missed, cancelled].map(stored))).map((s) => s.status)).toEqual(["booked", "missed", "cancelled"]);
      expect(await tracked(c)).toMatchObject({ ragStatus: "green", ragFrom: { _id: past, autoConfirmed: true }, toConfirm: 0, autoConfirmed: 1 });
      expect(await confirm()).toBe(0);
    });

    it("the marker is shown to every role that sees the session, and the system's change is in the audit log", async () => {
      const c = await makeClinician();
      const id = await book(c, null, -1);
      await confirm();
      for (const role of ["compliance_training", "director", "workforce"]) expect(await seen(id, role)).toMatchObject({ status: "attended", ragStatus: "green", autoConfirmed: true });
      const [entry] = (await prisma.auditLog.findMany({ where: { action: "AUTO_CONFIRM_SUPERVISION", entityId: id } })) as any[];
      expect(entry.detail ?? JSON.stringify(entry)).toContain("Nobody has confirmed it");
    });

    it("a person confirms it, or says that it was missed; then the marker is gone and the missed log has it", async () => {
      const c = await makeClinician();
      const [a, b] = [await book(c, null, -1), await book(c, null, -2)];
      await confirm();
      await ok(as("compliance_training", "patch", `/supervisions/${a}/status`).send({ status: "attended" }));
      await ok(as("compliance_training", "patch", `/supervisions/${b}/status`).send({ status: "missed", statusReason: "Did not come" }));
      expect(await stored(a)).toEqual({ status: "attended", rag_status: "green", auto: false });
      expect(await stored(b)).toEqual({ status: "missed", rag_status: "red", auto: false });
      expect((await ok(as("director", "get", `/missed-log?clinician=${c.id}`))).entries).toMatchObject([{ sessionId: b, reason: "Did not come" }]);
      expect(await confirm()).toBe(0);
    });

    it("a colour changed by hand stays, and a session moved to a later day is a booking again", async () => {
      const c = await makeClinician();
      const [byHand, moved] = [await book(c, null, -1, { rag_status: "red", rag_manual: true }), await book(c, null, -2)];
      await confirm();
      expect(await stored(byHand)).toEqual({ status: "attended", rag_status: "red", auto: true });
      await ok(as("compliance_training", "put", `/supervisions/${moved}`).send({ scheduledDate: day(5) }));
      expect(await stored(moved)).toEqual({ status: "booked", rag_status: "amber", auto: false });
    });

    it("not for a session after the clinician's last day, and the database keeps the marker to attended sessions", async () => {
      const c = await makeClinician({ endDate: day(-5) });
      const id = await book(c, null, -2);
      await confirm();
      expect((await stored(id)).status).toBe("booked");
      await expect(query(`UPDATE supervisions SET auto_confirmed_at = now() WHERE id = $1`, [id])).rejects.toThrow("supervisions_auto_confirmed_check");
    });

    it("the daily job does it", async () => {
      const id = await book(await makeClinician(), null, -1);
      expect((await ok(cron("daily"))).autoConfirmed).toBeGreaterThanOrEqual(1);
      expect((await stored(id)).auto).toBe(true);
    });
  });

  describe("the sync (TRN 02)", () => {
    it("a meeting belongs to the clinician whose address is in it, each occurrence of a series apart, and no session comes of it", async () => {
      const [boss, c] = [await makeUser(), await makeClinician()];
      const series = [7, 14, 21].map((d) => meeting(d, [boss, c], { seriesId: "series-1" }));
      expect(await sync([boss, series])).toEqual({ connected: true, read: 1, failed: 0, unknown: 0 });
      expect((await meetingsOf(boss)).map((m: any) => [m.clinician_id, m.day, m.series_id])).toEqual([7, 14, 21].map((d) => [c.id, day(d), "series-1"]));
      expect((await query(`SELECT 1 FROM supervisions WHERE clinician_id = $1`, [c.id])).rows).toEqual([]);
      // The calendar alone gives no colour. The meeting is shown, so that somebody can record it.
      expect(await tracked(c)).toMatchObject({ ragStatus: null, nextSession: null, unrecordedMeeting: { day: day(7), supervisorId: boss.id } });
    });

    it("a client meeting, a meeting without a clinician and a cancelled one are not imported, and no subject is stored", async () => {
      const [boss, c] = [await makeUser(), await makeClinician()];
      await sync([boss, [meeting(1, [boss, c, "someone@practice.example"]), meeting(2, [boss, "someone@practice.example"]), meeting(3, [boss]), meeting(4, [boss, c], { cancelled: true })]]);
      expect(await meetingsOf(boss)).toEqual([]);
      expect((await query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'calendar_meetings' ORDER BY 1`)).rows.map((r: any) => r.column_name))
        .toEqual(["clinician_id", "day", "ends_at", "event_id", "removed_at", "series_id", "starts_at", "supervision_id", "supervisor_id"]);
    });

    it("an address that two clinicians have is not guessed", async () => {
      const [boss, c] = [await makeUser(), await makeClinician()];
      await (Clinician as any).create({ fullName: "Same address", status: "active", email: c.email });
      await sync([boss, [meeting(1, [boss, c])]]);
      expect(await meetingsOf(boss)).toEqual([]);
    });

    it("the day is the day in the UK", async () => {
      const [boss, c] = [await makeUser(), await makeClinician()];
      const client = new MockCalendarClient({ [boss.email]: [meeting(0, [boss, c], { startsAt: "2027-07-14T23:30:00.000Z", endsAt: "2027-07-15T00:30:00.000Z" })] });
      process.env.MICROSOFT_CALENDAR_MAILBOXES = boss.email;
      await syncCalendars(Date.parse("2027-07-10T12:00:00Z"), client);
      expect((await meetingsOf(boss)).map((m: any) => m.day)).toEqual(["2027-07-15"]);
    });

    it("it confirms a booking, and notices when the meeting is moved or cancelled; the booking itself stays", async () => {
      const [boss, c] = [await makeUser(), await makeClinician()];
      const [kept, moved, removed, alone] = [await book(c, boss, 5), await book(c, boss, 6), await book(c, boss, 7), await book(c, boss, 8)];
      const [m5, m6, m7] = [5, 6, 7].map((d) => meeting(d, [boss, c]));
      const states = async () => (await Promise.all([kept, moved, removed, alone].map((id) => seen(id, "workforce")))).map((s) => [s.calendarStatus, s.calendarDay]);
      expect((await states()).map(([status]) => status)).toEqual([null, null, null, null]);
      await sync([boss, [m5, m6, m7]]);
      expect((await states()).map(([status]) => status)).toEqual(["in_calendar", "in_calendar", "in_calendar", "not_found"]);
      await sync([boss, [m5, { ...m6, startsAt: `${day(20)}T10:00:00.000Z`, endsAt: `${day(20)}T11:00:00.000Z` }, { ...m7, cancelled: true }]]);
      expect(await states()).toEqual([["in_calendar", day(5)], ["moved", day(20)], ["removed", null], ["not_found", null]]);
      expect((await Promise.all([kept, moved, removed, alone].map(stored))).map((s) => [s.status, s.rag_status])).toEqual(Array(4).fill(["booked", "amber"]));
    });

    it("when it contradicts a past booking, a person decides; when a person has decided, that stays", async () => {
      const [boss, c] = [await makeUser(), await makeClinician()];
      const [held, plain, missed] = [await book(c, boss, -1), await book(c, boss, -2), await book(c, boss, -3, { status: "missed", status_reason: "Test", rag_status: "red" })];
      const [m1, m3] = [meeting(-1, [boss, c]), meeting(-3, [boss, c])];
      await sync([boss, [m1, m3]]);
      await sync([boss, [{ ...m1, cancelled: true }, m3]]);
      await confirmPastSessions({ headers: {} } as any, ukDay(NOW));
      expect(await stored(held)).toEqual({ status: "booked", rag_status: "amber", auto: false }); // was cancelled in the calendar
      expect(await stored(plain)).toEqual({ status: "attended", rag_status: "green", auto: true }); // was never in it
      expect(await stored(missed)).toEqual({ status: "missed", rag_status: "red", auto: false }); // is still in it
      expect(await tracked(c)).toMatchObject({ toConfirm: 1, lastSession: { _id: held, calendarStatus: "removed" } });
    });

    it("REGRESSION: when Microsoft cannot be reached the last status stays, the bookings are flagged and Compliance and Training is told once", async () => {
      const [boss, well, c, d] = [await makeUser(), await makeUser("director"), await makeClinician(), await makeClinician()];
      const past = await book(c, boss, -1);
      const next = await book(c, boss, 6);
      await book(d, well, 6);
      await sync([boss, [meeting(6, [boss, c])]], [well, []]);
      const outage = new CalendarError("Microsoft is not available (HTTP 503). The next sync tries again");
      for (let i = 0; i < 2; i++) expect(await sync([boss, outage], [well, []])).toMatchObject({ read: 1, failed: 1 });

      expect(await seen(next)).toMatchObject({ status: "booked", ragStatus: "amber", calendarStatus: "in_calendar", calendarFailed: true });
      expect(await tracked(c)).toMatchObject({ calendarFailed: true });
      expect(await tracked(d)).toMatchObject({ calendarFailed: false });
      await confirmPastSessions({ headers: {} } as any, ukDay(NOW));
      expect((await stored(past)).status).toBe("booked");

      const { calendarSync } = await ok(as("workforce", "get", "/supervision-tracker"));
      expect(calendarSync.calendars.find((s: any) => s.supervisorId === boss.id)).toMatchObject({
        supervisorName: boss.name, status: "failed", lastSuccessAt: expect.any(String), failedSince: expect.any(String), error: outage.message,
      });
      const training = { email: compliance } as Person;
      for (let i = 0; i < 2; i++) await sendTrainingNotices(NOW, ["calendar_sync_failed"]);
      expect(mails("calendar_sync_failed", training).filter((lines) => lines.some((l) => l.includes(boss.name) && l.includes("503")))).toHaveLength(1);

      await sync([boss, [meeting(6, [boss, c])]], [well, []]);
      expect(await seen(next)).toMatchObject({ calendarFailed: false });
      await confirmPastSessions({ headers: {} } as any, ukDay(NOW));
      expect((await stored(past)).auto).toBe(true);
    });

    it("only the calendars on the list are read; one that comes off it is forgotten", async () => {
      const [a, b, c] = [await makeUser(), await makeUser(), await makeClinician()];
      await sync([a, [meeting(1, [a, c])]], [b, [meeting(2, [b, c])]]);
      expect(await sync([a, [meeting(1, [a, c])]], [c, []])).toMatchObject({ read: 1, unknown: 1 }); // a clinician's own calendar is not read
      expect(await meetingsOf(a)).toHaveLength(1);
      expect(await meetingsOf(b)).toEqual([]);
      expect((await query(`SELECT supervisor_id FROM supervisor_calendar_sync`)).rows).toEqual([{ supervisor_id: a.id }]);
    });

    it("without a connection the job reads nothing and says so; every job needs the secret", async () => {
      expect(await ok(cron("calendar-sync"))).toEqual({ success: true, connected: false, read: 0, failed: 0, unknown: 0, notices: null });
      expect((await ok(as("director", "get", "/supervision-tracker"))).calendarSync).toEqual({ connected: false, calendars: [] });
      process.env.MICROSOFT_CALENDAR_DRIVER = "mock";
      const env = process.env.NODE_ENV;
      process.env.NODE_ENV = "production";
      try { expect(calendarClient()).toBeNull(); } finally { process.env.NODE_ENV = env; }
      for (const name of ["daily", "absence-notices", "calendar-sync"]) expect((await request(app).post(`${V1}/cron/${name}`)).status).toBe(401);
    });
  });

  describe("the client for Microsoft Graph, against a local server that answers as its documentation says", () => {
    let server: http.Server;
    let answers: Array<(req: http.IncomingMessage, res: http.ServerResponse) => void> = [];
    let asked: http.IncomingMessage[] = [];
    let waits: number[] = [];
    let base = "";
    const json = (status: number, body: object, headers: Record<string, string> = {}) => (_req: any, res: http.ServerResponse) => {
      res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
    };
    const item = (id: string, extra: object = {}) => ({
      id, start: { dateTime: "2027-01-12T10:00:00.0000000", timeZone: "UTC" }, end: { dateTime: "2027-01-12T11:00:00.0000000", timeZone: "UTC" },
      organizer: { emailAddress: { address: "Boss@example.test" } }, attendees: [{ type: "required", emailAddress: { address: "C@example.test" } }, { type: "resource", emailAddress: { address: "room@example.test" } }], ...extra,
    });
    const read = (credentials = { tenantId: "tenant", clientId: "client", clientSecret: "secret" }) =>
      new GraphCalendarClient(credentials, { loginUrl: `${base}/login`, graphUrl: `${base}/v1.0`, wait: async (ms) => waits.push(ms) })
        .meetings("boss@example.test", "2027-01-01T00:00:00.000Z", "2027-02-01T00:00:00.000Z");
    const TOKEN = json(200, { access_token: "the-token", expires_in: 3600 });

    beforeAll(async () => {
      server = http.createServer((req, res) => { asked.push(req); (answers.shift() ?? json(500, {}))(req, res); });
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    beforeEach(() => { [answers, asked, waits] = [[], [], []]; });
    afterAll(() => new Promise((done) => server.close(done)));

    it("reads every page, in UTC, and takes rooms out", async () => {
      answers = [TOKEN, json(200, { value: [item("a", { seriesMasterId: "s" })], "@odata.nextLink": `${base}/v1.0/next?page=2` }), json(200, { value: [item("b", { isCancelled: true })] })];
      const one = { seriesId: "s", startsAt: "2027-01-12T10:00:00.000Z", endsAt: "2027-01-12T11:00:00.000Z", cancelled: false, people: ["boss@example.test", "c@example.test"] };
      expect(await read()).toEqual([{ ...one, eventId: "a" }, { ...one, eventId: "b", seriesId: null, cancelled: true }]);
      expect(asked.map((r) => r.method)).toEqual(["POST", "GET", "GET"]); // it only reads: the one POST asks for the token
      expect(asked[1].url).toContain("/v1.0/users/boss%40example.test/calendarView?startDateTime=2027-01-01");
      expect(asked[1].url).not.toContain("subject");
      expect(asked[1].headers).toMatchObject({ authorization: "Bearer the-token", prefer: expect.stringContaining(`outlook.timezone="UTC"`) });
    });

    it("after a limit it waits as long as Microsoft says, and otherwise longer each time", async () => {
      answers = [TOKEN, json(429, {}, { "retry-after": "7" }), json(503, {}), json(200, { value: [] })];
      expect(await read()).toEqual([]);
      expect(waits).toEqual([7000, 2000]);
    });

    it("gives up after four attempts, or when the wait is too long, with a message that can be shown", async () => {
      answers = [TOKEN, ...Array(4).fill(json(503, {}))];
      await expect(read()).rejects.toThrow("Microsoft is not available (HTTP 503)");
      expect(asked).toHaveLength(5);
      answers = [TOKEN, json(429, {}, { "retry-after": "600" })];
      await expect(read()).rejects.toThrow("Microsoft is limiting our requests");
    });

    it.each([
      ["no permission",        [TOKEN, json(403, { error: { message: "SECRET" } })],  "refused access to this calendar (HTTP 403)"],
      ["an unknown mailbox",   [TOKEN, json(404, {})],                                "does not know this mailbox"],
      ["a wrong secret",       [json(401, { error_description: "SECRET" })],          "refused the connection (HTTP 401)"],
      ["an unreadable answer", [TOKEN, json(200, { nothing: true })],                 "could not be read"],
    ])("%s is not tried again", async (_what, given, message) => {
      const count = given.length;
      answers = [...given];
      await expect(read()).rejects.toThrow(message);
      expect(asked).toHaveLength(count);
    });

    it("sends the token to Microsoft only, and asks for nothing without credentials", async () => {
      answers = [TOKEN, json(200, { value: [], "@odata.nextLink": "http://127.0.0.1:1/elsewhere" })];
      await expect(read()).rejects.toThrow("could not be read");
      asked = [];
      await expect(read({ tenantId: "", clientId: "", clientSecret: "" })).rejects.toThrow("not set up");
      expect(asked).toEqual([]);
    });
  });

  describe("rule 20: a clinician is absent on the day of a meeting (TRN 11)", () => {
    const JOB = "absence-notices";
    const absent = (c: Person, leaveType: string, from = 0, to = from, extra: any = {}) =>
      query(`INSERT INTO app_records (model, id, data) VALUES ('ClinicianLeaveEntry', gen_random_uuid()::text, $1::jsonb)`,
        [JSON.stringify({ clinician: c.id, leaveType, startDate: day(from), endDate: day(to), approved: true, ...extra })]);
    const told = (owner: Person, c: Person) => mails("absence_meeting", owner).filter((lines) => lines.some((l) => l.includes(c.name)));
    const inApp = async (model: string, owner: Person, c: Person) =>
      (await query(`SELECT data FROM app_records WHERE model = $1 AND data->>'clinicianId' = $2 AND (data->>'userId' = $3 OR data->>'ownerId' = $3)`, [model, c.id, owner.id])).rows.map((r: any) => r.data);

    it("REGRESSION: only the owner of the meeting is told, for annual leave as for sickness, and nobody else is", async () => {
      const opsLead = await makeUser("ops_manager");
      const [director, supervisor] = [await makeUser("director"), await makeUser()];
      const [onLeave, sick] = [await makeClinician({ opsLead: opsLead.id, supervisor: supervisor.id }), await makeClinician({ opsLead: opsLead.id, supervisor: supervisor.id })];
      await absent(onLeave, "annual", -2, 3);
      await absent(sick, "sick");
      await sync([director, [meeting(0, [director, onLeave])]], [supervisor, [meeting(0, [supervisor, sick])]]);
      expect(await ok(cron(JOB))).toMatchObject({ success: true, absencesKnown: true, calendarsNotRead: 0 });
      expect([told(director, onLeave), told(supervisor, sick)].map((m) => m.length)).toEqual([1, 1]);
      expect(told(director, onLeave)[0]).toEqual([expect.stringMatching(/^Calendar Clinician \d+: absent on /)]); // not why
      const everyone = mail.mock.calls.map((c: any) => c[0]).filter((m: any) => m.lines.some((l: string) => [onLeave, sick].some((c) => l.includes(c.name))));
      expect(everyone.map((m: any) => m.email).sort()).toEqual([director.email, supervisor.email].sort());
      for (const model of ["notification", "action_item"]) {
        expect(await inApp(model, director, onLeave)).toHaveLength(1);
        for (const other of [opsLead, supervisor]) expect(await inApp(model, other, onLeave)).toEqual([]);
      }
      await ok(cron(JOB));
      expect(told(director, onLeave)).toHaveLength(1);
    });

    it("nothing without a meeting that day, without approval, after the leave, or for a session a person cancelled", async () => {
      const [boss, ...people] = [await makeUser(), await makeClinician(), await makeClinician(), await makeClinician(), await makeClinician()];
      const [otherDay, waiting, back, cancelled] = people;
      for (const c of [otherDay, cancelled]) await absent(c, "annual");
      await absent(waiting, "annual", 0, 0, { approved: false });
      await absent(back, "sick", -3, -1);
      await book(cancelled, boss, 0, { status: "cancelled", status_reason: "Known", rag_status: null });
      await sync([boss, [meeting(1, [boss, otherDay]), ...[waiting, back, cancelled].map((c) => meeting(0, [boss, c]))]]);
      await ok(cron(JOB));
      for (const c of people) expect(told(boss, c)).toEqual([]);
    });

    it("when the sync of their calendar has failed there is no notice, and the job says so", async () => {
      const [boss, c] = [await makeUser("director"), await makeClinician()];
      await absent(c, "annual");
      await book(c, boss, 0);
      await sync([boss, [meeting(0, [boss, c])]]);
      await sync([boss, new CalendarError("Microsoft is not available")]);
      expect(await ok(cron(JOB))).toMatchObject({ calendarsNotRead: 1 });
      expect(told(boss, c)).toEqual([]);
      await sync([boss, [meeting(0, [boss, c])]]);
      await ok(cron(JOB));
      expect(told(boss, c)).toHaveLength(1);
    });

    it("at 07:00 UK time and not at 06:00, in winter and in summer; the job at 06:00 leaves it out", async () => {
      const crons = JSON.parse(fs.readFileSync(path.join(process.cwd(), "vercel.json"), "utf8")).crons.filter((c: any) => c.path.endsWith(JOB)).map((c: any) => c.schedule).sort();
      expect(crons).toEqual(["0 6 * * *", "0 7 * * *"]);
      expect(["2027-01-15T06:00:00Z", "2027-01-15T07:00:00Z", "2027-07-15T06:00:00Z"].map((t) => ukHour(Date.parse(t)))).toEqual([6, 7, 7]);
      const [boss, c] = [await makeUser(), await makeClinician()];
      await absent(c, "annual");
      await book(c, boss, 0); // not connected to a calendar: the booking recorded here counts
      await ok(cron("daily"));
      expect(told(boss, c)).toEqual([]);
      const call = async (hour: number) => {
        const time = Array.from({ length: 30 }, (_, h) => Date.parse(`${day(0)}T00:00:00Z`) + (h - 3) * 3_600_000).find((t) => ukDay(t) === day(0) && ukHour(t) === hour)!;
        const clock = jest.spyOn(Date, "now").mockReturnValue(time);
        try { return await ok(cron(JOB, "get")); } finally { clock.mockRestore(); }
      };
      expect((await call(6)).skipped).toContain("07:00");
      expect(told(boss, c)).toEqual([]);
      expect((await call(7)).skipped).toBeUndefined();
      expect(told(boss, c)).toHaveLength(1);
    });

    it("REGRESSION: an absence recorded for today is told at once, to the owner of the meeting only; one for later waits for its day", async () => {
      const [boss, today, later] = [await makeUser(), await makeClinician(), await makeClinician()];
      for (const [c, offset] of [[today, 0], [later, 1]] as const) await book(c, boss, offset);
      const add = (c: Person, leaveType: string, offset: number) => ok(as("super_admin", "post", `/api/clinicians/${c.id}/leave`).send({ leaveType, startDate: day(offset), endDate: day(offset) }), 201);
      await add(today, "sick", 0);
      await add(later, "annual", 1);
      expect([today, later].map((c) => told(boss, c).length)).toEqual([1, 0]);
      expect((await query(`SELECT DISTINCT data->>'userId' AS id FROM app_records WHERE model = 'notification' AND data->>'clinicianId' = $1`, [today.id])).rows).toEqual([{ id: boss.id }]);
      await sendTrainingNotices(at(1), ["absence_meeting"]);
      expect([today, later].map((c) => told(boss, c).length)).toEqual([1, 1]);
    });

    it("a mail server that is down does not stop the leave; the notification is there, and the email follows once", async () => {
      const [boss, c] = [await makeUser(), await makeClinician()];
      await book(c, boss, 0);
      const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
      mail.mockImplementation(async () => { throw new Error("down"); });
      await ok(as("super_admin", "post", `/api/clinicians/${c.id}/leave`).send({ leaveType: "sick", startDate: day(0), endDate: day(0) }), 201);
      quiet.mockRestore();
      expect(await inApp("notification", boss, c)).toHaveLength(1);
      mail.mockClear();
      mail.mockImplementation(async () => {});
      for (let i = 0; i < 2; i++) await ok(cron(JOB));
      expect(told(boss, c)).toHaveLength(1);
      for (const model of ["notification", "action_item"]) expect(await inApp(model, boss, c)).toHaveLength(1);
    });
  });
});
