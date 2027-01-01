/**
 * The bank holidays of England and Wales (Module 05 §10 pt3: no shifts are generated on them).
 *
 * A holiday that falls on a weekend is listed as well as its substitute day: some patterns are on a weekend.
 *
 * PROVISIONAL SOURCE: the official dates, with their substitute days, are listed here because no module holds
 * them yet. Modules 08 and 14 will own the calendar; Modules 08 and 09 read it too. Only this file changes then.
 *
 * The government has published the dates up to 2028. Later years are worked out from the same rules, so that a rota can
 * still be generated; an extra holiday, or one that is moved, as for a jubilee, has to be added to the list.
 */
import { addDays } from "./dateOnly.js";

const DATES: Record<number, Record<string, string>> = {
  2026: {
    "2026-01-01": "New Year's Day", "2026-04-03": "Good Friday", "2026-04-06": "Easter Monday",
    "2026-05-04": "Early May bank holiday", "2026-05-25": "Spring bank holiday", "2026-08-31": "Summer bank holiday",
    "2026-12-25": "Christmas Day", "2026-12-26": "Boxing Day", "2026-12-28": "Boxing Day (substitute day)",
  },
  2027: {
    "2027-01-01": "New Year's Day", "2027-03-26": "Good Friday", "2027-03-29": "Easter Monday",
    "2027-05-03": "Early May bank holiday", "2027-05-31": "Spring bank holiday", "2027-08-30": "Summer bank holiday",
    "2027-12-25": "Christmas Day", "2027-12-26": "Boxing Day",
    "2027-12-27": "Christmas Day (substitute day)", "2027-12-28": "Boxing Day (substitute day)",
  },
  2028: {
    "2028-01-01": "New Year's Day", "2028-01-03": "New Year's Day (substitute day)", "2028-04-14": "Good Friday", "2028-04-17": "Easter Monday",
    "2028-05-01": "Early May bank holiday", "2028-05-29": "Spring bank holiday", "2028-08-28": "Summer bank holiday",
    "2028-12-25": "Christmas Day", "2028-12-26": "Boxing Day",
  },
};

const FIRST_YEAR = Math.min(...Object.keys(DATES).map(Number));
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
/** The Monday on or after a date. */
const mondayFrom = (date: string) => addDays(date, (8 - weekday(date)) % 7);

/** Easter Sunday in the Gregorian calendar (Meeus, Jones and Butcher). */
function easterSunday(year: number): string {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  return `${year}-${String(Math.floor(n / 31)).padStart(2, "0")}-${String((n % 31) + 1).padStart(2, "0")}`;
}

/** The dates of a year by the rules of the Banking and Financial Dealings Act 1971 and the yearly proclamations. */
export function bankHolidaysByRule(year: number): Record<string, string> {
  const easter = easterSunday(year);
  const days: Record<string, string> = {
    [`${year}-01-01`]: "New Year's Day", [addDays(easter, -2)]: "Good Friday", [addDays(easter, 1)]: "Easter Monday",
    [mondayFrom(`${year}-05-01`)]: "Early May bank holiday", [mondayFrom(`${year}-05-25`)]: "Spring bank holiday",
    [mondayFrom(`${year}-08-25`)]: "Summer bank holiday", [`${year}-12-25`]: "Christmas Day", [`${year}-12-26`]: "Boxing Day",
  };
  // One on a Saturday or Sunday is taken on the next weekday that is no holiday yet.
  for (const date of [`${year}-01-01`, `${year}-12-25`, `${year}-12-26`]) {
    if (![0, 6].includes(weekday(date))) continue;
    let substitute = mondayFrom(date);
    while (days[substitute]) substitute = addDays(substitute, 1);
    days[substitute] = `${days[date]} (substitute day)`;
  }
  return Object.fromEntries(Object.entries(days).sort(([a], [b]) => a.localeCompare(b)));
}

const datesOf = (year: number): Record<string, string> | null => DATES[year] ?? (year > FIRST_YEAR ? bankHolidaysByRule(year) : null);

/**
 * The bank holidays of a year, by date. A year before the calendar starts is refused (409): without its dates
 * shifts would be made on bank holidays, and nobody would notice.
 */
export function bankHolidaysOf(year: number): Map<string, string> {
  const dates = datesOf(year);
  if (!dates) throw Object.assign(new Error(`The bank holidays of ${year} are not in the calendar, so its rota cannot be generated`), { statusCode: 409 });
  return new Map(Object.entries(dates));
}

/** The bank holidays between two dates, for counting. A year before the calendar starts has none here: no rota is generated for it either. */
export function knownBankHolidays(from: string, to: string): Set<string> {
  const out = new Set<string>();
  for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year++) {
    for (const date of Object.keys(datesOf(year) ?? {})) if (date >= from && date <= to) out.add(date);
  }
  return out;
}
