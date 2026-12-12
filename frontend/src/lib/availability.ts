/**
 * lib/availability.ts — pure helpers for clinician availability (CLN 11, review #8/#9).
 *
 * Shared by the clinician self-service availability page and the Ops cover-search
 * page. The per-day time-range shape (§10 pt9) is a FLAGGED provisional default;
 * the legacy `days` array is always kept for backward-compat with the Step 5 API.
 */

export const DAYS = [
  "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
] as const;
export type Day = (typeof DAYS)[number];

export interface DayState {
  enabled: boolean;
  from: string;
  to: string;
}
export type AvailabilityForm = Record<Day, DayState>;

export interface AvailabilityRange {
  day: string;
  from: string;
  to: string;
}
export interface AvailabilityPayload {
  days: string[];
  ranges: AvailabilityRange[];
  [k: string]: unknown;
}

export const blankAvailabilityForm = (): AvailabilityForm =>
  DAYS.reduce((acc, d) => {
    acc[d] = { enabled: false, from: "", to: "" };
    return acc;
  }, {} as AvailabilityForm);

/** Hydrate the editable form from a stored availability payload (ranges + legacy days). */
export function formFromAvailability(av: any): AvailabilityForm {
  const form = blankAvailabilityForm();
  if (!av || typeof av !== "object") return form;
  const ranges: any[] = Array.isArray(av.ranges) ? av.ranges : [];
  const days: string[] = Array.isArray(av.days) ? av.days : [];
  for (const d of DAYS) {
    const range = ranges.find((r) => String(r?.day || "").toLowerCase() === d.toLowerCase());
    if (range) {
      form[d] = { enabled: true, from: range.from || "", to: range.to || "" };
    } else if (days.some((x) => String(x).toLowerCase() === d.toLowerCase())) {
      form[d] = { enabled: true, from: "", to: "" };
    }
  }
  return form;
}

/** Build the availability payload the Step 5 API expects from the editable form. */
export function availabilityFromForm(form: AvailabilityForm): AvailabilityPayload {
  const selected = DAYS.filter((d) => form[d].enabled);
  const ranges = selected
    .filter((d) => form[d].from || form[d].to)
    .map((d) => ({ day: d as string, from: form[d].from || "", to: form[d].to || "" }));
  return { days: selected as string[], ranges };
}

/** True when any enabled day has a from >= to (invalid range). */
export function hasInvalidRange(form: AvailabilityForm): boolean {
  return DAYS.some((d) => form[d].enabled && form[d].from && form[d].to && form[d].from >= form[d].to);
}

/**
 * Cover-search query params: drop empty fields so the backend only filters on
 * what the user actually supplied (day + from/to only apply when present).
 */
export function buildCoverSearchParams(filters: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== "" && v != null));
}
