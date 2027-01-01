/**
 * Calendar dates (YYYY-MM-DD) for the rota.
 *
 * node-postgres parses a DATE column as a JS Date at the server's LOCAL midnight. toISOString() turns
 * that into UTC and moves the day back on a server east of UTC (1 Dec becomes 30 Nov at UTC+5), so a
 * DATE is always formatted from its local parts.
 */
export const toDateOnly = (v: any): any => {
  if (v == null) return v;
  if (v instanceof Date) {
    const y = v.getFullYear();
    const m = String(v.getMonth() + 1).padStart(2, "0");
    const d = String(v.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  return String(v).slice(0, 10);
};

/** Today's date in the UK, whatever timezone the server runs in. */
export const londonToday = (now: Date = new Date()): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

/** Whole days from one calendar date to another. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export const addDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The same day some months on, or the last day of that month when it is shorter. */
export const addMonths = (date: string, months: number): string => {
  const [y, m, d] = date.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, lastDay))).toISOString().slice(0, 10);
};

/** How far the clock in the UK is ahead of UTC at a moment, in milliseconds. */
const londonOffset = (at: number): number => {
  const shown = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/London", dateStyle: "short", timeStyle: "medium" }).format(at);
  return Date.parse(`${shown.replace(" ", "T")}Z`) - at;
};

/**
 * The moment a clock in the UK shows this date and time (midnight without a time). An hour that comes twice, when
 * summer time ends, is its first one; a time that is skipped when it starts is as long after the change.
 */
export const londonInstant = (date: string, time?: string | null): number => {
  const asUtc = Date.parse(`${date}T${String(time || "00:00").slice(0, 5)}:00Z`);
  // The clocks change at 01:00 UTC. Read as UTC, 01:00 to 01:59 on such a day is already past the change, so the
  // offset is taken an hour earlier; everywhere else that is the same one.
  return asUtc - londonOffset(asUtc - 3_600_000);
};

/** Hours from now until a shift starts, rounded for the screen, and whether it is over. One without times lasts the whole day. */
export const startsIn = (date: string, start?: string | null, end?: string | null, now = Date.now()) => ({
  hours: Math.round(((londonInstant(date, start) - now) / 3_600_000) * 10) / 10,
  over: londonInstant(date, end || "23:59") <= now,
});

/** Whether a shift starts at most this many hours from now, to the minute. */
export const startsWithin = (hours: number, date: string, start?: string | null, now = Date.now()): boolean =>
  londonInstant(date, start) - now <= hours * 3_600_000;
