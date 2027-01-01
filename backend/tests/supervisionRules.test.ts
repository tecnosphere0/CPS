import dotenv from "dotenv";
dotenv.config();
import { jest } from "@jest/globals";
import fs from "fs";
import pkg from "pg";
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { query } from "../config/db.js";
import { REQUIRED_FORM_ANSWERS } from "../config/trainingConfig.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import Clinician from "../models/Clinician.js";
import { ukDay } from "../lib/clinicianCompliance.js";
import { leaveModule } from "../lib/leaveModule.js";
import { lastEndedMonth, recordEmptyMonths, supervisionTracker } from "../lib/supervisionStatus.js";
import { ensureClinicianRow } from "../lib/syncClinicianStub.js";
import { emailServiceDelegate } from "../utils/sendEmail.js";

/**
 * Module 07 / Step 3: the rules of supervision (TRN 01), the missed log (TRN 08), the monthly form (TRN 03) and the
 * assessment of competencies (TRN 04). Test data only: no real clinicians or clinical cases.
 */
const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD required");

const EMAILS: Record<string, string> = {
  super_admin: "superadmin", director: "director", ops_manager: "ops", finance: "finance",
  compliance_training: "training", workforce: "workforce", clinician: "clinician",
};
const DIRECTOR = { role: "director" };
const inDays = (offset: number) => new Date(Date.parse(ukDay()) + offset * 86_400_000).toISOString().slice(0, 10);

describe("Module 07 / Step 3: supervision rules", () => {
  const tok: Record<string, string> = {};
  const uid: Record<string, string> = {};
  let supervisorName = "";
  let calls = 0;
  const as = (role: string, method: "get" | "post" | "put" | "patch" | "delete", url: string) =>
    // Every request comes from another address, so that the request limit does not stop the tests.
    request(app)[method](`/api/v1/training${url}`).set("Authorization", `Bearer ${tok[role]}`).set("X-Forwarded-For", `10.9.${calls >> 8}.${calls++ & 255}`);
  const ok = async (sent: any, status = 200) => {
    const res = await sent;
    expect([res.status, res.status === status ? "" : res.body]).toEqual([status, ""]);
    return res.body;
  };
  const newClinician = async (fullName: string, extra: any = {}): Promise<string> =>
    (await (Clinician as any).create({ fullName, status: "active", opsLead: uid.ops_manager, supervisor: uid.compliance_training, ...extra }))._id;
  const add = async (clinician: string, scheduledDate: string, status: string, extra: any = {}) =>
    (await ok(as("compliance_training", "post", `/clinicians/${clinician}/supervisions`)
      .send({ scheduledDate, type: "monthly", status, ...(["missed", "cancelled"].includes(status) && { statusReason: "Test" }), ...extra }), 201)).session;
  const mark = (sessionId: string, status: string, statusReason?: string) =>
    as("compliance_training", "patch", `/supervisions/${sessionId}/status`).send({ status, statusReason });
  const sessionsOf = async (clinician: string) => (await ok(as("director", "get", `/clinicians/${clinician}/supervisions`))).sessions;
  /** What the tracker says of one clinician. */
  const tracked = async (clinician: string, role = "director") =>
    (await ok(as(role, "get", "/supervision-tracker"))).clinicians.find((c: any) => c.clinicianId === clinician);
  const trackedOn = async (clinician: string, today: string) => (await supervisionTracker(DIRECTOR, today)).find((c) => c.clinicianId === clinician);
  const audits = (action: string, entityId: string) => prisma.auditLog.findMany({ where: { action, entityId }, orderBy: { createdAt: "desc" } }) as Promise<any[]>;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
    await setupTestDb();
    await query(`DELETE FROM supervision_months_checked`);
    app.set("trust proxy", 1); // for X-Forwarded-For, see `as`
    for (const [role, name] of Object.entries(EMAILS)) {
      const email = `${name}@coreprescribing.co.uk`;
      tok[role] = (await request(app).post("/api/auth/login").send({ email, password: testPassword })).body.token;
      expect(tok[role]).toBeTruthy();
      uid[role] = (await prisma.user.findFirst({ where: { email } }))!.id;
    }
    supervisorName = (await query(`SELECT full_name FROM users WHERE id = $1`, [uid.compliance_training])).rows[0].full_name;
  });
  afterAll(async () => { await prisma.$disconnect(); });

  // The day is given, so that no test depends on where in the month it runs.
  describe("the colour of a clinician is that of their session of this month (TRN 01, TRN 02)", () => {
    const TODAY = "2026-11-18";
    const now = async (clinician: string) => (await trackedOn(clinician, TODAY))!;

    it.each([["attended", "green"], ["booked", "amber"], ["missed", "red"]])("%s is %s, in that month only", async (status, colour) => {
      const c = await newClinician(`Tracker ${status}`);
      const session = await add(c, "2026-11-10", status);
      expect(await now(c)).toMatchObject({ ragStatus: colour, ragFrom: { _id: session._id, scheduledDate: "2026-11-10", status }, lastSession: { _id: session._id } });
      for (const otherMonth of ["2026-10-31", "2026-12-01"]) expect(await trackedOn(c, otherMonth)).toMatchObject({ ragStatus: null, ragFrom: null });
      for (const sameMonth of ["2026-11-01", "2026-11-30"]) expect((await trackedOn(c, sameMonth))!.ragStatus).toBe(colour);
    });

    it.each(["attended", "missed"])("REGRESSION acceptance row 1: with an earlier month %s, a session booked for next week is amber", async (earlier) => {
      const c = await newClinician(`Tracker history ${earlier}`);
      await add(c, "2026-10-14", earlier);
      expect(await now(c)).toMatchObject({ ragStatus: null, lastSession: { scheduledDate: "2026-10-14" } });
      const next = await add(c, "2026-11-25", "booked");
      expect(await now(c)).toMatchObject({ ragStatus: "amber", ragFrom: { _id: next._id }, nextSession: { _id: next._id, scheduledDate: "2026-11-25" } });
    });

    it("the month is that of the UK: 23:30 UTC on 30 June is July", async () => {
      const c = await newClinician("Tracker clock");
      await add(c, "2026-06-20", "attended");
      await add(c, "2026-07-10", "booked");
      const colourAt = async (time: string) => (await trackedOn(c, ukDay(Date.parse(time))))!.ragStatus;
      expect([await colourAt("2026-06-30T22:30:00Z"), await colourAt("2026-06-30T23:30:00Z")]).toEqual(["green", "amber"]);
    });

    it("cancelled is neutral: it does not count, and alone it gives no colour", async () => {
      const c = await newClinician("Tracker cancelled");
      const cancelled = await add(c, "2026-11-16", "cancelled");
      expect(await now(c)).toMatchObject({ ragStatus: null, ragFrom: null, lastSession: { _id: cancelled._id, status: "cancelled", ragStatus: null } });
      await add(c, "2026-11-04", "missed");
      expect((await now(c)).ragStatus).toBe("red");
    });

    it("more than one session in the month: held counts before booked, and booked before missed, whatever was entered last", async () => {
      const c = await newClinician("Tracker several");
      await add(c, "2026-11-04", "missed");
      expect((await now(c)).ragStatus).toBe("red");
      const again = await add(c, "2026-11-12", "booked"); // booked again after the missed one
      expect((await now(c)).ragStatus).toBe("amber");
      await ok(mark(again._id, "attended"));
      await add(c, "2026-11-27", "booked"); // one more does not take the green away
      expect(await now(c)).toMatchObject({ ragStatus: "green", ragFrom: { _id: again._id } });
      await add(c, "2026-11-02", "missed");
      expect((await now(c)).ragStatus).toBe("green");
    });

    it("a booking of a later month is the next session and gives no colour yet", async () => {
      const c = await newClinician("Tracker later");
      const next = await add(c, "2026-12-02", "booked");
      expect(await now(c)).toMatchObject({ ragStatus: null, nextSession: { _id: next._id }, lastSession: null, toConfirm: 0 });
      expect((await trackedOn(c, "2026-12-01"))!.ragStatus).toBe("amber");
    });

    it("a booked session whose day has passed stays amber until the job (section 10 pt3) or a person marks it", async () => {
      const c = await newClinician("Tracker unconfirmed");
      const past = await add(c, "2026-11-17", "booked");
      expect(await now(c)).toMatchObject({ ragStatus: "amber", toConfirm: 1, nextSession: null, lastSession: { _id: past._id, status: "booked", ragStatus: "amber" } });
      await ok(mark(past._id, "attended"));
      expect(await now(c)).toMatchObject({ ragStatus: "green", toConfirm: 0 });
    });

    it("a colour set by hand counts instead of the status, over a booking, until a later session is held or it is taken away", async () => {
      const c = await newClinician("Tracker manual");
      const session = await add(c, "2026-11-06", "cancelled");
      await ok(as("workforce", "patch", `/supervisions/${session._id}/rag`).send({ ragStatus: "red", reason: "Third time" }));
      expect(await now(c)).toMatchObject({ ragStatus: "red", ragFrom: { _id: session._id, ragManual: true } });
      const next = await add(c, "2026-11-13", "booked");
      expect((await now(c)).ragStatus).toBe("red");
      await ok(mark(next._id, "attended"));
      expect(await now(c)).toMatchObject({ ragStatus: "green", ragFrom: { _id: next._id, ragManual: false } });
      await ok(as("compliance_training", "patch", `/supervisions/${next._id}/rag`).send({ ragStatus: "amber", reason: "Half of it" }));
      expect((await now(c)).ragStatus).toBe("amber");
      await ok(as("compliance_training", "patch", `/supervisions/${next._id}/status`).send({ status: "attended", resetRag: true }));
      expect((await now(c)).ragStatus).toBe("green");
    });

    it("REGRESSION: entries of the log from before Module 07 give no colour and are named as what they are, not as nothing", async () => {
      const c = await newClinician("Tracker old log");
      await ensureClinicianRow(c);
      for (const date of ["2026-11-05", "2026-09-05"]) await query(`INSERT INTO supervisions (clinician_id, scheduled_date, rag_status, rag_manual) VALUES ($1, $2, 'red', true)`, [c, date]);
      expect(await sessionsOf(c)).toHaveLength(2);
      expect(await now(c)).toMatchObject({ ragStatus: null, ragFrom: null, lastSession: null, olderEntries: { count: 2, last: "2026-11-05" } });
      const without = await newClinician("Tracker no log");
      expect((await now(without)).olderEntries).toBeNull();
    });

    it("it has every current clinician, for an ops_manager their own staff, and nothing that was written", async () => {
      const theirs = await newClinician("Tracker other staff", { opsLead: uid.super_admin });
      const left = await newClinician("Tracker left", { status: "inactive" });
      const c = await newClinician("Tracker private");
      await add(c, inDays(-1), "missed", { notes: "PRIVATE-NOTE", statusReason: "PRIVATE-REASON" });
      for (const role of ["super_admin", "compliance_training", "director", "workforce"]) {
        expect((await tracked(theirs, role)).clinicianName).toBe("Tracker other staff");
        expect(await tracked(left, role)).toBeUndefined();
      }
      expect(await tracked(theirs, "ops_manager")).toBeUndefined();
      expect((await tracked(c, "ops_manager")).supervisorName).toBe(supervisorName);
      expect(JSON.stringify(await tracked(c, "super_admin"))).not.toMatch(/PRIVATE/);
    });
  });

  describe("a month that ended without a session (TRN 01, TRN 08)", () => {
    const DEC_1 = "2026-12-01";
    const longServing = { startDate: "2020-01-01" };
    const run = (today: string) => recordEmptyMonths({ headers: {} } as any, today);
    const months = async (clinician: string) =>
      (await query(`SELECT to_char(empty_month, 'YYYY-MM') AS month, status, rag_status, status_reason, supervisor_id FROM supervisions WHERE clinician_id = $1 AND empty_month IS NOT NULL ORDER BY 1`, [clinician])).rows;
    /** A clinician who had no supervision in November 2026, and the row that says so. */
    const without = async (name: string) => {
      const c = await newClinician(name, longServing);
      await run(DEC_1);
      const sessions = await sessionsOf(c);
      expect(sessions).toHaveLength(1);
      return { c, row: sessions[0] };
    };
    const log = async (filter = "") => (await ok(as("director", "get", `/missed-log${filter}`))).entries;
    const inLog = async (sessionId: string, filter = "") => (await log(filter)).find((e: any) => e.sessionId === sessionId);

    it("the month that ended last follows the day in the UK, over a year end and a leap year", () => {
      expect(lastEndedMonth("2026-12-01")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
      expect(lastEndedMonth("2026-12-31")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
      expect(lastEndedMonth("2027-01-01")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
      expect(lastEndedMonth("2028-03-01")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
      // 23:30 UTC on 30 June is already July in the UK; 23:30 UTC on 30 November is not yet December.
      expect(lastEndedMonth(ukDay(Date.parse("2026-06-30T23:30:00Z"))).from).toBe("2026-06-01");
      expect(lastEndedMonth(ukDay(Date.parse("2026-11-30T23:30:00Z"))).from).toBe("2026-10-01");
    });

    it("is red, with an entry in the missed log, for whoever was in service all month and for nobody else", async () => {
      const marked: Record<string, any> = {
        "In service": longServing,
        "No start date held": {},
        "Started on the first day": { startDate: "2026-11-01" },
        "Leaves later": { ...longServing, endDate: "2026-12-10" },
        "Started, onboarding still open": { status: "onboarding", startDate: "2026-10-01" },
        "Session the day before": longServing,
        "Session the day after": longServing,
      };
      const spared: Record<string, any> = {
        "Not started": { startDate: "2026-12-15" },
        "Not started, no date": { status: "onboarding" },
        "Started during the month": { startDate: "2026-11-02" },
        "Ended before": { ...longServing, endDate: "2026-10-31" },
        "Ended during the month": { ...longServing, endDate: "2026-11-29" },
        "Inactive": { ...longServing, status: "inactive" },
        "Session on the first day": longServing,
        "Session on the last day": longServing,
        "Session still booked": longServing,
        "Session cancelled": longServing,
        "Remote session": longServing,
        "Entry of the earlier log": longServing,
      };
      const ids: Record<string, string> = {};
      for (const [name, extra] of Object.entries({ ...marked, ...spared })) ids[name] = await newClinician(name, extra);
      await add(ids["Session the day before"], "2026-10-31", "attended");
      await add(ids["Session the day after"], "2026-12-01", "attended");
      await add(ids["Session on the first day"], "2026-11-01", "attended");
      await add(ids["Session on the last day"], "2026-11-30", "missed");
      await add(ids["Session still booked"], "2026-11-12", "booked");
      await add(ids["Session cancelled"], "2026-11-12", "cancelled");
      await add(ids["Remote session"], "2026-11-12", "attended", { type: "remote" });
      await ensureClinicianRow(ids["Entry of the earlier log"]);
      await query(`INSERT INTO supervisions (clinician_id, scheduled_date, rag_status) VALUES ($1, '2026-11-12', 'red')`, [ids["Entry of the earlier log"]]);

      expect(await run(DEC_1)).toMatchObject({ month: "2026-11", leaveChecked: false });
      for (const name of Object.keys(marked)) {
        expect([name, await months(ids[name])]).toEqual([name, [{
          month: "2026-11", status: "missed", rag_status: "red", supervisor_id: uid.compliance_training,
          status_reason: "No supervision was recorded in November 2026. Leave was not checked.",
        }]]);
      }
      for (const name of Object.keys(spared)) expect([name, await months(ids[name])]).toEqual([name, []]);
      const inTheLog = (await log("?month=2026-11")).filter((e: any) => e.emptyMonth).map((e: any) => e.clinicianName);
      expect(inTheLog).toEqual(expect.arrayContaining(Object.keys(marked)));
      for (const name of Object.keys(spared)) expect(inTheLog).not.toContain(name);
      for (const name of ["Not started", "Started during the month", "Ended during the month"]) expect([name, (await trackedOn(ids[name], "2026-11-29"))?.ragStatus]).toEqual([name, null]);

      expect(await run("2026-12-31")).toMatchObject({ month: "2026-11", marked: 0 }); // again, any day of December
      await run("2027-01-01");
      expect((await months(ids["In service"])).map((m: any) => m.month)).toEqual(["2026-11", "2026-12"]);
      expect((await months(ids["Session the day after"])).map((m: any) => m.month)).toEqual(["2026-11"]);
    });

    it("leave of the whole month excuses it, once Module 08 can say so", async () => {
      expect(await leaveModule.absentThroughout(["x"], "2026-11-01", "2026-11-30")).toBeNull(); // the stub: not known
      const [away, here] = [await newClinician("On leave", longServing), await newClinician("Not on leave", longServing)];
      const spy = jest.spyOn(leaveModule, "absentThroughout").mockResolvedValue([away]);
      try {
        expect(await run(DEC_1)).toMatchObject({ leaveChecked: true });
        expect(spy).toHaveBeenCalledWith(expect.arrayContaining([away, here]), "2026-11-01", "2026-11-30");
      } finally { spy.mockRestore(); }
      expect(await months(away)).toEqual([]);
      expect((await months(here))[0].status_reason).toBe("No supervision was recorded in November 2026.");
    });

    it("shows as a month without a date in the list, the log and the tracker, and can be rebooked", async () => {
      const { c, row } = await without("Shown");
      expect(row).toMatchObject({ emptyMonth: "2026-11", scheduledDate: null, type: "monthly", status: "missed", ragStatus: "red", ragManual: false });
      expect(await inLog(row._id)).toMatchObject({ emptyMonth: "2026-11", date: null, status: "missed", rebooking: "needs_rebooking", supervisorName });
      expect(await inLog(row._id, "?month=2026-11")).toBeTruthy();
      expect(await inLog(row._id, "?month=2026-12")).toBeUndefined();
      expect(await trackedOn(c, DEC_1)).toMatchObject({ ragStatus: "red", ragFrom: { _id: row._id, emptyMonth: "2026-11", scheduledDate: null } });
      expect((await trackedOn(c, "2027-01-01"))!.ragStatus).toBeNull(); // it is history by then; the job marks December itself
      const total = async (filter: string) => (await ok(as("director", "get", `/supervisions?clinician=${c}&${filter}`))).total;
      expect([await total("from=2026-11-30"), await total("to=2026-11-29")]).toEqual([1, 0]); // it is known on the last day of the month

      const next = await add(c, "2026-12-03", "booked");
      expect((await trackedOn(c, DEC_1))!.ragStatus).toBe("amber"); // the new month has its session
      await ok(mark(next._id, "attended"));
      expect((await trackedOn(c, "2026-12-03"))!.ragStatus).toBe("green");
      const link = (from: string, to: string) => as("compliance_training", "put", `/missed-log/${from}/rebooking`).send({ rebookedSessionId: to });
      await ok(link(row._id, next._id));
      expect(await inLog(row._id)).toMatchObject({ rebooking: "rebooked", rebookedSessionId: next._id });
      const other = await add(c, "2026-12-04", "missed");
      expect((await link(other._id, row._id)).status).toBe(400); // a month is not a new session
      const [entry] = await audits("RECORD_EMPTY_SUPERVISION_MONTH", row._id);
      expect(entry).toMatchObject({ userId: null, after: { emptyMonth: "2026-11-01", status: "missed", ragStatus: "red" } });
    });

    it("a session entered late takes it away, and it is back when that session is moved to another month", async () => {
      const { c, row } = await without("Entered late");
      const late = await add(c, "2026-11-20", "attended");
      expect(await inLog(row._id)).toBeUndefined();
      expect((await sessionsOf(c)).map((s: any) => s._id)).toEqual([late._id]);
      expect((await trackedOn(c, DEC_1))!.ragStatus).toBeNull();
      await ok(as("compliance_training", "put", `/supervisions/${late._id}`).send({ scheduledDate: "2026-10-20" }));
      expect(await inLog(row._id)).toBeTruthy();
      expect((await trackedOn(c, DEC_1))!.ragStatus).toBe("red");
    });

    it("a corrected start or end date takes it away", async () => {
      const { c, row } = await without("Corrected dates");
      for (const dates of [{ startDate: "2026-11-15" }, { startDate: "2020-01-01", endDate: "2026-11-15" }]) {
        await (Clinician as any).findByIdAndUpdate(c, dates);
        expect(await inLog(row._id)).toBeUndefined();
        expect(await sessionsOf(c)).toEqual([]);
      }
      await (Clinician as any).findByIdAndUpdate(c, { startDate: "2020-01-01", endDate: null });
      expect(await inLog(row._id)).toBeTruthy();
    });

    it("a person can cancel it with a reason or change its colour, but it never becomes a session", async () => {
      const { c, row } = await without("By hand");
      const manage = (method: any, url: string, body: any = {}) => as("super_admin", method, `/supervisions/${row._id}${url}`).send(body);
      for (const status of ["attended", "booked"]) expect((await mark(row._id, status)).status).toBe(409);
      for (const body of [{ scheduledDate: "2026-11-10" }, { type: "remote" }]) expect((await manage("put", "", body)).status).toBe(409);
      expect((await manage("post", "/form")).status).toBe(409);
      const upload = as("super_admin", "post", `/supervisions/${row._id}/documents`).attach("file", Buffer.from("%PDF-1.4 x"), { filename: "o.pdf", contentType: "application/pdf" });
      expect((await upload).status).toBe(409);
      expect((await manage("delete", "")).status).toBe(409);

      await ok(as("workforce", "patch", `/supervisions/${row._id}/rag`).send({ ragStatus: "amber", reason: "Agreed with the clinician" }));
      expect((await trackedOn(c, DEC_1))!.ragStatus).toBe("amber");
      expect((await mark(row._id, "cancelled")).status).toBe(400); // no reason
      await ok(mark(row._id, "cancelled", "On leave all month"));
      expect((await trackedOn(c, DEC_1))!.ragStatus).toBe("amber"); // a person chose it
      await ok(as("super_admin", "patch", `/supervisions/${row._id}/status`).send({ status: "cancelled", statusReason: "On leave all month", resetRag: true }));
      expect((await trackedOn(c, DEC_1))!.ragStatus).toBeNull();
      expect(await inLog(row._id)).toMatchObject({ status: "cancelled", reason: "On leave all month" });
      await run(DEC_1); // and the job leaves it alone
      expect(await months(c)).toMatchObject([{ status: "cancelled", status_reason: "On leave all month" }]);
    });

    it("the daily job needs the secret, and marks the month before this one", async () => {
      const c = await newClinician("Through the job", longServing);
      const job = (authorization = "") => request(app).post("/api/v1/training/cron/daily").set("Authorization", authorization);
      const before = process.env.CRON_SECRET;
      const mail = jest.spyOn(emailServiceDelegate, "sendTrainingNoticeEmail").mockImplementation(async () => {});
      await query(`DELETE FROM supervision_months_checked`); // whatever the months above were, the job looks at the last one
      try {
        delete process.env.CRON_SECRET;
        for (const nothing of ["", "Bearer undefined", "Bearer "]) expect((await job(nothing)).status).toBe(401); // not set up: closed
        process.env.CRON_SECRET = "test-cron-secret";
        for (const wrong of ["", "Bearer wrong", `Bearer ${tok.super_admin}`]) expect((await job(wrong)).status).toBe(401);
        expect(await months(c)).toEqual([]);
        const month = lastEndedMonth(ukDay()).from.slice(0, 7);
        expect(await ok(job("Bearer test-cron-secret"))).toMatchObject({ success: true, emptyMonths: { month, marked: expect.any(Number), leaveChecked: false } });
        expect((await months(c)).map((m: any) => m.month)).toEqual([month]);
        expect((await ok(job("Bearer test-cron-secret"))).emptyMonths.marked).toBe(0);
      } finally {
        mail.mockRestore();
        if (before === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = before;
      }
    });

    it("REGRESSION: months that passed without a run of the job are made up for, each once, and not further back than a year", async () => {
      const c = await newClinician("Passed over", longServing);
      await add(c, "2026-09-09", "attended");
      const check = async (month: string, today: string) => {
        await query(`DELETE FROM supervision_months_checked`);
        await query(`INSERT INTO supervision_months_checked (month) VALUES ($1)`, [month]);
        await run(today);
        return (await months(c)).map((m: any) => m.month);
      };
      expect(await check("2026-07-01", "2026-11-05")).toEqual(["2026-08", "2026-10"]); // September had a session
      expect((await run("2026-11-06")).marked).toBe(0);
      expect((await check("2024-01-01", "2026-11-05"))[0]).toBe("2025-11");
      await query(`DELETE FROM supervision_months_checked`);
    });

    it.each([
      ["has a date",             { scheduled_date: "2026-11-10" }],
      ["is not the first day",   { empty_month: "2026-11-02" }],
      ["is attended",            { status: "attended", rag_status: "green" }],
      ["has no status",          { status: null }],
      ["is of another type",     { type: "remote" }],
    ])("the database refuses such a month when it %s", async (_what, wrong) => {
      const c = await newClinician("Constraint");
      await ensureClinicianRow(c);
      const row = { clinician_id: c, scheduled_date: null, empty_month: "2026-11-01", type: "monthly", status: "missed", status_reason: "None", rag_status: "red", ...wrong };
      await expect(query(`INSERT INTO supervisions (${Object.keys(row).join(", ")}) VALUES ($1, $2, $3, $4, $5, $6, $7)`, Object.values(row))).rejects.toThrow("supervisions_empty_month_check");
    });
  });

  describe("the monthly form is completed (TRN 03)", () => {
    const withForm = async (name: string, status = "attended") => {
      const session = await add(await newClinician(name), inDays(-1), status);
      const url = `/supervisions/${session._id}/form`;
      await ok(as("compliance_training", "post", url).send({}), 201);
      return { session, save: (body: any, role = "compliance_training") => as(role, "put", url).send(body), read: async () => (await ok(as("director", "get", url))).form };
    };

    it("only with the clinical cases, which then cannot be emptied; a refused save changes nothing", async () => {
      const { session, save, read } = await withForm("Form");
      for (const body of [{ complete: true }, { complete: true, clinicalCases: "  \n" }, { complete: true, answers: { wellbeing: "Good" } }]) {
        const res = await save(body);
        expect([res.status, res.body.message]).toEqual([400, "A completed form needs the clinical cases"]);
      }
      expect(await read()).toMatchObject({ completedAt: null, completedBy: null, answers: {}, clinicalCases: "" });
      await ok(save({ clinicalCases: "Test case, not a patient" })); // a draft
      expect((await read()).completedAt).toBeNull();

      const { form } = await ok(save({ complete: true, answers: { "Not a listed field": "Kept as it was sent" } }));
      expect(form).toMatchObject({ completedBy: uid.compliance_training, completedAt: expect.any(String), answers: { "Not a listed field": "Kept as it was sent" } });
      expect((await save({ clinicalCases: "" })).status).toBe(400);
      expect((await ok(save({ clinicalCases: "Corrected", complete: true }, "super_admin"))).form)
        .toMatchObject({ clinicalCases: "Corrected", completedBy: uid.compliance_training, completedAt: form.completedAt }); // who completed it, and when, stays
      expect((await ok(as("director", "get", `/supervisions/${session._id}`))).session).toMatchObject({ hasForm: true, formCompletedAt: expect.any(String) });

      const written = await audits("COMPLETE_SUPERVISION_FORM", session._id);
      expect(written).toHaveLength(2);
      expect(JSON.stringify(written)).not.toMatch(/Test case|Corrected/);
      await expect(query(`UPDATE supervision_forms SET clinical_cases = '' WHERE supervision_id = $1`, [session._id])).rejects.toThrow("supervision_forms_completed_check");
    });

    it("the answers CPS names as required are enforced; none is named yet", async () => {
      expect(REQUIRED_FORM_ANSWERS).toEqual([]);
      const { save } = await withForm("Form required");
      REQUIRED_FORM_ANSWERS.push("wellbeing", "agreed");
      try {
        const complete = (answers: any) => save({ complete: true, clinicalCases: "None", answers });
        expect((await complete({ wellbeing: " " })).body.message).toBe("A completed form needs wellbeing, agreed");
        await ok(complete({ wellbeing: "Good", agreed: false })); // "no" is an answer
        expect((await save({ answers: { wellbeing: "Good" } })).status).toBe(400);
      } finally { REQUIRED_FORM_ANSWERS.length = 0; }
    });

    it("not for a session that was missed or cancelled", async () => {
      for (const status of ["missed", "cancelled"]) {
        const { save } = await withForm(`Form ${status}`, status);
        expect((await save({ complete: true, clinicalCases: "x" })).status).toBe(409);
        await ok(save({ clinicalCases: "x" }));
      }
    });
  });

  describe("the assessment of a competency (TRN 04)", () => {
    it("records the result, the date and who assessed it; an answer of the clinician is not an assessment", async () => {
      const c = await newClinician("Assessed", { user: uid.clinician });
      const { competency } = await ok(as("compliance_training", "post", "/competencies").send({ name: "Test skill" }), 201);
      const url = `/clinicians/${c}/competencies`;
      const seen = async () => (await ok(as("director", "get", url))).competencies.find((x: any) => x.competencyId === competency._id);
      const assess = (role: string, body: any) => ok(as(role, "put", `${url}/${competency._id}`).send(body));
      expect(await seen()).toMatchObject({ status: "not_yet", assessedAt: null, assessedBy: null, assessedByName: null });

      await ok(as("compliance_training", "post", `/clinicians/${c}/competency-framework`).send({}), 201);
      await ok(as("clinician", "put", `/clinicians/${c}/competency-framework`).send({ answers: [{ competencyId: competency._id, selfAssessment: "Confident" }], submit: true }));
      expect(await seen()).toMatchObject({ selfAssessment: "Confident", assessedAt: null });

      await assess("super_admin", { status: "not_yet" });
      expect(await seen()).toMatchObject({ status: "not_yet", dateDemonstrated: null, assessedAt: expect.any(String), assessedBy: uid.super_admin });
      await assess("compliance_training", { status: "achieved_this_session", dateDemonstrated: inDays(-1) });
      const achieved = await seen();
      expect(achieved).toMatchObject({ status: "achieved_this_session", dateDemonstrated: inDays(-1), assessedBy: uid.compliance_training, assessedByName: supervisorName });

      const session = await add(c, inDays(0), "attended");
      await ok(as("super_admin", "post", `/supervisions/${session._id}/form`).send({}), 201); // rule 10: a new form
      expect(await seen()).toMatchObject({ status: "reviewed_previously", assessedAt: achieved.assessedAt, assessedBy: uid.compliance_training });
    });
  });

  describe("the migration", () => {
    const FILE = "prisma/migrations/20261228000000_module07_supervision_rules/migration.sql";

    // It runs in a schema of its own that only this transaction sees, so no table of the test database is touched.
    it("adds what is missing, runs twice, and fills the competency list only when it is empty", async () => {
      const sql = fs.readFileSync(FILE, "utf8");
      const client = new pkg.Client({ connectionString: process.env.TEST_DATABASE_URL });
      await client.connect();
      try {
        await client.query(`BEGIN; CREATE SCHEMA rules_check; SET LOCAL search_path TO rules_check;
          CREATE TABLE users (id UUID PRIMARY KEY);
          CREATE TABLE supervisions (id INT PRIMARY KEY, clinician_id INT, scheduled_date DATE, type TEXT, status TEXT, rag_status TEXT);
          CREATE TABLE supervision_forms (supervision_id INT PRIMARY KEY, clinical_cases TEXT NOT NULL DEFAULT '');
          CREATE TABLE clinician_competencies (clinician_id INT, competency_id INT);
          CREATE TABLE competencies (name TEXT NOT NULL, group_name TEXT NOT NULL);
          INSERT INTO supervisions VALUES (1, 1, '2026-11-03', 'monthly', 'attended', 'green'), (2, 1, NULL, NULL, NULL, 'red');
          INSERT INTO supervision_forms VALUES (1, '');`);
        const rows = async (text: string) => (await client.query(text)).rows;
        const before = await rows(`SELECT * FROM supervisions ORDER BY id`);
        await client.query(sql);
        expect(await rows(`SELECT * FROM supervisions ORDER BY id`)).toEqual(before.map((r) => ({ ...r, empty_month: null })));
        expect(await rows(`SELECT completed_by, completed_at FROM supervision_forms`)).toEqual([{ completed_by: null, completed_at: null }]);
        expect(await rows(`SELECT group_name, count(*)::int AS n FROM competencies GROUP BY 1`)).toEqual([{ group_name: "Provisional, to be confirmed by CPS", n: 9 }]);

        await client.query(`UPDATE competencies SET group_name = 'Chosen by CPS' WHERE name = 'Frailty'`);
        await client.query(sql);
        expect(await rows(`SELECT count(*)::int AS n FROM competencies`)).toEqual([{ n: 9 }]);
        expect(await rows(`SELECT group_name FROM competencies WHERE name = 'Frailty'`)).toEqual([{ group_name: "Chosen by CPS" }]);
      } finally {
        await client.query("ROLLBACK");
        await client.end();
      }
    });
  });
});
