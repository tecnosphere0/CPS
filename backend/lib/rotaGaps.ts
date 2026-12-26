/**
 * Module 05 — who a shift is worked for, and the gap record of an unfilled shift.
 */
import { query } from "../config/db.js";
import { hoursBetween } from "./shiftHours.js";
import CoverRequest from "../models/CoverRequest.js";
import Gap from "../models/Gap.js";
import type { GapReason } from "../config/rotaConfig.js";
import { getResponsibleOpsManagerForClient, getResponsibleOpsManagersForClients } from "../controllers/contractController.js";

export interface ShiftClient {
  client_id: string | null;
  client_type: "PCN" | "Practice" | null;
}

/**
 * The client of a practice's shifts: its PCN, or the practice itself when it has none (a Direct
 * surgery). Null when the practice is not in the client records.
 */
export async function clientForPractice(practiceId: string | null | undefined): Promise<ShiftClient> {
  const { rows } = await query(
    `SELECT id, MAX(CASE WHEN jsonb_typeof(data->'pcn') = 'string' THEN NULLIF(TRIM(data->>'pcn'), '') END) AS pcn
       FROM app_records WHERE model IN ('practice', 'Practice') AND id = $1 GROUP BY id`,
    [String(practiceId || "").trim()]
  );
  if (!rows[0]) return { client_id: null, client_type: null };
  return rows[0].pcn
    ? { client_id: rows[0].pcn, client_type: "PCN" }
    : { client_id: rows[0].id, client_type: "Practice" };
}

/**
 * §10 pt10 — the ops manager on the active contract (Module 04). The practice's own contract comes
 * first, then the one of the client the shift is worked for. ASSUMPTION: a practice without a contract
 * takes its PCN's ops manager; with neither, null ("Unassigned").
 */
async function responsibleOpsManager(practiceId: string, client: ShiftClient): Promise<string | null> {
  const own = await getResponsibleOpsManagerForClient("Practice", practiceId);
  if (own || !client.client_id || client.client_type !== "PCN") return own;
  return getResponsibleOpsManagerForClient("PCN", client.client_id);
}

/** The same for many practices at once; practices without an ops manager are absent. */
export async function opsManagersForPractices(practiceIds: string[]): Promise<Map<string, string>> {
  const { rows } = await query(
    `SELECT id, MAX(CASE WHEN jsonb_typeof(data->'pcn') = 'string' THEN NULLIF(TRIM(data->>'pcn'), '') END) AS pcn
       FROM app_records WHERE model IN ('practice', 'Practice') AND id = ANY($1) GROUP BY id`,
    [practiceIds]
  );
  const own = await getResponsibleOpsManagersForClients("Practice", practiceIds);
  const byPcn = await getResponsibleOpsManagersForClients("PCN", rows.map((r: any) => r.pcn).filter(Boolean));
  for (const { id, pcn } of rows) {
    if (!own.has(id) && byPcn.has(pcn)) own.set(id, byPcn.get(pcn)!);
  }
  return own;
}

/**
 * Record the gap of a slot, with its client and responsible ops manager filled in. The gap of a leave or
 * sick shift takes its reason from that status, and its hours from the times (such a shift has 0 hours).
 */
export async function recordGap(
  slot: { id?: string | null; practice_id: string; client_id?: string | null; client_type?: string | null;
    date: string; start_time?: string | null; end_time?: string | null; hours?: number | null;
    clinician_id?: string | null; base_pattern_id?: string | null; source_leave_id?: string | null; status?: string },
  reason: GapReason | null = null
) {
  const client = slot.client_id && slot.client_type
    ? { client_id: slot.client_id, client_type: slot.client_type as ShiftClient["client_type"] }
    : await clientForPractice(slot.practice_id);
  return Gap.upsert({
    ...slot,
    ...client,
    shift_id: slot.id || null,
    hours: hoursBetween(slot.start_time, slot.end_time) ?? slot.hours,
    // Who is off. A shift of status "gap" has nobody.
    clinician_id: ["annual_leave", "sick"].includes(String(slot.status)) ? slot.clinician_id : null,
    reason: reason ?? (slot.status === "sick" ? "sick" : slot.status === "annual_leave" ? "approved_leave" : null),
    responsible_ops_manager: await responsibleOpsManager(slot.practice_id, client),
  });
}

/** Give every "gap" shift from a date on its gap record (rows that were written without one). */
export async function recordMissingGaps(from: string): Promise<number> {
  const { rows } = await query(
    `SELECT s.*, to_char(s.date, 'YYYY-MM-DD') AS date FROM shifts s
      WHERE s.status = 'gap' AND s.date >= $1::date
        AND NOT EXISTS (SELECT 1 FROM gaps g WHERE g.shift_id = s.id)`,
    [from]
  );
  for (const shift of rows) await recordGap(shift);
  return rows.length;
}

/**
 * Look up the ops manager again for every gap from a date on that is still "Unassigned": the ones the
 * migration created, and the ones whose contract got its ops manager later.
 */
export async function fillGapOpsManagers(from: string): Promise<number> {
  const { rows } = await query(
    `SELECT practice_id, array_agg(id) AS ids FROM gaps
      WHERE responsible_ops_manager IS NULL AND date >= $1::date GROUP BY practice_id`,
    [from]
  );
  let filled = 0;
  for (const { practice_id, ids } of rows) {
    const client = await clientForPractice(practice_id);
    const opsManager = await responsibleOpsManager(practice_id, client);
    if (!opsManager) continue;
    const updated = await query(
      `UPDATE gaps SET responsible_ops_manager = u.id, client_id = COALESCE(gaps.client_id, $2),
              client_type = COALESCE(gaps.client_type, $3), updated_at = NOW()
         FROM users u WHERE u.id::text = $1 AND gaps.id = ANY($4::uuid[]) RETURNING gaps.id`,
      [opsManager, client.client_id, client.client_type, ids]
    );
    filled += updated.rows.length;
  }
  return filled;
}

/**
 * A cover shift fills the gap. It takes the place of a "gap" shift, which is cancelled; a leave or sick
 * shift stays as the record of it. The gap's cover request is filled by this clinician.
 */
export async function closeGap(gapId: string, clinicianId: string): Promise<void> {
  await query(
    `UPDATE shifts SET status = 'cancelled', updated_at = NOW()
      WHERE status = 'gap' AND id = (SELECT shift_id FROM gaps WHERE id = $1)`,
    [gapId]
  );
  await CoverRequest.markGapFilled(gapId, clinicianId);
}

/** A cover shift goes away that was itself covered by another one: that one now fills the gap. */
export async function handOverCover(coverShiftId: string, gapId: string): Promise<void> {
  await query(
    `UPDATE shifts SET gap_id = $2 WHERE status <> 'cancelled' AND gap_id = (SELECT id FROM gaps WHERE shift_id = $1)`,
    [coverShiftId, gapId]
  );
}

/**
 * A cover shift was cancelled or removed. When no other cover is left, the gap is open again: the shift
 * that assigning cover had cancelled is a gap once more, and the request is open. The gap of a leave or
 * sick shift names who is off; assigning cover does not cancel such a shift, so it is left as it is.
 */
export async function reopenGap(gapId: string): Promise<void> {
  if (await Gap.hasCover(gapId)) return;
  await query(
    `UPDATE shifts SET status = 'gap', updated_at = NOW()
      WHERE status = 'cancelled' AND id = (SELECT shift_id FROM gaps WHERE id = $1 AND clinician_id IS NULL)`,
    [gapId]
  );
  await CoverRequest.reopenForGap(gapId);
}
