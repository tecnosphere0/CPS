/**
 * Leave: who may decide on it, what a clinician is told when the balance is used up, and the reason of a rejection.
 */
import { afterEach, beforeAll, describe, expect, it } from "@jest/globals";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../server.js";
import { query } from "../config/db.js";
import { prisma } from "../lib/prisma.js";
import Clinician from "../models/Clinician.js";
import ClinicianLeaveEntry from "../models/ClinicianLeaveEntry.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

const JWT_SECRET = process.env.JWT_SECRET || "cps_jwt_secret_dev_key_2026";
const APPROVERS = ["super_admin", "director", "ops_manager"];
const OTHERS = ["finance", "compliance_training", "workforce", "clinician"];

const tokens: Record<string, string> = {};
let own: string; // the clinician who is logged in
let colleague: string;

const as = (role: string, method: "get" | "post" | "put" | "patch" | "delete", url: string) =>
  request(app)[method](url).set("Authorization", `Bearer ${tokens[role]}`);
const leaveOf = (clinician: string): Promise<any[]> => (ClinicianLeaveEntry as any).find({ clinician }).lean();
const pending = async (extra: Record<string, unknown> = {}): Promise<any> =>
  (ClinicianLeaveEntry as any).create({ clinician: own, leaveType: "annual", contract: "ARRS", startDate: "2027-03-01", endDate: "2027-03-31", days: 23, ...extra });
/** Longer than two weeks, so that the system does not approve it by itself. */
const LONG = { leaveType: "annual", contract: "ARRS", startDate: "2027-03-01", endDate: "2027-03-31", days: 23 };

beforeAll(async () => {
  await setupTestDb();
  for (const role of [...APPROVERS, ...OTHERS]) {
    const user: any = await prisma.user.findFirst({ where: { role: role as any, isActive: true } });
    tokens[role] = jwt.sign({ id: user.id, _id: user.id, role, email: `${role}@test.local`, tv: user.tokenVersion ?? 0 }, JWT_SECRET, { expiresIn: "1h" });
    if (role === "clinician") {
      const record = await (Clinician as any).create({ user: user.id, fullName: "Leave Clinician", status: "active" });
      own = String(record._id);
    }
  }
  colleague = String((await (Clinician as any).create({ fullName: "Leave Colleague", status: "active" }))._id);
});

afterEach(async () => {
  await query(`DELETE FROM app_records WHERE model = 'ClinicianLeaveEntry' AND data->>'clinician' = ANY($1)`, [[own, colleague]]);
});

describe("a decision on leave is made by an approver only", () => {
  it.each([
    ["annual leave", { ...LONG, approved: true }],
    ["sickness", { ...LONG, leaveType: "sick", approved: true }],
    ["CPPE", { ...LONG, leaveType: "cppe", approved: true }],
    ["approved as text", { ...LONG, approved: "true" }],
    ["a status", { ...LONG, status: "approved" }],
    ["an approver", { ...LONG, approvedBy: "me", approvedAt: "2027-01-01" }],
    ["a rejection", { ...LONG, rejected: true }],
  ])("a clinician who sends a decision with their own request is refused, and nothing is saved: %s", async (_what, body) => {
    const res = await as("clinician", "post", `/api/clinicians/${own}/leave`).send(body);
    expect(res.status).toBe(403);
    expect(await leaveOf(own)).toEqual([]);
  });

  it("the attempt is in the audit log", async () => {
    await as("clinician", "post", `/api/clinicians/${own}/leave`).send({ ...LONG, approved: true }).expect(403);
    let rows: any[] = [];
    for (let i = 0; i < 40 && !rows.length; i++) {
      rows = (await query(`SELECT after->>'detail' AS detail FROM audit_logs WHERE action = 'ACCESS_DENIED' AND entity = 'ClinicianLeaveEntry' AND entity_id = $1`, [own])).rows;
      if (!rows.length) await new Promise((done) => setTimeout(done, 50));
    }
    expect(rows[0]?.detail).toContain("approved");
  });

  it("a request without a decision is still accepted, and waits", async () => {
    const res = await as("clinician", "post", `/api/clinicians/${own}/leave`).send({ ...LONG, notes: "Family" });
    expect(res.status).toBe(201);
    expect(res.body.entry).toMatchObject({ approved: false, approvedBy: null });
  });

  it("a clinician cannot approve, reject, change or delete leave that exists, their own or a colleague's", async () => {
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

  it.each(APPROVERS)("%s can approve", async (role) => {
    const entry = await pending();
    expect((await as(role, "patch", `/api/leaves/${entry._id}/review`).send({ action: "approve" })).status).toBe(200);
    expect((await leaveOf(own))[0]).toMatchObject({ approved: true });
    expect((await as(role, "post", `/api/clinicians/${colleague}/leave`).send({ ...LONG, approved: true })).body.entry.approved).toBe(true);
  });

  it.each(OTHERS)("%s cannot", async (role) => {
    const entry = await pending();
    expect((await as(role, "patch", `/api/leaves/${entry._id}/review`).send({ action: "approve" })).status).toBe(403);
    expect((await as(role, "put", `/api/clinicians/${own}/leave/${entry._id}`).send({ approved: true })).status).toBe(403);
    expect((await as(role, "post", `/api/clinicians/${colleague}/leave`).send({ ...LONG, approved: true })).status).toBe(403);
    expect((await leaveOf(own))[0].approved).toBe(false);
  });
});

describe("the block on annual leave over the balance", () => {
  it("does not tell the clinician the balance, and tells the manager", async () => {
    await pending({ approved: true }); // 23 of the 28 days of ARRS: 5 are left
    const over = { ...LONG, startDate: "2027-05-03", endDate: "2027-05-10", days: 6 };

    const clinician = await as("clinician", "post", `/api/clinicians/${own}/leave`).send(over);
    expect(clinician.status).toBe(400);
    expect(clinician.body).toEqual({
      code: "HARD_BLOCK", contractType: "ARRS", requestedDays: 6,
      message: "You do not have enough ARRS annual leave. Requested: 6 day(s).",
    });

    const manager = await as("ops_manager", "post", `/api/clinicians/${own}/leave`).send(over);
    expect(manager.status).toBe(400);
    expect(manager.body).toMatchObject({ code: "HARD_BLOCK", remainingDays: 5 });
    expect(manager.body.message).toContain("remaining: 5 day(s)");
    expect(await leaveOf(own)).toHaveLength(1);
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
