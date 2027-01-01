import { jest } from "@jest/globals";
import dotenv from "dotenv";
dotenv.config();
import request from "supertest";

/**
 * Module 05 / Step 2 — the rota API: who may do what (spec section 4, §10 pt12), validation (AUTH 14),
 * audit (ROT 13), confirmation and sending (ROT 03) and the daily breakdown (ROT 02). cps_test only.
 */
const sendMail = jest.fn(async (_mail: any) => ({ messageId: "mock-id" }));
const nodemailer = { createTransport: jest.fn(() => ({ sendMail })) };
jest.unstable_mockModule("nodemailer", () => ({ __esModule: true, default: nodemailer, ...nodemailer }));
process.env.EMAIL_HOST = "mail.test"; // without a mail server a rota is not sent

const { default: app } = await import("../server.js");
const { prisma } = await import("../lib/prisma.js");
const { query } = await import("../config/db.js");
const { setupTestDb } = await import("../scripts/setup-test-db.js");
const { addDays, addMonths, londonToday } = await import("../lib/dateOnly.js");
const { default: Clinician } = await import("../models/Clinician.js");
const { default: ClinicianLeaveEntry } = await import("../models/ClinicianLeaveEntry.js");
const { default: ContactHistory } = await import("../models/ContactHistory.js");
const { default: Contract } = await import("../models/Contract.js");
const { default: PCN } = await import("../models/PCN.js");
const { default: Practice } = await import("../models/Practice.js");
const { default: RestrictedClinician } = await import("../models/RestrictedClinician.js");
const { default: Shift } = await import("../models/Shift.js");

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");

const ROLES = ["super_admin", "ops_manager", "workforce", "director", "finance", "compliance_training", "clinician"] as const;
type Role = (typeof ROLES)[number];
const EMAILS: Record<Role, string> = {
  super_admin: "superadmin", ops_manager: "ops", workforce: "workforce", director: "director",
  finance: "finance", compliance_training: "training", clinician: "clinician",
};

describe("Module 05 / Step 2 — rota API", () => {
  const token = {} as Record<Role, string>;
  const userId = {} as Record<Role, string>;
  let clinicianId = "", otherClinicianId = "", ownPcn = "", own = "", otherPcn = "", other = "", unassigned = "";
  // One address per test: the limit of 200 requests per address is not what is tested here.
  let ip = "10.5.0.0", testNo = 0;
  const today = londonToday();
  const DAY = "2027-02-01"; // a Monday

  const as = (role: Role) => {
    const call = (method: "get" | "post" | "patch" | "put" | "delete") => (path: string, body?: any) => {
      const r = request(app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${token[role]}`).set("X-Forwarded-For", ip);
      return body ? r.send(body) : r;
    };
    return { get: call("get"), post: call("post"), patch: call("patch"), put: call("put"), delete: call("delete") };
  };
  /** The roles that are not refused. */
  const allowed = async (call: (role: Role) => PromiseLike<any>) => {
    const out: string[] = [];
    for (const role of ROLES) {
      const { status } = await call(role);
      expect(status).not.toBe(401);
      expect(status).toBeLessThan(500);
      if (status !== 403) out.push(role);
    }
    return out;
  };
  /** This test's entries, newest first (audit logs cannot be removed between tests). */
  let started = new Date();
  const audit = async (action: string) =>
    (await prisma.auditLog.findMany({ where: { action, createdAt: { gte: started } }, orderBy: { createdAt: "desc" } })) as any[];

  beforeAll(async () => {
    app.set("trust proxy", 1);
    await setupTestDb();
    for (const role of ROLES) {
      const email = `${EMAILS[role]}@coreprescribing.co.uk`;
      token[role] = (await request(app).post("/api/auth/login").send({ email, password: testPassword })).body.token;
      userId[role] = (await prisma.user.findFirst({ where: { role: role as any, email } }))!.id;
    }
    clinicianId = userId.clinician;
    otherClinicianId = (await prisma.user.findFirst({ where: { email: "other.clinician@test.local" } }))!.id;

    const contacts = [{ name: "Lead", email: "Lead@own.test" }];
    ownPcn = idOf(await (PCN as any).create({ name: "Own PCN", isActive: true, contacts }));
    otherPcn = idOf(await (PCN as any).create({ name: "Other PCN", isActive: true }));
    own = idOf(await (Practice as any).create({ name: "Own <Practice>", pcn: ownPcn, practiceType: "GP" }));
    other = idOf(await (Practice as any).create({ name: "Other Practice", pcn: otherPcn }));
    unassigned = idOf(await (Practice as any).create({ name: "Unassigned Surgery" }));
    for (const [client, manager] of [[ownPcn, userId.ops_manager], [otherPcn, userId.super_admin]]) {
      await (Contract as any).create({
        title: "C", clientType: "PCN", client, contractType: "ARRS", status: "active", startDate: "2026-01-01",
        responsibleOpsManager: manager, isActive: true,
      });
    }
  });
  beforeEach(() => {
    started = new Date();
    ip = `10.5.0.${++testNo}`;
  });
  afterEach(async () => {
    sendMail.mockClear();
    await query(`TRUNCATE shifts, gaps, cover_requests, rota_confirmations, rota_sends, base_patterns, timesheets, timesheet_entries CASCADE`);
    await query(`DELETE FROM app_records WHERE model = 'ClinicianLeaveEntry'`);
    await query(`DELETE FROM app_records WHERE model IN ('RestrictedClinician', 'notification')`);
  });
  afterAll(async () => { await prisma.$disconnect(); });

  const shift = (over: any = {}): Promise<any> =>
    Shift.create({ clinician_id: clinicianId, practice_id: own, date: DAY, start_time: "09:00", end_time: "17:00", ...over });
  const gapShift = (over: any = {}) => shift({ clinician_id: null, status: "gap", ...over });
  const slot = (over: any = {}) => ({ clinician_id: clinicianId, practice_id: own, date: DAY, start_time: "09:00", end_time: "17:00", ...over });
  const bulk = (over: any = {}) => ({
    clinician_id: clinicianId, practice_id: own, date_from: DAY, date_to: "2027-02-14", days_of_week: [1, 3],
    shift_start: "09:00", shift_end: "17:00", hourly_rate: null, status: "working", service_code: null, notes: "Bring a laptop", ...over,
  });
  const restrict = (practiceId: string) =>
    (RestrictedClinician as any).create({ clinician: clinicianId, entityType: "practice", entityId: practiceId, reason: "Client asked", isActive: true });

  describe("paths", () => {
    it("the API is under /api/v1; the old paths are gone and the timesheet endpoints still work", async () => {
      for (const path of ["/api/rota?month=2&year=2027", "/api/cover/open"]) {
        expect((await request(app).get(path).set("Authorization", `Bearer ${token.super_admin}`)).status).toBe(404);
      }
      expect((await request(app).get("/api/v1/rota?month=2&year=2027")).status).toBe(401);
      await shift();
      const sheet = await as("clinician").get("/rota/timesheet/my?month=2&year=2027");
      expect(sheet.status).toBe(200);
      expect((await as("finance").get("/rota/timesheets/pending")).status).toBe(200);
    });
  });

  describe("roles (section 4)", () => {
    const viewers = ["super_admin", "ops_manager", "workforce", "director", "finance"];
    const editors = ["super_admin", "ops_manager", "workforce"];

    it("compliance_training and clinician are refused on every view of the whole rota", async () => {
      const id = (await shift()).id;
      for (const path of [
        "/rota?month=2&year=2027", `/rota/shift/${id}`, "/rota/confirmations", "/rota/sends", "/rota/practices", "/rota/clinicians",
        "/rota/month-status?month=2&year=2027", "/rota/settings",
        `/rota/checks/compliance?clinicianId=${clinicianId}`,
      ]) {
        expect([path, await allowed((r) => as(r).get(path))]).toEqual([path, viewers]);
      }
      // Who is restricted where, and why, is for the people who book.
      const restricted = `/rota/checks/restricted?clinicianId=${clinicianId}&practiceId=${own}`;
      expect(await allowed((r) => as(r).get(restricted))).toEqual(editors);
      // ROT 08 to ROT 10: the gap and cover screens are not for finance.
      for (const path of ["/rota/gaps", "/rota/cover-requests", "/rota/cover-dashboard", "/cover/open"]) {
        expect([path, await allowed((r) => as(r).get(path))]).toEqual([path, viewers.filter((r) => r !== "finance")]);
      }
    });

    it("a clinician reads their own rota only; compliance_training reads nobody's", async () => {
      expect(await allowed((r) => as(r).get("/rota/my"))).toEqual(["clinician"]);
      await shift();
      await shift({ clinician_id: otherClinicianId });
      const mine = (await as("clinician").get("/rota/my?month=2&year=2027")).body.data.shifts;
      expect(mine.map((s: any) => s.clinician_id)).toEqual([clinicianId]);

      const records = await Promise.all([clinicianId, otherClinicianId].map((user) => (Clinician as any).create({ user, fullName: "Record" })));
      const [ownRota, otherRota] = records.map((c) => `/rota/clinician/${idOf(c)}?month=2&year=2027`);
      expect(await allowed((r) => as(r).get(ownRota))).toEqual([...viewers, "clinician"]);
      expect(await allowed((r) => as(r).get(otherRota))).toEqual(viewers);
      for (const c of records) await (Clinician as any).findByIdAndDelete(idOf(c));
    });

    it("director and finance cannot change anything; workforce creates and edits shifts and books cover", async () => {
      const id = (await shift()).id;
      const gap = (await gapShift({ date: "2027-02-02" })).id;
      const writes: [string, (r: Role) => PromiseLike<any>, string[]][] = [
        ["create", (r) => as(r).post("/rota/shift", {}), editors],
        ["edit", (r) => as(r).patch(`/rota/shift/${id}`, { hourly_rate: 40 }), editors],
        ["bulk", (r) => as(r).post("/rota/bulk", {}), editors],
        ["cover", (r) => as(r).post("/rota/cover", {}), editors],
        ["raise cover", (r) => as(r).post("/cover/create", { shift_id: gap }), editors],
        ["assign request", (r) => as(r).post(`/cover/${id}/assign`, {}), editors],
        ["request status", (r) => as(r).put(`/cover/${id}/status`, {}), editors],
        ["confirm", (r) => as(r).post("/rota/confirmations", {}), editors],
        ["generate", (r) => as(r).post("/rota/generate", {}), ["super_admin", "ops_manager"]],
        ["send", (r) => as(r).post(`/rota/send/${ownPcn}`, {}), ["super_admin", "ops_manager"]],
        ["mark sent", (r) => as(r).post("/rota/send-to-clients", {}), ["super_admin", "ops_manager"]],
        ["delete", (r) => as(r).delete("/rota/shift/not-an-id"), ["super_admin", "ops_manager"]],
      ];
      for (const [name, call, roles] of writes) expect([name, await allowed(call)]).toEqual([name, roles]);
    });

    it("workforce creates, edits and cancels a shift, at any client", async () => {
      const created = await as("workforce").post("/rota/shift", slot({ practice_id: other }));
      expect(created.status).toBe(201);
      const url = `/rota/shift/${created.body.data.id}`;
      expect((await as("workforce").patch(url, { end_time: "12:00", workstreams_notes: "Half day", service_code: "gp" })).body.data)
        .toMatchObject({ hours: 3, workstreams_notes: "Half day", service_code: "GP" });
      expect((await as("workforce").patch(url, { status: "cancelled" })).body.data.status).toBe("cancelled");
    });

    it("an ops manager views every client but only changes their own", async () => {
      const mine = (await shift({ date: addDays(today, 5) })).id;
      const theirs = (await shift({ practice_id: other })).id;
      const gap = (await gapShift({ practice_id: other, date: "2027-02-02" })).id;
      const ops = as("ops_manager");
      expect((await ops.get("/rota?month=2&year=2027")).body.data.shifts.map((s: any) => s.id)).toContain(theirs);
      const refused = [
        await ops.post("/rota/shift", slot({ practice_id: other })),
        await ops.post("/rota/shift", slot({ practice_id: unassigned })), // a client without an ops manager is nobody's
        await ops.post("/rota/bulk", bulk({ practice_id: other })),
        await ops.patch(`/rota/shift/${theirs}`, { hourly_rate: 1 }),
        await ops.patch(`/rota/shift/${mine}`, { practice_id: other }),
        await ops.delete(`/rota/shift/${theirs}`),
        await ops.post("/rota/cover", { gapId: gap, clinicianId }),
        await ops.post("/cover/create", { shift_id: gap }),
        await ops.post("/rota/confirmations", { client_id: otherPcn, month: 2, year: 2027 }),
        await ops.post(`/rota/send/${otherPcn}`, { month: 2, year: 2027, recipients: ["a@b.test"] }),
      ];
      expect(refused.map((r) => [r.status, r.body.code])).toEqual(refused.map(() => [403, "NOT_OWN_CLIENT"]));
      expect((await audit("ACCESS_DENIED")).length).toBe(refused.length);
      expect((await ops.post("/rota/shift", slot({ date: "2027-02-03" }))).status).toBe(201);
      expect((await ops.patch(`/rota/shift/${mine}`, { hourly_rate: 40 })).status).toBe(200);
      expect((await ops.delete(`/rota/shift/${mine}`)).status).toBe(200);
    });

    it("an ops manager generates their own clients only; a super_admin all", async () => {
      for (const [practice, clinician] of [[own, clinicianId], [other, otherClinicianId]]) {
        await query(
          `INSERT INTO base_patterns (clinician_id, surgery_id, day_of_week, start_time, end_time, expected_hours, effective_from, is_active)
           VALUES ($1, $2, 1, '09:00', '17:00', 8, '2027-01-01', true)`, [clinician, practice]);
      }
      const generate = async (r: Role) => (await as(r).post("/rota/generate", { month: 2, year: 2027 })).body.data.created;
      expect(await generate("ops_manager")).toBe(4);
      expect((await Shift.find({} as any)).every((s: any) => s.practice_id === own)).toBe(true);
      expect(await generate("super_admin")).toBe(4);
      const [entry] = await audit("GENERATE_ROTA");
      expect(entry.after).toMatchObject({ created: 4, month: 2, year: 2027 });
      expect(entry.after.shift_ids).toHaveLength(4);
    });

    it("only super_admin deletes a past shift (pt20)", async () => {
      const past = (await shift({ date: addDays(today, -1) })).id;
      const now = (await shift({ date: today })).id;
      expect((await as("ops_manager").delete(`/rota/shift/${past}`)).status).toBe(403);
      expect(await Shift.findById(past)).not.toBeNull();
      expect((await as("ops_manager").delete(`/rota/shift/${now}`)).status).toBe(200);
      expect((await as("super_admin").delete(`/rota/shift/${past}`)).status).toBe(200);
      expect((await audit("DELETE_SHIFT"))[0].before.shift).toMatchObject({ id: past });
    });

    it("a past shift is not taken out of the past by giving it another date", async () => {
      const yesterday = addDays(today, -1), tomorrow = addDays(today, 1);
      const past = (await shift({ date: yesterday })).id;
      for (const role of ["ops_manager", "workforce"] as const) {
        expect((await as(role).patch(`/rota/shift/${past}`, { date: tomorrow })).status).toBe(403);
        expect((await as(role).patch(`/rota/shift/${past}`, { date: yesterday, hourly_rate: 41 })).status).toBe(200);
      }
      expect((await Shift.findById(past) as any).date).toBe(yesterday);
      expect(await audit("ACCESS_DENIED")).toHaveLength(2);
      expect((await as("super_admin").patch(`/rota/shift/${past}`, { date: tomorrow })).body.data.date).toBe(tomorrow);
    });

    it("only a contract in force makes an ops manager responsible", async () => {
      const create = () => as("ops_manager").post("/rota/shift", slot({ practice_id: unassigned }));
      const contract = await (Contract as any).create({
        title: "C", clientType: "Practice", client: unassigned, contractType: "Direct", status: "draft",
        responsibleOpsManager: userId.ops_manager, isActive: true,
      });
      const statuses: Record<string, number> = {};
      for (const status of ["draft", "expired", "terminated", "active", "renewal_due", "renewing"]) {
        await (Contract as any).findByIdAndUpdate(idOf(contract), { status });
        statuses[status] = (await create()).status;
        await query(`TRUNCATE shifts CASCADE`);
      }
      await (Contract as any).findByIdAndDelete(idOf(contract));
      expect(statuses).toEqual({ draft: 403, expired: 403, terminated: 403, active: 201, renewal_due: 201, renewing: 201 });
    });

    it("everyone who views the rota picks from all clinicians; an ops manager and finance get no email address", async () => {
      const record = await (Clinician as any).create({ fullName: "Record", email: "record@test.local", createdBy: userId.super_admin });
      const lists = await Promise.all((["ops_manager", "finance"] as const).map(async (r) => (await as(r).get("/rota/clinicians")).body.data));
      const { data } = (await as("workforce").get("/rota/clinicians")).body;
      await (Clinician as any).findByIdAndDelete(idOf(record));
      expect(data.find((c: any) => c._id === idOf(record)).email).toBe("record@test.local");
      for (const list of lists) {
        const found = list.find((c: any) => c._id === idOf(record));
        expect(Object.keys(found)).toEqual(["_id", "fullName", "clinicianType", "contractType"]);
      }
    });

    it("workforce gets the practices to pick from, without contacts or rates", async () => {
      const { data } = (await as("workforce").get("/rota/practices")).body;
      expect(data.find((p: any) => p._id === own)).toEqual({ _id: own, name: "Own <Practice>", odsCode: "", clinicalSystem: "", practiceType: "GP", pcn: ownPcn });
    });
  });

  describe("the three actions that always answered 400", () => {
    it("bulk create makes a shift on each chosen day, with its notes", async () => {
      for (const role of ["super_admin", "ops_manager", "workforce"] as const) {
        const r = await as(role).post("/rota/bulk", bulk());
        await query(`TRUNCATE shifts CASCADE`);
        expect([role, r.status, r.body.data?.created_count]).toEqual([role, 201, 4]);
        expect(r.body.data.entries.map((e: any) => e.date)).toEqual(["2027-02-01", "2027-02-03", "2027-02-08", "2027-02-10"]);
      }
      const [entry] = await audit("CREATE_SHIFTS");
      expect(entry.after.shifts).toHaveLength(4);
      expect(entry.after.shifts[0]).toMatchObject({ clinician_id: clinicianId, workstreams_notes: "Bring a laptop" });
    });

    it("cover is booked with what the cover screen sends", async () => {
      for (const [i, role] of (["super_admin", "ops_manager", "workforce"] as const).entries()) {
        const gap = await gapShift({ date: `2027-02-0${i + 1}` });
        const r = await as(role).post("/rota/cover", {
          gapId: gap.id, clinicianId, startTime: "09:00:00", endTime: "13:00:00", serviceCode: "GP", coverReason: "Vacancy",
          accessRequestNeeded: true, workstreamsNotes: "Ask for the key", projectCode: "COVER", experienceLevel: "senior",
        });
        expect([role, r.status]).toEqual([role, 201]);
        expect(r.body.data.coverShift).toMatchObject({
          clinician_id: clinicianId, status: "cover", project_code: "COVER", service_code: "GP", hours: 4,
          cover_reason: "Vacancy", access_request_needed: true, workstreams_notes: "Ask for the key",
        });
      }
      const [entry] = await audit("ASSIGN_COVER");
      expect(entry.before.gap.id).toBeTruthy();
      expect(entry.after.shift.status).toBe("cover");
    });

    it("a rota goes to the client's contacts, once both people have confirmed it", async () => {
      await shift({ booking_status: "confirmed" });
      await shift({ date: "2027-02-02", status: "sick" });
      await shift({ practice_id: other });
      const send = (body: any = {}, r: Role = "ops_manager") =>
        as(r).post(`/rota/send/${ownPcn}`, { month: 2, year: 2027, recipients: ["lead@own.test"], ...body });
      const confirm = (r: Role, body: any = {}) => as(r).post("/rota/confirmations", { client_id: ownPcn, month: 2, year: 2027, ...body });

      expect((await send()).status).toBe(409);
      expect((await confirm("workforce")).body.data).toMatchObject({ is_confirmed: false, workforce_confirmed_by: userId.workforce });
      expect((await send()).status).toBe(409);
      expect((await confirm("ops_manager")).body.data).toMatchObject({ is_confirmed: true, ops_confirmed_by: userId.ops_manager });
      expect((await send({ recipients: ["someone@else.test"] })).status).toBe(400);
      expect(sendMail).not.toHaveBeenCalled();

      expect((await send()).body.data).toMatchObject({ client_id: ownPcn, client_type: "PCN", client_name: "Own PCN", is_update: false });
      expect((await send({ resend: true }, "super_admin")).body.data.is_update).toBe(true);
      expect(sendMail.mock.calls.map(([mail]) => [mail.to, mail.subject])).toEqual([
        ["lead@own.test", "CPS rota for February 2027"], ["lead@own.test", "CPS updated rota for February 2027"],
      ]);

      expect((await as("director").get("/rota/sends?month=2&year=2027")).body.data).toHaveLength(2);
      const history = await (ContactHistory as any).find({ entityType: "PCN", entityId: ownPcn }).lean();
      expect(history).toHaveLength(2);
      const sent = await audit("SEND_ROTA_TO_CLIENT");
      expect(sent.map((e) => e.after.recipient_emails)).toEqual([["l***@own.test"], ["l***@own.test"]]);
    });
  });

  describe("confirmation (pt13)", () => {
    const body = { client_id: "", month: 2, year: 2027 };
    beforeAll(() => { body.client_id = ownPcn; });

    it("each role confirms its own side; a super_admin says which", async () => {
      await shift({ booking_status: "confirmed" });
      expect((await as("workforce").post("/rota/confirmations", { ...body, by: "ops" })).status).toBe(403);
      expect((await as("super_admin").post("/rota/confirmations", body)).status).toBe(400);
      expect((await as("super_admin").post("/rota/confirmations", { ...body, by: "ops" })).body.data.ops_confirmed_by).toBe(userId.super_admin);
      const both = await as("super_admin").post("/rota/confirmations", { ...body, by: "workforce" });
      expect([both.status, both.body.message]).toEqual([403, "You gave the other confirmation of this rota. Somebody else has to give this one"]);
      await as("workforce").post("/rota/confirmations", body);
      const [entry] = await audit("CONFIRM_ROTA");
      expect(entry.before.is_confirmed).toBe(false);
      expect(entry.after.is_confirmed).toBe(true);
      expect((await as("finance").get("/rota/confirmations?month=2&year=2027")).body.data)
        .toMatchObject([{ client_id: ownPcn, client_name: "Own PCN", is_confirmed: true, workforce_confirmed_by_name: "WORKFORCE" }]);
    });

    it("a practice in a PCN has no rota of its own, and an unknown client is not found", async () => {
      await shift({ practice_id: unassigned, booking_status: "confirmed" });
      expect((await as("workforce").post("/rota/confirmations", { ...body, client_id: own })).body)
        .toEqual({ success: false, data: null, message: "This practice is in a PCN: use the PCN's rota" });
      expect((await as("workforce").post("/rota/confirmations", { ...body, client_id: own })).status).toBe(400);
      expect((await as("workforce").post("/rota/confirmations", { ...body, client_id: "nobody" })).status).toBe(404);
      expect((await as("workforce").post("/rota/confirmations", { ...body, client_id: unassigned })).status).toBe(200);
    });

    it("sending the month reaches only confirmed clients with contacts, once, and for an ops manager their own", async () => {
      await shift({ booking_status: "confirmed" });
      await shift({ practice_id: other, booking_status: "confirmed" });
      const sendAll = async (r: Role) => (await as(r).post("/rota/send-to-clients", { month: 2, year: 2027 })).body.data;
      expect(await sendAll("super_admin")).toMatchObject({ sent: [], skipped: [{ reason: "not_confirmed" }, { reason: "not_confirmed" }] });
      for (const client_id of [ownPcn, otherPcn]) for (const [r, by] of [["super_admin", "ops"], ["workforce", "workforce"]] as const) await as(r).post("/rota/confirmations", { ...body, client_id, by });
      expect(await sendAll("ops_manager")).toMatchObject({ sent: [{ client_name: "Own PCN", recipients: 1 }], skipped: [] });
      expect(await sendAll("super_admin")).toMatchObject({ sent: [], skipped: [{ client_name: "Other PCN", reason: "no_contacts" }] });
      expect(sendMail).toHaveBeenCalledTimes(1);
    });

    it("the rota of a PCN belongs to the PCN's ops manager, whole: confirming and sending agree", async () => {
      const contract = await (Contract as any).create({
        title: "C", clientType: "Practice", client: own, contractType: "Direct", status: "active", startDate: "2026-06-01",
        responsibleOpsManager: userId.super_admin, isActive: true,
      });
      const id = (await shift({ booking_status: "confirmed" })).id;
      const ops = as("ops_manager");
      const edit = await ops.patch(`/rota/shift/${id}`, { hourly_rate: 1 });
      await as("workforce").post("/rota/confirmations", body);
      const confirmed = await ops.post("/rota/confirmations", body);
      const sent = await ops.post("/rota/send-to-clients", { month: 2, year: 2027 });
      await (Contract as any).findByIdAndDelete(idOf(contract));
      expect([edit.status, confirmed.body.data.is_confirmed, sent.body.data.sent.length]).toEqual([403, true, 1]);
    });
  });

  describe("daily breakdown (ROT 02)", () => {
    const url = (date?: string) => `/rota/daily-breakdown${date ? `?date=${date}` : ""}`;
    const day = addDays(today, 40);
    const leave = (over: any = {}) => (ClinicianLeaveEntry as any).create({ clinician: otherClinicianId, leaveType: "cppe", startDate: day, endDate: day, approved: true, ...over });
    const names = (list: any[]) => list.map((c) => c.clinician_id);

    it("is for super_admin, ops_manager, workforce and director only", async () => {
      expect(await allowed((r) => as(r).get(url()))).toEqual(["super_admin", "ops_manager", "workforce", "director"]);
    });

    it("counts leave and sickness from the shifts, and approved leave of who has no shift", async () => {
      await shift({ date: day, status: "sick" });
      await shift({ date: day, status: "sick", practice_id: other, start_time: "18:00", end_time: "20:00" });
      await leave();
      await leave({ approved: false, leaveType: "annual" });
      const { data } = (await as("director").get(url(day))).body;
      expect(data.counts).toEqual({ annual_leave: 0, sick: 1, cppe_training: 1 });
      expect(data.sick[0]).toMatchObject({ clinician_id: clinicianId, clinician_name: "Jane Clinician" });
      expect(data.sick[0].practices.map((p: any) => p.name).sort()).toEqual(["Other Practice", "Own <Practice>"]);
      expect(names(data.cppe_training)).toEqual([otherClinicianId]);
    });

    it("someone who is booked to work is not counted from a leave entry", async () => {
      await leave();
      await shift({ clinician_id: otherClinicianId, date: day });
      expect((await as("workforce").get(url(day))).body.data.counts.cppe_training).toBe(0);
    });

    it("an ops manager sees the staff of their own clients, and only their own practices", async () => {
      await shift({ date: day, status: "sick" });
      await shift({ date: day, status: "sick", practice_id: other, start_time: "18:00", end_time: "20:00" });
      await shift({ date: day, status: "annual_leave", practice_id: other, clinician_id: otherClinicianId });
      const { data } = (await as("ops_manager").get(url(day))).body;
      expect(data.counts).toEqual({ annual_leave: 0, sick: 1, cppe_training: 0 });
      expect(data.sick[0].practices).toEqual([{ id: own, name: "Own <Practice>" }]);
    });

    it("goes from today up to 3 months ahead", async () => {
      const status = async (date: string) => (await as("workforce").get(url(date))).status;
      expect(await status(today)).toBe(200);
      expect(await status(addMonths(today, 3))).toBe(200);
      expect(await status(addDays(addMonths(today, 3), 1))).toBe(400);
      expect(await status(addDays(today, -1))).toBe(400);
      expect(await status("2027-02-30")).toBe(400);
      expect(addMonths("2026-11-30", 3)).toBe("2027-02-28");
    });
  });

  describe("validation (AUTH 14)", () => {
    it("wrong input is refused before anything is written", async () => {
      const sa = as("super_admin");
      const id = (await shift()).id;
      const refused = {
        month: await sa.get("/rota?month=13&year=2027"),
        "no month": await sa.get(`/rota/clinician/${clinicianId}`),
        days: await sa.get("/rota/gaps?days=0"),
        status: await sa.get("/rota/cover-requests?status=maybe"),
        date: await sa.post("/rota/shift", slot({ date: "2027-02-30" })),
        time: await sa.post("/rota/shift", slot({ start_time: "25:00" })),
        order: await sa.post("/rota/shift", slot({ start_time: "18:00" })),
        rate: await sa.patch(`/rota/shift/${id}`, { hourly_rate: -1 }),
        "shift status": await sa.patch(`/rota/shift/${id}`, { status: "bank_holiday" }),
        "bulk dates": await sa.post("/rota/bulk", bulk({ date_to: "2027-01-01" })),
        "bulk length": await sa.post("/rota/bulk", bulk({ date_to: "2029-01-01" })),
        "bulk without a day": await sa.post("/rota/bulk", bulk({ date_to: DAY, days_of_week: [6] })),
        "bulk clinician": await sa.post("/rota/bulk", bulk({ clinician_id: null })),
        "service code": await sa.post("/rota/cover", { gapId: id, clinicianId, serviceCode: "GPX" }),
        "cover without gap": await sa.post("/rota/cover", { clinicianId }),
        "no recipients": await sa.post(`/rota/send/${ownPcn}`, { month: 2, year: 2027, recipients: [] }),
        "bad recipient": await sa.post(`/rota/send/${ownPcn}`, { month: 2, year: 2027, recipients: ["x"] }),
        by: await sa.post("/rota/confirmations", { client_id: ownPcn, month: 2, year: 2027, by: "me" }),
      };
      expect(Object.entries(refused).filter(([, r]) => r.status !== 400).map(([name, r]) => [name, r.status])).toEqual([]);
      expect(await Shift.find({} as any)).toHaveLength(1);
    });

    it("the client of a shift comes from its practice, whatever is sent", async () => {
      const r = await as("super_admin").post("/rota/shift", slot({ client_id: otherPcn }));
      expect(r.body.data).toMatchObject({ client_id: ownPcn, client_type: "PCN" });
    });
  });

  describe("audit (AUTH 09, ROT 13)", () => {
    it("an edit has the user and the values before and after", async () => {
      const id = (await shift()).id;
      await as("workforce").patch(`/rota/shift/${id}`, { end_time: "12:00" });
      const [entry] = await audit("UPDATE_SHIFT");
      expect(entry).toMatchObject({ entityId: id, userId: userId.workforce });
      expect([entry.before.shift.hours, entry.after.shift.hours]).toEqual([8, 3]);
      await as("workforce").patch(`/rota/shift/${id}`, { status: "cancelled" });
      const [cancelled] = await audit("UPDATE_SHIFT");
      expect([cancelled.before.shift.status, cancelled.after.shift.status]).toEqual(["working", "cancelled"]);
    });

    it("cover requests are audited when they are raised and when they change", async () => {
      const gap = (await gapShift()).id;
      const id = (await as("workforce").post("/cover/create", { shift_id: gap })).body.data.id;
      await as("workforce").put(`/cover/${id}/status`, { status: "cancelled" });
      expect((await audit("CREATE_COVER_REQUEST"))[0]).toMatchObject({ entityId: id });
      const [entry] = await audit("UPDATE_COVER_REQUEST");
      expect([entry.before.cover_request.status, entry.after.cover_request.status]).toEqual(["open", "cancelled"]);
      expect((await as("workforce").put("/cover/unknown/status", { status: "open" })).status).toBe(404);
    });

    it("what booking and cancelling cover does to the gap and its request is audited too", async () => {
      const gap = (await gapShift({ date: addDays(today, 3) })).id;
      const request_ = (await as("super_admin").post("/cover/create", { shift_id: gap })).body.data.id;
      const cover = (await as("super_admin").post("/rota/cover", { gapId: gap, clinicianId })).body.data.coverShift.id;
      const change = async (action: string, id: string, field: string, key: string) => {
        const entry = (await audit(action)).find((e) => e.entityId === id);
        return [entry?.before[key][field], entry?.after[key][field]];
      };
      expect(await change("UPDATE_SHIFT", gap, "status", "shift")).toEqual(["gap", "cancelled"]);
      expect(await change("UPDATE_COVER_REQUEST", request_, "status", "cover_request")).toEqual(["open", "filled"]);

      started = new Date();
      await as("super_admin").patch(`/rota/shift/${cover}`, { status: "cancelled" });
      expect(await change("UPDATE_SHIFT", gap, "status", "shift")).toEqual(["cancelled", "gap"]);
      expect(await change("UPDATE_COVER_REQUEST", request_, "filled_by", "cover_request")).toEqual([clinicianId, null]);

      await as("super_admin").delete(`/rota/shift/${gap}`);
      expect((await audit("DELETE_COVER_REQUEST"))[0]).toMatchObject({ entityId: request_, before: { cover_request: { status: "open" } } });
      expect((await audit("DELETE_GAP"))[0].before.gap).toMatchObject({ shift_id: gap, date: addDays(today, 3) });
    });

    it("a gap has no clinician: nobody is put on one without the booking checks", async () => {
      await restrict(own);
      const gap = (await gapShift()).id;
      expect((await as("super_admin").patch(`/rota/shift/${gap}`, { clinician_id: clinicianId })).status).toBe(400);
      expect((await as("super_admin").patch(`/rota/shift/${gap}`, { clinician_id: clinicianId, status: "working" })).status).toBe(403);
      const working = (await shift({ clinician_id: otherClinicianId, date: "2027-02-03" })).id;
      expect((await as("super_admin").patch(`/rota/shift/${working}`, { status: "gap" })).body.data).toMatchObject({ status: "gap", clinician_id: null });
    });

    it("every way to book a restricted clinician is refused and logged with the user and the reason", async () => {
      await restrict(own);
      const gap = (await gapShift()).id;
      const request_ = (await as("super_admin").post("/cover/create", { shift_id: gap })).body.data.id;
      const free = (await shift({ clinician_id: otherClinicianId, date: "2027-02-03" })).id;
      const onLeave = (await shift({ date: "2027-02-04", status: "annual_leave" })).id;
      const elsewhere = (await shift({ date: "2027-02-05", practice_id: other })).id;
      const sa = as("super_admin");
      const tries = [
        await sa.post("/rota/shift", slot()),
        await sa.post("/rota/bulk", bulk()),
        await sa.patch(`/rota/shift/${free}`, { clinician_id: clinicianId }),
        await sa.patch(`/rota/shift/${onLeave}`, { status: "working" }),
        await sa.patch(`/rota/shift/${elsewhere}`, { practice_id: own }),
        await sa.post("/rota/cover", { gapId: gap, clinicianId }),
        await sa.post(`/cover/${request_}/assign`, { clinician_id: clinicianId }),
      ];
      expect(tries.map((r) => r.status)).toEqual(tries.map(() => 403));
      const entries = await audit("BOOKING_BLOCKED");
      expect(entries).toHaveLength(tries.length);
      for (const e of entries) {
        expect(e.userId).toBe(userId.super_admin);
        expect(e.after).toMatchObject({ code: "RESTRICTED", reason: "Client asked", clinician_id: clinicianId, practice_id: own, status: "blocked" });
      }
    });

    it("a gap that already has cover is refused and logged; a restricted pattern is logged once", async () => {
      const gap = (await gapShift()).id;
      const book = () => as("super_admin").post("/rota/cover", { gapId: gap, clinicianId });
      expect([(await book()).status, (await book()).status]).toEqual([201, 409]);
      expect((await audit("BOOKING_BLOCKED")).map((e) => e.after.code)).toEqual(["GAP_COVERED"]);
      await restrict(own);
      await query(
        `INSERT INTO base_patterns (clinician_id, surgery_id, day_of_week, start_time, end_time, expected_hours, effective_from, is_active)
         VALUES ($1, $2, 2, '09:00', '17:00', 8, '2027-01-01', true)`, [clinicianId, own]);
      expect((await as("super_admin").post("/rota/generate", { month: 2, year: 2027 })).body.data).toMatchObject({ created: 0, skipped: 4, skipped_by_reason: { restricted: 4 } });
      expect((await audit("BOOKING_BLOCKED")).map((e) => e.after.code)).toEqual(["RESTRICTED", "GAP_COVERED"]);
    });
  });

  it("a cover request is only raised for an open slot, and follows the slot when that is staffed or cancelled", async () => {
    const sa = as("super_admin");
    const raise = (shift_id: string, body = {}) => sa.post("/cover/create", { shift_id, ...body });
    const [staffed, dropped, sick] = [await gapShift(), await gapShift({ date: "2027-02-02" }), await shift({ date: "2027-02-03", status: "sick" })];
    expect((await raise((await shift({ date: "2027-02-04" })).id)).status).toBe(409);
    const ids = [(await raise(staffed.id)).body.data.id, (await raise(dropped.id)).body.data.id];
    expect((await raise(sick.id, { reason: "vacancy" })).body.data.reason).toBe("sick");

    await sa.patch(`/rota/shift/${staffed.id}`, { clinician_id: clinicianId, status: "working" });
    await sa.patch(`/rota/shift/${dropped.id}`, { status: "cancelled" });
    const { rows } = await query(`SELECT id, status, filled_by FROM cover_requests WHERE id = ANY($1::uuid[])`, [ids]);
    expect(ids.map((id) => rows.find((r: any) => r.id === id))).toMatchObject([{ status: "filled", filled_by: clinicianId }, { status: "cancelled", filled_by: null }]);

    started = new Date();
    expect((await sa.post("/rota/cover", { gapId: staffed.id, clinicianId: otherClinicianId })).status).toBe(409);
    expect((await audit("BOOKING_BLOCKED"))[0].after).toMatchObject({ code: "GAP_COVERED", clinician_id: otherClinicianId, shift_id: staffed.id });
  });

  describe("a shift, its gap and its cover stay in step when the shift is edited", () => {
    const sa = as("super_admin");
    const day = addDays(today, 3), later = addDays(today, 5);
    const patch = (id: string, body: any) => sa.patch(`/rota/shift/${id}`, body);
    const openGaps = async () => (await sa.get("/rota/gaps?days=14")).body.data.gaps.map((g: any) => [g.id, g.date]);
    const requestStatus = async () => (await query(`SELECT status FROM cover_requests`)).rows.map((r: any) => r.status);
    const covered = async () => {
      const gap = (await gapShift({ date: day })).id;
      await sa.post("/cover/create", { shift_id: gap });
      return { gap, cover: (await sa.post("/rota/cover", { gapId: gap, clinicianId })).body.data.coverShift.id };
    };

    it("leave that is moved takes its gap along, and cover is booked for the new day", async () => {
      const sick = (await shift({ date: day, status: "sick" })).id;
      await sa.post("/cover/create", { shift_id: sick });
      expect((await patch(sick, { date: later })).status).toBe(200);
      expect(await openGaps()).toEqual([[sick, later]]);
      expect((await sa.post("/rota/cover", { gapId: sick, clinicianId: otherClinicianId })).body.data.coverShift.date).toBe(later);
      expect((await patch(sick, { date: day })).status).toBe(409); // someone covers it now
    });

    it("cover that is moved to another day leaves its gap open", async () => {
      const { gap, cover } = await covered();
      expect((await patch(cover, { date: later })).body.data).toMatchObject({ date: later, gap_id: null });
      expect(await openGaps()).toEqual([[gap, day]]);
      expect(await requestStatus()).toEqual(["open"]);
      expect((await patch(cover, { date: day })).body.data.gap_id).toBeTruthy(); // moved by mistake, and back
      expect(await openGaps()).toEqual([]);
      expect(await requestStatus()).toEqual(["filled"]);
    });

    it("cancelled cover that becomes a gap is the same slot, not a second one", async () => {
      const { cover } = await covered();
      await patch(cover, { status: "cancelled" });
      await patch(cover, { status: "gap" });
      expect(await openGaps()).toEqual([[cover, day]]);
    });

    it("cancelled cover that is put on sick does not hide the gap", async () => {
      const { gap, cover } = await covered();
      await patch(cover, { status: "cancelled" });
      await patch(cover, { status: "sick" });
      expect((await openGaps()).map(([id]: any) => id)).toContain(gap);
      expect((await sa.post("/rota/cover", { gapId: gap, clinicianId: otherClinicianId })).status).toBe(201);
    });

    it("nobody working is a gap: a shift without a clinician is refused", async () => {
      const gap = (await gapShift({ date: day })).id;
      const working = (await shift({ date: day })).id;
      const tries = [
        await patch(gap, { status: "working" }), await patch(working, { clinician_id: null }),
        await patch(working, { status: "working", clinician_id: null }), await sa.post("/rota/shift", slot({ clinician_id: null })),
      ];
      expect(tries.map((r) => r.status)).toEqual([400, 400, 400, 400]);
    });

    it("sickness that turns out to be training closes the request", async () => {
      const sick = (await shift({ date: day, status: "sick" })).id;
      await sa.post("/cover/create", { shift_id: sick });
      await patch(sick, { status: "cppe_training" });
      expect(await requestStatus()).toEqual(["cancelled"]);
    });

    it("the COVER code follows the status", async () => {
      const id = (await shift({ date: day })).id;
      expect((await patch(id, { status: "cover" })).body.data).toMatchObject({ is_cover: true, project_code: "COVER" });
      expect((await patch(id, { status: "cancelled" })).body.data).toMatchObject({ is_cover: true, project_code: "COVER" });
      expect((await patch(id, { status: "working" })).body.data).toMatchObject({ is_cover: false, project_code: null });
      const coded = (await shift({ date: later, project_code: "PCN-1" })).id;
      expect((await patch(coded, { status: "sick" })).body.data.project_code).toBe("PCN-1");
    });

    it("two shifts of one pattern on a day are refused with a message", async () => {
      const { rows: [pattern] } = await query(
        `INSERT INTO base_patterns (clinician_id, surgery_id, day_of_week, start_time, end_time, expected_hours, effective_from, is_active)
         VALUES ($1, $2, 1, '09:00', '17:00', 8, '2026-01-01', true) RETURNING id`, [clinicianId, own]);
      await shift({ date: day, base_pattern_id: pattern.id });
      const second = (await shift({ date: later, base_pattern_id: pattern.id, start_time: "18:00", end_time: "20:00" })).id;
      const r = await patch(second, { date: day });
      expect([r.status, r.body.message]).toEqual([409, "This clinician's pattern already has a shift on that day"]);
    });
  });

  it("filling a cover request books the shift, so the request and the rota say the same", async () => {
    const gap = (await gapShift({ date: addDays(today, 3) })).id;
    const id = (await as("super_admin").post("/cover/create", { shift_id: gap })).body.data.id;
    expect((await as("super_admin").post(`/cover/${id}/assign`, { clinician_id: clinicianId })).status).toBe(201);
    expect((await as("super_admin").get("/rota/gaps?days=7")).body.data.gaps).toHaveLength(0);
    expect((await as("super_admin").get("/rota/cover-requests?status=filled")).body.data.requests).toMatchObject([{ id, filled_by: clinicianId }]);
    expect((await Shift.find({ status: "cover" } as any))).toHaveLength(1);
  });
});
