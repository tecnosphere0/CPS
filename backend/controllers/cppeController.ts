/**
 * controllers/cppeController.ts: CPPE records (TRN 09). Days used come from Module 08 and the on-track formula is
 * open (section 10 pt23), so neither is worked out here: the record is stored and shown as it was entered.
 */
import { query } from "../config/db.js";
import Clinician from "../models/Clinician.js";
import { saveCppe } from "../lib/clinicianStore.js";
import { isCurrentClinician, ukDay } from "../lib/clinicianCompliance.js";
import { isOwnStaff } from "../lib/complianceAccess.js";
import { clinicianFor, cppeView, roleOf } from "../lib/trainingAccess.js";
import { auditChange, handle } from "../lib/trainingStore.js";

/** The limits for everyone, until Module 14 has a screen for them. */
async function limits(): Promise<{ maxDays: number; courseMonths: number }> {
  return (await query(`SELECT max_days AS "maxDays", course_months AS "courseMonths" FROM cppe_settings`)).rows[0];
}

const recordOf = (clinician: any, defaults: { maxDays: number; courseMonths: number }) => {
  const cppe = clinician.cppeStatus;
  return {
    ...cppe, clinicianId: clinician._id, clinicianName: clinician.fullName,
    maxDays: cppe.maxDays ?? defaults.maxDays, courseMonths: cppe.courseMonths ?? defaults.courseMonths,
  };
};

const progress = (modules: any[]): number =>
  modules.length ? Math.round((modules.filter((m) => m.status === "completed").length / modules.length) * 100) : 0;

/** GET /cppe: the current clinicians; an ops_manager gets their own staff. */
export const listCppe = handle(async (req, res) => {
  const user = (req as any).user;
  const [clinicians, defaults] = await Promise.all([(Clinician as any).find({}).lean(), limits()]);
  const today = ukDay();
  const records = clinicians
    .filter((c: any) => isCurrentClinician(c, today) && (roleOf(user) !== "ops_manager" || isOwnStaff(c, user)))
    .sort((a: any, b: any) => String(a.fullName).localeCompare(String(b.fullName)))
    .map((c: any) => cppeView(recordOf(c, defaults), user));
  res.json({ records, total: records.length });
});

/** GET /clinicians/:id/cppe */
export const getCppe = handle(async (req, res) => {
  const clinician = await clinicianFor(req, String(req.params.id));
  res.json({ cppe: cppeView(recordOf(clinician, await limits()), (req as any).user) });
});

/** PUT /clinicians/:id/cppe */
export const updateCppe = handle(async (req, res) => {
  const id = String(req.params.id);
  const clinician = await clinicianFor(req, id);
  const before = clinician.cppeStatus;
  const next = { ...before, ...req.body };
  const time = new Date().toISOString();
  if (req.body.enrolled && !before.enrolledAt) next.enrolledAt = time;
  if (req.body.completed && !before.completedAt) next.completedAt = time;
  if (req.body.modules) next.progressPct = progress(req.body.modules);

  const saved = await saveCppe(id, next);
  await auditChange(req, "UPDATE_CLINICIAN_CPPE", "Cppe", {
    id, clinicianId: id, detail: `CPPE of ${clinician.fullName} changed: ${Object.keys(req.body).join(", ")}`, before, after: saved,
  });
  res.json({ cppe: cppeView(recordOf({ ...clinician, cppeStatus: saved }, await limits()), (req as any).user) });
});
