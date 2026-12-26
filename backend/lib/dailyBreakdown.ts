/**
 * Module 05 ROT 02 — who is on leave, off sick or on CPPE training on one day.
 *
 * Read from the shifts, and from the approved leave entries for clinicians who have no shift that day.
 * A clinician who has a shift that day is not counted from a leave entry: the rota is what counts.
 */
import { query } from "../config/db.js";
import { fetchShiftRows } from "../controllers/rotaController.js";
import { LEAVE_STATUSES } from "../config/rotaConfig.js";
import { approvedLeave } from "./approvedLeave.js";
import { idsOfClinician } from "./clinicianRestriction.js";
import { addDays } from "./dateOnly.js";

const LISTS = LEAVE_STATUSES;

interface Absence { status: (typeof LISTS)[number]; clinician_id: string; clinician_name: string; practices: { id: string; name: string | null }[] }

/** `ownPractices` gives, for a list of practices, the ones the reader may see; all of them without it. */
export async function dailyBreakdown(date: string, ownPractices?: (ids: string[]) => Promise<Set<string>>) {
  const shifts = await fetchShiftRows({ start: date, end: addDays(date, 1) });
  const absences = new Map<string, Absence>();
  const add = (status: Absence["status"], clinicianId: string, name: string | null, practice?: Absence["practices"][number]) => {
    const key = `${status}:${clinicianId}`;
    if (!absences.has(key)) absences.set(key, { status, clinician_id: clinicianId, clinician_name: name || "Clinician", practices: [] });
    const list = absences.get(key)!.practices;
    if (practice && !list.some((p) => p.id === practice.id)) list.push(practice);
  };

  const onRota = new Set<string>();
  for (const s of shifts) {
    if (LISTS.includes(s.status)) add(s.status, s.clinician_id, s.clinician_name, { id: s.practice_id, name: s.practice_name || null });
    else if (!["working", "cover"].includes(s.status)) continue;
    onRota.add(s.clinician_id);
  }

  for (const l of await approvedLeave(date, date)) {
    if (!l.status || (await idsOfClinician(l.clinician_id)).some((id) => onRota.has(id))) continue;
    add(l.status, l.clinician_id, l.clinician_name);
    onRota.add(l.clinician_id); // one status a day, also when two leave entries overlap
  }

  let rows = [...absences.values()];
  if (ownPractices) rows = await onlyOwnStaff(rows, date, ownPractices);
  rows.sort((a, b) => a.clinician_name.localeCompare(b.clinician_name));

  const list = (status: string) => rows.filter((r) => r.status === status).map(({ status: _status, ...r }) => r);
  const [annual_leave, sick, cppe_training] = LISTS.map(list);
  return {
    date,
    counts: { annual_leave: annual_leave.length, sick: sick.length, cppe_training: cppe_training.length },
    annual_leave, sick, cppe_training,
  };
}

/**
 * ASSUMPTION: a clinician is an ops manager's own staff when they work at one of the manager's clients:
 * a base pattern in use on the day, or a shift within 31 days of it. Other clients' practices are left out.
 */
async function onlyOwnStaff(rows: Absence[], date: string, ownPractices: (ids: string[]) => Promise<Set<string>>) {
  const { rows: links } = await query(
    `SELECT DISTINCT clinician_id, practice_id FROM shifts
      WHERE clinician_id = ANY($1) AND status <> 'cancelled' AND date BETWEEN $2::date - 31 AND $2::date + 31
      UNION
     SELECT clinician_id::text, surgery_id::text FROM base_patterns
      WHERE clinician_id::text = ANY($1) AND is_active AND effective_from <= $2::date
        AND (effective_to IS NULL OR effective_to >= $2::date)`,
    [[...new Set(rows.map((r) => r.clinician_id))], date]
  );
  const own = await ownPractices(links.map((l: any) => l.practice_id));
  const staff = new Set(links.filter((l: any) => own.has(l.practice_id)).map((l: any) => l.clinician_id));
  return rows
    .filter((r) => staff.has(r.clinician_id))
    .map((r) => ({ ...r, practices: r.practices.filter((p) => own.has(p.id)) }));
}
