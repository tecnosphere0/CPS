import { useQuery } from "@tanstack/react-query";
import { apiClient } from "../services/api";

export interface Terminology {
  /** User-facing singular label for the PCN-level entity (default "PCN"). */
  pcnLabel: string;
  /** User-facing plural label (default "PCNs"). */
  pcnLabelPlural: string;
}

/**
 * Single source of truth for configurable DISPLAY labels (Module 02 / CLI 01).
 *
 * `pcnLabel` defaults to "PCN"; CPS can override it via the backend env `PCN_LABEL`
 * (e.g. "INT") with NO code change, served by GET /api/config/terminology.
 *
 * DISPLAY TEXT ONLY — never use this for internal keys, entity types, route paths,
 * API field names or enum/Xero values (those stay "PCN").
 */
export function useTerminology(): Terminology {
  const { data } = useQuery({
    queryKey: ["config", "terminology"],
    queryFn: async () => {
      const res = await apiClient.get("/config/terminology");
      return res.data as { pcnLabel?: string };
    },
    staleTime: Infinity,
    gcTime: Infinity,
    retry: 1,
  });

  const pcnLabel = (data?.pcnLabel || "").trim() || "PCN";
  const pcnLabelPlural = `${pcnLabel}s`;
  return { pcnLabel, pcnLabelPlural };
}
