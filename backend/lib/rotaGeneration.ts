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
import { bankHolidaysOf } from "./bankHolidays.js";
import { logBlockedBooking } from "./blockedBooking.js";
import { lockBookings, overlaps } from "./bookingRules.js";
import { idsOfClinician, restrictionAtPractice } from "./clinicianRestriction.js";
import { addDays, toDateOnly } from "./dateOnly.js";
import { editablePractices, userIdOf } from "./rotaAccess.js";
import { clientForPractice } from "./rotaGaps.js";
import { hoursBetween } from "./shiftHours.js";

const COLUMNS: Record<string, string> = {
  clinician_id: "text", practice_id: "text", date: "date", status: "text", start_time: "time", end_time: "time", hours: "numeric",
  source: "text", source_leave_id: "uuid", created_by: "text", client_id: "text", client_type: "text", base_pattern_id: "uuid", day_of_week: "text",
};

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

/** The day a pattern made this shift for: a shift that was moved by hand still stands for its own day in that week (Monday to Sunday). */
const madeFor = (date: string, patternDay: number) => addDays(date, ((patternDay + 6) % 7) - ((weekdayOf(date) + 6) % 7));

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
  skipped: { already_there: number; bank_holiday: number; restricted: number; double_booking: number; other_leave: number };
}

/** `from` and `to` are the first and last day of the month. */
export async function generateRota(req: Request, year: number, from: string, to: string): Promise<Generated> {
  const holidays = bankHolidaysOf(year);
  const { rows } = await query(
    `SELECT * FROM base_patterns
      WHERE is_active = true AND effective_from <= $2 AND (effective_to IS NULL OR effective_to >= $1)
      ORDER BY clinician_id, day_of_week, start_time, id`,
    [from, to]
  );
  const patterns = rows.map((p: any) => ({ ...p, from: toDateOnly(p.effective_from), to: toDateOnly(p.effective_to) }));
  const byId = new Map<string, any>(patterns.map((p: any) => [p.id, p]));
  const inUse = (p: any, date: string) => Boolean(p) && date >= p.from && (!p.to || date <= p.to);

  const own = await editablePractices(req, patterns.map((p: any) => p.surgery_id)); // §10 pt12
  const mine = patterns.filter((p: any) => own.has(String(p.surgery_id)));
  const clinicianIds = [...new Set(mine.map((p: any) => String(p.clinician_id)))] as string[];
  const clientOf = once(clientForPractice);
  const restrictionOf = once((key) => restrictionAtPractice(...(key.split("|") as [string, string])));

  // A shift or a leave entry can hold another id of the same person than the pattern does.
  const person = new Map<string, string>();
  for (const id of clinicianIds) for (const alias of await idsOfClinician(id)) if (!person.has(alias)) person.set(alias, id);
  const personOf = (id: any) => person.get(String(id)) ?? String(id);

  // Looked up before the transaction, so that nobody waits for it while the bookings are locked.
  for (const p of mine) {
    await restrictionOf(`${p.clinician_id}|${p.surgery_id}`);
    await clientOf(String(p.surgery_id));
  }

  const skipped = { already_there: 0, bank_holiday: 0, restricted: 0, double_booking: 0, other_leave: 0 };
  const blocked: { pattern: any; reason: string; date: string }[] = [];
  const wanted: any[] = [];

  const shiftIds = await inTransaction(async () => {
    await lockBookings([...person.keys()]);
    const leave = new Map<string, Leave[]>();
    for (const l of await approvedLeave(from, to)) leave.set(personOf(l.clinician_id), [...(leave.get(personOf(l.clinician_id)) || []), l]);
    const present = (await query(
      `SELECT s.clinician_id, s.practice_id, s.date, s.start_time, s.end_time, s.status, s.base_pattern_id,
              p.clinician_id::text AS pattern_clinician, p.surgery_id::text AS pattern_practice, p.day_of_week AS pattern_day
         FROM shifts s LEFT JOIN base_patterns p ON p.id = s.base_pattern_id
        WHERE s.date BETWEEN $1::date - 6 AND $2::date + 6 AND (s.clinician_id = ANY($3) OR p.clinician_id::text = ANY($3))`,
      [from, to, [...person.keys()]]
    )).rows.map((s: any) => ({ ...s, date: toDateOnly(s.date) }));
    const made = new Set<string>();
    /** What patterns that are no longer in use left behind, by the slot it was made for. */
    const left = new Map<string, any[]>();
    const slotKey = (clinician: any, practice: any, date: string) => `${personOf(clinician)}|${practice}|${date}`;
    for (const s of present) {
      if (!s.pattern_clinician) continue;
      const date = madeFor(s.date, Number(s.pattern_day));
      made.add(`${s.base_pattern_id}|${date}`);
      if (s.status === "cancelled" || inUse(byId.get(s.base_pattern_id), date)) continue;
      const key = slotKey(s.pattern_clinician, s.pattern_practice, date);
      left.set(key, [...(left.get(key) || []), s]);
    }
    // Each of those stands for one new pattern: the one at its times, or else any other of that day.
    const open = mine.flatMap((p: any) => {
      const dates: string[] = [];
      for (let date = from; date <= to; date = addDays(date, 1)) {
        if (weekdayOf(date) === Number(p.day_of_week) && inUse(p, date) && !made.has(`${p.id}|${date}`)) dates.push(date);
      }
      return dates.map((date) => ({ p, date }));
    });
    for (const fits of [overlaps, () => true]) {
      for (const { p, date } of open) {
        if (made.has(`${p.id}|${date}`)) continue;
        const list = left.get(slotKey(p.clinician_id, p.surgery_id, date)) || [];
        const i = list.findIndex((s) => fits(s, p));
        if (i < 0) continue;
        list.splice(i, 1);
        made.add(`${p.id}|${date}`);
      }
    }
    const busy = new Map<string, any[]>();
    const occupy = (s: any) => {
      const key = `${personOf(s.clinician_id)}|${s.date}`;
      busy.set(key, [...(busy.get(key) || []), s]);
    };
    present.filter((s: any) => s.clinician_id && !["cancelled", "gap"].includes(s.status)).forEach(occupy);

    for (const pattern of mine) {
      const clinician_id = String(pattern.clinician_id), practice_id = String(pattern.surgery_id);
      const restriction = await restrictionOf(`${clinician_id}|${practice_id}`);
      const client = await clientOf(practice_id);
      let blockedOn: string | null = null;
      for (let date = from; date <= to; date = addDays(date, 1)) {
        if (weekdayOf(date) !== Number(pattern.day_of_week) || !inUse(pattern, date)) continue;
        if (made.has(`${pattern.id}|${date}`)) { skipped.already_there++; continue; }
        if (holidays.has(date)) { skipped.bank_holiday++; continue; }
        if (restriction.blocked) { skipped.restricted++; blockedOn ??= date; continue; }

        const others = busy.get(`${personOf(clinician_id)}|${date}`) || [];
        // A shift that somebody made by hand at this practice and these times is this slot.
        const isSlot = (s: any) => s.practice_id === practice_id && !s.base_pattern_id && s.status !== "cover" && overlaps(s, pattern);
        if (others.some(isSlot)) { skipped.already_there++; continue; }
        if (others.some((s) => overlaps(s, pattern))) { skipped.double_booking++; continue; }

        // On leave the slot is made with the status of the leave, as approving the leave later would make it.
        const away = (leave.get(personOf(clinician_id)) || []).filter((l) => l.from <= date && date <= l.to);
        const known = away.find((l) => l.status);
        if (away.length && !known) { skipped.other_leave++; continue; }
        const shift = {
          clinician_id, practice_id, date, status: known?.status ?? "working", start_time: pattern.start_time, end_time: pattern.end_time,
          hours: known ? 0 : hoursBetween(pattern.start_time, pattern.end_time) ?? pattern.expected_hours, // §10 pt11
          source: known ? `${known.leave_type}_log` : "base_pattern", source_leave_id: known?.id ?? null, created_by: userIdOf(req) || null,
          ...client, base_pattern_id: pattern.id, day_of_week: WEEKDAYS[weekdayOf(date)],
        };
        wanted.push(shift);
        occupy(shift);
      }
      if (blockedOn) blocked.push({ pattern, reason: restriction.reason, date: blockedOn });
    }

    const names = Object.keys(COLUMNS);
    const inserted = await query(
      `INSERT INTO shifts (${names.join(", ")})
       SELECT * FROM unnest(${names.map((n, i) => `$${i + 1}::${COLUMNS[n]}[]`).join(", ")})
       ON CONFLICT (base_pattern_id, date) WHERE base_pattern_id IS NOT NULL DO NOTHING
       RETURNING id`,
      names.map((n) => wanted.map((s) => s[n]))
    );
    return inserted.rows.map((r: any) => r.id);
  });
  skipped.already_there += wanted.length - shiftIds.length;

  // One entry and one alert for a pattern, not one for each of its days.
  for (const { pattern, reason, date } of blocked) {
    await logBlockedBooking(req, "RESTRICTED", reason, { clinician_id: pattern.clinician_id, practice_id: pattern.surgery_id, date });
  }
  return { shiftIds, onLeave: wanted.filter((s) => s.status !== "working").length, skipped };
}
