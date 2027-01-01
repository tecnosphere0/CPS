/**
 * Module 05 ROT 01 — the rota of a month, made from the base patterns of Finance (§10 pt3).
 *
 * Only fills what is missing: one shift per pattern and day, whatever became of it, so a shift that was edited,
 * reassigned, cancelled or moved to another day of its week by hand is left alone. When its pattern was replaced
 * it holds the slot for the new one, until it is cancelled: that makes way for the new pattern. No shifts on bank holidays. The booking rules apply
 * (lib/bookingRules), and what is made is provisional.
 */
import { Request } from "express";
import { inTransaction, query } from "../config/db.js";
import { approvedLeave, Leave } from "./approvedLeave.js";
import { toDateOnly } from "./dateOnly.js";
import { logRequestChanges } from "./gapAudit.js";
import { bankHolidaysOf } from "./bankHolidays.js";
import { logBlockedBooking } from "./blockedBooking.js";
import { lockBookings, overlaps } from "./bookingRules.js";
import { restrictionAtPractice } from "./clinicianRestriction.js";
import { leaversAmong, moveGapsToNewPatterns, patternsBetween, peopleOf, readSlots } from "./patternSlots.js";
import { editablePractices, userIdOf } from "./rotaAccess.js";
import { clientForPractice, linkPatternGaps, recordMissingGaps } from "./rotaGaps.js";
import { hoursBetween } from "./shiftHours.js";

const COLUMNS: Record<string, string> = {
  clinician_id: "text", practice_id: "text", date: "date", status: "text", start_time: "time", end_time: "time", hours: "numeric",
  source: "text", source_leave_id: "uuid", created_by: "text", client_id: "text", client_type: "text", base_pattern_id: "uuid", day_of_week: "text",
};

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Looks something up once per key. */
const once = <T>(load: (key: string) => Promise<T>) => {
  const seen = new Map<string, Promise<T>>();
  return (key: string) => {
    if (!seen.has(key)) seen.set(key, load(key));
    return seen.get(key)!;
  };
};

export interface Generated {
  shiftIds: string[];
  /** Shifts made for someone on approved leave that day; they are among the shifts that were made. */
  onLeave: number;
  /** Days of a pattern for which no shift was made, by reason. */
  skipped: {
    already_there: number; bank_holiday: number; restricted: number; double_booking: number; other_leave: number;
    /** The clinician has left: the slot is a vacancy. */
    left: number;
    /** Cover is already booked for the slot, before the month was generated. */
    covered: number;
  };
}

/** `from` and `to` are the first and last day of the month. */
export async function generateRota(req: Request, year: number, from: string, to: string): Promise<Generated> {
  const holidays = bankHolidaysOf(year);
  const patterns = await patternsBetween(from, to);

  const own = await editablePractices(req, patterns.map((p) => p.surgery_id)); // §10 pt12
  const mine = patterns.filter((p) => own.has(p.surgery_id));
  const clientOf = once(clientForPractice);
  const restrictionOf = once((key) => restrictionAtPractice(...(key.split("|") as [string, string])));

  const people = await peopleOf(mine.map((p) => p.clinician_id));
  const { personOf } = people;

  // Looked up before the transaction, so that nobody waits for it while the bookings are locked.
  for (const p of mine) {
    await restrictionOf(`${p.clinician_id}|${p.surgery_id}`);
    await clientOf(p.surgery_id);
  }

  const leavers = await leaversAmong(people);
  const skipped = { already_there: 0, bank_holiday: 0, restricted: 0, double_booking: 0, other_leave: 0, left: 0, covered: 0 };
  const blocked: { pattern: any; reason: string; date: string }[] = [];
  const wanted: any[] = [];

  const { shiftIds, requests } = await inTransaction(async () => {
    await lockBookings(people.ids);
    await moveGapsToNewPatterns(mine, people, from, to);
    const covered = new Set((await query(
      `SELECT g.base_pattern_id, g.date FROM gaps g
        WHERE g.shift_id IS NULL AND g.base_pattern_id = ANY($1::uuid[]) AND g.date BETWEEN $2::date AND $3::date
          AND EXISTS (SELECT 1 FROM shifts c WHERE c.gap_id = g.id AND c.status <> 'cancelled')`,
      [mine.map((p) => p.id), from, to]
    )).rows.map((g: any) => `${g.base_pattern_id}|${toDateOnly(g.date)}`));
    const leave = new Map<string, Leave[]>();
    for (const l of await approvedLeave(from, to)) leave.set(personOf(l.clinician_id), [...(leave.get(personOf(l.clinician_id)) || []), l]);
    const { slots, busy } = await readSlots(mine, patterns, people, from, to);
    const blockedOn = new Set<any>();

    for (const { pattern, date, made, byHand } of slots) {
      const { clinician_id, surgery_id: practice_id } = pattern;
      if (made) { skipped.already_there++; continue; }
      if (holidays.has(date)) { skipped.bank_holiday++; continue; }
      if (leavers.has(personOf(clinician_id))) { skipped.left++; continue; }
      const restriction = await restrictionOf(`${clinician_id}|${practice_id}`);
      if (restriction.blocked) {
        skipped.restricted++;
        if (!blockedOn.has(pattern)) {
          blockedOn.add(pattern);
          blocked.push({ pattern, reason: restriction.reason, date });
        }
        continue;
      }
      if (byHand) { skipped.already_there++; continue; }
      const day = `${personOf(clinician_id)}|${date}`;
      const others = busy.get(day) || [];
      if (others.some((s) => overlaps(s, pattern))) { skipped.double_booking++; continue; }

      // On leave the slot is made with the status of the leave, as approving the leave later would make it.
      const away = (leave.get(personOf(clinician_id)) || []).filter((l) => l.from <= date && date <= l.to);
      const known = away.find((l) => l.status);
      if (away.length && !known) { skipped.other_leave++; continue; }
      if (!known && covered.has(`${pattern.id}|${date}`)) { skipped.covered++; continue; }
      const shift = {
        clinician_id, practice_id, date, status: known?.status ?? "working", start_time: pattern.start_time, end_time: pattern.end_time,
        hours: known ? 0 : hoursBetween(pattern.start_time, pattern.end_time) ?? pattern.expected_hours, // §10 pt11
        source: known ? `${known.leave_type}_log` : "base_pattern", source_leave_id: known?.id ?? null, created_by: userIdOf(req) || null,
        ...(await clientOf(practice_id)), base_pattern_id: pattern.id, day_of_week: WEEKDAYS[Number(pattern.day_of_week)],
      };
      wanted.push(shift);
      busy.set(day, [...others, shift]);
    }

    const names = Object.keys(COLUMNS);
    const inserted = await query(
      `INSERT INTO shifts (${names.join(", ")})
       SELECT * FROM unnest(${names.map((n, i) => `$${i + 1}::${COLUMNS[n]}[]`).join(", ")})
       ON CONFLICT (base_pattern_id, date) WHERE base_pattern_id IS NOT NULL DO NOTHING
       RETURNING id`,
      names.map((n) => wanted.map((s) => s[n]))
    );
    const ids = inserted.rows.map((r: any) => r.id);
    return { shiftIds: ids, requests: await linkPatternGaps(ids) };
  });
  await logRequestChanges(req, requests.before, requests.after, "the rota that was generated");
  await recordMissingGaps(from, to); // of the shifts that were made for somebody on leave
  skipped.already_there += wanted.length - shiftIds.length;

  // One entry and one alert for a pattern, not one for each of its days.
  for (const { pattern, reason, date } of blocked) {
    await logBlockedBooking(req, "RESTRICTED", reason, { clinician_id: pattern.clinician_id, practice_id: pattern.surgery_id, date });
  }
  return { shiftIds, onLeave: wanted.filter((s) => s.status !== "working").length, skipped };
}
