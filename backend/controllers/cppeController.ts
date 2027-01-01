/**
 * controllers/cppeController.ts: CPPE records and the data of the progress dashboard (TRN 09, TRN 10). The days and
 * the on-track status are worked out in lib/cppe.ts; the approved CPPE days come from Module 08.
 */
import Clinician from "../models/Clinician.js";
import { saveCppe } from "../lib/clinicianStore.js";
import { isCurrentClinician, ukDay } from "../lib/clinicianCompliance.js";
import { isOwnStaff } from "../lib/complianceAccess.js";
import { cppeRecords, cppeSettings, cppeStatusOf, cppeSummary } from "../lib/cppe.js";
import { clinicianFor, cppeView, roleOf } from "../lib/trainingAccess.js";
import { auditChange, changeOne, handle, now, refusal } from "../lib/trainingStore.js";

const recordOf = async (clinician: any) => (await cppeRecords([clinician], ukDay()))[0];

const modulesDone = (modules: any[]): number =>
  modules.length ? Math.round((modules.filter((m) => m.status === "completed").length / modules.length) * 100) : 0;

/**
 * GET /cppe: the current clinicians; an ops_manager gets their own staff. The filters narrow the records, and the
 * summary is always about all of them.
 */
export const listCppe = handle(async (req, res) => {
  const user = (req as any).user;
  const { status, progress, maxMonthsRemaining } = req.query as { status?: string; progress?: string; maxMonthsRemaining?: number };
  const today = ukDay();
  const clinicians = (await (Clinician as any).find({}).lean())
    .filter((c: any) => isCurrentClinician(c, today) && (roleOf(user) !== "ops_manager" || isOwnStaff(c, user)))
    .sort((a: any, b: any) => String(a.fullName).localeCompare(String(b.fullName)));
  const all = await cppeRecords(clinicians, today);
  const records = all
    .filter((r) => (!status || r.status === status) && (!progress || r.progress === progress)
      && (maxMonthsRemaining === undefined || (r.monthsRemaining !== null && r.monthsRemaining <= maxMonthsRemaining)))
    .map((r) => cppeView(r, user));
  res.json({ records, total: records.length, summary: cppeSummary(all) });
});

/** GET /cppe/settings: the limits for everybody (section 10 pt10). */
export const getCppeSettings = handle(async (_req, res) => { res.json({ settings: await cppeSettings() }); });

/** PUT /cppe/settings. Every clinician without a limit of their own follows it at once. */
export const updateCppeSettings = handle(async (req, res) => {
  const { maxDays, courseMonths } = req.body;
  const changed = (await changeOne({
    table: "cppe_settings", where: "t.id", params: [],
    set: { ...(maxDays !== undefined && { max_days: maxDays }), ...(courseMonths !== undefined && { course_months: courseMonths }), updated_at: now() },
  }))!;
  await auditChange(req, "UPDATE_CPPE_SETTINGS", "CppeSettings", {
    id: "cppe_settings", detail: `CPPE limits set to ${changed.after.max_days} days in ${changed.after.course_months} months`, ...changed,
  });
  res.json({ settings: await cppeSettings() });
});

/** GET /clinicians/:id/cppe */
export const getCppe = handle(async (req, res) => {
  const clinician = await clinicianFor(req, String(req.params.id));
  res.json({ cppe: cppeView(await recordOf(clinician), (req as any).user) });
});

/** PUT /clinicians/:id/cppe */
export const updateCppe = handle(async (req, res) => {
  const id = String(req.params.id);
  const clinician = await clinicianFor(req, id);
  const before = clinician.cppeStatus;
  const next = { ...before, ...req.body };
  // Section 10 pt10: enrolled, exempt or completed. An older record that says two of them can still get a note.
  const flagChanged = ["enrolled", "exempt", "completed"].some((flag) => next[flag] !== before[flag]);
  if (flagChanged && cppeStatusOf(next) === "to_check") throw refusal(400, "A clinician who is exempt cannot be enrolled or completed at the same time");
  const time = new Date().toISOString();
  if (req.body.enrolled && !before.enrolledAt) next.enrolledAt = time;
  if (req.body.completed && !before.completedAt) next.completedAt = time;
  if (req.body.modules) next.progressPct = modulesDone(req.body.modules);

  const saved = await saveCppe(id, next);
  await auditChange(req, "UPDATE_CLINICIAN_CPPE", "Cppe", {
    id, clinicianId: id, detail: `CPPE of ${clinician.fullName} changed: ${Object.keys(req.body).join(", ")}`, before, after: saved,
  });
  res.json({ cppe: cppeView(await recordOf({ ...clinician, cppeStatus: saved }), (req as any).user) });
});
