/**
 * Module 05 — the slots of the base patterns: one per pattern and day it falls on, with the shift that stands
 * for it. Generating a month (ROT 01), finding gaps (ROT 07) and the cover figures (ROT 10) all count these.
 */
import { query } from "../config/db.js";
import Clinician from "../models/Clinician.js";
import { overlaps } from "./bookingRules.js";
import { idsOfClinicians } from "./clinicianRestriction.js";
import { addDays, toDateOnly } from "./dateOnly.js";

const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

/** The day a pattern made this shift for: a shift that was moved by hand still stands for its own day in that week (Monday to Sunday). */
const madeFor = (date: string, patternDay: number) => addDays(date, ((patternDay + 6) % 7) - ((weekdayOf(date) + 6) % 7));

export interface PatternSlot {
  pattern: any;
  date: string;
  /** The shift its pattern, or the pattern that was replaced by it, made for this slot, whatever became of it. */
  made: any | null;
  /** A shift somebody made by hand for this clinician at this practice and these times. */
  byHand: any | null;
}

/** The active patterns that are in use somewhere between two dates. */
export async function patternsBetween(from: string, to: string): Promise<any[]> {
  const { rows } = await query(
    `SELECT * FROM base_patterns
      WHERE is_active = true AND effective_from <= $2 AND (effective_to IS NULL OR effective_to >= $1)
      ORDER BY clinician_id, day_of_week, start_time, id`,
    [from, to]
  );
  return rows.map((p: any) => ({
    ...p, clinician_id: String(p.clinician_id), surgery_id: String(p.surgery_id), from: toDateOnly(p.effective_from), to: toDateOnly(p.effective_to),
  }));
}

export interface People {
  /** Every id by which these clinicians are known. */
  ids: string[];
  /** The one id of a person, for any of them: a shift or a leave entry can hold another one than the pattern does. */
  personOf: (id: any) => string;
}

export async function peopleOf(clinicianIds: string[]): Promise<People> {
  const person = new Map<string, string>();
  for (const [id, aliases] of await idsOfClinicians([...new Set(clinicianIds)])) for (const alias of aliases) if (!person.has(alias)) person.set(alias, id);
  return { ids: [...person.keys()], personOf: (id) => person.get(String(id)) ?? String(id) };
}

/** The people among these who have left: they do not work the slots of their pattern any more. */
export async function leaversAmong({ personOf }: People): Promise<Set<string>> {
  const clinicians: any[] = await (Clinician as any).find({}).lean();
  return new Set(clinicians.filter((c) => c.isActive === false || String(c.status || "").toLowerCase() === "inactive").map((c) => personOf(c._id)));
}

/**
 * When Finance replaces a pattern, the gap of a slot that has no shift goes over to the new pattern, with its cover
 * and its request, so that the slot does not become a second gap. `patterns` are the ones in use.
 */
export async function moveGapsToNewPatterns(patterns: any[], { personOf }: People, from: string, to: string): Promise<void> {
  const { rows } = await query(
    `SELECT g.id, g.date, g.start_time, g.end_time, g.practice_id, p.clinician_id::text AS clinician_id
       FROM gaps g JOIN base_patterns p ON p.id = g.base_pattern_id
      WHERE g.shift_id IS NULL AND g.date BETWEEN $1::date AND $2::date
        AND NOT (p.is_active AND p.effective_from <= g.date AND (p.effective_to IS NULL OR p.effective_to >= g.date))`,
    [from, to]
  );
  for (const gap of rows) {
    const date = toDateOnly(gap.date)!;
    const pattern = patterns.find((p) => personOf(p.clinician_id) === personOf(gap.clinician_id) && p.surgery_id === gap.practice_id
      && Number(p.day_of_week) === weekdayOf(date) && date >= p.from && (!p.to || date <= p.to) && overlaps(p, gap));
    if (!pattern) continue;
    await query(
      `UPDATE gaps SET base_pattern_id = $2, updated_at = NOW()
        WHERE id = $1 AND shift_id IS NULL AND NOT EXISTS (SELECT 1 FROM gaps WHERE base_pattern_id = $2 AND date = $3::date)`,
      [gap.id, pattern.id, date]
    );
  }
}

export interface Slots {
  slots: PatternSlot[];
  /** The shifts that take up a clinician's time, by `${person}|${date}`: work and leave, not a gap or a cancelled shift. */
  busy: Map<string, any[]>;
  /** `${pattern}|${month}` for the months in which a pattern has made shifts. */
  generated: Set<string>;
}

/**
 * The slots of `patterns` from one date to another. `all` are the active patterns of these dates, of which
 * `patterns` can be a part: a shift of a pattern that is not among them was left behind by one that was replaced.
 */
export async function readSlots(patterns: any[], all: any[], { ids, personOf }: People, from: string, to: string): Promise<Slots> {
  const byId = new Map<string, any>(all.map((p) => [p.id, p]));
  const inUse = (p: any, date: string) => Boolean(p) && date >= p.from && (!p.to || date <= p.to);
  const present = (await query(
    `SELECT s.id, s.clinician_id, s.practice_id, s.date, s.start_time, s.end_time, s.status, s.base_pattern_id,
            p.clinician_id::text AS pattern_clinician, p.surgery_id::text AS pattern_practice, p.day_of_week AS pattern_day
       FROM shifts s LEFT JOIN base_patterns p ON p.id = s.base_pattern_id
      WHERE s.date BETWEEN $1::date - 6 AND $2::date + 6 AND (s.clinician_id = ANY($3) OR p.clinician_id::text = ANY($3))`,
    [from, to, ids]
  )).rows.map((s: any) => ({ ...s, date: toDateOnly(s.date) }));

  const made = new Map<string, any>();
  const generated = new Set<string>();
  /** What patterns that are no longer in use left behind, by the slot it was made for. */
  const left = new Map<string, any[]>();
  const slotKey = (clinician: any, practice: any, date: string) => `${personOf(clinician)}|${practice}|${date}`;
  for (const s of present) {
    if (!s.pattern_clinician) continue;
    const date = madeFor(s.date, Number(s.pattern_day));
    made.set(`${s.base_pattern_id}|${date}`, s);
    generated.add(`${s.base_pattern_id}|${date.slice(0, 7)}`);
    if (s.status === "cancelled" || inUse(byId.get(s.base_pattern_id), date)) continue;
    const key = slotKey(s.pattern_clinician, s.pattern_practice, date);
    left.set(key, [...(left.get(key) || []), s]);
  }

  const slots: PatternSlot[] = [];
  for (const pattern of patterns) {
    for (let date = from; date <= to; date = addDays(date, 1)) {
      if (weekdayOf(date) !== Number(pattern.day_of_week) || !inUse(pattern, date)) continue;
      slots.push({ pattern, date, made: made.get(`${pattern.id}|${date}`) ?? null, byHand: null });
    }
  }
  // Each shift that was left behind stands for one new pattern: the one at its times, or else any other of that day.
  for (const fits of [overlaps, () => true]) {
    for (const slot of slots) {
      if (slot.made) continue;
      const list = left.get(slotKey(slot.pattern.clinician_id, slot.pattern.surgery_id, slot.date)) || [];
      const i = list.findIndex((s) => fits(s, slot.pattern));
      if (i >= 0) [slot.made] = list.splice(i, 1);
    }
  }

  const busy = new Map<string, any[]>();
  for (const s of present) {
    if (!s.clinician_id || ["cancelled", "gap"].includes(s.status)) continue;
    const key = `${personOf(s.clinician_id)}|${s.date}`;
    busy.set(key, [...(busy.get(key) || []), s]);
  }
  for (const slot of slots) {
    if (slot.made) continue;
    slot.byHand = (busy.get(`${personOf(slot.pattern.clinician_id)}|${slot.date}`) || []).find((s) =>
      s.practice_id === slot.pattern.surgery_id && !s.base_pattern_id && s.status !== "cover" && overlaps(s, slot.pattern)) ?? null;
  }
  return { slots, busy, generated };
}
