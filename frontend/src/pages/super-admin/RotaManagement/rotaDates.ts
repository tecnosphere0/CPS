/** Calendar dates of the rota as YYYY-MM-DD, without a timezone shift. */

const DAY_MS = 86_400_000;

export const ukToday = (now: Date = new Date()): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

export const addDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** The same day some months on, or the last day of that month when it is shorter. */
export const addMonths = (date: string, months: number): string => {
  const [y, m, d] = date.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m + months, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, lastDay))).toISOString().slice(0, 10);
};

export const monthOf = (date: string): { month: number; year: number } => ({
  month: Number(date.slice(5, 7)),
  year: Number(date.slice(0, 4)),
});

/** The day to open a month on: today in this month, the first in any other. */
export const dayInMonth = (month: number, year: number, today: string = ukToday()): string => {
  const first = `${year}-${String(month).padStart(2, "0")}-01`;
  return first.slice(0, 7) === today.slice(0, 7) ? today : first;
};

/** Monday to Sunday of the week this day is in. */
export const weekDays = (date: string): string[] => {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const monday = addDays(date, -((weekday + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
};

export const monthDays = (date: string): string[] => {
  const { month, year } = monthOf(date);
  const count = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Array.from({ length: count }, (_, i) => addDays(`${date.slice(0, 7)}-01`, i));
};

/** The weeks of a month, Monday to Sunday, with the days of the months around it. */
export const monthWeeks = (date: string): string[][] => {
  const days = monthDays(date);
  const weeks: string[][] = [];
  for (let monday = weekDays(days[0])[0]; monday <= days[days.length - 1]; monday = addDays(monday, 7)) weeks.push(weekDays(monday));
  return weeks;
};

export const formatDate = (
  date: string,
  options: Intl.DateTimeFormatOptions = { weekday: "long", day: "numeric", month: "long", year: "numeric" }
): string => new Date(`${date.slice(0, 10)}T00:00:00`).toLocaleDateString("en-GB", options);

export const formatMonth = (month: number, year: number): string =>
  formatDate(`${year}-${String(month).padStart(2, "0")}-01`, { month: "long", year: "numeric" });

/** A moment, such as when something was sent, on the UK clock. */
export const formatMoment = (iso: string): string =>
  new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export const formatTimes = (start?: string | null, end?: string | null): string =>
  start && end ? `${start.slice(0, 5)}–${end.slice(0, 5)}` : "All day";
