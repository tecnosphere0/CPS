/**
 * lib/clinicianListParams.ts — builds the clinician-list query params from the UI filters.
 * Empty values are dropped so they are not sent. The server (Step 2 /api/clinicians)
 * supports search, type, contract, restricted, status and minCompliance (CLN 01/04, §7).
 */
export interface ClinicianListFilters {
  search?: string;
  type?: string;
  contract?: string;
  restricted?: string;
  status?: string;        // active | inactive | onboarding
  minCompliance?: string; // numeric threshold, e.g. "75"
}

const KEYS: (keyof ClinicianListFilters)[] = [
  "search", "type", "contract", "restricted", "status", "minCompliance",
];

export function buildClinicianListParams(filters: ClinicianListFilters = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of KEYS) {
    const v = filters[k];
    if (v !== undefined && v !== null && String(v).trim() !== "") {
      out[k] = String(v).trim();
    }
  }
  return out;
}
