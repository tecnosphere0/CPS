import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { query } from "../config/db.js";
import { gapUrgencyBand } from "../config/rotaConfig.js";
import { addDays, londonToday, toDateOnly } from "../lib/dateOnly.js";
import { recordGap } from "../lib/rotaGaps.js";
import { fetchShiftCountsByClinician } from "../lib/shiftCounts.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import { runDailyGapDetection } from "../services/rotaGapService.js";
import { syncLeaveToRota } from "../controllers/leaveController.js";
import Clinician from "../models/Clinician.js";
import Contract from "../models/Contract.js";
import CoverRequest from "../models/CoverRequest.js";
import Gap from "../models/Gap.js";
import PCN from "../models/PCN.js";
import Practice from "../models/Practice.js";
import RotaConfirmation from "../models/RotaConfirmation.js";
import RotaSend from "../models/RotaSend.js";
import Shift from "../models/Shift.js";
import { hoursFromTimes } from "../lib/shiftHours.js";

/**
 * Module 05 / Step 1 — the rota data model: one shift table, gaps, cover requests, confirmations and
 * sends (spec §6.2, §10 pt2). cps_test only.
 */
const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");

describe("Module 05 / Step 1 — rota data model", () => {
  let sa = "", clinToken = "", opsId = "", clinicianId = "", pcnId = "", practiceId = "", directId = "", coverA = "", coverB = "";
  const today = londonToday();
  const auth = (r: any, t = sa) => r.set("Authorization", `Bearer ${t}`);

  beforeAll(async () => {
    await setupTestDb();
    const login = async (email: string) =>
      (await request(app).post("/api/auth/login").send({ email, password: testPassword })).body.token;
    sa = await login("superadmin@coreprescribing.co.uk");
    clinToken = await login("clinician@coreprescribing.co.uk");
    const user = (role: string) => prisma.user.findFirst({ where: { role: role as any, email: { endsWith: "@coreprescribing.co.uk" } } });
    opsId = (await user("ops_manager"))!.id;
    clinicianId = (await user("clinician"))!.id;
    pcnId = idOf(await (PCN as any).create({ name: "Rota PCN", isActive: true }));
    practiceId = idOf(await (Practice as any).create({ name: "Rota Practice", pcn: pcnId, practiceType: "PCN" }));
    directId = idOf(await (Practice as any).create({ name: "Direct Surgery" }));
    [coverA, coverB] = [idOf(await (Clinician as any).create({ fullName: "Cover A" })), idOf(await (Clinician as any).create({ fullName: "Cover B" }))];
    await (Contract as any).create({
      title: "Rota contract", clientType: "PCN", client: pcnId, contractType: "ARRS", status: "active",
      startDate: "2026-01-01", responsibleOpsManager: opsId, isActive: true,
    });
  });
  afterEach(async () => {
    await query(`TRUNCATE shifts, gaps, cover_requests, rota_confirmations, rota_sends, base_patterns, timesheets, timesheet_entries CASCADE`);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  const shift = (over: any = {}) =>
    Shift.create({ clinician_id: clinicianId, practice_id: practiceId, date: "2027-02-01", start_time: "09:00", end_time: "17:00", ...over }) as any;

  describe("shifts", () => {
    it("works out the hours from the times, not from the hours that are sent (§10 pt11)", async () => {
      expect((await shift({ end_time: "13:30", hours: 99 })).hours).toBe(4.5);
      const s = await shift({ date: "2027-02-02" });
      expect((await Shift.findByIdAndUpdate(s.id, { end_time: "12:00" }) as any).hours).toBe(3);
      expect(() => hoursFromTimes("17:00", "09:00")).toThrow("end_time must be after start_time");
    });

    it("keeps the calendar day in any server timezone, at month and year ends and clock changes", async () => {
      for (const date of ["2026-12-31", "2027-01-01", "2027-02-28", "2027-03-28", "2027-10-31"]) {
        const s = await shift({ date });
        expect(s.date).toBe(date);
        expect((await Shift.findById(s.id) as any).date).toBe(date);
      }
    });

    it("fills in the client from the practice: its PCN, or the practice itself", async () => {
      expect(await shift()).toMatchObject({ client_id: pcnId, client_type: "PCN", booking_status: "provisional" });
      expect(await shift({ practice_id: directId })).toMatchObject({ client_id: directId, client_type: "Practice" });
    });

    it("stores cppe as cppe_training and refuses a status that is not in the list", async () => {
      expect((await shift({ status: "cppe" })).status).toBe("cppe_training");
      await expect(shift({ status: "bank_holiday" })).rejects.toThrow(/Invalid shift status/);
      await expect(shift({ booking_status: "maybe" })).rejects.toThrow(/Invalid booking status/);
    });

    it("counts each shift once per clinician, without gaps and cancelled ones", async () => {
      await shift();
      await shift({ date: "2027-02-02", status: "cancelled" });
      expect((await fetchShiftCountsByClinician()).get(clinicianId)).toBe(1);
    });

    it("a leave day has no working hours, also after an edit; they come back with the work", async () => {
      const s = await shift();
      await syncLeaveToRota({ clinicianId, leaveType: "annual", startDate: "2027-02-01", endDate: "2027-02-01" });
      const hours = async (patch: any) => (await Shift.findByIdAndUpdate(s.id, patch) as any).hours || 0;
      expect(await hours({ start_time: "09:00", end_time: "17:00", hourly_rate: 40 })).toBe(0);
      expect(await hours({ status: "working" })).toBe(8);
    });

    it("approved CPPE leave is written to the shift", async () => {
      const s = await shift();
      await syncLeaveToRota({ clinicianId, leaveType: "cppe", startDate: "2027-02-01", endDate: "2027-02-01" });
      expect((await Shift.findById(s.id) as any).status).toBe("cppe_training");
    });
  });

  describe("gaps", () => {
    it("bands follow §10 pt6 at each edge", () => {
      const band = (n: number) => gapUrgencyBand(addDays("2027-01-01", n), "2027-01-01");
      expect([0, 14, 15, 28, 29, 60, 61].map(band)).toEqual(["red", "red", "amber", "amber", "yellow", "yellow", "grey"]);
    });

    it("the UK date is used for today, also when UTC is still on the day before", () => {
      expect(londonToday(new Date("2026-07-01T23:30:00Z"))).toBe("2026-07-02"); // BST
      expect(londonToday(new Date("2026-12-01T23:30:00Z"))).toBe("2026-12-01"); // GMT
    });

    it("belongs to the ops manager on the client's contract, else Unassigned (§10 pt10)", async () => {
      const g: any = await recordGap(await shift({ clinician_id: null, status: "gap" }), "sick");
      expect(g).toMatchObject({ reason: "sick", responsible_ops_manager: opsId, date: "2027-02-01", hours: 8, practice_name: "Rota Practice" });
      const none: any = await recordGap(await shift({ clinician_id: null, status: "gap", practice_id: directId }));
      expect(none).toMatchObject({ reason: "vacancy", responsible_ops_manager: null, responsible_ops_manager_name: "Unassigned" });
    });

    it("takes the reason and the hours of the slot from a sick or annual leave shift (§10 pt4)", async () => {
      for (const [leaveType, date, reason] of [["sick", "2027-02-01", "sick"], ["annual", "2027-02-02", "approved_leave"]]) {
        const s = await shift({ date });
        await syncLeaveToRota({ clinicianId, leaveType, startDate: date, endDate: date });
        expect(await recordGap(await Shift.findById(s.id) as any)).toMatchObject({ reason, hours: 8, clinician_id: clinicianId });
      }
    });

    it("the daily job finds the ops manager of gaps that were stored without one, also far ahead", async () => {
      const at = addDays(today, 90);
      const s = await shift({ clinician_id: null, status: "gap", date: at });
      await query(
        `INSERT INTO gaps (shift_id, practice_id, date, urgency_band, reason) VALUES ($1, $2, $3, 'grey', 'sick'), (NULL, $2, $3, 'grey', 'sick')`,
        [s.id, practiceId, at]
      );
      await runDailyGapDetection();
      const { rows } = await query(`SELECT responsible_ops_manager, reason, client_id FROM gaps`);
      expect(rows).toEqual(Array(2).fill({ responsible_ops_manager: opsId, reason: "sick", client_id: pcnId }));
    });

    it("a gap without a shift is closed with its request", async () => {
      const g: any = await recordGap({ practice_id: practiceId, date: today, start_time: "09:00", end_time: "12:00" });
      const { request }: any = await CoverRequest.createForGap(g.id);
      const open = async () => (await Gap.findOpen({ from: today, to: today })).length;
      expect(await open()).toBe(1);
      await CoverRequest.updateStatus(request.id, "cancelled");
      expect(await open()).toBe(0);
    });

    it("a shift has one gap, which follows the shift and keeps its reason", async () => {
      const s = await shift({ clinician_id: null, status: "gap" });
      const first: any = await recordGap(s, "sick");
      const again: any = await recordGap(await Shift.findByIdAndUpdate(s.id, { date: "2027-02-03" }) as any);
      expect(again).toMatchObject({ id: first.id, date: "2027-02-03", reason: "sick" });
    });

    it("the daily job raises one request per gap, however often it runs", async () => {
      const at = addDays(today, 5);
      await shift({ clinician_id: null, status: "gap", date: at });
      const opsEmail = process.env.OPS_EMAIL;
      delete process.env.OPS_EMAIL; // no email from a test
      try {
        expect(await runDailyGapDetection()).toMatchObject({ totalGaps: 1, coverRequestsCreated: 1 });
        expect(await runDailyGapDetection()).toMatchObject({ totalGaps: 1, coverRequestsCreated: 0, coverRequestsExisting: 1 });
      } finally {
        if (opsEmail !== undefined) process.env.OPS_EMAIL = opsEmail;
      }
      expect(await CoverRequest.getOpen()).toHaveLength(1);
    });

    it("a cover email that cannot be sent does not keep the other gaps from their request", async () => {
      for (const n of [5, 6]) await shift({ clinician_id: null, status: "gap", date: addDays(today, n) });
      const keys = ["EMAIL_HOST", "EMAIL_PORT", "OPS_EMAIL"];
      const before = keys.map((k) => process.env[k]);
      Object.assign(process.env, { EMAIL_HOST: "127.0.0.1", EMAIL_PORT: "1", OPS_EMAIL: "ops@test.local" }); // nothing listens there
      const log = console.error;
      console.error = () => {};
      try {
        expect(await runDailyGapDetection()).toMatchObject({ coverRequestsCreated: 2, coverRequestEmailsSent: 0 });
        expect(await runDailyGapDetection()).toMatchObject({ coverRequestsCreated: 0, coverRequestsExisting: 2 });
      } finally {
        console.error = log;
        keys.forEach((k, i) => { if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i]; });
      }
      expect((await CoverRequest.getOpen()).map((r) => r.email_sent_at)).toEqual([null, null]);
    });

    it("is no longer open once a cover shift fills it, and is open again if that is cancelled", async () => {
      const g: any = await recordGap({ practice_id: practiceId, date: today, start_time: "09:00", end_time: "12:00", hours: 3 });
      const open = async () => (await Gap.findOpen({ from: today, to: today })).length;
      expect(await open()).toBe(1);
      const cover = await shift({ date: today, status: "cover", is_cover: true, gap_id: g.id });
      expect(await open()).toBe(0);
      await Shift.findByIdAndUpdate(cover.id, { status: "cancelled" });
      expect(await open()).toBe(1);
    });
  });

  describe("confirmations and sends", () => {
    it("a rota is confirmed when both people have; a second click keeps the first record (§10 pt13)", async () => {
      const key = { client_id: pcnId, client_type: "PCN" as const, month: 2, year: 2027 };
      expect(await RotaConfirmation.confirm({ ...key, by: "ops", user_id: opsId })).toMatchObject({ is_confirmed: false, ops_confirmed_by: opsId });
      const wf = (await prisma.user.findFirst({ where: { role: "workforce" as any } }))!.id;
      const both: any = await RotaConfirmation.confirm({ ...key, by: "workforce", user_id: wf });
      expect(both).toMatchObject({ is_confirmed: true, workforce_confirmed_by: wf, ops_confirmed_by: opsId });
      const third = (await prisma.user.findFirst({ where: { role: "super_admin" as any } }))!.id;
      expect((await RotaConfirmation.confirm({ ...key, by: "ops", user_id: third }) as any).ops_confirmed_by).toBe(opsId);
      await expect(RotaConfirmation.confirm({ ...key, by: "ops", user_id: wf })).rejects.toMatchObject({ statusCode: 403 }); // one person is not both
      expect((await query(`SELECT COUNT(*)::int AS n FROM rota_confirmations`)).rows[0].n).toBe(1);
    });

    it("keeps every send; only the first is not marked updated, also when two arrive together (§10 pt14)", async () => {
      const send = (over: any = {}) => RotaSend.record({ client_id: pcnId, month: 2, year: 2027, recipient_emails: ["a@test.local"], ...over });
      await Promise.all([send({ sent_by_type: "job" }), send({ sent_by: opsId })]);
      await send({ sent_by: opsId });
      const history = await RotaSend.find({ client_id: pcnId, month: 2, year: 2027 });
      expect(history.map((h: any) => h.is_update).sort()).toEqual([false, true, true]);
      expect(history[0]).toMatchObject({ sent_by: opsId, recipient_emails: ["a@test.local"] });
    });
  });

  describe("API on the one table", () => {
    const create = (over: any = {}) =>
      auth(request(app).post("/api/v1/rota/shift")).send({ practice_id: practiceId, clinician_id: clinicianId, date: "2027-02-01", start_time: "09:00", end_time: "17:00", status: "working", ...over });

    it("a created shift shows once, to staff and to the clinician; edit and delete act on that same row", async () => {
      const created = await create({ hourly_rate: 30, clinical_system: "EMIS" });
      expect(created.status).toBe(201);
      const id = created.body.data.id;
      const month = async (path: string, t: string) => (await auth(request(app).get(`${path}?month=2&year=2027`), t)).body.data.shifts;
      for (const list of [await month("/api/v1/rota", sa), await month("/api/v1/rota/my", clinToken)]) {
        expect(list).toHaveLength(1);
        expect(list[0]).toMatchObject({ id, date: "2027-02-01", shift_date: "2027-02-01", status: "working", practice_id: practiceId, practice_name: "Rota Practice", hours: 8, hourly_rate: 30, clinical_system: "EMIS" });
      }
      const patched = await auth(request(app).patch(`/api/v1/rota/shift/${id}`)).send({ status: "cppe", start_time: "10:00" });
      expect(patched.body.data).toMatchObject({ status: "cppe_training", hours: 7, date: "2027-02-01" });
      expect((await auth(request(app).patch(`/api/v1/rota/shift/${id}`)).send({ status: "bank_holiday" })).status).toBe(400);
      expect((await auth(request(app).delete(`/api/v1/rota/shift/${id}`))).status).toBe(200);
      expect(await month("/api/v1/rota", sa)).toHaveLength(0);
    });

    it("a gap shift is in the gap report, and a cover request is raised once for it", async () => {
      const at = addDays(today, 3);
      const id = (await create({ clinician_id: null, status: "gap", date: at })).body.data.id;
      const report = await auth(request(app).get("/api/v1/rota/gaps"));
      expect(report.body.data.gaps).toHaveLength(1);
      expect(report.body.data.gaps[0]).toMatchObject({ id, date: at, status: "gap", reason: "vacancy", urgency_band: "red", responsible_ops_manager: opsId });

      const raise = () => auth(request(app).post("/api/v1/cover/create")).send({ shift_id: id });
      const [first, second] = [await raise(), await raise()];
      expect([first.status, second.status]).toEqual([201, 200]);
      expect(second.body.data.id).toBe(first.body.data.id);
      const listed = await auth(request(app).get("/api/v1/rota/cover-requests"));
      expect(listed.body.data.requests).toHaveLength(1);
      expect(listed.body.data.requests[0]).toMatchObject({ shift_id: id, date: at, practice_name: "Rota Practice", hours_needed: 8, status: "open" });
    });

    const assign = (gapId: string, who = clinicianId) => auth(request(app).post("/api/v1/rota/cover")).send({ gapId, clinicianId: who });

    it("assigning cover books the shift, links it to the gap and closes the request", async () => {
      const gapShift = await shift({ clinician_id: null, status: "gap", date: addDays(today, 3) });
      const gap: any = await recordGap(gapShift);
      await CoverRequest.createForGap(gap.id);
      const { status, body } = await assign(gapShift.id);
      expect(status).toBe(201);
      expect(body.data.coverShift).toMatchObject({ status: "cover", project_code: "COVER", gap_id: gap.id, original_gap_id: gapShift.id, date: gapShift.date, client_id: pcnId });
      expect(await CoverRequest.findByGapId(gap.id)).toMatchObject({ status: "filled", filled_by: clinicianId });
      expect(await Gap.findOpen({ from: today, to: addDays(today, 14) })).toHaveLength(0);
      expect((await assign(gapShift.id)).status).toBe(409);
    });

    it.each(["cancelled", "deleted"])("a gap is open again, with its request, when its cover shift is %s", async (how) => {
      const gapShift = await shift({ clinician_id: null, status: "gap", date: addDays(today, 3) });
      const gap: any = await recordGap(gapShift);
      await CoverRequest.createForGap(gap.id);
      await query(`UPDATE cover_requests SET email_sent_at = NOW()`);
      const cover = (await assign(gapShift.id)).body.data.coverShift;
      const url = `/api/v1/rota/shift/${cover.id}`;
      const r = how === "cancelled"
        ? await auth(request(app).patch(url)).send({ status: "cancelled" })
        : await auth(request(app).delete(url));
      expect(r.status).toBe(200);
      expect((await Shift.findById(gapShift.id) as any).status).toBe("gap");
      expect((await Gap.findOpen({ from: today, to: addDays(today, 14) })).map((g: any) => g.id)).toEqual([gap.id]);
      expect(await CoverRequest.findByGapId(gap.id)).toMatchObject({ status: "open", filled_by: null, email_sent_at: null });
      expect((await assign(gapShift.id)).status).toBe(201);
    });

    it("cover can be assigned for a sick shift, once, and the sickness stays on the rota (§10 pt4)", async () => {
      const s = await shift({ date: addDays(today, 3), status: "sick" });
      const gap: any = await recordGap(s);
      expect((await assign(s.id, coverA)).status).toBe(201);
      expect((await Shift.findById(s.id) as any).status).toBe("sick");
      expect(await Gap.findOpen({ from: today, to: addDays(today, 14) })).toHaveLength(0);
      expect((await assign(gap.id, coverA)).status).toBe(409);
    });

    it("cover whose clinician drops out is replaced without opening the first gap again", async () => {
      const s = await shift({ date: addDays(today, 3), status: "sick" });
      const gap: any = await recordGap(s);
      const first = (await assign(gap.id, coverA)).body.data.coverShift;
      await auth(request(app).patch(`/api/v1/rota/shift/${first.id}`)).send({ status: "gap", clinician_id: null });
      const open = async () => (await Gap.findOpen({ from: today, to: addDays(today, 14) })).map((g: any) => g.shift_id);
      expect(await open()).toEqual([first.id]);
      expect((await assign(first.id, coverB)).body.data.coverShift.gap_id).toBe(gap.id);
      expect(await open()).toEqual([]);
      expect((await assign(s.id, coverB)).status).toBe(409);
    });

    it.each(["cancelled", "deleted"])("sick cover that has cover itself can be %s without opening the slot again", async (how) => {
      const s = await shift({ date: addDays(today, 3), status: "sick" });
      const gap: any = await recordGap(s);
      const first = (await assign(gap.id, coverA)).body.data.coverShift;
      await Shift.findByIdAndUpdate(first.id, { status: "sick" });
      const second = (await assign(first.id, coverB)).body.data.coverShift;
      const url = `/api/v1/rota/shift/${first.id}`;
      if (how === "cancelled") await auth(request(app).patch(url)).send({ status: "cancelled" });
      else await auth(request(app).delete(url));
      expect((await Shift.findById(second.id) as any).gap_id).toBe(gap.id);
      expect(await Gap.findOpen({ from: today, to: addDays(today, 14) })).toHaveLength(0);
    });

    it("cancelling a sick shift and then its cover does not bring the slot back", async () => {
      const s = await shift({ date: addDays(today, 3), status: "sick" });
      const cover = (await assign((await recordGap(s) as any).id, coverA)).body.data.coverShift;
      for (const id of [s.id, cover.id]) await auth(request(app).patch(`/api/v1/rota/shift/${id}`)).send({ status: "cancelled" });
      expect((await Shift.findById(s.id) as any).status).toBe("cancelled");
      expect(await Gap.findOpen({ from: today, to: addDays(today, 14) })).toHaveLength(0);
    });

    it("a cover shift that was cancelled by mistake can be taken up again, unless someone else covers by then", async () => {
      const gapShift = await shift({ clinician_id: null, status: "gap", date: addDays(today, 3) });
      const gap: any = await recordGap(gapShift);
      await CoverRequest.createForGap(gap.id);
      const cover = (await assign(gapShift.id)).body.data.coverShift;
      const set = async (id: string, status: string) => (await auth(request(app).patch(`/api/v1/rota/shift/${id}`)).send({ status })).status;
      expect(await set(cover.id, "cancelled")).toBe(200);
      expect(await set(cover.id, "cover")).toBe(200);
      expect(await CoverRequest.findByGapId(gap.id)).toMatchObject({ status: "filled", filled_by: clinicianId });
      expect((await Shift.findById(gapShift.id) as any).status).toBe("cancelled");
      await set(cover.id, "cancelled");
      const other = await assign(gapShift.id);
      expect(other.status).toBe(201);
      expect(await set(cover.id, "cover")).toBe(409);
      await set(other.body.data.coverShift.id, "cancelled");
      await auth(request(app).patch(`/api/v1/rota/shift/${gapShift.id}`)).send({ status: "working", clinician_id: clinicianId }); // staffed directly
      expect(await set(cover.id, "cover")).toBe(409);
    });

    it("a staffed shift that becomes a gap again gets its request opened again", async () => {
      const { id } = (await create({ clinician_id: null, status: "gap", date: addDays(today, 3) })).body.data;
      const gap: any = await Gap.findByIdOrShiftId(id);
      const { request: cr }: any = await CoverRequest.createForGap(gap.id);
      const patch = (body: any) => auth(request(app).patch(`/api/v1/rota/shift/${id}`)).send(body);
      await patch({ clinician_id: clinicianId, status: "working" });
      await CoverRequest.assign(cr.id, clinicianId);
      await patch({ clinician_id: null, status: "gap" });
      expect(await CoverRequest.findByGapId(gap.id)).toMatchObject({ status: "open", filled_by: null });
    });

    it("a cover request that is refused for its status leaves nothing behind", async () => {
      const r = await auth(request(app).post("/api/v1/cover/create")).send({ practice_id: practiceId, date: "2027-02-04", status: "urgent" });
      expect(r.status).toBe(400);
      expect((await query(`SELECT COUNT(*)::int AS n FROM gaps`)).rows[0].n).toBe(0);
    });

    it("a cancelled shift does not hide the working shift of that day in the grid", async () => {
      const working = await shift({ end_time: "12:00" });
      await shift({ start_time: "14:00", status: "cancelled" });
      const r = await auth(request(app).get("/api/v1/rota?month=2&year=2027"));
      expect(r.body.data.clinicians[0].shifts["2027-02-01"].id).toBe(working.id);
    });

    it("the notes on a shift go to staff, not to the clinician", async () => {
      await shift({ workstreams_notes: "internal" });
      const notes = async (path: string, t: string) =>
        (await auth(request(app).get(`${path}?month=2&year=2027`), t)).body.data.shifts.map((s: any) => s.workstreams_notes);
      expect(await notes("/api/v1/rota", sa)).toEqual(["internal"]);
      expect(await notes("/api/v1/rota/my", clinToken)).toEqual([undefined]);
      expect(await notes("/api/v1/rota/timesheet/my", clinToken)).toEqual([undefined]);
    });

    it("a cover request without a shift needs a practice and a date", async () => {
      const post = (body: any) => auth(request(app).post("/api/v1/cover/create")).send(body);
      expect((await post({ reason: "sick" })).status).toBe(400);
      expect((await post({ shift_id: "00000000-0000-4000-8000-000000000000" })).status).toBe(404);
      const r = await post({ practice_id: practiceId, date: "2027-02-04", start_time: "09:00", end_time: "12:00", reason: "sick" });
      expect(r.status).toBe(201);
      expect(r.body.data).toMatchObject({ reason: "sick", hours_needed: 3, date: "2027-02-04" });
    });

    it("generating a month twice adds nothing, and leaves edited and hand-made shifts alone (§10 pt3)", async () => {
      await query(
        `INSERT INTO base_patterns (clinician_id, surgery_id, day_of_week, start_time, end_time, expected_hours, effective_from)
         VALUES ($1, $2, 1, '09:00', '13:00', 4, '2026-01-01'), ($1, $2, 1, '14:00', '17:00', 3, '2026-01-01')`,
        [clinicianId, practiceId]
      );
      await shift({ date: "2027-02-22" }); // by hand, on one of the four Mondays
      const generate = async () => (await auth(request(app).post("/api/v1/rota/generate")).send({ month: 2, year: 2027 })).body.data;
      expect((await generate()).created).toBe(6);
      const { rows } = await query(`SELECT id, date FROM shifts WHERE base_pattern_id IS NOT NULL ORDER BY date, start_time`);
      expect([...new Set(rows.map((r: any) => toDateOnly(r.date)))]).toEqual(["2027-02-01", "2027-02-08", "2027-02-15"]);
      await Shift.findByIdAndUpdate(rows[0].id, { status: "cancelled" });
      expect((await generate()).created).toBe(0);
      expect((await Shift.findById(rows[0].id) as any).status).toBe("cancelled");
    });

    it("a replaced pattern does not book the clinician twice, and a pattern stops on its last day", async () => {
      const pattern = async (start: string, end: string, from: string, to: string | null = null) => (await query(
        `INSERT INTO base_patterns (clinician_id, surgery_id, day_of_week, start_time, end_time, expected_hours, effective_from, effective_to)
         VALUES ($1, $2, 1, $3, $4, 7.5, $5, $6) RETURNING id`, [clinicianId, practiceId, start, end, from, to])).rows[0].id;
      const generate = async (month: number) => (await auth(request(app).post("/api/v1/rota/generate")).send({ month, year: 2027 })).body.data.created;
      const old = await pattern("09:00", "17:00", "2026-01-01");
      expect(await generate(2)).toBe(4);
      expect((await query(`SELECT DISTINCT hours FROM shifts`)).rows).toEqual([{ hours: "8.00" }]); // from the times, not 7.5
      await query(`UPDATE base_patterns SET is_active = false WHERE id = $1`, [old]);
      await pattern("10:00", "14:00", "2026-01-01", "2027-03-08");
      expect(await generate(2)).toBe(0);
      await query(`UPDATE shifts SET status = 'cancelled' WHERE base_pattern_id = $1`, [old]);
      expect(await generate(2)).toBe(4); // the old ones are out of the way
      expect(await generate(3)).toBe(2); // 1 and 8 March
    });

    it("two shifts at one practice on a day are one timesheet entry with the hours of both", async () => {
      const morning = await shift({ end_time: "13:00", booking_status: "confirmed" });
      const afternoon = await shift({ start_time: "14:00", booking_status: "confirmed" });
      const entries = async () =>
        (await query(`SELECT expected_hours, actual_hours FROM timesheet_entries`)).rows.map((e: any) => [Number(e.expected_hours), e.actual_hours]);
      for (const path of ["/api/v1/rota/timesheet/my?month=2&year=2027", "/api/timesheets/my/2/2027"]) {
        await query(`TRUNCATE timesheets, timesheet_entries CASCADE`);
        expect((await auth(request(app).get(path), clinToken)).status).toBe(200);
        expect(await entries()).toEqual([[7, null]]);
      }
      const save = (id: string) => auth(request(app).put(`/api/v1/rota/timesheet/shift/${id}`), clinToken).send({ start_time: "09:00", end_time: "17:00" });
      expect((await save(morning.id)).status).toBe(200);
      expect((await save(afternoon.id)).status).toBe(409); // would replace the hours just saved
      expect((await entries()).map(([, actual]: any) => Number(actual))).toEqual([8]);
    });

    it("a shift whose practice is not a known id does not break the timesheets", async () => {
      await shift({ practice_id: "P84001" });
      for (const path of ["/api/v1/rota/timesheet/my?month=2&year=2027", "/api/timesheets/my/2/2027"]) {
        expect((await auth(request(app).get(path), clinToken)).status).toBe(200);
      }
    });

    it("a clinician's timesheet is filled from the confirmed shifts, on the right day (ROT 16)", async () => {
      await shift({ date: "2027-02-01", booking_status: "confirmed" });
      await shift({ date: "2027-02-02", status: "annual_leave", booking_status: "confirmed" });
      const later = await shift({ date: "2027-02-03" }); // provisional
      const r = await auth(request(app).get("/api/v1/rota/timesheet/my?month=2&year=2027"), clinToken);
      expect(r.status).toBe(200);
      const { rows } = await query(`SELECT shift_date, expected_hours FROM timesheet_entries`);
      expect(rows.map((e: any) => [toDateOnly(e.shift_date), Number(e.expected_hours)])).toEqual([["2027-02-01", 8]]);
      await Shift.findByIdAndUpdate(later.id, { booking_status: "confirmed" });
      await auth(request(app).get("/api/timesheets/my/2/2027"), clinToken);
      expect((await query(`SELECT 1 FROM timesheet_entries`)).rows).toHaveLength(2);
    });
  });
});
