import { jest } from "@jest/globals";
import request from "supertest";
import { rotaTestWorld } from "./rotaTestWorld.js";

/** Module 05 / Step 4 — gaps and cover (ROT 07 to ROT 11). cps_test only. */
const sendMail = jest.fn(async (_mail: any) => ({ messageId: "mock-id" }));
const nodemailer = { createTransport: jest.fn(() => ({ sendMail })) };
jest.unstable_mockModule("nodemailer", () => ({ __esModule: true, default: nodemailer, ...nodemailer }));

const { addDays, addMonths, londonToday, londonInstant, startsIn } = await import("../lib/dateOnly.js");
const { runDailyGapDetection } = await import("../services/rotaGapService.js");
const { recordGap } = await import("../lib/rotaGaps.js");
const { syncLeaveToRota } = await import("../controllers/leaveController.js");
const { bankHolidaysOf } = await import("../lib/bankHolidays.js");

describe("Module 05 / Step 4 — gaps and cover", () => {
  let w: Awaited<ReturnType<typeof rotaTestWorld>>;
  const env = { EMAIL_HOST: "mail.test", OPS_EMAIL: "cover@cps.test", CRON_SECRET: "cron-secret-of-this-test" };
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  const today = londonToday();
  /** The first Monday from this day on that is no bank holiday: a base pattern has no slot on those. */
  const mondayFrom = (date: string) => {
    let monday = addDays(date, (8 - new Date(`${date}T00:00:00Z`).getUTCDay()) % 7);
    while (bankHolidaysOf(Number(monday.slice(0, 4))).has(monday)) monday = addDays(monday, 7);
    return monday;
  };

  beforeAll(async () => {
    w = await rotaTestWorld("10.7");
    Object.assign(process.env, env);
  });
  beforeEach(async () => {
    await w.reset();
    sendMail.mockClear();
  });
  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await w.prisma.$disconnect();
  });

  /** A gap that starts this many hours from now. Without an end time, so that it never runs past midnight. */
  const gapIn = async (hours: number, over: any = {}) => {
    const [date, time] = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/London", dateStyle: "short", timeStyle: "short" })
      .format(Date.now() + hours * 3_600_000).split(" ");
    const shift = await w.shift({ clinician_id: null, status: "gap", date, start_time: time, end_time: null, hours: 8, ...over });
    if (shift.status === "gap") await recordGap(shift);
    return shift;
  };
  const gapOn = async (date: string, over: any = {}) => {
    const shift = await w.shift({ clinician_id: null, status: "gap", date, ...over });
    await recordGap(shift);
    return shift;
  };
  const tracker = async (params = "window=6m", role: any = "workforce") => (await w.as(role).get(`/rota/gaps?${params}`)).body.data;
  const requests = async () => (await w.query(`SELECT * FROM cover_requests`)).rows as any[];

  describe("ROT 07 — the daily job", () => {
    it("20 hours ahead: one request, one email and one alert, however often it runs", async () => {
      await gapIn(20);
      expect(await runDailyGapDetection()).toMatchObject({ totalGaps: 1, coverRequestsCreated: 1, coverRequestEmailsSent: 1, unfilledAlertsRaised: 1 });
      expect(await runDailyGapDetection()).toMatchObject({ coverRequestsCreated: 0, coverRequestsExisting: 1, coverRequestEmailsSent: 0, unfilledAlertsRaised: 0 });
      expect(await requests()).toHaveLength(1);
      expect(sendMail).toHaveBeenCalledTimes(1);
      expect(sendMail.mock.calls[0][0]).toMatchObject({ to: "cover@cps.test", subject: expect.stringContaining("Own Practice") });
      expect((await w.audit("SEND_COVER_EMAIL")).length).toBe(1);
    });

    it("two runs at the same moment still raise and email once", async () => {
      await gapIn(20);
      await Promise.all([runDailyGapDetection(), runDailyGapDetection()]);
      expect([await requests(), sendMail.mock.calls, await w.events("cover_unfilled")].map((l) => l.length)).toEqual([1, 1, 2]); // the manager, and workforce
    });

    it("emails within 48 hours only, and alerts within 24 hours only", async () => {
      await gapIn(30);
      await gapIn(60, { practice_id: w.ids.other });
      expect(await runDailyGapDetection()).toMatchObject({ coverRequestsCreated: 2, coverRequestEmailsSent: 1, unfilledAlertsRaised: 0 });
      expect((await w.events("rota_gap")).every((e: any) => e.message.includes("Own Practice"))).toBe(true);
    });

    it("the 48 and 24 hour marks are exact, and a run that comes later still catches them", async () => {
      const start = londonInstant("2027-06-15", "09:00"), HOUR = 3_600_000, MINUTE = 60_000;
      expect(start).toBe(Date.parse("2027-06-15T08:00:00Z")); // summer time
      await gapOn("2027-06-15");
      const run = async (before: number) => {
        const r = await runDailyGapDetection(start - before);
        return [r.coverRequestEmailsSent, r.unfilledAlertsRaised];
      };
      expect(await run(48 * HOUR + MINUTE)).toEqual([0, 0]);
      expect(await run(48 * HOUR)).toEqual([1, 0]);
      expect(await run(24 * HOUR + MINUTE)).toEqual([0, 0]);
      expect(await run(24 * HOUR)).toEqual([0, 1]);
      expect(await run(23 * HOUR)).toEqual([0, 0]);
      // Nothing ran for two days: the next run, whenever it is, sends and alerts.
      await gapOn("2027-06-17", { start_time: "15:30" });
      expect(await runDailyGapDetection(londonInstant("2027-06-17", "13:00"))).toMatchObject({ coverRequestEmailsSent: 1, unfilledAlertsRaised: 1 });
      // One that is over is left alone.
      await gapOn("2027-06-18", { end_time: "12:00" });
      expect(await runDailyGapDetection(londonInstant("2027-06-18", "12:00"))).toMatchObject({ coverRequestEmailsSent: 0, unfilledAlertsRaised: 0 });
    });

    it.each(["OPS_EMAIL", "EMAIL_HOST"])("without %s the super admins are told that no cover email is sent, once a day, and it is sent once that is set", async (setting) => {
      const gap = await gapIn(40);
      const was = process.env[setting];
      const log = jest.spyOn(console, "error").mockImplementation(() => {});
      delete process.env[setting];
      try {
        for (let i = 0; i < 2; i++) expect(await runDailyGapDetection()).toMatchObject({ coverRequestsCreated: i ? 0 : 1, coverRequestEmailsSent: 0, coverRequestEmailsNotSetUp: 1 });
        expect(log.mock.calls.some(([line]) => String(line).includes(`${setting} not set`))).toBe(true);
      } finally {
        log.mockRestore();
        process.env[setting] = was;
      }
      const told = await w.events("cover_email_not_set_up");
      expect(told).toMatchObject([{ roles: ["super_admin"], message: expect.stringContaining(setting) }]);
      expect(sendMail).not.toHaveBeenCalled();
      expect((await runDailyGapDetection()).coverRequestEmailsSent).toBe(1);
      expect(gap.id).toBeTruthy();
    });

    it("no transaction is open while the mail server is asked, and a second run does not send the same email meanwhile", async () => {
      await gapIn(20);
      let open = -1, second: any;
      sendMail.mockImplementationOnce(async () => {
        open = (await w.query(`SELECT COUNT(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state = 'idle in transaction'`)).rows[0].n;
        second = await runDailyGapDetection();
        return { messageId: "1" };
      });
      expect((await runDailyGapDetection()).coverRequestEmailsSent).toBe(1);
      expect([open, second.coverRequestEmailsSent, sendMail.mock.calls.length]).toEqual([0, 0, 1]);
    });

    it("an email the server refuses is sent on the next run", async () => {
      await gapIn(20);
      sendMail.mockRejectedValueOnce(new Error("refused"));
      const log = jest.spyOn(console, "error").mockImplementation(() => {});
      expect((await runDailyGapDetection()).coverRequestEmailsSent).toBe(0);
      log.mockRestore();
      expect((await requests())[0].email_sent_at).toBeNull();
      expect((await runDailyGapDetection()).coverRequestEmailsSent).toBe(1);
    });

    it("approved leave turns the shifts into gaps with the reason, for a PCN and a direct client", async () => {
      const monday = mondayFrom(addDays(today, 7));
      for (const [n, practice_id] of [w.ids.own, w.ids.other, w.ids.direct].entries()) await w.shift({ date: addDays(monday, n), practice_id });
      await w.shift({ date: monday, start_time: "18:00", end_time: "20:00", status: "cancelled" });
      await syncLeaveToRota({ clinicianId: w.ids.ann, leaveType: "annual", startDate: monday, endDate: addDays(monday, 2) });
      const { gaps } = await tracker();
      expect(gaps.map((g: any) => [g.practice_name, g.reason, g.hours, g.clinician_name])).toEqual(
        ["Own Practice", "Other Practice", "Direct Surgery"].map((name) => [name, "approved_leave", 8, "Ann Able"]));
      expect((await w.query(`SELECT status, COUNT(*)::int AS n FROM shifts GROUP BY status ORDER BY status`)).rows)
        .toEqual([{ status: "annual_leave", n: 3 }, { status: "cancelled", n: 1 }]);
      expect((await w.audit("UPDATE_SHIFTS_FOR_LEAVE"))[0].after.shifts).toHaveLength(3);
    });

    it("leave also reaches a shift that holds the id of the user account", async () => {
      await w.shift({ clinician_id: w.userId.clinician, date: addDays(today, 5) });
      await syncLeaveToRota({ clinicianId: w.ids.ann, leaveType: "sick", startDate: addDays(today, 5), endDate: addDays(today, 5) });
      expect((await tracker()).gaps).toMatchObject([{ reason: "sick" }]);
    });

    it("leave in a month that is not generated yet is a gap of the base pattern; generating the month keeps it one gap", async () => {
      const monday = mondayFrom(addMonths(today, 2));
      await w.pattern({ from: monday, to: monday });
      const leave = await w.leave(monday);
      expect(await runDailyGapDetection()).toMatchObject({ totalGaps: 1, coverRequestsCreated: 1 });
      const [gap] = (await tracker()).gaps;
      expect(gap).toMatchObject({ date: monday, reason: "approved_leave", shift_id: null, hours: 8, responsible_ops_manager: w.userId.ops_manager });

      const [year, month] = monday.split("-").map(Number);
      await w.as("super_admin").post("/rota/generate", { month, year });
      const after = (await tracker()).gaps;
      expect(after.map((g: any) => g.gap_id)).toEqual([gap.gap_id]);
      expect(after[0].shift_id).not.toBeNull();
      expect(await requests()).toHaveLength(1);
      expect(leave).toBeTruthy();
    });

    it("a base pattern slot without a shift is a vacancy, also in a month that is not generated, until it is (§10 pt4)", async () => {
      const monday = mondayFrom(addMonths(today, 2));
      await w.pattern({ from: monday, to: addDays(monday, 13) });
      const slots = [monday, addDays(monday, 7)].filter((d) => !bankHolidaysOf(Number(d.slice(0, 4))).has(d));
      expect(await runDailyGapDetection()).toMatchObject({ totalGaps: slots.length, coverRequestsCreated: slots.length });
      expect((await tracker()).gaps.map((g: any) => [g.date, g.reason, g.shift_id])).toEqual(slots.map((d) => [d, "vacancy", null]));

      for (const key of new Set(slots.map((d) => d.slice(0, 7)))) {
        const [year, month] = key.split("-").map(Number);
        await w.as("super_admin").post("/rota/generate", { month, year });
      }
      expect(await runDailyGapDetection()).toMatchObject({ totalGaps: 0 });
      expect((await requests()).filter((r) => r.status === "open")).toHaveLength(0);
    });

    it("a gap of the base pattern follows the leave: with its reason while there is one, a vacancy after that", async () => {
      const monday = mondayFrom(addMonths(today, 2));
      await w.pattern({ from: monday, to: monday });
      const leave: any = await w.leave(monday, monday, { leaveType: "sick" });
      await runDailyGapDetection();
      expect((await tracker()).gaps).toMatchObject([{ reason: "sick" }]);
      await w.query(`UPDATE app_records SET data = data || '{"approved": false}' WHERE id = $1`, [leave._id]);
      expect(await runDailyGapDetection()).toMatchObject({ totalGaps: 1, coverRequestsCreated: 0 });
      expect((await tracker()).gaps).toMatchObject([{ date: monday, reason: "vacancy" }]);
      expect(await requests()).toHaveLength(1);
    });

    it("a new pattern takes over the gap of the one it replaces, with its cover and its request", async () => {
      const monday = mondayFrom(addMonths(today, 2));
      const old = await w.pattern({ from: monday, to: monday });
      await w.leave(monday);
      await runDailyGapDetection();
      const [gap] = (await tracker()).gaps;
      await w.as("workforce").post("/rota/cover", { gapId: gap.id, clinicianId: w.ids.bob });
      await w.query(`UPDATE base_patterns SET is_active = false WHERE id = $1`, [old]);
      const next = await w.pattern({ from: monday, to: monday });
      expect(await runDailyGapDetection()).toMatchObject({ totalGaps: 0, coverRequestsCreated: 0 });
      expect((await w.query(`SELECT id, base_pattern_id FROM gaps`)).rows).toEqual([{ id: gap.gap_id, base_pattern_id: next }]);
    });

    it("generating a month leaves out who has left, and a slot that already has cover", async () => {
      const monday = mondayFrom(addMonths(today, 2));
      const [year, month] = monday.split("-").map(Number);
      const generate = async () => (await w.as("super_admin").post("/rota/generate", { month, year })).body.data;
      await w.pattern({ from: monday, to: monday });
      const leave: any = await w.leave(monday);
      await runDailyGapDetection();
      const [gap] = (await tracker()).gaps;
      await w.as("workforce").post("/rota/cover", { gapId: gap.id, clinicianId: w.ids.bob });
      await w.query(`UPDATE app_records SET data = data || '{"approved": false}' WHERE id = $1`, [leave._id]);
      expect(await generate()).toMatchObject({ created: 0, skipped_by_reason: { covered: 1 } });

      await w.query(`UPDATE shifts SET status = 'cancelled'`);
      await w.updateClinician(w.ids.ann, { isActive: false });
      await runDailyGapDetection();
      expect(await generate()).toMatchObject({ created: 0, skipped_by_reason: { left: 1 } });
      expect((await tracker()).gaps).toMatchObject([{ reason: "vacancy" }]);
    });

    it("cover that was cancelled does not keep a gap that is none any more", async () => {
      const monday = mondayFrom(addMonths(today, 2));
      await w.pattern({ from: monday, to: monday });
      const leave: any = await w.leave(monday);
      await runDailyGapDetection();
      const [gap] = (await tracker()).gaps;
      const { coverShift } = (await w.as("workforce").post("/rota/cover", { gapId: gap.id, clinicianId: w.ids.bob })).body.data;
      await w.as("workforce").patch(`/rota/shift/${coverShift.id}`, { status: "cancelled" });
      await w.query(`UPDATE app_records SET data = data || '{"approved": false}' WHERE id = $1`, [leave._id]);
      await runDailyGapDetection();
      expect((await tracker()).gaps).toMatchObject([{ reason: "vacancy" }]);
      const [year, month] = monday.split("-").map(Number);
      expect((await w.as("super_admin").post("/rota/generate", { month, year })).body.data).toMatchObject({ created: 1 });
      expect(await runDailyGapDetection()).toMatchObject({ totalGaps: 0 });
    });

    it("cover that becomes a training day opens the gap again, by leave and by hand", async () => {
      const date = addDays(today, 5);
      for (const how of ["leave", "hand"]) {
        const shift = await gapOn(date);
        const { coverShift } = (await w.as("workforce").post("/rota/cover", { gapId: shift.id, clinicianId: w.ids.bob })).body.data;
        await runDailyGapDetection();
        if (how === "leave") await syncLeaveToRota({ clinicianId: w.ids.bob, leaveType: "cppe", startDate: date, endDate: date });
        else await w.as("workforce").patch(`/rota/shift/${coverShift.id}`, { status: "cppe_training" });
        expect((await tracker()).gaps.map((g: any) => g.shift_id)).toEqual([shift.id]);
        await w.query(`DELETE FROM shifts`);
      }
    });

    it("a shift that is moved to another practice leaves a vacancy, and one that is covered can not be deleted", async () => {
      const monday = mondayFrom(addDays(today, 7));
      const id = await w.pattern({ from: monday, to: addDays(monday, 7) });
      const [first] = [await w.shift({ base_pattern_id: id, date: monday }), await w.shift({ base_pattern_id: id, date: addDays(monday, 7) })];
      expect((await w.as("workforce").patch(`/rota/shift/${first.id}`, { practice_id: w.ids.direct })).status).toBe(200);
      await runDailyGapDetection();
      const { gaps } = await tracker();
      expect(gaps).toMatchObject([{ date: monday, practice_name: "Own Practice", reason: "vacancy" }]);
      expect((await w.as("workforce").patch(`/rota/shift/${first.id}`, { practice_id: w.ids.own })).status).toBe(200);
      expect(await runDailyGapDetection()).toMatchObject({ totalGaps: 0 });

      await w.as("workforce").patch(`/rota/shift/${first.id}`, { status: "sick" });
      const { coverShift } = (await w.as("workforce").post("/rota/cover", { gapId: first.id, clinicianId: w.ids.bob })).body.data;
      expect((await w.as("ops_manager").delete(`/rota/shift/${first.id}`)).status).toBe(409);
      await w.as("workforce").patch(`/rota/shift/${coverShift.id}`, { status: "cancelled" });
      expect((await w.as("ops_manager").delete(`/rota/shift/${first.id}`)).status).toBe(200);
    });

    it("every request that is raised or closed is in the audit log", async () => {
      const shift = await w.shift({ date: addDays(today, 5), status: "sick" });
      await recordGap(shift);
      await runDailyGapDetection();
      expect(await w.audit("CREATE_COVER_REQUEST")).toMatchObject([{ after: { cover_request: { status: "open" } } }]);
      await syncLeaveToRota({ clinicianId: w.ids.ann, leaveType: "cppe", startDate: addDays(today, 5), endDate: addDays(today, 5) });
      expect(await w.audit("UPDATE_COVER_REQUEST")).toMatchObject([{ before: { cover_request: { status: "open" } }, after: { cover_request: { status: "cancelled" } } }]);
    });

    it("a clinician who drops out within 48 hours is a gap right away", async () => {
      const { id } = await gapIn(30, { clinician_id: w.ids.ann, status: "working" });
      expect((await w.as("workforce").patch(`/rota/shift/${id}`, { status: "sick" })).status).toBe(200);
      expect(sendMail).toHaveBeenCalledTimes(1);
      expect(await requests()).toMatchObject([{ status: "open" }]);
    });

    it("the endpoint needs the secret of the scheduler", async () => {
      const call = (auth?: string) => {
        const r = request(w.app).get("/api/v1/rota/cron/gaps");
        return auth ? r.set("Authorization", auth) : r;
      };
      expect((await call()).status).toBe(401);
      expect((await call("Bearer wrong")).status).toBe(401);
      expect((await call(`Bearer ${env.CRON_SECRET}`)).body).toMatchObject({ success: true, totalGaps: 0 });
      delete process.env.CRON_SECRET;
      expect((await call("Bearer undefined")).status).toBe(401);
      process.env.CRON_SECRET = env.CRON_SECRET;
    });
  });

  describe("ROT 08 — the gap tracker", () => {
    it("24 hours, 10, 25, 50, 80 and 150 days: red, red, amber, yellow, grey, grey", async () => {
      await gapIn(24);
      for (const n of [10, 25, 50, 80, 150]) await gapOn(addDays(today, n));
      const data = await tracker();
      expect(data.gaps.map((g: any) => g.urgency_band)).toEqual(["red", "red", "amber", "yellow", "grey", "grey"]);
      expect(data.gaps.map((g: any) => g.within_48h)).toEqual([true, false, false, false, false, false]);
      expect(data.by_band).toEqual({ red: 2, amber: 1, yellow: 1, grey: 2 });
      expect(data.by_month.reduce((sum: number, m: any) => sum + m.total, 0)).toBe(6);
    });

    it("the colours change after 14, 28 and 60 days (§10 pt6)", async () => {
      const edges: [number, string][] = [[0, "red"], [14, "red"], [15, "amber"], [28, "amber"], [29, "yellow"], [60, "yellow"], [61, "grey"]];
      for (const [n] of edges) await gapOn(addDays(today, n));
      expect((await tracker()).gaps.map((g: any) => [g.date, g.urgency_band])).toEqual(edges.map(([n, band]) => [addDays(today, n), band]));
    });

    it("each window ends where it says", async () => {
      const ends = { "14d": addDays(today, 14), "28d": addDays(today, 28), "2m": addMonths(today, 2), "3m": addMonths(today, 3), "6m": addMonths(today, 6) };
      for (const end of Object.values(ends)) for (const n of [0, 1]) await gapOn(addDays(end, n));
      for (const [window, end] of Object.entries(ends)) {
        const { gaps } = await tracker(`window=${window}`);
        expect([window, gaps[gaps.length - 1].date]).toEqual([window, end]);
      }
      expect((await w.as("workforce").get("/rota/gaps?window=9m")).status).toBe(400);
    });

    it("filters by ops manager and reason; a client without one is Unassigned; an ops manager may edit their own", async () => {
      await gapOn(addDays(today, 3));
      await gapOn(addDays(today, 3), { practice_id: w.ids.other });
      await gapOn(addDays(today, 3), { practice_id: w.ids.direct });
      const names = async (params: string) => (await tracker(`window=14d&${params}`)).gaps.map((g: any) => g.practice_name);
      expect(await names(`ops_manager=${w.userId.ops_manager}`)).toEqual(["Own Practice"]);
      expect(await names("ops_manager=unassigned")).toEqual(["Direct Surgery"]);
      expect(await names("reason=sick")).toEqual([]);
      const { gaps } = await tracker("window=14d", "ops_manager");
      expect(gaps.filter((g: any) => g.can_edit).map((g: any) => g.practice_name)).toEqual(["Own Practice"]);
      expect(gaps.find((g: any) => g.practice_name === "Direct Surgery").responsible_ops_manager_name).toBe("Unassigned");
    });
  });

  describe("ROT 09 — the cover tracker", () => {
    it("shows the requests with their status, and flags one that is unfilled 24 hours before", async () => {
      await gapIn(20);
      await gapOn(addDays(today, 20));
      await runDailyGapDetection();
      const { data } = (await w.as("director").get("/rota/cover-requests")).body;
      expect(data).toMatchObject({ status: "open", total: 2, alerts: 1 });
      expect(data.requests.map((r: any) => r.unfilled_alert)).toEqual([true, false]);
      expect(data.experience_choices).toContain("EMIS");
      const [first, second] = data.requests;

      expect((await w.as("ops_manager").patch(`/cover/${first.id}/experience`, { experience_options: ["EMIS", "EMIS"] })).body.data.experience_options).toEqual(["EMIS"]);
      expect((await w.as("ops_manager").patch(`/cover/${first.id}/experience`, { experience_options: ["Magic"] })).status).toBe(400);
      expect(await w.allowed((r) => w.as(r).patch(`/cover/${second.id}/experience`, { experience_options: [] }))).toEqual(["super_admin", "ops_manager", "workforce"]);

      expect((await w.as("workforce").post("/rota/cover", { gapId: second.gap_id, clinicianId: w.ids.ann })).status).toBe(201);
      const filled = (await w.as("workforce").get("/rota/cover-requests?status=filled")).body.data.requests;
      expect(filled).toMatchObject([{ id: second.id, filled_by_name: "Ann Able", unfilled_alert: false }]);
    });

    it("only a booking fills a request, and one that is raised by hand within 48 hours is emailed at once", async () => {
      const shift = await gapIn(30);
      const { id } = (await w.as("workforce").post("/cover/create", { shift_id: shift.id })).body.data;
      expect(sendMail).toHaveBeenCalledTimes(1);
      const set = async (status: string) => (await w.as("workforce").put(`/cover/${id}/status`, { status })).status;
      expect([await set("filled"), await set("assigned"), await set("cancelled"), await set("open")]).toEqual([400, 400, 200, 200]);
      expect(sendMail).toHaveBeenCalledTimes(2); // it was raised again
      await w.as("workforce").post("/rota/cover", { gapId: shift.id, clinicianId: w.ids.bob });
      expect([await set("open"), await set("cancelled")]).toEqual([409, 409]);
    });
  });

  describe("ROT 10 — the cover dashboard", () => {
    const month = addMonths(`${today.slice(0, 7)}-01`, 1);
    const [y, m] = month.split("-").map(Number);
    const dashboard = async (params = "") => (await w.as("director").get(`/rota/cover-dashboard?month=${m}&year=${y}${params}`)).body.data;

    it("100 hours needed and 80 covered is 80%; a cancelled shift is not in the 100; the filter changes the figures", async () => {
      // Ten slots of 10 hours: eight worked (one as cover), two gaps, next to one that is cancelled.
      const days: string[] = [];
      for (let d = month; days.length < 11; d = addDays(d, 1)) if (![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()) && !bankHolidaysOf(y).has(d)) days.push(d);
      const made: any[] = [];
      for (const [n, date] of days.entries()) {
        const practice = n < 7 ? w.ids.own : w.ids.direct;
        const day = new Date(`${date}T00:00:00Z`).getUTCDay();
        const id = await w.pattern({ practice, day, start: "08:00", end: "18:00", from: date, to: date });
        made.push(await w.shift({ base_pattern_id: id, practice_id: practice, date, start_time: "08:00", end_time: "18:00", booking_status: n % 2 ? "confirmed" : "provisional" }));
      }
      await w.as("workforce").patch(`/rota/shift/${made[0].id}`, { status: "sick" });
      await w.as("workforce").patch(`/rota/shift/${made[1].id}`, { status: "sick" });
      await w.as("workforce").patch(`/rota/shift/${made[7].id}`, { status: "sick" });
      await w.as("workforce").post("/rota/cover", { gapId: made[1].id, clinicianId: w.ids.bob });
      await w.as("workforce").patch(`/rota/shift/${made[10].id}`, { status: "cancelled" });

      const all = await dashboard();
      expect(all).toMatchObject({ hours_needed: 100, hours_filled: 80, hours_not_filled: 20, percent_covered: 80, percent_not_covered: 20, open_gaps: 2 });
      expect(all.by_reason.sick).toEqual({ gaps: 2, hours: 20 });
      expect(all.by_ops_manager.map((o: any) => [o.name, o.hours_needed, o.hours_filled])).toEqual([[expect.any(String), 70, 60], ["Unassigned", 30, 20]]);
      expect(await dashboard(`&ops_manager=${w.userId.ops_manager}`)).toMatchObject({ hours_needed: 70, percent_covered: 85.7 });
      expect(await dashboard("&ops_manager=unassigned")).toMatchObject({ hours_needed: 30, percent_covered: 66.7, by_ops_manager: [{ id: null }] });
    });

    it("a slot is still needed when its cover drops out", async () => {
      const day = mondayFrom(addDays(month, 7));
      const id = await w.pattern({ from: day, to: day });
      const shift = await gapOn(day, { base_pattern_id: id });
      const { coverShift } = (await w.as("workforce").post("/rota/cover", { gapId: shift.id, clinicianId: w.ids.bob })).body.data;
      expect(await dashboard()).toMatchObject({ hours_needed: 8, hours_filled: 8 });
      await w.as("workforce").patch(`/rota/shift/${coverShift.id}`, { status: "sick" });
      expect(await dashboard()).toMatchObject({ hours_needed: 8, hours_filled: 0, open_gaps: 1 });
    });

    it("the windows are 1 month, 6 weeks, 2 and 3 months, and nothing needed has no percentage", async () => {
      const to = async (window: string) => (await w.as("ops_manager").get(`/rota/cover-dashboard?window=${window}`)).body.data;
      expect((await to("6w")).to).toBe(addDays(today, 41));
      expect((await to("3m")).to).toBe(addDays(addMonths(today, 3), -1));
      expect(await to("1m")).toMatchObject({ from: today, hours_needed: 0, percent_covered: null });
      expect((await w.as("ops_manager").get("/rota/cover-dashboard?month=2")).status).toBe(400);
    });

    it("a slot of a month that is not generated counts as needed, and says so", async () => {
      await w.pattern({ from: mondayFrom(month), to: mondayFrom(month) });
      const data = await dashboard();
      expect(data).toMatchObject({ hours_needed: 8, hours_filled: 0, hours_not_generated: 8 });
    });
  });

  describe("ROT 11 — filling a gap", () => {
    const date = mondayFrom(addDays(today, 7));
    const offered = async (id: string, params = "") =>
      (await w.as("workforce").get(`/rota/gaps/${id}/clinicians?available_only=false${params}`)).body.data.clinicians.map((c: any) => c.fullName);

    it("a restricted clinician is never offered: at the practice, or at its PCN", async () => {
      const { id } = await gapOn(date);
      expect(await offered(id)).toEqual(["Ann Able", "Bob Busy"]);
      await w.restrict("pcn", w.ids.ownPcn);
      expect(await offered(id)).toEqual(["Bob Busy"]);
      await w.restrict("practice", w.ids.own, w.ids.bob);
      expect(await offered(id)).toEqual([]);
      expect(await offered((await gapOn(date, { practice_id: w.ids.other })).id)).toEqual(["Ann Able", "Bob Busy"]);
    });

    it("nor is someone who works at that time or is on leave", async () => {
      const { id } = await gapOn(date);
      await w.shift({ clinician_id: w.userId.clinician, practice_id: w.ids.other, date, start_time: "16:00", end_time: "18:00" });
      expect(await offered(id)).toEqual(["Bob Busy"]);
      await w.leave(date, date, { clinician: w.ids.bob });
      expect(await offered(id)).toEqual([]);
      // Nor can they be booked, as cover or on a shift, although no shift says that they are away.
      const refused = await w.as("workforce").post("/rota/cover", { gapId: id, clinicianId: w.ids.bob });
      expect([refused.status, refused.body.message]).toEqual([409, `This clinician has approved annual leave on ${date}`]);
      const shift = { clinician_id: w.ids.bob, practice_id: w.ids.own, date, start_time: "09:00", end_time: "10:00" };
      expect((await w.as("workforce").post("/rota/shift", shift)).status).toBe(409);
    });

    it("filters by availability, system, type, workstream and competency", async () => {
      const { id } = await gapOn(date);
      await w.updateClinician(w.ids.ann, { availability: { ranges: [{ day: "Mon", from: "08:00", to: "18:00" }] }, systemsInUse: ["EMIS"], scopeWorkstreams: ["SMR"], specialisms: ["Diabetes"] });
      await w.updateClinician(w.ids.bob, { availability: { ranges: [{ day: "Mon", from: "10:00", to: "18:00" }] }, systemsInUse: ["SystmOne"] });
      expect((await w.as("workforce").get(`/rota/gaps/${id}/clinicians`)).body.data.clinicians.map((c: any) => c.fullName)).toEqual(["Ann Able"]);
      expect(await offered(id, "&system=SystmOne")).toEqual(["Bob Busy"]);
      expect(await offered(id, "&type=technician")).toEqual(["Bob Busy"]);
      expect(await offered(id, "&workstream=smr")).toEqual(["Ann Able"]);
      expect(await offered(id, "&competency=diab")).toEqual(["Ann Able"]);
    });

    it("choosing one makes the cover booking, also for a gap of the base pattern without a shift", async () => {
      const monday = mondayFrom(addMonths(today, 2));
      await w.pattern({ from: monday, to: monday });
      await w.leave(monday);
      await runDailyGapDetection();
      const [gap] = (await tracker()).gaps;
      expect(await offered(gap.id)).toEqual(["Bob Busy"]);
      const r = await w.as("ops_manager").post("/rota/cover", { gapId: gap.id, clinicianId: w.ids.bob });
      expect(r.body.data.coverShift).toMatchObject({ status: "cover", project_code: "COVER", service_code: "GP", hours: 8, date: monday, clinician_id: w.ids.bob });
      expect((await tracker()).gaps).toEqual([]);
      const [year, month] = monday.split("-").map(Number);
      await w.as("super_admin").post("/rota/generate", { month, year });
      await runDailyGapDetection();
      expect((await tracker()).gaps).toEqual([]);
    });

    it("an ops manager looks for clinicians for their own clients only", async () => {
      const { id } = await gapOn(date, { practice_id: w.ids.other });
      expect((await w.as("ops_manager").get(`/rota/gaps/${id}/clinicians`)).status).toBe(403);
      expect(await w.allowed((r) => w.as(r).get(`/rota/gaps/${id}/clinicians`))).toEqual(["super_admin", "workforce"]);
    });
  });

  it("the time until a shift follows the clock in the UK, also in summer", () => {
    expect(londonInstant("2027-07-01", "09:00")).toBe(Date.parse("2027-07-01T08:00:00Z"));
    expect(londonInstant("2027-01-04", "09:00")).toBe(Date.parse("2027-01-04T09:00:00Z"));
    expect(startsIn("2027-07-01", "09:00", "10:00", Date.parse("2027-06-30T08:00:00Z"))).toEqual({ hours: 24, over: false });
  });

  it("the hours around a change of the clocks are exact", () => {
    const utc = (date: string, time: string) => new Date(londonInstant(date, time)).toISOString().slice(0, 16);
    // 31 October 2027: 01:00 to 01:59 comes twice, and the first one is meant.
    expect(["00:30", "01:00", "01:30", "02:00", "09:00"].map((t) => utc("2027-10-31", t)))
      .toEqual(["2027-10-30T23:30", "2027-10-31T00:00", "2027-10-31T00:30", "2027-10-31T02:00", "2027-10-31T09:00"]);
    // 28 March 2027: 01:00 to 01:59 does not exist, and counts on from midnight.
    expect(["00:30", "01:30", "02:00", "09:00"].map((t) => utc("2027-03-28", t)))
      .toEqual(["2027-03-28T00:30", "2027-03-28T01:30", "2027-03-28T01:00", "2027-03-28T08:00"]);
  });
});
