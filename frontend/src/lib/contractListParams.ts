/**
 * lib/contractListParams.ts — builds the contract-list query params from the UI filters.
 * Empty values are dropped so they are not sent. The server (Step 2 /api/contracts) supports
 * search, client, clientType, type, status, renewalWithinDays and ownerUserId (CON 01/05/09, §7).
 */
export interface ContractListFilters {
  search?: string;
  client?: string;
  clientType?: string;        // PCN | Practice
  type?: string;              // ARRS | EA | Direct
  status?: string;            // draft | active | renewal_due | expired | terminated
  renewalWithinDays?: string; // numeric window, e.g. "90"
  ownerUserId?: string;       // responsible ops manager
}

const KEYS: (keyof ContractListFilters)[] = [
  "search", "client", "clientType", "type", "status", "renewalWithinDays", "ownerUserId",
];

export function buildContractListParams(filters: ContractListFilters = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of KEYS) {
    const v = filters[k];
    if (v !== undefined && v !== null && String(v).trim() !== "") {
      out[k] = String(v).trim();
    }
  }
  return out;
}
