/**
 * Timesheet entries are kept per practice and day (the timesheet tables move to Module 09), while the
 * rota can hold more than one shift there on a day. This adds those shifts up into one line per entry.
 */
import { isUuid } from "./clinicianLink.js";
import { toDateOnly } from "./dateOnly.js";
import { hoursBetween } from "./shiftHours.js";

export interface PracticeDay {
  /** Null when the shift's practice is not an id the timesheet can store. */
  practice_id: string | null;
  date: string;
  hours: number | null;
  /** Only when every shift of the day is cover. */
  is_cover: boolean;
  shifts: any[];
}

export function sumShiftsPerDay(shifts: any[]): PracticeDay[] {
  const days = new Map<string, PracticeDay>();
  for (const shift of shifts) {
    const practice_id = isUuid(shift.practice_id) ? String(shift.practice_id).trim() : null;
    const date = toDateOnly(shift.date);
    const hours = shift.hours != null ? Number(shift.hours) : hoursBetween(shift.start_time, shift.end_time);
    const is_cover = shift.status === "cover" || !!shift.is_cover;
    const day = days.get(`${practice_id}|${date}`);
    if (!day) {
      days.set(`${practice_id}|${date}`, { practice_id, date, hours, is_cover, shifts: [shift] });
      continue;
    }
    if (hours != null) day.hours = Math.round(((day.hours ?? 0) + hours) * 100) / 100;
    day.is_cover = day.is_cover && is_cover;
    day.shifts.push(shift);
  }
  return Array.from(days.values());
}
