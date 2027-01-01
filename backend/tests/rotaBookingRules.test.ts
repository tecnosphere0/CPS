import { AsyncResource } from "async_hooks";
import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { inTransaction, query } from "../config/db.js";
import { bankHolidaysOf } from "../lib/bankHolidays.js";
import { lockBookings } from "../lib/bookingRules.js";
import { addDays, londonToday } from "../lib/dateOnly.js";
import { dailyBreakdown } from "../lib/dailyBreakdown.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import { syncLeaveToRota } from "../controllers/leaveController.js";
import Clinician from "../models/Clinician.js";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";
import ClinicianLeaveEntry from "../models/ClinicianLeaveEntry.js";
import ComplianceDocument from "../models/ComplianceDocument.js";
import PCN from "../models/PCN.js";
import Practice from "../models/Practice.js";
import RestrictedClinician from "../models/RestrictedClinician.js";
import Shift from "../models/Shift.js";

/**
 * Module 05 / Step 3 — generating a month (ROT 01), the daily breakdown (ROT 02), cover coding (ROT 04), the
 * restriction block (ROT 05), the pre-start checklist (ROT 06) and double booking (ROT 15). cps_test only.
 */
const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");
/** Runs work that is started inside a transaction of the test on a connection of its own. */
const outside = AsyncResource.bind((work: () => void) => work());
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");

describe("Module 05 / Step 3 — booking rules and generation", () => {
  const token: Record<string, string> = {};
  let account = "", ann = "", bob = "", pcn = "", north = "", south = "", elsewhere = "", untyped = "";
  let ip = "", testNo = 0, started = new Date();
  const today = londonToday();
  const DAY = "2027-02-01"; // a Monday
  const DOC = "Test pre-start document";

  const as = (role: string) => {
    const call = (method: "get" | "post" | "patch" | "put") => (path: string, body?: any) => {
      const r = request(app)[method](path).set("Authorization", `Bearer ${token[role]}`).set("X-Forwarded-For", ip);
      return body ? r.send(body) : r;
    };
    return { get: call("get"), post: call("post"), patch: call("patch"), put: call("put") };
  };
  const audit = async (action: string) =>
    (await prisma.auditLog.findMany({ where: { action, createdAt: { gte: started } }, orderBy: { createdAt: "asc" } })) as any[];
  const alerts = async () => (await query(`SELECT data FROM app_records WHERE model = 'notification' AND data->>'type' = 'restricted_booking_attempt'`)).rows.map((r: any) => r.data);

  beforeAll(async () => {
    app.set("trust proxy", 1);
    await setupTestDb();
    for (const [role, name] of [["super_admin", "superadmin"], ["workforce", "workforce"], ["clinician", "clinician"]]) {
      token[role] = (await request(app).post("/api/auth/login").send({ email: `${name}@coreprescribing.co.uk`, password: testPassword })).body.token;
    }
    account = (await prisma.user.findFirst({ where: { email: "clinician@coreprescribing.co.uk" } }))!.id;
    ann = idOf(await (Clinician as any).create({ fullName: "Ann Rules", clinicianType: "Pharmacist", user: account }));
    bob = idOf(await (Clinician as any).create({ fullName: "Bob Rules", clinicianType: "Technician" }));
    pcn = idOf(await (PCN as any).create({ name: "Rules PCN", isActive: true }));
    const otherPcn = idOf(await (PCN as any).create({ name: "Rules other PCN", isActive: true }));
    north = idOf(await (Practice as any).create({ name: "North", pcn, practiceType: "GP" }));
    south = idOf(await (Practice as any).create({ name: "South", pcn, practiceType: "PCN" }));
    elsewhere = idOf(await (Practice as any).create({ name: "Elsewhere", pcn: otherPcn, practiceType: "EA" }));
    untyped = idOf(await (Practice as any).create({ name: "Untyped", pcn: otherPcn, contractType: "EA" }));
  });
  beforeEach(() => { started = new Date(); ip = `10.6.0.${++testNo}`; });
  afterEach(async () => {
    await query(`TRUNCATE shifts, gaps, cover_requests, rota_confirmations, rota_sends, base_patterns, timesheets, timesheet_entries CASCADE`);
    await query(`DELETE FROM app_records WHERE model IN ('RestrictedClinician', 'notification', 'ClinicianLeaveEntry', 'ClinicianComplianceDoc')`);
    await query(`DELETE FROM app_records WHERE model = 'ComplianceDocument' AND data->>'name' LIKE $1`, [`${DOC}%`]);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  const slot = (over: any = {}) => ({ clinician_id: ann, practice_id: north, date: DAY, start_time: "09:00", end_time: "17:00", ...over });
  const create = (over: any = {}, role = "super_admin") => as(role).post("/api/v1/rota/shift", slot(over));
  const patch = (id: string, body: any, role = "super_admin") => as(role).patch(`/api/v1/rota/shift/${id}`, body);
  const bulk = (over: any = {}, role = "super_admin") => as(role).post("/api/v1/rota/bulk", {
    clinician_id: ann, practice_id: north, date_from: DAY, date_to: DAY, days_of_week: [1], shift_start: "09:00", shift_end: "17:00", status: "working", ...over,
  });
  const cover = (gapId: string, over: any = {}, role = "super_admin") => as(role).post("/api/v1/rota/cover", { gapId, clinicianId: ann, ...over });
  const store = (over: any = {}): Promise<any> => Shift.create(slot(over)) as any;
  const gap = (over: any = {}) => store({ clinician_id: null, status: "gap", ...over });
  const pattern = async (over: any = {}) => {
    const p = { clinician: ann, practice: north, day: 1, start: "09:00", end: "17:00", from: "2026-01-01", ...over };
    return (await query(
      `INSERT INTO base_patterns (clinician_id, surgery_id, day_of_week, start_time, end_time, expected_hours, effective_from, is_active)
       VALUES ($1, $2, $3, $4, $5, 8, $6, true) RETURNING id`, [p.clinician, p.practice, p.day, p.start, p.end, p.from])).rows[0].id;
  };
  const generate = (month: number, year = 2027) => as("super_admin").post("/api/v1/rota/generate", { month, year });
  const rota = async () => (await query(
    `SELECT id, to_char(date, 'YYYY-MM-DD') AS date, clinician_id, practice_id, status, hours::float AS hours, booking_status FROM shifts ORDER BY date, start_time`)).rows as any[];
  const restrict = (entityType: string, entityId: string, clinician = ann) =>
    (RestrictedClinician as any).create({ clinician, entityType, entityId, reason: "Client asked", isActive: true });
  const document = async (over: any = {}) => idOf(await (ComplianceDocument as any).create({ name: DOC, active: true, preStartRequired: true, applicableTo: ["Clinician"], ...over }));
  const approve = (docKey: string, over: any = {}) =>
    (ClinicianComplianceDoc as any).create({ clinician: ann, docKey, docName: DOC, status: "approved", ...over });

  /** Sends requests while these bookings are locked, so that they all pass their first checks before one is saved. */
  const atOnce = async (ids: string[], send: () => PromiseLike<any>[], meanwhile?: () => PromiseLike<any>) => {
    let open = () => {}, locked = () => {};
    const gate = new Promise<void>((resolve) => { open = resolve; });
    const ready = new Promise<void>((resolve) => { locked = resolve; });
    const hold = inTransaction(async () => { await lockBookings(ids); locked(); await gate; });
    await ready;
    const replies = Promise.all(send().map((r) => r.then((reply: any) => reply)));
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await meanwhile?.();
    open();
    await hold;
    return replies;
  };

  describe("ROT 01 — generating a month", () => {
    it("makes the shifts of every pattern, provisional, for all clinicians and clients, and logs it", async () => {
      await pattern();
      await pattern({ clinician: bob, practice: elsewhere, day: 3, start: "09:00", end: "13:00" });
      const r = await generate(2);
      expect(r.body.data).toMatchObject({ created: 8, skipped: 0 });
      const rows = await rota();
      expect(rows.filter((s) => s.clinician_id === ann).map((s) => s.date)).toEqual(["2027-02-01", "2027-02-08", "2027-02-15", "2027-02-22"]);
      expect(rows.filter((s) => s.clinician_id === bob).map((s) => [s.practice_id, s.hours])).toEqual(Array(4).fill([elsewhere, 4]));
      expect(new Set(rows.map((s) => s.booking_status))).toEqual(new Set(["provisional"]));
      expect((await audit("GENERATE_ROTA")).map((e) => e.after)).toEqual([expect.objectContaining({ created: 8, month: 2, year: 2027 })]);
    });

    it("fills only what is missing and never changes a shift that was edited by hand", async () => {
      await pattern();
      await generate(2);
      const [edited, reassigned, cancelled, removed] = (await rota()).map((s) => s.id);
      await patch(edited, { start_time: "10:00", end_time: "12:00" });
      await patch(reassigned, { clinician_id: bob });
      await patch(cancelled, { status: "cancelled" });
      const kept = (await rota()).filter((s) => s.id !== removed);
      await query(`DELETE FROM shifts WHERE id = $1`, [removed]);
      expect((await generate(2)).body.data).toMatchObject({ created: 1, skipped_by_reason: { already_there: 3 } });
      const now = await rota();
      expect(now.filter((s) => kept.some((k) => k.id === s.id))).toEqual(kept);
      expect(now).toHaveLength(4);
      expect((await generate(2)).body.data.created).toBe(0);
    });

    it("a shift that was moved to another day of the week is not made again", async () => {
      await pattern();
      await generate(2);
      const first = (await rota())[0];
      expect((await patch(first.id, { date: "2027-02-02" })).status).toBe(200);
      expect((await generate(2)).body.data).toMatchObject({ created: 0, skipped_by_reason: { already_there: 4 } });
      expect((await generate(1)).body.data.created).toBe(4); // 4, 11, 18 and 25 January
    });

    it("a shift that was given to someone else holds its slot when the pattern is replaced, for one new pattern only", async () => {
      const old = await pattern({ end: "13:00" });
      await generate(2);
      const [reassigned] = (await rota()).map((s) => s.id);
      await patch(reassigned, { clinician_id: bob });
      await query(`UPDATE base_patterns SET is_active = false WHERE id = $1`, [old]);
      await pattern({ end: "12:00" });
      expect((await generate(2)).body.data).toMatchObject({ created: 0, skipped_by_reason: { already_there: 4 } });
      await pattern({ start: "14:00", end: "18:00" });
      expect((await generate(2)).body.data).toMatchObject({ created: 4 });
      expect((await rota()).filter((s) => s.clinician_id === ann && s.status === "working")).toHaveLength(7);
    });

    it("leave that is approved while the rota is generated is on the rota", async () => {
      await pattern();
      let approving: Promise<any> = Promise.resolve();
      await inTransaction(async () => {
        await lockBookings([ann]);
        await query(
          `INSERT INTO shifts (clinician_id, practice_id, date, status, start_time, end_time, hours, source) VALUES ($1, $2, $3, 'working', '09:00', '17:00', 8, 'base_pattern')`,
          [ann, north, DAY]);
        approving = new Promise((resolve) => outside(() => syncLeaveToRota({ clinicianId: ann, leaveType: "annual", startDate: DAY, endDate: DAY }).then(resolve)));
        await new Promise((resolve) => setTimeout(resolve, 500));
      });
      await approving;
      expect((await rota()).map((s) => s.status)).toEqual(["annual_leave"]);
    });

    it("makes no shifts on bank holidays, also in a year after the published list", async () => {
      await pattern();
      await pattern({ day: 5, clinician: bob });
      const r = await generate(3); // Good Friday 26 March, Easter Monday 29 March
      expect(r.body.data.skipped_by_reason.bank_holiday).toBe(2);
      const dates = (await rota()).map((s) => s.date);
      expect(dates).toHaveLength(7);
      expect(dates).not.toEqual(expect.arrayContaining(["2027-03-26"]));
      expect(dates).not.toEqual(expect.arrayContaining(["2027-03-29"]));
      await query(`TRUNCATE shifts CASCADE`);
      expect((await generate(1, 2029)).body.data.skipped_by_reason.bank_holiday).toBe(1); // Monday 1 January 2029
      expect((await rota()).filter((s) => s.clinician_id === ann).map((s) => s.date)).toEqual(["2029-01-08", "2029-01-15", "2029-01-22", "2029-01-29"]);
      expect([...bankHolidaysOf(2026).keys()]).toContain("2026-12-28");
    });

    it("knows the holiday itself when it falls on a weekend", async () => {
      await pattern({ day: 6 });
      await generate(12); // Christmas Day 2027 is a Saturday
      expect((await rota()).map((s) => s.date)).toEqual(["2027-12-04", "2027-12-11", "2027-12-18"]);
    });

    it("cover, or a shift by hand, at other times of the day does not stand for the shift of the pattern", async () => {
      await pattern({ start: "13:00" });
      await store({ status: "cover", project_code: "COVER", service_code: "GP", end_time: "12:00" });
      await store({ date: "2027-02-08", end_time: "12:00" });
      await store({ date: "2027-02-15", start_time: "14:00" });
      expect((await generate(2)).body.data).toMatchObject({ created: 3, skipped_by_reason: { already_there: 1, double_booking: 0 } });
    });

    it("of two leave entries on a day the one approved last counts, on the rota and in the breakdown", async () => {
      await pattern();
      const leave = (leaveType: string, startDate: string, endDate: string, approvedAt: string) =>
        (ClinicianLeaveEntry as any).create({ clinician: ann, leaveType, startDate, endDate, approved: true, approvedAt });
      await leave("sick", DAY, DAY, "2027-01-20T09:00:00Z");
      await leave("annual", DAY, "2027-02-08", "2027-01-10T09:00:00Z");
      await generate(2);
      expect((await rota()).map((s) => s.status)).toEqual(["sick", "annual_leave", "working", "working"]);
      expect((await dailyBreakdown(DAY)).counts).toEqual({ annual_leave: 0, sick: 1, cppe_training: 0 });
      await query(`TRUNCATE shifts CASCADE`);
      expect((await dailyBreakdown(DAY)).counts).toEqual({ annual_leave: 0, sick: 1, cppe_training: 0 });
      await store({ clinician_id: account });
      expect((await dailyBreakdown(DAY)).counts).toEqual({ annual_leave: 0, sick: 0, cppe_training: 0 });
    });

    it("skips a restricted clinician, with one alert for the pattern", async () => {
      await restrict("pcn", pcn);
      await pattern();
      await pattern({ practice: elsewhere, day: 2 });
      expect((await generate(2)).body.data).toMatchObject({ created: 4, skipped_by_reason: { restricted: 4 } });
      expect((await rota()).every((s) => s.practice_id === elsewhere)).toBe(true);
      expect(await alerts()).toHaveLength(1);
      expect(await audit("BOOKING_BLOCKED")).toHaveLength(1);
    });

    it("skips a day that would be a double booking, also when the shift holds the clinician's user id", async () => {
      await store({ clinician_id: account, practice_id: elsewhere, start_time: "12:00", end_time: "14:00" });
      await pattern();
      expect((await generate(2)).body.data).toMatchObject({ created: 3, skipped_by_reason: { double_booking: 1 } });
    });
  });

  describe("ROT 02 — the daily breakdown", () => {
    it("matches the generated rota: who is on leave, sick and on CPPE", async () => {
      let date = addDays(today, 7);
      while (bankHolidaysOf(Number(date.slice(0, 4))).has(date)) date = addDays(date, 1); // nothing is generated on those
      const [year, month] = date.split("-").map(Number);
      const day = new Date(`${date}T00:00:00Z`).getUTCDay();
      const cat = idOf(await (Clinician as any).create({ fullName: "Cat Rules" }));
      for (const [clinician, practice] of [[ann, north], [bob, south], [cat, elsewhere]]) await pattern({ clinician, practice, day });
      for (const [clinician, leaveType] of [[ann, "annual"], [bob, "sick"], [cat, "cppe"]]) {
        await (ClinicianLeaveEntry as any).create({ clinician, leaveType, startDate: date, endDate: date, approved: true });
      }
      expect((await generate(month, year)).body.data.on_leave).toBe(3);
      const onRota = (await rota()).filter((s) => s.date === date);
      expect(onRota.map((s) => [s.status, s.hours]).sort()).toEqual([["annual_leave", 0], ["cppe_training", 0], ["sick", 0]]);
      const { data } = (await as("super_admin").get(`/api/v1/rota/daily-breakdown?date=${date}`)).body;
      expect(data.counts).toEqual({ annual_leave: 1, sick: 1, cppe_training: 1 });
      for (const status of ["annual_leave", "sick", "cppe_training"]) {
        expect(data[status].map((c: any) => c.clinician_id)).toEqual(onRota.filter((s) => s.status === status).map((s) => s.clinician_id));
      }
      await patch(onRota.find((s) => s.status === "sick").id, { status: "working" });
      expect((await as("super_admin").get(`/api/v1/rota/daily-breakdown?date=${date}`)).body.data.counts.sick).toBe(0);
    });
  });

  describe("ROT 05 — restricted clinicians", () => {
    it("a restriction at the PCN blocks every practice under it, on every way to book; nobody can override", async () => {
      await restrict("pcn", pcn);
      for (const practice_id of [north, south]) {
        for (const role of ["super_admin", "workforce"]) {
          const r = await create({ practice_id }, role);
          expect([r.status, r.body.message]).toEqual([403, "This clinician cannot be booked here. Client asked"]);
          expect(r.body.data).toMatchObject({ level: "pcn", reason: "Client asked" });
        }
      }
      expect((await create({ override: true, overrideReason: "please", is_override: true })).status).toBe(403);
      expect((await bulk()).status).toBe(403);
      expect((await cover((await gap()).id)).status).toBe(403);
      const bobs = await store({ clinician_id: bob, date: "2027-02-02" });
      expect((await patch(bobs.id, { clinician_id: ann })).status).toBe(403);
      const moved = await store({ practice_id: elsewhere, date: "2027-02-03" });
      expect((await patch(moved.id, { practice_id: south })).status).toBe(403);
      expect((await create({ practice_id: elsewhere })).status).toBe(201);
    });

    it("a restriction at a practice blocks that practice only", async () => {
      await restrict("practice", north);
      expect((await create()).body.data).toMatchObject({ level: "practice" });
      expect((await create({ practice_id: south })).status).toBe(201);
    });

    it("the restriction set on the client's own tab blocks the booking", async () => {
      const set = await as("super_admin").patch(`/api/clients/pcn/${pcn}/restricted`, { clinicianIds: [account] });
      expect(set.status).toBe(200);
      expect((await create({ practice_id: south })).status).toBe(403);
      await as("super_admin").patch(`/api/clients/pcn/${pcn}/restricted`, { clinicianIds: [] });
      expect((await create({ practice_id: south })).status).toBe(201);
    });

    it("finds the restriction by either id of the clinician, in capitals too", async () => {
      await restrict("practice", north);
      expect((await create({ clinician_id: account })).status).toBe(403);
      expect((await create({ clinician_id: ann.toUpperCase(), practice_id: north.toUpperCase() })).status).toBe(403);
    });

    it("logs the attempt with user and reason, and alerts the booking roles, not the clinician", async () => {
      await restrict("practice", north);
      await create({}, "workforce");
      const [entry] = await audit("BOOKING_BLOCKED");
      const workforce = (await prisma.user.findFirst({ where: { email: "workforce@coreprescribing.co.uk" } }))!.id;
      expect(entry).toMatchObject({ userId: workforce, after: { code: "RESTRICTED", reason: "Client asked", clinician_id: ann, practice_id: north } });
      expect(await alerts()).toEqual([expect.objectContaining({ clinicianId: ann, practiceId: north, reason: "Client asked", attemptedBy: workforce })]);
      const seen = await as("clinician").get("/api/notifications");
      expect(JSON.stringify(seen.body)).not.toContain("Client asked");
    });
  });

  describe("ROT 06 — the pre-start checklist", () => {
    it("a booking is saved as provisional but nobody can confirm it while a document is missing", async () => {
      const doc = await document();
      const saved = await create();
      expect([saved.status, saved.body.data.booking_status]).toEqual([201, "provisional"]);
      expect(saved.body.message).toContain(DOC);
      const { id } = saved.body.data;
      for (const role of ["super_admin", "workforce"]) {
        const r = await patch(id, { booking_status: "confirmed" }, role);
        expect([r.status, r.body.data.missing]).toEqual([409, [DOC]]);
      }
      expect((await audit("BOOKING_BLOCKED")).map((e) => e.after.code)).toEqual(["COMPLIANCE", "COMPLIANCE"]);
      await approve(doc);
      expect((await patch(id, { booking_status: "confirmed" })).body.data.booking_status).toBe("confirmed");
    });

    it("creating, bulk creating and covering as confirmed are refused too", async () => {
      await document();
      const confirmed = { booking_status: "confirmed" };
      expect((await create(confirmed)).status).toBe(409);
      expect((await bulk(confirmed)).status).toBe(409);
      const open = await gap();
      expect((await cover(open.id, confirmed)).status).toBe(409);
      expect((await rota()).map((s) => s.status)).toEqual(["gap"]);
      const provisional = await cover(open.id);
      expect([provisional.status, provisional.body.data.coverShift.booking_status]).toEqual([201, "provisional"]);
    });

    it("reads the catalogue: the clinician's type, documents that expired or wait for approval", async () => {
      await document({ applicableTo: ["Technician"] });
      const other = await create({ booking_status: "confirmed" }); // Ann is a pharmacist: nothing is required of her
      expect([other.status, other.body.message]).toEqual([409, expect.stringContaining("marks no document as required")]);
      const doc = await document({ name: `${DOC} 2`, applicableTo: ["Pharmacist"] });
      const check = async () => (await as("super_admin").get(`/api/v1/rota/checks/compliance?clinicianId=${ann}`)).body.data;
      expect(await check()).toMatchObject({ passed: false, missing: [`${DOC} 2`] });
      await approve(doc, { docName: `${DOC} 2`, status: "uploaded" });
      await approve(doc, { docName: `${DOC} 2`, expiryDate: "2020-01-01" });
      expect((await check()).passed).toBe(false);
      await approve(doc, { docName: `${DOC} 2`, expiryDate: "2099-01-01" });
      expect((await check()).passed).toBe(true);
    });

    it("a confirmed booking that goes to a clinician with an incomplete checklist is provisional again", async () => {
      const doc = await document();
      await approve(doc);
      const { id } = (await create({ booking_status: "confirmed" })).body.data;
      expect((await patch(id, { notes: "Bring a laptop" })).body.data.booking_status).toBe("confirmed");
      expect((await patch(id, { clinician_id: bob })).body.data.booking_status).toBe("provisional");
    });

    it("while the catalogue marks nothing, no booking can be confirmed, in any way, and the reason is said", async () => {
      // A document as the catalogue screen makes it: in use, but not marked as required before the start.
      await as("super_admin").post("/api/compliance-docs", { name: DOC, mandatory: true, active: true });
      await approve("x");
      const why = expect.stringContaining("marks no document as required");
      const confirmed = { booking_status: "confirmed" };
      const saved = await create();
      expect([saved.status, saved.body.message]).toEqual([201, why]);
      const open = await gap({ date: "2027-02-02" });
      for (const r of [await patch(saved.body.data.id, confirmed), await create({ ...confirmed, date: "2027-02-03" }), await bulk({ ...confirmed, date_from: "2027-02-08", date_to: "2027-02-08" }), await cover(open.id, confirmed)]) {
        expect([r.status, r.body.message]).toEqual([409, why]);
      }
      const check = (await as("super_admin").get(`/api/v1/rota/checks/compliance?clinicianId=${ann}`)).body.data;
      expect(check).toMatchObject({ passed: false, missing: [], problem: why });
      expect((await query(`SELECT COUNT(*)::int AS n FROM shifts WHERE booking_status = 'confirmed'`)).rows[0].n).toBe(0);
    });
  });

  describe("ROT 04 — cover coding", () => {
    const coded = { project_code: "COVER", service_code: "GP" };

    it("is taken from the practice on create, edit, bulk create and assigned cover", async () => {
      expect((await create({ status: "cover" })).body.data).toMatchObject(coded);
      const shift = await store({ date: "2027-02-02" });
      expect((await patch(shift.id, { status: "cover" })).body.data).toMatchObject(coded);
      expect((await patch(shift.id, { practice_id: south })).body.data).toMatchObject({ project_code: "COVER", service_code: "PCN" });
      await query(`TRUNCATE shifts CASCADE`);
      expect((await bulk({ status: "cover" })).status).toBe(201);
      expect((await query(`SELECT project_code, service_code FROM shifts`)).rows).toEqual([coded]);
      await query(`TRUNCATE shifts CASCADE`);
      expect((await cover((await gap()).id)).body.data.coverShift).toMatchObject({ ...coded, practice_id: north });
    });

    it("refuses another project or another service code than the practice has", async () => {
      expect((await create({ status: "cover", project_code: "OTHER" })).status).toBe(400);
      expect((await create({ status: "cover", service_code: "EA" })).status).toBe(400);
      expect((await bulk({ status: "cover", service_code: "EA" })).status).toBe(400);
      const shift = await store();
      expect((await patch(shift.id, { status: "cover", service_code: "EA" })).status).toBe(400);
    });

    it("a practice without a type needs a service code; its contract type is not used", async () => {
      expect((await create({ status: "cover", practice_id: untyped })).status).toBe(400);
      expect((await create({ status: "cover", practice_id: untyped, service_code: "GP" })).body.data).toMatchObject(coded);
    });

    it("a cover request can be filled at a practice without a type, with a service code", async () => {
      const open = await gap({ practice_id: untyped });
      const request = (await as("super_admin").post("/api/v1/cover/create", { gap_shift_id: open.id, practice_id: untyped, date: DAY })).body.data;
      const assign = (body: any) => as("super_admin").post(`/api/v1/cover/${request.id}/assign`, { clinician_id: ann, ...body });
      expect((await assign({})).status).toBe(400);
      expect((await assign({ service_code: "EA" })).body.data.coverShift).toMatchObject({ project_code: "COVER", service_code: "EA" });
    });

    it("the project code COVER is for cover only, and a code that is too long is refused", async () => {
      const { id } = (await create({ status: "cover" })).body.data;
      expect((await patch(id, { status: "working", project_code: "COVER" })).body.data).toMatchObject({ is_cover: false, project_code: null });
      expect((await patch(id, { project_code: "cover" })).body.data.project_code).toBeNull();
      expect((await patch(id, { project_code: "PHARMACY-2027" })).status).toBe(400);
      expect((await patch(id, { status: "cancelled", project_code: "COVER" })).body.data.project_code).toBeNull();
      expect((await bulk({ practice_id: elsewhere, date_from: "2027-02-08", date_to: "2027-02-08", project_code: "COVER" })).body.data.entries[0].project_code).toBeNull();
    });

    it("the practice type is set, checked and cleared on the practice record", async () => {
      const set = (practiceType: any) => as("super_admin").put(`/api/clients/practice/${untyped}`, { practiceType });
      const type = async () => (await (Practice as any).findById(untyped).lean()).practiceType;
      expect((await set("EA")).status).toBe(200);
      expect(await type()).toBe("EA");
      expect((await set("ARRS")).status).toBe(400);
      expect((await set("")).status).toBe(200);
      expect(await type()).toBeNull();
    });
  });

  describe("ROT 15 — double booking", () => {
    it("two practices on one day are fine at other times and refused when they overlap", async () => {
      expect((await create({ end_time: "13:00" })).status).toBe(201);
      const r = await create({ practice_id: elsewhere, start_time: "12:30" });
      expect([r.status, r.body.message]).toEqual([409, "Double booking: this clinician already works on 2027-02-01 from 09:00 to 13:00 at North"]);
      expect((await create({ practice_id: elsewhere, start_time: "12:30", clinician_id: account })).status).toBe(409);
      expect((await create({ practice_id: elsewhere, start_time: "13:00" })).body.data.hours).toBe(4);
      expect((await create({ clinician_id: bob })).status).toBe(201);
      expect((await audit("BOOKING_BLOCKED")).map((e) => e.after.code)).toEqual(["DOUBLE_BOOKING", "DOUBLE_BOOKING"]);
    });

    it("also on edit, bulk create and cover, and nothing is saved", async () => {
      await store({ end_time: "13:00" });
      const later = await store({ practice_id: elsewhere, start_time: "13:00" });
      expect((await patch(later.id, { start_time: "12:00" })).status).toBe(409);
      expect((await patch(later.id, { start_time: "14:00" })).status).toBe(200);
      expect((await bulk({ practice_id: south, date_from: "2027-01-25" })).status).toBe(409); // the first Monday is free
      const open = await gap({ practice_id: south });
      expect((await cover(open.id)).status).toBe(409);
      expect(await rota()).toHaveLength(3);
    });

    it("two edits of one shift at the same moment cannot add up to a double booking", async () => {
      await store({ practice_id: elsewhere, start_time: "14:00" });
      const bobs = await store({ clinician_id: bob, end_time: "13:00" });
      const replies = await atOnce([ann, bob], () => [patch(bobs.id, { clinician_id: ann }), patch(bobs.id, { end_time: "17:00" })]);
      expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
    });

    it("a gap that is staffed while its cover is being booked gets no cover", async () => {
      const open = await gap();
      const [reply] = await atOnce([ann], () => [cover(open.id)], async () => {
        expect((await patch(open.id, { status: "working", clinician_id: bob })).status).toBe(200);
      });
      expect([reply.status, reply.body.message]).toEqual([409, "Shift is not a gap"]);
      expect((await rota()).map((s) => [s.clinician_id, s.status])).toEqual([[bob, "working"]]);
    });

    it("a gap that is moved while its cover is being booked gets no cover on the old day", async () => {
      const open = await gap();
      const [reply] = await atOnce([ann], () => [cover(open.id)], async () => {
        expect((await patch(open.id, { date: "2027-02-02" })).status).toBe(200);
      });
      expect(reply.status).toBe(409);
      expect((await rota()).map((s) => [s.date, s.status])).toEqual([["2027-02-02", "gap"]]);
    });

    it("a database connection that is lost during a booking fails that booking only", async () => {
      await expect(inTransaction(async () => {
        await query(`SELECT pg_terminate_backend(pg_backend_pid())`);
        await new Promise((resolve) => setTimeout(resolve, 200));
        await query(`SELECT 1`);
      })).rejects.toThrow();
      expect((await create()).status).toBe(201);
    });

    it("of two bookings at the same moment one is refused", async () => {
      const both = await Promise.all([create(), create({ practice_id: elsewhere })]);
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await rota()).toHaveLength(1);
    });
  });
});
