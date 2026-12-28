/**
 * lib/clinicianStore.ts: a clinician lives in app_records, and their CPPE status in `cppe_records`
 * (TRN 09). The Clinician model joins the two, so callers still read and save `cppeStatus`.
 */
import { isDeepStrictEqual } from "util";
import { appRecordsStore, type ModelStore } from "./model.js";
import { createTableStore, isUuid } from "./tableStore.js";
import { ensureClinicianRow } from "./syncClinicianStub.js";

export const CPPE_DEFAULTS = {
  enrolled:     false,
  exempt:       false,
  completed:    false,
  startDate:    null as string | null,   // the course start, "YYYY-MM-DD"
  exemptReason: null as string | null,
  maxDays:      null as number | null,   // null = the limit in cppe_settings
  courseMonths: null as number | null,
  daysUsedBefore: null as number | null, // before Module 08 counts the days; null = not known, which is not 0
  // Kept in legacy_fields: the specification gives these no new home.
  enrolledAt:   null as string | null,
  completedAt:  null as string | null,
  progressPct:  0,
  modules:      [] as any[],             // [{ name, status, completedAt }]
  notes:        "",
};

const clinicians = appRecordsStore("Clinician");
const cppe = createTableStore({
  table: "cppe_records",
  key: "clinician_id",
  extra: "legacy_fields",
  columns: [
    { field: "enrolled",  column: "enrolled",   type: "boolean", notNull: true },
    { field: "exempt",    column: "exempt",     type: "boolean", notNull: true },
    { field: "completed", column: "completed",  type: "boolean", notNull: true },
    { field: "startDate", column: "start_date", type: "date" },
    { field: "exemptReason", column: "exempt_reason", type: "textNull" },
    { field: "maxDays",      column: "max_days",      type: "integer" },
    { field: "courseMonths", column: "course_months", type: "integer" },
    { field: "daysUsedBefore", column: "days_used_before", type: "number" },
  ],
});

/** A plain copy, so that two statuses can be compared and no caller changes the defaults. */
const copy = (value: any) => JSON.parse(JSON.stringify(value));
const statusOf = ({ _id, createdAt, updatedAt, ...status }: any) => {
  const full = copy({ ...CPPE_DEFAULTS, ...status });
  for (const flag of ["enrolled", "exempt", "completed"]) full[flag] ??= false; // null clears a flag
  return full;
};
const isObject = (value: any) => !!value && typeof value === "object" && !Array.isArray(value);
/** Without a CPPE record, a status that could not be moved out of the clinician's JSON still counts. */
const join = (clinician: any, row: any) =>
  ({ ...clinician, cppeStatus: statusOf(row ?? (isObject(clinician.cppeStatus) ? clinician.cppeStatus : {})) });

/** Saves a clinician's CPPE and nothing else of the clinician; returns it as it is stored. */
export async function saveCppe(clinicianId: string, status: any): Promise<any> {
  await ensureClinicianRow(clinicianId);
  const row = await cppe.record(clinicianId);
  return statusOf(await cppe.persist({ ...statusOf(status), _id: clinicianId, createdAt: row?.createdAt }));
}

export const clinicianStore: ModelStore = {
  async rows() {
    const [people, records] = await Promise.all([clinicians.rows(), cppe.rows()]);
    const byClinician = new Map(records.map((r) => [r._id, r]));
    return people.map((c) => join(c, byClinician.get(c._id)));
  },

  async record(id) {
    const [clinician, row] = await Promise.all([clinicians.record(id), cppe.record(id)]);
    return clinician && join(clinician, row);
  },

  async persist(record) {
    if (!isUuid(record._id)) return clinicians.persist(record); // cannot have a row in `clinicians`
    const { cppeStatus, ...rest } = record;
    const [stored, row] = await Promise.all([clinicians.record(record._id), cppe.record(record._id)]);
    // A status an old server wrote after the move, or one the move could not read, is not in cppe_records.
    // It stays in the JSON until a person has looked at it.
    const left = stored?.cppeStatus;
    if (left != null && (row || !isObject(left))) rest.cppeStatus = left;
    const saved = await clinicians.persist(rest);
    const next = statusOf(cppeStatus ?? row ?? {});
    if (isDeepStrictEqual(next, statusOf(row ?? {}))) return join(saved, row);
    await ensureClinicianRow(saved._id);
    return join(saved, await cppe.persist({ ...next, _id: saved._id, createdAt: row?.createdAt }));
  },

  // The CPPE record stays (TRN 16), as the clinician's compliance documents do.
  remove: (id) => clinicians.remove(id),
};
