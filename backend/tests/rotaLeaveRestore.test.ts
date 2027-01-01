import { jest } from "@jest/globals";
import request from "supertest";
import { rotaTestWorld } from "./rotaTestWorld.js";

/** Module 05 §10 pt4 — approved leave that is withdrawn, rejected, deleted or changed gives the shifts back. cps_test only. */
const sendMail = jest.fn(async (_mail: any) => ({ messageId: "mock-id" }));
const nodemailer = { createTransport: jest.fn(() => ({ sendMail })) };
jest.unstable_mockModule("nodemailer", () => ({ __esModule: true, default: nodemailer, ...nodemailer }));

const { addDays, londonToday } = await import("../lib/dateOnly.js");
const { bankHolidaysOf } = await import("../lib/bankHolidays.js");
const { runDailyGapDetection } = await import("../services/rotaGapService.js");

describe("Module 05 — leave that is taken back", () => {
  let w: Awaited<ReturnType<typeof rotaTestWorld>>;
  const env = { EMAIL_HOST: "mail.test", OPS_EMAIL: "cover@cps.test" };
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  const weekday = (from: string): string => {
    let d = from;
    while ([0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()) || bankHolidaysOf(Number(d.slice(0, 4))).has(d)) d = addDays(d, 1);
    return d;
  };
  const DAY = weekday(addDays(londonToday(), 20)), NEXT = weekday(addDays(DAY, 1));
  let bearer = "";

  beforeAll(async () => {
    w = await rotaTestWorld("10.21");
    Object.assign(process.env, env);
    bearer = (w.as("super_admin").get("/rota/settings") as any).get("Authorization");
  });
  beforeEach(async () => {
    await w.reset();
    sendMail.mockClear();
  });
  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await w.prisma.$disconnect();
  });

  const api = (method: "post" | "put" | "patch" | "delete", path: string, body: any = {}) =>
    request(w.app)[method](`/api${path}`).set("Authorization", bearer).set("X-Forwarded-For", "10.21.9.9").send(body);
  /** Leave of Ann that a manager enters as approved, as the leave screen does. */
  const approve = async (from = DAY, to = from, leaveType = "sick") => {
    const r = await api("post", `/clinicians/${w.ids.ann}/leave`, { leaveType, contract: "ARRS", startDate: from, endDate: to, approved: true });
    expect(r.status).toBe(201);
    return String(r.body.entry._id);
  };
  const remove = (leave: string) => api("delete", `/clinicians/${w.ids.ann}/leave/${leave}`);
  const change = (leave: string, body: any) => api("put", `/clinicians/${w.ids.ann}/leave/${leave}`, body);
  const shifts = async () => (await w.query(
    `SELECT to_char(date, 'YYYY-MM-DD') AS date, clinician_id, status, hours::float AS hours, source, booking_status, source_leave_id, before_leave FROM shifts ORDER BY date, start_time, created_at`)).rows as any[];
  const requests = async () => (await w.query(`SELECT status, email_sent_at FROM cover_requests ORDER BY created_at, id`)).rows as any[];
  const openGaps = async () => (await w.as("workforce").get("/rota/gaps?window=6m")).body.data.gaps as any[];
  const WORKS = { clinician_id: "", status: "working", hours: 8, source_leave_id: null, before_leave: null };
  beforeEach(() => { WORKS.clinician_id = w.ids.ann; });

  it.each([
    ["deleted", (leave: string) => remove(leave)],
    ["rejected after all", (leave: string) => api("patch", `/leaves/${leave}/review`, { action: "reject", rejection_note: "Withdrawn" })],
    ["no longer approved", (leave: string) => change(leave, { approved: false })],
  ])("leave that is %s: the shift is worked again with its hours, and the gap and the request are closed", async (_how, undo) => {
    await w.shift({ date: DAY, booking_status: "confirmed" });
    const leave = await approve();
    await runDailyGapDetection();
    expect(await shifts()).toMatchObject([{ status: "sick", hours: 0 }]);
    expect([(await openGaps()).length, (await requests()).map((r) => r.status)]).toEqual([1, ["open"]]);

    expect((await undo(leave)).status).toBe(200);
    expect(await shifts()).toMatchObject([{ ...WORKS, source: "manual", booking_status: "confirmed" }]);
    expect(await openGaps()).toEqual([]);
    expect((await requests()).map((r) => r.status)).toEqual(["cancelled"]);
    expect(await runDailyGapDetection()).toMatchObject({ totalGaps: 0, coverRequestsCreated: 0 });
    const [entry] = await w.audit("RESTORE_SHIFTS_AFTER_LEAVE");
    expect([entry.before.shifts[0].status, entry.after.shifts[0].status]).toEqual(["sick", "working"]);
    expect((await w.audit("UPDATE_COVER_REQUEST")).at(-1)).toMatchObject({ before: { cover_request: { status: "open" } }, after: { cover_request: { status: "cancelled" } } });
  });

  it("nobody is emailed or alerted about cover for a shift that was given back; new leave asks again", async () => {
    const [date, time] = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/London", dateStyle: "short", timeStyle: "short" }).format(Date.now() + 30 * 3_600_000).split(" ");
    await w.shift({ date, start_time: time, end_time: null, hours: 8 });
    const leave = await approve(date);
    expect(sendMail).toHaveBeenCalledTimes(1);
    await remove(leave);
    await runDailyGapDetection(Date.now() + 10 * 3_600_000); // the 24 hour mark has passed by then
    expect([sendMail.mock.calls.length, (await w.events("cover_unfilled")).length]).toEqual([1, 0]);
    await approve(date);
    expect(sendMail).toHaveBeenCalledTimes(2); // the request was raised again, with an email of its own
    expect((await requests()).map((r) => r.status)).toEqual(["open"]);
  });

  it("leave that is moved gives the old day back and takes the new one", async () => {
    for (const date of [DAY, NEXT]) await w.shift({ date });
    const leave = await approve(DAY);
    expect((await change(leave, { startDate: NEXT, endDate: NEXT })).status).toBe(200);
    expect(await shifts()).toMatchObject([{ date: DAY, ...WORKS }, { date: NEXT, status: "sick", source_leave_id: leave }]);
    expect((await openGaps()).map((g) => g.date)).toEqual([NEXT]);
    // Longer, then of another type: the first day keeps what it was before any leave.
    await change(leave, { startDate: DAY, endDate: NEXT });
    await change(leave, { leaveType: "cppe" });
    expect((await shifts()).map((s) => s.status)).toEqual(["cppe_training", "cppe_training"]);
    expect(await openGaps()).toEqual([]);
    await remove(leave);
    expect(await shifts()).toMatchObject([{ date: DAY, ...WORKS }, { date: NEXT, ...WORKS }]);
  });

  it("a day that other approved leave covers as well stays leave, for that one", async () => {
    await w.shift({ date: DAY });
    const sick = await approve(DAY, DAY, "sick");
    const cppe = await approve(DAY, DAY, "cppe");
    await remove(cppe);
    expect(await shifts()).toMatchObject([{ status: "sick", hours: 0, source_leave_id: sick }]);
    expect(await openGaps()).toMatchObject([{ reason: "sick" }]);
    await remove(sick);
    expect(await shifts()).toMatchObject([WORKS]);
  });

  it("cover that is booked stands: nobody is booked twice on the slot, and people are told", async () => {
    await w.shift({ date: DAY });
    const leave = await approve();
    const [gap] = await openGaps();
    const { coverShift } = (await w.as("workforce").post("/rota/cover", { gapId: gap.gap_id, clinicianId: w.ids.bob })).body.data;
    await remove(leave);
    expect((await shifts()).map((s) => [s.clinician_id, s.status])).toEqual([[w.ids.ann, "cancelled"], [w.ids.bob, "cover"]]);
    expect(await openGaps()).toEqual([]);
    expect((await w.events("leave_cover_stands")).map((e: any) => e.message)[0]).toContain("That booking stands");
    // When that cover drops out, the slot is open again, as a vacancy.
    await w.as("workforce").patch(`/rota/shift/${coverShift.id}`, { status: "cancelled" });
    expect(await openGaps()).toMatchObject([{ date: DAY, reason: "vacancy" }]);
  });

  it("somebody who was restricted at the practice since does not get the shift back", async () => {
    await w.shift({ date: DAY, booking_status: "confirmed" });
    const leave = await approve();
    await w.restrict("practice", w.ids.own);
    await remove(leave);
    expect(await shifts()).toMatchObject([{ clinician_id: null, status: "gap", booking_status: "provisional" }]);
    expect(await openGaps()).toMatchObject([{ reason: "vacancy" }]);
  });

  it("a shift that somebody gave another status since is left alone", async () => {
    const { id } = await w.shift({ date: DAY });
    const leave = await approve();
    await w.as("workforce").patch(`/rota/shift/${id}`, { status: "cancelled" });
    await remove(leave);
    expect((await shifts()).map((s) => s.status)).toEqual(["cancelled"]);
  });

  it("a base pattern slot without a shift is a vacancy instead of leave", async () => {
    await w.pattern({ day: new Date(`${DAY}T00:00:00Z`).getUTCDay(), from: DAY, to: DAY });
    const leave = await approve();
    await runDailyGapDetection();
    expect(await openGaps()).toMatchObject([{ shift_id: null, reason: "sick" }]);
    await remove(leave);
    expect(await openGaps()).toMatchObject([{ shift_id: null, reason: "vacancy" }]);
  });

  it("the hours that are expected on a draft timesheet come back", async () => {
    await w.shift({ date: DAY, booking_status: "confirmed" });
    const [year, month] = DAY.split("-").map(Number);
    await w.as("clinician").get(`/rota/timesheet/my?month=${month}&year=${year}`);
    const entry = async () => (await w.query(`SELECT expected_hours::float AS hours, notes FROM timesheet_entries`)).rows;
    expect(await entry()).toMatchObject([{ hours: 8 }]);
    const leave = await approve();
    expect(await entry()).toMatchObject([{ hours: 0, notes: expect.stringContaining("sick leave") }]);
    await remove(leave);
    expect(await entry()).toEqual([{ hours: 8, notes: null }]);
  });
});
