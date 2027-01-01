/**
 * Module 05 ROT 10 — hours needed and hours filled, in total and per ops manager (§10 pt10).
 *
 * Hours needed are the hours of the base-pattern slots between two dates; a slot on a bank holiday, and one whose
 * shift was cancelled, is not needed. A slot is filled when a clinician is booked for it, confirmed or
 * provisional: on its own shift, or as cover for it.
 * ASSUMPTION: a CPPE training day counts as needed and not filled, although it is not one of the reasons of a gap.
 */
import { query } from "../config/db.js";
import { GAP_REASONS } from "../config/rotaConfig.js";
import Gap from "../models/Gap.js";
import { knownBankHolidays } from "./bankHolidays.js";
import { isBooking } from "./bookingRules.js";
import { toDateOnly } from "./dateOnly.js";
import { patternsBetween, peopleOf, readSlots } from "./patternSlots.js";
import { opsManagersForPractices } from "./rotaGaps.js";
import { hoursBetween } from "./shiftHours.js";

const UNASSIGNED = "unassigned";
const round = (n: number, step = 100) => Math.round(n * step) / step;

const emptyFigures = () => ({ hours_needed: 0, hours_filled: 0, hours_not_generated: 0, slots: 0, slots_filled: 0, open_gaps: 0 });
type Sums = ReturnType<typeof emptyFigures>;

const figuresOf = (s: Sums) => {
  const percent = s.hours_needed > 0 ? round((s.hours_filled / s.hours_needed) * 100, 10) : null;
  return {
    ...s,
    hours_needed: round(s.hours_needed), hours_filled: round(s.hours_filled), hours_not_generated: round(s.hours_not_generated),
    hours_not_filled: round(s.hours_needed - s.hours_filled),
    percent_covered: percent, percent_not_covered: percent === null ? null : round(100 - percent, 10),
  };
};

/** `opsManager` is the id of one, or "unassigned". */
export async function coverFigures(from: string, to: string, opsManager?: string) {
  const patterns = await patternsBetween(from, to);
  const { slots, generated } = await readSlots(patterns, patterns, await peopleOf(patterns.map((p) => p.clinician_id)), from, to);
  const holidays = knownBankHolidays(from, to);
  const gaps = await Gap.findOpen({ from, to });

  // The gaps of these days with the shifts that cover them. Cover can itself have a gap, when that clinician dropped out.
  const { rows: gapRows } = await query(
    `SELECT id, shift_id, base_pattern_id, date, reason FROM gaps WHERE date BETWEEN $1::date - 6 AND $2::date + 6`, [from, to]
  );
  const { rows: coverRows } = await query(
    `SELECT id, gap_id, status, clinician_id FROM shifts WHERE gap_id = ANY($1::uuid[]) AND status <> 'cancelled'`, [gapRows.map((g: any) => g.id)]
  );
  const gapOfShift = new Map<string, any>(gapRows.filter((g: any) => g.shift_id).map((g: any) => [g.shift_id, g]));
  const gapOfSlot = new Map<string, any>(gapRows.filter((g: any) => !g.shift_id && g.base_pattern_id).map((g: any) => [`${g.base_pattern_id}|${toDateOnly(g.date)}`, g]));
  const coverOf = new Map<string, any[]>();
  for (const c of coverRows) coverOf.set(c.gap_id, [...(coverOf.get(c.gap_id) || []), c]);
  const isCovered = (gap: any): boolean => Boolean(gap) && (coverOf.get(gap.id) || []).some(isWorked);
  const isWorked = (shift: any): boolean => (Boolean(shift.clinician_id) && isBooking(shift.status)) || isCovered(gapOfShift.get(shift.id));

  const managers = await opsManagersForPractices([...new Set([...patterns.map((p) => p.surgery_id), ...gaps.map((g) => g.practice_id)])]);
  const byManager = new Map<string, Sums>();
  const sumsOf = (practiceId: string) => {
    const key = managers.get(practiceId) || UNASSIGNED;
    if (!byManager.has(key)) byManager.set(key, emptyFigures());
    return byManager.get(key)!;
  };

  for (const { pattern, date, made, byHand } of slots) {
    if (holidays.has(date)) continue;
    const shift = made ?? byHand;
    const filled = shift ? isWorked(shift) : isCovered(gapOfSlot.get(`${pattern.id}|${date}`));
    // Booking cover also cancels the shift it takes the place of. That slot is still needed when the cover drops out.
    const madeWayForCover = coverOf.has(gapOfShift.get(shift?.id)?.id);
    if (shift?.status === "cancelled" && !filled && !madeWayForCover) continue;
    const hours = hoursBetween(pattern.start_time, pattern.end_time) ?? Number(pattern.expected_hours);
    const sums = sumsOf(pattern.surgery_id);
    sums.slots++;
    sums.hours_needed += hours;
    if (filled) {
      sums.slots_filled++;
      sums.hours_filled += hours;
    } else if (!shift && (gapOfSlot.get(`${pattern.id}|${date}`)?.reason ?? "vacancy") === "vacancy" && !generated.has(`${pattern.id}|${date.slice(0, 7)}`)) {
      sums.hours_not_generated += hours;
    }
  }
  for (const gap of gaps) sumsOf(gap.practice_id).open_gaps++;

  const names = new Map((await query(`SELECT id, full_name FROM users WHERE id::text = ANY($1)`, [[...byManager.keys()]])).rows.map((u: any) => [u.id, u.full_name]));
  const rows = [...byManager].map(([key, sums]) => ({ key, id: key === UNASSIGNED ? null : key, name: names.get(key) || "Unassigned", sums }))
    .sort((a, b) => Number(!a.id) - Number(!b.id) || a.name.localeCompare(b.name));
  const shown = opsManager ? rows.filter((r) => r.key === opsManager) : rows;
  const total = emptyFigures();
  for (const { sums } of shown) for (const k of Object.keys(total) as (keyof Sums)[]) total[k] += sums[k];

  const shownGaps = gaps.filter((g) => !opsManager || (managers.get(g.practice_id) || UNASSIGNED) === opsManager);
  return {
    from, to,
    ...figuresOf(total),
    by_ops_manager: shown.map(({ id, name, sums }) => ({ id, name, ...figuresOf(sums) })),
    by_reason: Object.fromEntries(GAP_REASONS.map((reason) => {
      const list = shownGaps.filter((g) => g.reason === reason);
      return [reason, { gaps: list.length, hours: round(list.reduce((sum, g) => sum + (g.hours || 0), 0)) }];
    })),
    ops_managers: rows.filter((r) => r.id).map(({ id, name }) => ({ id, name })),
  };
}
