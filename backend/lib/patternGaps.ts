/**
 * Module 05 ROT 07 — gaps of base-pattern slots that have no shift at all (§10 pt4).
 *
 * A slot without a shift is not a gap by itself: a month that has not been generated has none yet. It is one when
 * the clinician of the pattern cannot work it (approved leave, a restriction, other work at that time, or they
 * have left), or when the pattern has other shifts in that month and this one is missing.
 */
import { inTransaction, query } from "../config/db.js";
import { GapReason } from "../config/rotaConfig.js";
import { logAudit } from "../middleware/auditLogger.js";
import Gap from "../models/Gap.js";
import { approvedLeave } from "./approvedLeave.js";
import { knownBankHolidays } from "./bankHolidays.js";
import { lockBookings, overlaps } from "./bookingRules.js";
import { restrictionsAtPractices } from "./clinicianRestriction.js";
import { leaversAmong, moveGapsToNewPatterns, patternsBetween, peopleOf, PatternSlot, readSlots } from "./patternSlots.js";
import { clientsForPractices, opsManagersForPractices } from "./rotaGaps.js";
import { hoursBetween } from "./shiftHours.js";
import { toDateOnly } from "./dateOnly.js";

async function unfilledSlots(from: string, to: string): Promise<{ slot: PatternSlot; reason: GapReason; leaveId: string | null }[]> {
  const patterns = await patternsBetween(from, to);
  const people = await peopleOf(patterns.map((p) => p.clinician_id));
  await moveGapsToNewPatterns(patterns, people, from, to);
  const { slots, busy, generated } = await readSlots(patterns, patterns, people, from, to);
  const holidays = knownBankHolidays(from, to);
  const leave = (await approvedLeave(from, to)).map((l) => ({ ...l, person: people.personOf(l.clinician_id) }));
  const leavers = await leaversAmong(people);

  const isRestricted = await restrictionsAtPractices([...new Set(patterns.map((p) => p.surgery_id))]);
  const aliases = new Map<string, string[]>();
  for (const id of people.ids) aliases.set(people.personOf(id), [...(aliases.get(people.personOf(id)) || []), id]);

  const out: { slot: PatternSlot; reason: GapReason; leaveId: string | null }[] = [];
  for (const slot of slots) {
    const { pattern, date } = slot;
    if (slot.made || slot.byHand || holidays.has(date)) continue;
    const person = people.personOf(pattern.clinician_id);
    const away = leave.find((l) => l.person === person && l.from <= date && date <= l.to);
    if (away) {
      // A CPPE training day is not one of the reasons of a gap.
      if (away.status !== "cppe_training") out.push({ slot, reason: away.status === "sick" ? "sick" : "approved_leave", leaveId: away.id });
    } else if (
      leavers.has(person) || isRestricted(aliases.get(person) || [pattern.clinician_id], pattern.surgery_id)
      || generated.has(`${pattern.id}|${date.slice(0, 7)}`) || (busy.get(`${person}|${date}`) || []).some((s) => overlaps(s, pattern))
    ) out.push({ slot, reason: "vacancy", leaveId: null });
  }
  return out;
}

/** Records these gaps, and removes the ones that are none any more, such as leave that was withdrawn. One that is covered stays. */
export async function recordPatternGaps(from: string, to: string): Promise<{ recorded: number; removed: number }> {
  const wanted = await unfilledSlots(from, to);
  const { rows } = await query(
    `SELECT g.*, EXISTS (SELECT 1 FROM shifts c WHERE c.gap_id = g.id AND c.status <> 'cancelled') AS has_cover FROM gaps g
      WHERE g.shift_id IS NULL AND g.base_pattern_id IS NOT NULL AND g.date BETWEEN $1::date AND $2::date`,
    [from, to]
  );
  const known = new Map<string, any>(rows.map((g: any) => [`${g.base_pattern_id}|${toDateOnly(g.date)}`, g]));
  const practiceIds = [...new Set(wanted.map((w) => w.slot.pattern.surgery_id))];
  const managers = await opsManagersForPractices(practiceIds);
  const clients = await clientsForPractices(practiceIds);

  let recorded = 0, removed = 0;
  for (const { slot: { pattern, date }, reason, leaveId } of wanted) {
    const key = `${pattern.id}|${date}`;
    const gap = known.get(key);
    known.delete(key);
    if (gap && gap.reason === reason && gap.start_time === pattern.start_time && gap.end_time === pattern.end_time) continue;
    await Gap.recordForPattern({
      base_pattern_id: pattern.id, practice_id: pattern.surgery_id, date, reason, source_leave_id: leaveId,
      clinician_id: reason === "vacancy" ? null : pattern.clinician_id,
      start_time: pattern.start_time, end_time: pattern.end_time, hours: hoursBetween(pattern.start_time, pattern.end_time) ?? Number(pattern.expected_hours),
      responsible_ops_manager: managers.get(pattern.surgery_id) || null, ...(clients.get(pattern.surgery_id) ?? { client_id: null, client_type: null }),
    });
    recorded++;
  }
  for (const gap of known.values()) {
    if (gap.has_cover) continue;
    const gone = await inTransaction(async () => {
      await lockBookings([gap.id]); // nobody books cover for it at this moment
      const request = await query(`SELECT * FROM cover_requests WHERE gap_id = $1`, [gap.id]);
      const deleted = await query(
        `DELETE FROM gaps WHERE id = $1 AND shift_id IS NULL AND NOT EXISTS (SELECT 1 FROM shifts WHERE gap_id = $1 AND status <> 'cancelled') RETURNING id`, [gap.id]
      );
      return deleted.rows[0] ? { gap, cover_request: request.rows[0] || null } : null;
    });
    if (!gone) continue;
    removed++;
    await logAudit(null, "DELETE_GAP", "Gap", {
      resourceId: gap.id, detail: `Gap ${gap.id} removed: its slot is not unfilled any more`, before: gone, after: null,
    });
  }
  return { recorded, removed };
}
