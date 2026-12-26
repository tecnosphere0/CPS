/**
 * The bank holidays of England and Wales (Module 05 §10 pt3: no shifts are generated on them).
 *
 * A holiday that falls on a weekend is listed as well as its substitute day: some patterns are on a weekend.
 *
 * PROVISIONAL SOURCE: the official dates, with their substitute days, are listed here because no module holds
 * them yet. Modules 08 and 14 will own the calendar; Modules 08 and 09 read it too. Only this file changes then.
 */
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

/**
 * The bank holidays of a year, by date. A year that is not in the calendar is refused (409): without its dates
 * shifts would be made on bank holidays, and nobody would notice.
 */
export function bankHolidaysOf(year: number): Map<string, string> {
  if (!DATES[year]) {
    throw Object.assign(new Error(`The bank holidays of ${year} are not in the calendar yet, so its rota cannot be generated`), { statusCode: 409 });
  }
  return new Map(Object.entries(DATES[year]));
}

/** The bank holidays between two dates, for counting. A year without a calendar has none here: no rota is generated for it either. */
export function knownBankHolidays(from: string, to: string): Set<string> {
  const dates = Object.values(DATES).flatMap((year) => Object.keys(year));
  return new Set(dates.filter((date) => date >= from && date <= to));
}
