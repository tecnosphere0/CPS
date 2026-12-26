/**
 * Module 05 ROT 11 — the clinicians who can fill a gap: the cover search of Module 03 (CLN 11), without those who
 * may not or cannot work this slot. Nobody who is restricted at the practice or its PCN is offered (ROT 05).
 * Booking one of them checks every rule again.
 */
import { query } from "../config/db.js";
import ClinicianClientHistory from "../models/ClinicianClientHistory.js";
import { approvedLeave } from "./approvedLeave.js";
import { overlaps } from "./bookingRules.js";
import { preStartComplete } from "./clinicianCompliance.js";
import { CoverFilters, coverSearch } from "./clinicianCover.js";
import { restrictionsAtPractices } from "./clinicianRestriction.js";
import { londonToday } from "./dateOnly.js";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const clock = (time: any) => (time ? String(time).slice(0, 5) : undefined);
const lower = (v: any) => String(v ?? "").trim().toLowerCase();

export interface GapClinicianFilters extends Pick<CoverFilters, "system" | "type" | "cppe" | "workstream"> {
  /** Only who is available on the day and at the times of the gap, by the availability on their profile. On unless it is false. */
  available_only?: boolean;
  /** One of the specialisms on the profile. */
  competency?: string;
}

export async function cliniciansForGap(gap: any, { available_only = true, competency, ...search }: GapClinicianFilters) {
  const day = WEEKDAYS[new Date(`${gap.date}T00:00:00Z`).getUTCDay()];
  const found = await coverSearch({
    ...search, ...(available_only && { day, from: clock(gap.start_time), to: clock(gap.end_time) }),
  });

  // A shift, a leave entry or a restriction can hold the id of the clinician record or of the user account.
  const { rows: records } = await query(
    `SELECT id, data->>'user' AS user_id, data->>'userId' AS legacy_user_id, data->'specialisms' AS specialisms
       FROM app_records WHERE model = 'Clinician' AND id = ANY($1)`,
    [found.map((c) => c.id)]
  );
  const profile = new Map<string, any>(records.map((r: any) => [r.id, r]));
  const idsOf = (id: string): string[] => {
    const r = profile.get(id);
    return [id, r?.user_id, r?.legacy_user_id].filter(Boolean);
  };

  const isRestricted = await restrictionsAtPractices([gap.practice_id]);
  const unavailable = new Set<string>([gap.clinician_id].filter(Boolean));
  const { rows: shifts } = await query(
    `SELECT clinician_id, start_time, end_time FROM shifts WHERE date = $1::date AND clinician_id IS NOT NULL AND status NOT IN ('cancelled', 'gap')`,
    [gap.date]
  );
  for (const s of shifts) if (overlaps(s, gap)) unavailable.add(s.clinician_id);
  for (const l of await approvedLeave(gap.date, gap.date)) unavailable.add(l.clinician_id);

  const { rows: worked } = await query(
    `SELECT DISTINCT clinician_id FROM shifts WHERE practice_id = $1 AND status IN ('working', 'cover') AND clinician_id IS NOT NULL AND date < $2::date`,
    [gap.practice_id, londonToday()]
  );
  const history: any[] = await (ClinicianClientHistory as any).find({ practice: gap.practice_id }).lean();
  const knowsPractice = new Set<string>([...worked.map((w: any) => w.clinician_id), ...history.map((h) => String(h.clinician))]);

  const offered = found.filter((c) => {
    if (isRestricted(idsOf(c.id), gap.practice_id) || idsOf(c.id).some((id) => unavailable.has(id))) return false;
    const specialisms = profile.get(c.id)?.specialisms;
    return !competency || (Array.isArray(specialisms) && specialisms.some((s: any) => lower(s?.name ?? s).includes(lower(competency))));
  });
  const clinicians = await Promise.all(offered.map(async (c) => {
    const { complete, missing } = await preStartComplete(c.id);
    return {
      id: c.id, fullName: c.fullName || "Clinician", clinicianType: c.clinicianType || "",
      can_confirm: complete, missing, worked_here_before: idsOf(c.id).some((id) => knowsPractice.has(id)),
    };
  }));
  return clinicians.sort((a, b) =>
    Number(b.can_confirm) - Number(a.can_confirm) || Number(b.worked_here_before) - Number(a.worked_here_before) || a.fullName.localeCompare(b.fullName));
}
