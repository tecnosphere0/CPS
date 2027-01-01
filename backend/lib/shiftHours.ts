/** Module 05 §10 pt11 — a shift's hours come from its start and end time. */

/** Hours between two times of day. Null when one is missing or the end is not after the start. */
export const hoursBetween = (start: any, end: any): number | null => {
  if (!start || !end) return null;
  const minutes = (t: any) => {
    const [h, m] = String(t).split(":").map(Number);
    return h * 60 + (m || 0);
  };
  const diff = minutes(end) - minutes(start);
  return diff > 0 ? Math.round((diff / 60) * 100) / 100 : null;
};

/** The same for times a user sends: an end that is not after the start is refused (400). */
export const hoursFromTimes = (start: any, end: any): number | null => {
  const hours = hoursBetween(start, end);
  if (start && end && hours === null) {
    throw Object.assign(new Error("end_time must be after start_time"), { statusCode: 400 });
  }
  return hours;
};
