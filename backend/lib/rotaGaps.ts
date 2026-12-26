/**
 * Module 05 — who a shift is worked for, and the gap record of an unfilled shift.
 */
import { query } from "../config/db.js";
import { hoursBetween } from "./shiftHours.js";
import CoverRequest from "../models/CoverRequest.js";
import Gap, { UNFILLED_STATUSES } from "../models/Gap.js";
import { logAudit } from "../middleware/auditLogger.js";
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
  const id = String(practiceId || "").trim();
  return (await clientsForPractices([id])).get(id) ?? NO_CLIENT;
}

const NO_CLIENT: ShiftClient = { client_id: null, client_type: null };

/** The same for many practices at once; practices that are not in the client records are absent. */
export async function clientsForPractices(practiceIds: string[]): Promise<Map<string, ShiftClient>> {
  const { rows } = await query(
    `SELECT id, MAX(CASE WHEN jsonb_typeof(data->'pcn') = 'string' THEN NULLIF(TRIM(data->>'pcn'), '') END) AS pcn
       FROM app_records WHERE model IN ('practice', 'Practice') AND id = ANY($1) GROUP BY id`,
    [practiceIds]
  );
  return new Map(rows.map((r: any) => [r.id, r.pcn ? { client_id: r.pcn, client_type: "PCN" } : { client_id: r.id, client_type: "Practice" }]));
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
  const inPcn = [...await clientsForPractices(practiceIds)].filter(([, client]) => client.client_type === "PCN");
  const own = await getResponsibleOpsManagersForClients("Practice", practiceIds);
  const byPcn = await getResponsibleOpsManagersForClients("PCN", inPcn.map(([, client]) => client.client_id!));
  for (const [id, { client_id }] of inPcn) {
    if (!own.has(id) && byPcn.has(client_id!)) own.set(id, byPcn.get(client_id!)!);
  }
  return own;
}

/**
 * Record the gap of a slot, with its client and responsible ops manager filled in. The gap of a leave or
 * sick shift takes its reason from that status, and its hours from the times (such a shift has 0 hours).
 * `managers` are the ops managers by practice, for a caller that has looked them up for many gaps.
 */
export async function recordGap(
  slot: { id?: string | null; practice_id: string; client_id?: string | null; client_type?: string | null;
    date: string; start_time?: string | null; end_time?: string | null; hours?: number | null;
    clinician_id?: string | null; base_pattern_id?: string | null; source_leave_id?: string | null; status?: string },
  reason: GapReason | null = null,
  managers?: Map<string, string>
) {
  const client = slot.client_id && slot.client_type
    ? { client_id: slot.client_id, client_type: slot.client_type as ShiftClient["client_type"] }
    : await clientForPractice(slot.practice_id);
  if (slot.id && slot.base_pattern_id) await linkPatternGaps([slot.id]);
  return Gap.upsert({
    ...slot,
    ...client,
    shift_id: slot.id || null,
    hours: hoursBetween(slot.start_time, slot.end_time) ?? slot.hours,
    // Who is off. A shift of status "gap" has nobody.
    clinician_id: ["annual_leave", "sick"].includes(String(slot.status)) ? slot.clinician_id : null,
    reason: reason ?? (slot.status === "sick" ? "sick" : slot.status === "annual_leave" ? "approved_leave" : null),
    responsible_ops_manager: managers ? managers.get(slot.practice_id) || null : await responsibleOpsManager(slot.practice_id, client),
  });
}

/**
 * A gap can be known before the month is generated: approved leave on a day of a base pattern. The shift that is
 * made for that day later takes the gap over, with its cover and its request, so that it is not a second gap.
 * When somebody works the shift after all, the request is closed. Returns the requests of these gaps before and
 * after, for the audit log.
 */
export async function linkPatternGaps(shiftIds: string[]): Promise<{ before: Map<string, any>; after: Map<string, any> }> {
  const { rows } = await query(
    `UPDATE gaps g SET shift_id = s.id, updated_at = NOW() FROM shifts s
      WHERE s.id = ANY($1::uuid[]) AND g.base_pattern_id = s.base_pattern_id AND g.date = s.date AND g.shift_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM gaps o WHERE o.shift_id = s.id)
      RETURNING g.id, s.status`,
    [shiftIds]
  );
  const gapIds = rows.filter((gap: any) => !UNFILLED_STATUSES.includes(gap.status)).map((gap: any) => gap.id);
  const before = await CoverRequest.forGaps(gapIds);
  for (const id of gapIds) await CoverRequest.cancelForGap(id);
  return { before, after: await CoverRequest.forGaps(gapIds) };
}

/**
 * A practice that joins, leaves or changes its PCN is another client from then on: its shifts and gaps from this date
 * on go to that client's rota, which then has to be confirmed as it is now. What was worked before stays as it was.
 */
export async function refreshClients(from: string): Promise<number> {
  const { rows } = await query(`SELECT practice_id FROM shifts WHERE date >= $1::date UNION SELECT practice_id FROM gaps WHERE date >= $1::date`, [from]);
  const clients = [...await clientsForPractices(rows.map((r: any) => r.practice_id))];
  const moved: Record<string, string[]> = {};
  for (const table of ["shifts", "gaps"]) {
    const updated = await query(
      `UPDATE ${table} t SET client_id = c.client_id, client_type = c.client_type, updated_at = NOW()
         FROM unnest($1::text[], $2::text[], $3::text[]) AS c(practice_id, client_id, client_type)
        WHERE t.practice_id = c.practice_id AND t.date >= $4::date AND t.client_id IS DISTINCT FROM c.client_id
        RETURNING t.id`,
      [clients.map(([id]) => id), clients.map(([, c]) => c.client_id), clients.map(([, c]) => c.client_type), from]
    );
    moved[table] = updated.rows.map((r: any) => r.id);
  }
  const count = moved.shifts.length + moved.gaps.length;
  if (count > 0) {
    await logAudit(null, "UPDATE_ROTA_CLIENT", "Shift", {
      detail: `${moved.shifts.length} shifts and ${moved.gaps.length} gaps from ${from} on belong to another client now`, after: moved,
    });
  }
  return count;
}

/** Give every shift between two dates that nobody works its gap record: a "gap", and a shift of somebody on leave or sick. */
export async function recordMissingGaps(from: string, to: string): Promise<number> {
  const { rows } = await query(
    `SELECT s.*, to_char(s.date, 'YYYY-MM-DD') AS date FROM shifts s
      WHERE s.status = ANY($3) AND s.date BETWEEN $1::date AND $2::date
        AND NOT EXISTS (SELECT 1 FROM gaps g WHERE g.shift_id = s.id)`,
    [from, to, UNFILLED_STATUSES]
  );
  const managers = await opsManagersForPractices([...new Set<string>(rows.map((s: any) => s.practice_id))]);
  for (const shift of rows) await recordGap(shift, null, managers);
  return rows.length;
}

/**
 * Bring the ops manager of every gap from a date on up to date with the contracts: one that was "Unassigned", and
 * one whose client got another ops manager since.
 */
export async function refreshGapOpsManagers(from: string): Promise<number> {
  const { rows } = await query(`SELECT DISTINCT practice_id FROM gaps WHERE date >= $1::date`, [from]);
  const practiceIds = rows.map((r: any) => r.practice_id);
  const managers = await opsManagersForPractices(practiceIds);
  const clients = await clientsForPractices(practiceIds);
  let changed = 0;
  for (const practice_id of practiceIds) {
    const client = clients.get(practice_id) ?? NO_CLIENT;
    const updated = await query(
      `UPDATE gaps SET responsible_ops_manager = m.id, client_id = COALESCE(gaps.client_id, $2),
              client_type = COALESCE(gaps.client_type, $3), updated_at = NOW()
         FROM (SELECT (SELECT id FROM users WHERE id::text = $1) AS id) m
        WHERE gaps.practice_id = $4 AND gaps.date >= $5::date AND gaps.responsible_ops_manager IS DISTINCT FROM m.id
        RETURNING gaps.id`,
      [managers.get(practice_id) || null, client.client_id, client.client_type, practice_id, from]
    );
    changed += updated.rows.length;
  }
  return changed;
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
