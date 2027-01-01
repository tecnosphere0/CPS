/**
 * Leave: a clinician never decides on it, its days always match its dates, and the reason of a rejection is kept.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../server.js";
import { query } from "../config/db.js";
import { workingDays } from "../lib/leaveCalc.js";
import { prisma } from "../lib/prisma.js";
import Clinician from "../models/Clinician.js";
import ClinicianLeaveEntry from "../models/ClinicianLeaveEntry.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

const JWT_SECRET = process.env.JWT_SECRET || "cps_jwt_secret_dev_key_2026";
const tokens: Record<string, string> = {};
let own: string; // the clinician who is logged in
let colleague: string;

const as = (role: "ops_manager" | "clinician", method: "get" | "post" | "put" | "patch" | "delete", url: string) =>
  request(app)[method](url).set("Authorization", `Bearer ${tokens[role]}`);
const leaveOf = (clinician: string): Promise<any[]> => (ClinicianLeaveEntry as any).find({ clinician }).lean();
/** A Monday to Friday without a bank holiday. */
const WEEK = { leaveType: "annual", contract: "ARRS", startDate: "2027-03-01", endDate: "2027-03-05" };
const YEAR = { ...WEEK, startDate: "2027-01-01", endDate: "2027-12-31" };
const pending = async (extra: Record<string, unknown> = {}): Promise<any> =>
  (ClinicianLeaveEntry as any).create({ clinician: own, ...WEEK, days: 5, ...extra });
const ask = (body: Record<string, unknown>) => as("clinician", "post", `/api/clinicians/${own}/leave`).send(body);

beforeAll(async () => {
  await setupTestDb();
  for (const role of ["ops_manager", "clinician"]) {
    const user: any = await prisma.user.findFirst({ where: { role: role as any, isActive: true } });
    tokens[role] = jwt.sign({ id: user.id, _id: user.id, role, email: `${role}@test.local`, tv: user.tokenVersion ?? 0 }, JWT_SECRET, { expiresIn: "1h" });
    if (role === "clinician") own = String((await (Clinician as any).create({ user: user.id, fullName: "Leave Clinician", status: "active" }))._id);
  }
  colleague = String((await (Clinician as any).create({ fullName: "Leave Colleague", status: "active" }))._id);
});

beforeEach(async () => {
  await query("INSERT INTO shifts (clinician_id, practice_id, date, hours, status) VALUES ($1, 'P-LEAVE', '2027-03-03', 7.5, 'working')", [own]);
});

afterEach(async () => {
  await query("DELETE FROM shifts WHERE clinician_id::text = $1", [own]);
  await query(`DELETE FROM app_records WHERE model = 'ClinicianLeaveEntry' AND data->>'clinician' = ANY($1)`, [[own, colleague]]);
});

const statusOnRota = async () =>
  (await query("SELECT status FROM shifts WHERE clinician_id::text = $1 AND date = '2027-03-03'", [own])).rows[0]?.status;

describe("a clinician does not decide on leave", () => {
  it.each([
    ["annual leave", { ...WEEK, approved: true }],
    ["sickness", { ...WEEK, leaveType: "sick", approved: true }],
    ["CPPE", { ...WEEK, leaveType: "cppe", approved: true }],
    ["approved: false", { ...WEEK, approved: false }],
    ["approved as text", { ...WEEK, approved: "true" }],
    ["a status", { ...WEEK, status: "approved" }],
    ["an approver", { ...WEEK, approvedBy: "me", approvedAt: "2027-01-01" }],
    ["a rejection", { ...WEEK, rejected: true }],
  ])("a request that carries a decision is refused, and nothing is saved: %s", async (_what, body) => {
    expect((await ask(body)).status).toBe(403);
    expect(await leaveOf(own)).toEqual([]);
  });

  it("the attempt is in the audit log", async () => {
    await ask({ ...WEEK, approved: true }).expect(403);
    let rows: any[] = [];
    for (let i = 0; i < 40 && !rows.length; i++) {
      rows = (await query(`SELECT after->>'detail' AS detail FROM audit_logs WHERE action = 'ACCESS_DENIED' AND entity = 'ClinicianLeaveEntry' AND entity_id = $1`, [own])).rows;
      if (!rows.length) await new Promise((done) => setTimeout(done, 50));
    }
    expect(rows[0]?.detail).toContain("approved");
  });

  it("leave that exists cannot be approved, rejected, changed or deleted by a clinician, their own or a colleague's", async () => {
    for (const clinician of [own, colleague]) {
      const entry = await pending({ clinician });
      const one = `/api/clinicians/${clinician}/leave/${entry._id}`;
      for (const attempt of [
        as("clinician", "put", one).send({ approved: true }),
        as("clinician", "put", one).send({ status: "approved" }),
        as("clinician", "patch", `/api/leaves/${entry._id}/review`).send({ action: "approve" }),
        as("clinician", "patch", `/api/leaves/${entry._id}/review`).send({ action: "reject", rejection_note: "No" }),
        as("clinician", "delete", one),
      ]) expect((await attempt).status).toBe(403);
      expect(await leaveOf(clinician)).toMatchObject([{ approved: false, rejected: false }]);
    }
  });

  it.each([
    ["one day", { ...WEEK, endDate: "2027-03-01" }],
    ["a week", WEEK],
    ["two weeks", { ...WEEK, endDate: "2027-03-12" }],
    ["sickness", { ...WEEK, leaveType: "sick" }],
  ])("nothing approves itself, however short and with nobody else off: %s", async (_what, body) => {
    const res = await ask(body);
    expect(res.status).toBe(201);
    expect(res.body.entry).toMatchObject({ approved: false, approvedBy: null, approvedAt: null });
    expect(await leaveOf(own)).toMatchObject([{ approved: false }]);
    expect(await statusOnRota()).toBe("working");
  });

  it("an operations manager still approves it", async () => {
    await ask(WEEK).expect(201);
    const [entry] = await leaveOf(own);
    await as("ops_manager", "patch", `/api/leaves/${entry._id}/review`).send({ action: "approve" }).expect(200);
    expect(await leaveOf(own)).toMatchObject([{ approved: true }]);
  });
});

describe("the days of leave are counted from its dates", () => {
  it.each(["annual", "sick", "cppe"])("a year sent as 1 day is refused, and nothing is saved: %s", async (leaveType) => {
    const res = await ask({ ...YEAR, leaveType, days: 1 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("LEAVE_DAYS_MISMATCH");
    expect(await leaveOf(own)).toEqual([]);
    expect(await statusOnRota()).toBe("working");
  });

  it.each([4, 6, "1", 0, -5, 4.5, "many"])("a number that is not that of the dates is refused: %p", async (days) => {
    const res = await ask({ ...WEEK, days });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("LEAVE_DAYS_MISMATCH");
    expect(await leaveOf(own)).toEqual([]);
  });

  it.each([undefined, "", 5, "5"])("the right number, or none, is accepted: %p", async (days) => {
    const res = await ask({ ...WEEK, days });
    expect(res.status).toBe(201);
    expect(res.body.entry.days).toBe(5);
  });

  it("a manager's entry follows the same rule", async () => {
    const url = `/api/clinicians/${colleague}/leave`;
    expect((await as("ops_manager", "post", url).send({ ...YEAR, leaveType: "sick", days: 1 })).body.code).toBe("LEAVE_DAYS_MISMATCH");
    expect(await leaveOf(colleague)).toEqual([]);
    expect((await as("ops_manager", "post", url).send(WEEK)).body.entry).toMatchObject({ approved: true, days: 5 });
  });

  it("a change is counted again, and refused when its number does not match", async () => {
    const entry = await pending();
    const change = (body: Record<string, unknown>) => as("ops_manager", "put", `/api/clinicians/${own}/leave/${entry._id}`).send(body);
    for (const body of [{ days: 1 }, { endDate: "2027-12-31", days: 5 }, { endDate: "2027-02-01" }]) expect((await change(body)).status).toBe(400);
    expect(await leaveOf(own)).toMatchObject([{ endDate: "2027-03-05", days: 5 }]);
    expect((await change({ endDate: "2027-03-12" })).body.entry.days).toBe(10);
    expect((await change({ notes: "Checked" })).body.entry).toMatchObject({ days: 10, notes: "Checked" });
  });

  it.each([
    ["annual", "an end before the start", "2027-03-05", "2027-03-01"],
    ["sick", "an end before the start", "2027-03-05", "2027-03-01"],
    ["annual", "a date that does not exist", "2027-02-30", "2027-03-05"],
    ["sick", "text", "soon", "later"],
  ])("%s with %s is refused", async (leaveType, _what, startDate, endDate) => {
    const res = await ask({ ...WEEK, leaveType, startDate, endDate });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_LEAVE_DATES");
    expect(await leaveOf(own)).toEqual([]);
  });

  it.each([
    ["2027-03-01", "2027-03-01", 1],
    ["2027-06-01", "2027-06-30", 22],
    ["2027-03-05", "2027-03-08", 2], // Friday to Monday
    ["2027-03-06", "2027-03-07", 0], // a weekend
    ["2027-03-06", "2027-03-15", 6], // from a Saturday
    ["2027-10-31", "2027-11-01", 1], // the night the UK clocks change
    ["2028-02-28", "2028-03-01", 3], // a leap year
    ["2027-03-01T23:30:00+05:00", "2027-03-02T00:00:00Z", 2],
    ["2027-03-31", "2027-03-01", null],
    ["2027-02-29", "2027-03-01", null],
    ["", "2027-03-01", null],
  ])("working days from %s to %s: %p", (start, end, days) => {
    expect(workingDays(start, end)).toBe(days);
  });
});

describe("the reason of a rejection", () => {
  // rejection_note is what the leave screen sends; the API also accepts the other two.
  it.each(["rejection_note", "rejectionReason", "reason"])("is saved and the clinician sees it (%s)", async (field) => {
    const entry = await pending();
    const res = await as("ops_manager", "patch", `/api/leaves/${entry._id}/review`).send({ action: "reject", [field]: "Too many people are off" });
    expect(res.status).toBe(200);
    expect((await leaveOf(own))[0]).toMatchObject({ rejected: true, approved: false, rejectionNote: "Too many people are off" });
    const mine = await as("clinician", "get", "/api/clinicians/me/leave");
    expect(mine.body.entries[0].rejectionNote).toBe("Too many people are off");
  });
});
