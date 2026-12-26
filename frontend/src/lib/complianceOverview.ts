/** What the compliance overview and the clinician's own view share (CMP 09, CMP 10). */
import type { ComplianceRow } from "./complianceDocuments";

export interface ComplianceFilters { opsManager: string; client: string; clinicianType: string; document: string; search: string }
export const NO_FILTERS: ComplianceFilters = { opsManager: "", client: "", clinicianType: "", document: "", search: "" };

const KEYS = Object.keys(NO_FILTERS) as Array<keyof ComplianceFilters>;

/** The filters are kept in the address of the page, so a filtered view can be shared and survives a reload. */
export const filtersFrom = (params: URLSearchParams): ComplianceFilters =>
  Object.fromEntries(KEYS.map((key) => [key, params.get(key) ?? ""])) as unknown as ComplianceFilters;

/** Only the filters that are set. */
export const activeFilters = (filters: ComplianceFilters): Partial<ComplianceFilters> =>
  Object.fromEntries(KEYS.filter((key) => filters[key]).map((key) => [key, filters[key]]));

export const CLINICIAN_TYPE_LABELS: Record<string, string> = { technician: "Technician", ip: "IP", pharmacist: "Pharmacist" };
export const typeLabel = (type?: string | null): string => CLINICIAN_TYPE_LABELS[String(type ?? "").toLowerCase()] ?? type ?? "—";

/** Section 10 pt11. The days are decided by the API; these are the names of its bands. */
export const EXPIRY_BAND_LABELS: Record<string, string> = {
  expired: "Expired", upTo7: "Up to 7 days", from8To14: "8 to 14 days", from15To30: "15 to 30 days",
};

export function daysLeftText(daysLeft: number): string {
  if (daysLeft === 0) return "Expires today";
  const days = `${Math.abs(daysLeft)} day${Math.abs(daysLeft) === 1 ? "" : "s"}`;
  return daysLeft < 0 ? `Expired ${days} ago` : `${days} left`;
}

/** Why the last upload was rejected: of the document, or of the renewal of one that still counts. */
export const rejectionOf = (row: ComplianceRow): string | null =>
  row.renewal ? (row.renewal.status === "rejected" ? row.renewal.rejectReason ?? null : null)
    : row.status === "rejected" ? row.rejectReason ?? null : null;

/** The required documents of one clinician, counted by what has to happen with them. */
export function countChecklist(checklist: ComplianceRow[] = []) {
  const count = (test: (row: ComplianceRow) => boolean): number => checklist.filter(test).length;
  return {
    approved: count((r) => r.status === "approved"),
    missing: count((r) => r.status === "missing"),
    expired: count((r) => r.status === "expired"),
    rejected: count((r) => r.status === "rejected" || r.renewal?.status === "rejected"),
    underReview: count((r) => r.status === "uploaded" || r.renewal?.status === "uploaded"),
  };
}
