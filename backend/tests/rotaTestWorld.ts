import dotenv from "dotenv";
dotenv.config();
import request from "supertest";

/** What the rota tests share: logins for every role, two clients, and short ways to make records. cps_test only. */
export const ROLES = ["super_admin", "ops_manager", "workforce", "director", "finance", "compliance_training", "clinician"] as const;
export type Role = (typeof ROLES)[number];
const EMAILS: Record<Role, string> = {
  super_admin: "superadmin", ops_manager: "ops", workforce: "workforce", director: "director",
  finance: "finance", compliance_training: "training", clinician: "clinician",
};
const TABLES = "shifts, gaps, cover_requests, rota_confirmations, rota_sends, base_patterns, timesheets, timesheet_entries";
const RECORDS = [
  "RestrictedClinician", "notification", "ClinicianLeaveEntry", "ClinicianComplianceDoc", "ClinicianClientHistory", "settings",
  "Clinician", "PCN", "Practice", "Contract",
];
export const idOf = (e: any) => String(e?._id ?? e?.id ?? "");

/** `subnet` keeps the requests of a test file apart for the rate limiter, e.g. "10.7". Mock nodemailer before calling this. */
export async function rotaTestWorld(subnet: string) {
  const { default: app } = await import("../server.js");
  const { prisma } = await import("../lib/prisma.js");
  const { query } = await import("../config/db.js");
  const { setupTestDb } = await import("../scripts/setup-test-db.js");
  const model = async (name: string) => (await import(`../models/${name}.js`)).default as any;
  const [Clinician, Contract, PCN, Practice, RestrictedClinician, ClinicianLeaveEntry, Shift] =
    await Promise.all(["Clinician", "Contract", "PCN", "Practice", "RestrictedClinician", "ClinicianLeaveEntry", "Shift"].map(model));

  app.set("trust proxy", 1);
  await setupTestDb();
  let testNo = 0, started = new Date();
  const token = {} as Record<Role, string>, userId = {} as Record<Role, string>;
  for (const role of ROLES) {
    const email = `${EMAILS[role]}@coreprescribing.co.uk`;
    token[role] = (await request(app).post("/api/auth/login").send({ email, password: process.env.TEST_PASSWORD })).body.token;
    userId[role] = (await prisma.user.findFirst({ where: { role: role as any, email } }))!.id;
  }

  const ids = { ann: "", bob: "", ownPcn: "", own: "", otherPcn: "", other: "", direct: "" };
  /** Before each test. Ann is the clinician who can log in; "own" is a practice of the ops manager; "direct" is a client nobody is responsible for. */
  const reset = async () => {
    await query(`TRUNCATE ${TABLES}, external_rate_limits CASCADE`);
    await query(`DELETE FROM app_records WHERE model = ANY($1) OR (model = 'client' AND data->>'recordType' = 'ContactHistory')`, [RECORDS]);
    testNo++;
    started = new Date();
    const clinician = async (over: any) => idOf(await Clinician.create({ status: "active", isActive: true, clinicianType: "Pharmacist", ...over }));
    ids.ann = await clinician({ user: userId.clinician, fullName: "Ann Able", email: "ann@clinician.test", phone: "07700900111", gphcNumber: "GPHC123" });
    ids.bob = await clinician({ fullName: "Bob Busy", email: "bob@clinician.test", clinicianType: "Technician" });
    const contacts = [{ name: "Lead", email: "Lead@own.test" }];
    ids.ownPcn = idOf(await PCN.create({ name: "Own PCN", isActive: true, contacts, decisionMakers: contacts }));
    ids.otherPcn = idOf(await PCN.create({ name: "Other PCN", isActive: true, contacts: [{ name: "Lead", email: "lead@other.test" }] }));
    ids.own = idOf(await Practice.create({ name: "Own Practice", pcn: ids.ownPcn, practiceType: "GP", isActive: true }));
    ids.other = idOf(await Practice.create({ name: "Other Practice", pcn: ids.otherPcn, practiceType: "PCN", isActive: true }));
    ids.direct = idOf(await Practice.create({ name: "Direct Surgery", practiceType: "EA", isActive: true }));
    for (const [client, manager] of [[ids.ownPcn, userId.ops_manager], [ids.otherPcn, userId.super_admin]]) {
      await Contract.create({
        title: "C", clientType: "PCN", client, contractType: "ARRS", status: "active", startDate: "2026-01-01", responsibleOpsManager: manager, isActive: true,
      });
    }
  };

  const as = (role: Role) => {
    const call = (method: "get" | "post" | "patch" | "put" | "delete") => (path: string, body?: any) => {
      const r = request(app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${token[role]}`).set("X-Forwarded-For", `${subnet}.0.${testNo}`);
      return body ? r.send(body) : r;
    };
    return { get: call("get"), post: call("post"), patch: call("patch"), put: call("put"), delete: call("delete") };
  };

  return {
    app, prisma, query, ids, userId, as, reset,
    /** The roles that are not refused. */
    allowed: async (call: (role: Role) => PromiseLike<any>) => {
      const out: string[] = [];
      for (const role of ROLES) if ((await call(role)).status !== 403) out.push(role);
      return out;
    },
    /** This test's audit entries, oldest first. */
    audit: async (action: string) =>
      (await prisma.auditLog.findMany({ where: { action, createdAt: { gte: started } }, orderBy: { createdAt: "asc" } })) as any[],
    events: async (type?: string) => (await query(
      `SELECT data FROM app_records WHERE model = 'notification' AND ($1::text IS NULL OR data->>'type' = $1) ORDER BY created_at, id`, [type || null]
    )).rows.map((r: any) => r.data),
    shift: (over: any = {}): Promise<any> =>
      Shift.create({ clinician_id: ids.ann, practice_id: ids.own, date: "2027-02-01", start_time: "09:00", end_time: "17:00", ...over }),
    pattern: async (over: any = {}) => {
      const p = { clinician: ids.ann, practice: ids.own, day: 1, start: "09:00", end: "17:00", from: "2026-01-01", to: null, ...over };
      return (await query(
        `INSERT INTO base_patterns (clinician_id, surgery_id, day_of_week, start_time, end_time, expected_hours, effective_from, effective_to, is_active)
         VALUES ($1, $2, $3, $4, $5, 8, $6, $7, true) RETURNING id`, [p.clinician, p.practice, p.day, p.start, p.end, p.from, p.to])).rows[0].id as string;
    },
    leave: (from: string, to = from, over: any = {}) =>
      ClinicianLeaveEntry.create({ clinician: ids.ann, leaveType: "annual", startDate: from, endDate: to, approved: true, approvedAt: new Date().toISOString(), ...over }),
    restrict: (entityType: string, entityId: string, clinician = ids.ann) =>
      RestrictedClinician.create({ clinician, entityType, entityId, reason: "Client asked", isActive: true }),
    updateClinician: (id: string, patch: any) => Clinician.findByIdAndUpdate(id, patch),
  };
}
