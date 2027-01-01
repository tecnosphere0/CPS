/** What the screens of training and supervision work out from the answers of the API (Module 07). */

export type RagKey = "red" | "amber" | "green" | "none";
export const ragKey = (row: { ragStatus?: string | null }): RagKey => (row.ragStatus as RagKey) || "none";

export function countRag(clinicians: Array<{ ragStatus?: string | null }>): Record<RagKey, number> {
  const counts = { red: 0, amber: 0, green: 0, none: 0 };
  for (const row of clinicians) counts[ragKey(row)]++;
  return counts;
}

/** A past booking nobody has marked, a green that nobody has confirmed, or a calendar that is not read or knows more. */
export const needsAttention = (row: any): boolean => row.toConfirm > 0 || row.autoConfirmed > 0 || !!row.unrecordedMeeting || !!row.calendarFailed;

export interface TrackerFilter { rag: string; search: string; supervisor: string; attention: boolean }
export const trackerRows = <T extends { clinicianName?: string; supervisorId?: string | null; ragStatus?: string | null }>(clinicians: T[], { rag, search, supervisor, attention }: TrackerFilter): T[] => {
  const wanted = search.trim().toLowerCase();
  return clinicians.filter((c) =>
    (rag === "all" || ragKey(c) === rag) && (!wanted || String(c.clinicianName ?? "").toLowerCase().includes(wanted))
    && (!supervisor || c.supervisorId === supervisor) && (!attention || needsAttention(c)));
};

/* ── The missed and cancelled log (TRN 08) ── */
export const LOG_VIEWS: [string, string][] = [
  ["3m", "Last 3 months"], ["6m", "Last 6 months"], ["9m", "Last 9 months"], ["12m", "Last 12 months"], ["ytd", "Year to date (from 1 December)"], ["month", "One month"],
];
/** What the API is asked for: a period or a month, never both. A month that is not chosen yet asks for nothing. */
export const logFilter = (view: string, month: string): Record<string, string> | null => (view !== "month" ? { period: view } : month ? { month } : null);

/** The sessions that can take the place of a missed or cancelled one: booked or held, and not before it. */
export const canReplace = (session: any, entry: { sessionId: string; date?: string | null; emptyMonth?: string | null }): boolean =>
  session._id !== entry.sessionId && ["booked", "attended"].includes(session.status) && !!session.scheduledDate && session.scheduledDate >= (entry.date || `${entry.emptyMonth}-01`);

/** The entries of each month, the latest first. */
export function countByMonth(entries: Array<{ date?: string | null; emptyMonth?: string | null; status: string }>): Array<{ month: string; missed: number; cancelled: number }> {
  const months = new Map<string, { month: string; missed: number; cancelled: number }>();
  for (const { date, emptyMonth, status } of entries) {
    const month = emptyMonth || String(date ?? "").slice(0, 7);
    const count = months.get(month) ?? { month, missed: 0, cancelled: 0 };
    count[status === "cancelled" ? "cancelled" : "missed"]++;
    months.set(month, count);
  }
  return [...months.values()].sort((a, b) => b.month.localeCompare(a.month));
}

/** Resources in their categories. The same category in other letters is one category. */
export function byCategory<T extends { category: string }>(resources: T[]): Array<{ category: string; resources: T[] }> {
  const groups = new Map<string, { category: string; resources: T[] }>();
  for (const resource of resources) {
    const key = resource.category.toLowerCase();
    if (!groups.has(key)) groups.set(key, { category: resource.category, resources: [] });
    groups.get(key)!.resources.push(resource);
  }
  return [...groups.values()];
}

/** Today in the UK, as "2026-12-28". */
export const ukToday = (now = new Date()): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

/** What waits for a clinician (TRN 13). A session that was not held asks for no reflection. */
export function trainingToDo(sessions: any[], alerts: any[], frameworkRequest: any, today = ukToday()) {
  const booked = sessions.filter((s) => s.status === "booked" && s.scheduledDate >= today).sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate));
  return {
    reflections: sessions.filter((s) => s.reflectionStatus && s.reflectionStatus !== "completed" && s.reflectionSharedOn && !["missed", "cancelled"].includes(s.status)),
    unread: alerts.filter((a) => !a.acknowledgedAt),
    selfAssessment: !!frameworkRequest && !frameworkRequest.submittedAt,
    next: booked[0] ?? null,
  };
}
