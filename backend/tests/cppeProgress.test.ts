import dotenv from "dotenv";
dotenv.config();
import { jest } from "@jest/globals";
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { query } from "../config/db.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import Clinician from "../models/Clinician.js";
import { ukDay } from "../lib/clinicianCompliance.js";
import { addMonths, cppeProgress, cppeStatusOf } from "../lib/cppe.js";
import { leaveModule, type ApprovedCppeDay } from "../lib/leaveModule.js";

/** Module 07 / Step 4: CPPE days, the 28 days and 18 months, and the data of the progress dashboard (TRN 09, TRN 10). Test data only. */
const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD required");

const EMAILS: Record<string, string> = {
  super_admin: "superadmin", director: "director", ops_manager: "ops", compliance_training: "training", workforce: "workforce", clinician: "clinician",
};
const DAY = 86_400_000;
const after = (day: string, days: number) => new Date(Date.parse(day) + days * DAY).toISOString().slice(0, 10);

describe("CPPE progress (TRN 09, TRN 10)", () => {
  const START = "2026-01-15"; // to 2027-07-15: 546 days
  const record = (fields: any = {}) => ({ enrolled: true, exempt: false, completed: false, startDate: START, maxDays: 28, courseMonths: 18, daysUsedBefore: 0, ...fields });
  const day = (date: string, hours: number | null = null): ApprovedCppeDay => ({ clinicianId: "c", date, hours });
  const on = (today: string, approved: ApprovedCppeDay[] | null = [], fields: any = {}) => cppeProgress(record(fields), approved, today);

  describe("the 18 months", () => {
    it.each([
      ["2026-01-15", 18, "2027-07-15"], ["2025-08-31", 18, "2027-02-28"], ["2022-08-31", 18, "2024-02-29"], ["2026-10-31", 1, "2026-11-30"],
      ["2024-02-29", 12, "2025-02-28"], ["2026-12-31", 0, "2026-12-31"], ["2026-06-30", 18, "2027-12-30"],
    ])("%s and %i months is %s", (start, months, end) => expect(addMonths(start, months)).toBe(end));

    it.each([
      ["2026-01-14", 18, false], // the day before the course
      ["2026-01-15", 18, false], ["2026-01-16", 17, false], ["2026-02-15", 17, false], ["2026-02-16", 16, false],
      ["2027-06-15", 1, false], ["2027-06-16", 0, false], ["2027-07-14", 0, false],
      ["2027-07-15", 0, true], ["2028-01-01", 0, true],
    ])("on %s there are %i whole months left", (today, monthsRemaining, courseEnded) =>
      expect(on(today)).toMatchObject({ courseEndsOn: "2027-07-15", monthsRemaining, courseEnded }));

    it("a course that starts on the last day of a long month keeps its months", () => {
      expect(on("2025-08-31", [], { startDate: "2025-08-31" })).toMatchObject({ courseEndsOn: "2027-02-28", monthsRemaining: 18 });
      expect(on("2027-01-28", [], { startDate: "2025-08-31" }).monthsRemaining).toBe(1);
      expect(on("2027-02-27", [], { startDate: "2025-08-31" })).toMatchObject({ monthsRemaining: 0, courseEnded: false });
      expect(on("2027-02-28", [], { startDate: "2025-08-31" }).courseEnded).toBe(true);
    });

    it("the limits of the record count, not fixed ones", () =>
      expect(on("2027-01-15", [], { maxDays: 10, courseMonths: 12 })).toMatchObject({ courseEndsOn: "2027-01-15", courseEnded: true, daysExpected: 10, daysLeft: 10 }));

    it("without a start date nothing is worked out from another date", () =>
      expect(on("2026-06-01", [], { startDate: null })).toMatchObject({ courseEndsOn: null, monthsRemaining: null, courseEnded: false, daysExpected: null, progress: null, behindSince: null, noDatesSince: null }));

    it.each([["exempt", { enrolled: false, exempt: true }], ["completed", { completed: true }], ["not_enrolled", { enrolled: false }], ["to_check", { exempt: true }]])(
      "%s: no course is running, so nothing is late", (status, fields) =>
        expect(on("2028-01-01", [], fields)).toMatchObject({ status, monthsRemaining: null, courseEnded: false, progress: null, behindSince: null, noDatesSince: null }));

    it("one status comes from the three flags", () => {
      const of = (enrolled: boolean, exempt: boolean, completed: boolean) => cppeStatusOf({ enrolled, exempt, completed });
      expect([of(false, false, false), of(true, false, false), of(true, false, true), of(false, false, true), of(false, true, false), of(true, true, false), of(false, true, true)])
        .toEqual(["not_enrolled", "enrolled", "completed", "completed", "exempt", "to_check", "to_check"]);
    });
  });

  describe("the 28 days", () => {
    it("the days expected grow evenly, in whole days: 0 at the start and 28 at the end", () => {
      const expected = (n: number) => on(after(START, n)).daysExpected;
      expect([0, 19, 20, 39, 545, 546, 700].map(expected)).toEqual([0, 0, 1, 2, 27, 28, 28]);
    });

    it("a day counts as used from its own date, and as booked before it", () => {
      const days = [day("2026-03-01"), day("2026-04-01"), day("2026-05-01")];
      expect(on("2026-03-31", days, { daysUsedBefore: 2.5 })).toMatchObject({ daysKnown: true, daysUsed: 3.5, daysBooked: 2, daysLeft: 22.5 });
      expect(on("2026-04-01", days)).toMatchObject({ daysUsed: 2, daysBooked: 1, daysLeft: 25 });
    });

    it("REGRESSION: a record without the days from before counts from 0 once Module 08 answers, and says so", () => {
      const found = on("2026-12-01", [day("2026-02-01"), day("2026-12-20")], { daysUsedBefore: null });
      expect(found).toMatchObject({ daysKnown: true, daysUsed: 1, daysBooked: 1, daysLeft: 26, daysBeforeMissing: true, daysExpected: 16, progress: "behind" });
      expect(on("2026-12-01", [], { daysUsedBefore: 0 }).daysBeforeMissing).toBe(false);
      expect(on("2026-12-01", null, { daysUsedBefore: null })).toMatchObject({ daysKnown: false, daysBeforeMissing: false });
    });

    it("on track when the days used are at least those expected by now, behind when they are not", () => {
      const today = after(START, 39); // 2 are expected
      expect(on(today, [day("2026-02-01"), day("2026-02-02")]).progress).toBe("on_track");
      expect(on(today, [day("2026-02-01"), day(today)]).progress).toBe("on_track");
      expect(on(today, [day("2026-02-01"), day(after(today, 1))]).progress).toBe("behind");
    });

    it("exactly 28 days is within the limit; one more is over it, also when it is still to come", () => {
      const days = Array.from({ length: 29 }, (_, i) => day(after("2026-03-01", i)));
      expect(on("2026-06-01", days.slice(0, 28))).toMatchObject({ daysUsed: 28, daysLeft: 0, overLimit: false });
      expect(on("2026-06-01", days)).toMatchObject({ daysUsed: 29, daysLeft: 0, overLimit: true });
      expect(on("2026-03-02", days)).toMatchObject({ daysUsed: 2, daysBooked: 27, overLimit: true });
    });

    it("a part day is counted apart, and a status that depends on it is not known", () => {
      const today = after(START, 39); // 2 are expected
      expect(on(today, [day("2026-02-01"), day("2026-02-02", 4)])).toMatchObject({ daysUsed: 1, partDays: 1, progress: "not_known", behindSince: null });
      expect(on(today, [day("2026-02-02", 4)])).toMatchObject({ daysUsed: 0, partDays: 1, progress: "behind" });
      expect(on(today, [day("2026-02-01"), day("2026-02-02"), day("2026-02-03", 4)]).progress).toBe("on_track");
      const full = Array.from({ length: 28 }, (_, i) => day(after("2026-03-01", i)));
      expect(on("2026-06-01", [...full, day("2026-05-01", 3)]).overLimit).toBeNull();
    });

    it("not known is never 0: Module 08 does not say", () =>
        expect(on("2026-12-01", null, { daysUsedBefore: 5 })).toMatchObject({
          daysKnown: false, daysUsed: null, daysBooked: null, daysLeft: null, partDays: null, overLimit: null, progress: "not_known", behindSince: null, noDatesSince: null,
          daysExpected: 16, monthsRemaining: 7,
        }));

    it("behind since the first day of this time, not of an earlier one", () => {
      expect(on(after(START, 25)).behindSince).toBe(after(START, 20));
      // Behind from day 20, caught up on day 30, behind again on day 39 when the second is expected.
      const days = [day(after(START, 30))];
      expect(on(after(START, 38), days)).toMatchObject({ progress: "on_track", behindSince: null });
      expect(on(after(START, 60), days).behindSince).toBe(after(START, 39));
    });

    it("no CPPE date for more than a month: from the start or from the last date, and not while one is booked", () => {
      expect(on("2026-02-15").noDatesSince).toBeNull(); // a month, not more
      expect(on("2026-02-16").noDatesSince).toBe("2026-02-16");
      expect(on("2026-03-10", [day("2026-02-10")]).noDatesSince).toBeNull();
      expect(on("2026-03-20", [day("2026-02-10")]).noDatesSince).toBe("2026-03-11");
      expect(on("2026-03-20", [day("2026-02-10"), day("2026-09-01")]).noDatesSince).toBeNull();
      expect(on("2027-07-15").noDatesSince).toBeNull(); // the course is over: that is another alert
    });
  });

  describe("the API", () => {
    const tok: Record<string, string> = {};
    const uid: Record<string, string> = {};
    let calls = 0;
    const as = (role: string, method: "get" | "put", url: string) =>
      request(app)[method](`/api/v1/training${url}`).set("Authorization", `Bearer ${tok[role]}`).set("X-Forwarded-For", `10.10.${calls >> 8}.${calls++ & 255}`);
    const ok = async (sent: any) => { const res = await sent; expect([res.status, res.status === 200 ? "" : res.body]).toEqual([200, ""]); return res.body; };
    const newClinician = async (fullName: string, extra: any = {}): Promise<string> =>
      (await (Clinician as any).create({ fullName: `Cppe ${fullName}`, status: "active", opsLead: uid.ops_manager, ...extra }))._id;
    const save = (id: string, body: any) => as("compliance_training", "put", `/clinicians/${id}/cppe`).send(body);
    const read = async (id: string, role = "director") => (await ok(as(role, "get", `/clinicians/${id}/cppe`))).cppe;
    const ids = (body: any) => body.records.map((r: any) => r.clinicianId);

    beforeAll(async () => {
      process.env.NODE_ENV = "test";
      await setupTestDb();
      app.set("trust proxy", 1);
      for (const [role, name] of Object.entries(EMAILS)) {
        const email = `${name}@coreprescribing.co.uk`;
        tok[role] = (await request(app).post("/api/auth/login").send({ email, password: testPassword })).body.token;
        expect(tok[role]).toBeTruthy();
        uid[role] = (await prisma.user.findFirst({ where: { email } }))!.id;
      }
    });
    afterEach(() => { jest.restoreAllMocks(); });
    afterAll(async () => { await prisma.$disconnect(); });

    it("without Module 08 the days are not known, whatever was entered, and the 18 months still count", async () => {
      const id = await newClinician("Stub");
      const { cppe } = await ok(save(id, { enrolled: true, startDate: ukDay(), daysUsedBefore: 3.25 }));
      expect(cppe).toMatchObject({
        status: "enrolled", daysUsedBefore: 3.25, daysKnown: false, daysUsed: null, daysLeft: null, overLimit: null, progress: "not_known",
        maxDays: 28, courseMonths: 18, monthsRemaining: 18, courseEnded: false, courseEndsOn: addMonths(ukDay(), 18),
      });
      expect(await read(id)).toEqual(cppe);
      expect((await query(`SELECT days_used_before FROM cppe_records WHERE clinician_id = $1`, [id])).rows[0].days_used_before).toBe("3.25");
      expect((await ok(save(id, { notes: "Agreed" }))).cppe.daysUsedBefore).toBe(3.25); // another change keeps it
      expect((await ok(save(id, { daysUsedBefore: null }))).cppe.daysUsedBefore).toBeNull();
      for (const wrong of [-1, 1.234, 400, "3"]) expect((await save(id, { daysUsedBefore: wrong })).status).toBe(400);
    });

    it("the days of Module 08 are counted for each clinician, on top of those from before", async () => {
      const [a, b] = [await newClinician("Days A"), await newClinician("Days B")];
      const start = after(ukDay(), -100); // 5 days are expected
      for (const id of [a, b]) await ok(save(id, { enrolled: true, startDate: start, daysUsedBefore: 1 }));
      jest.spyOn(leaveModule, "approvedCppeDays").mockImplementation(async () => [
        ...[-50, -40, -30, -20, 10].map((n) => ({ clinicianId: a, date: after(ukDay(), n), hours: null })),
        { clinicianId: b, date: after(ukDay(), -5), hours: null },
      ]);
      expect(await read(a, "ops_manager")).toMatchObject({ daysKnown: true, daysUsed: 5, daysBooked: 1, daysLeft: 22, progress: "on_track" });
      expect(await read(b, "workforce")).toMatchObject({ daysUsed: 2, daysBooked: 0, daysLeft: 26, progress: "behind" });
      const behind = await ok(as("director", "get", "/cppe?progress=behind"));
      expect(ids(behind)).toContain(b);
      expect(ids(behind)).not.toContain(a);
    });

    it("exempt and enrolled, or exempt and completed, is refused; one can take the place of the other", async () => {
      const id = await newClinician("Flags");
      await ok(save(id, { enrolled: true }));
      expect((await save(id, { exempt: true })).status).toBe(400);
      expect((await read(id)).status).toBe("enrolled");
      expect((await ok(save(id, { enrolled: false, exempt: true, exemptReason: "As entered" }))).cppe).toMatchObject({ status: "exempt", exemptReason: "As entered" });
      expect((await save(id, { completed: true })).status).toBe(400);
      expect((await ok(save(id, { exempt: false, enrolled: true, completed: true }))).cppe).toMatchObject({ status: "completed", completedAt: expect.any(String) });
    });

    it("an older record that is exempt and enrolled is shown as one to check, and can still get a note", async () => {
      const id = await newClinician("Older");
      await ok(save(id, { enrolled: true, startDate: "2025-01-01" }));
      await query(`UPDATE cppe_records SET exempt = true WHERE clinician_id = $1`, [id]);
      expect((await ok(save(id, { notes: "Asked CPS" }))).cppe).toMatchObject({ status: "to_check", progress: null, notes: "Asked CPS" });
      expect((await save(id, { completed: true })).status).toBe(400);
      expect((await ok(save(id, { exempt: false }))).cppe.status).toBe("enrolled");
    });

    it("the dashboard: filtered by months remaining, with figures over everyone", async () => {
      const today = ukDay();
      const make = async (name: string, body: any, extra = {}) => { const id = await newClinician(`Board ${name}`, extra); await ok(save(id, body)); return id; };
      const before = (await ok(as("director", "get", "/cppe"))).summary;
      const three = await make("three", { enrolled: true, startDate: addMonths(today, -15) });
      const ended = await make("ended", { enrolled: true, startDate: addMonths(today, -19) });
      const fresh = await make("fresh", { enrolled: true, startDate: today });
      const noStart = await make("no start", { enrolled: true });
      const exempt = await make("exempt", { exempt: true });
      const theirs = await make("other staff", { enrolled: true, startDate: today }, { opsLead: uid.super_admin });
      const left = await make("left", { enrolled: true, startDate: today }, { status: "inactive" });

      const all = await ok(as("director", "get", "/cppe"));
      expect(ids(all)).toEqual(expect.arrayContaining([three, ended, fresh, noStart, exempt, theirs]));
      expect(ids(all)).not.toContain(left);
      expect(all.total).toBe(all.records.length);
      const more = Object.fromEntries(Object.entries(all.summary).map(([name, n]: any) => [name, n - before[name]]));
      expect(more).toEqual({ clinicians: 6, enrolled: 5, exempt: 1, completed: 0, notEnrolled: 0, toCheck: 0, onTrack: 0, behind: 0, notKnown: 4, noStartDate: 1, courseEnded: 1, overLimit: 0 });

      const mine = [three, ended, fresh, noStart, exempt, theirs];
      const filtered = async (search: string) => { const body = await ok(as("director", "get", `/cppe?${search}`)); expect(body.summary).toEqual(all.summary); return mine.filter((id) => ids(body).includes(id)); };
      expect(await filtered("maxMonthsRemaining=3")).toEqual([three, ended]);
      expect(await filtered("maxMonthsRemaining=2")).toEqual([ended]);
      expect(await filtered("maxMonthsRemaining=0")).toEqual([ended]);
      expect(await filtered("maxMonthsRemaining=18")).toEqual([three, ended, fresh, theirs]);
      expect(await filtered("status=exempt")).toEqual([exempt]);
      for (const wrong of ["maxMonthsRemaining=soon", "status=late", "progress=fine"]) expect((await as("director", "get", `/cppe?${wrong}`)).status).toBe(400);

      // An ops_manager's figures are those of their own staff, and the notes stay out.
      const own = await ok(as("ops_manager", "get", "/cppe"));
      expect(ids(own)).toEqual(expect.arrayContaining([three, exempt]));
      expect(ids(own)).not.toContain(theirs);
      expect(own.summary.clinicians).toBe(own.records.length);
      for (const r of own.records) expect(r).not.toHaveProperty("notes");
      expect((await as("clinician", "get", "/cppe")).status).toBe(403);
    });

    it("the limits for everybody can be read by who sees CPPE and changed by a manager, with an audit entry", async () => {
      const id = await newClinician("Settings");
      await ok(save(id, { enrolled: true, startDate: "2026-01-15" }));
      const put = (role: string, body: any) => as(role, "put", "/cppe/settings").send(body);
      try {
        for (const role of ["ops_manager", "workforce", "director"]) expect((await put(role, { maxDays: 30 })).status).toBe(403);
        for (const wrong of [{}, { maxDays: 0 }, { maxDays: 1.5 }, { courseMonths: 121 }, { days: 3 }]) expect((await put("compliance_training", wrong)).status).toBe(400);
        expect((await ok(put("compliance_training", { maxDays: 30 }))).settings).toMatchObject({ maxDays: 30, courseMonths: 18 });
        expect((await ok(put("super_admin", { courseMonths: 12 }))).settings).toMatchObject({ maxDays: 30, courseMonths: 12 });
        expect((await ok(as("workforce", "get", "/cppe/settings"))).settings).toMatchObject({ maxDays: 30, courseMonths: 12 });
        expect(await read(id)).toMatchObject({ maxDays: 30, courseMonths: 12, courseEndsOn: "2027-01-15" });
        const entries = await prisma.auditLog.findMany({ where: { action: "UPDATE_CPPE_SETTINGS" }, orderBy: { createdAt: "asc" } }) as any[];
        expect(entries.map((e) => [e.before.maxDays, e.after.maxDays, e.before.courseMonths, e.after.courseMonths])).toEqual([[28, 30, 18, 18], [30, 30, 18, 12]]);
      } finally { await query(`UPDATE cppe_settings SET max_days = 28, course_months = 18`); }
    });

    it("the limits come from the settings unless the record has its own", async () => {
      const id = await newClinician("Limits");
      await ok(save(id, { enrolled: true, startDate: "2026-01-15" }));
      await query(`UPDATE cppe_records SET max_days = 20, course_months = 12 WHERE clinician_id = $1`, [id]);
      expect(await read(id)).toMatchObject({ maxDays: 20, courseMonths: 12, courseEndsOn: "2027-01-15" });
    });
  });
});
