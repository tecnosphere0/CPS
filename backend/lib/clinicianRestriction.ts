/**
 * lib/clinicianRestriction.ts — Module 03 is_restricted derivation (CLN 12).
 *
 * is_restricted is NOT an authoritative stored flag on the clinician — it is DERIVED,
 * read-time, from Module 02 restricted data (RestrictedClinician rows, which say
 * "clinician X cannot be placed at client Y"). It is for DISPLAY / FILTER only.
 *
 * CLN 12 build note: a restriction applies ONLY at the flagged client(s). It must NEVER
 * block a booking at a client that is not flagged. `isRestrictedAtEntity` is therefore the
 * only check a booking flow may use; `deriveIsRestricted` is a list/badge convenience.
 *
 * Reads Module 02 data without modifying it.
 */
import RestrictedClinician from "../models/RestrictedClinician.js";

export interface RestrictedEntity {
  entityType: string; // "practice" | "pcn" | "surgery"
  entityId: string;
}

/** Active restriction rows (entityType/entityId) for a clinician. */
export async function getRestrictedEntities(clinicianId: string): Promise<RestrictedEntity[]> {
  if (!clinicianId) return [];
  const rows: any[] = await (RestrictedClinician as any)
    .find({ clinician: clinicianId, isActive: true })
    .lean();
  return (rows || []).map((r: any) => ({
    entityType: String(r.entityType || "").toLowerCase(),
    entityId: String(r.entityId || ""),
  }));
}

/**
 * Display/filter badge: is this clinician restricted at ANY client?
 * Does NOT gate bookings — use isRestrictedAtEntity for that.
 */
export async function deriveIsRestricted(clinicianId: string): Promise<boolean> {
  const rows = await getRestrictedEntities(clinicianId);
  return rows.length > 0;
}

/**
 * The ONLY restriction check a booking flow may use: true ONLY when the clinician is
 * flagged at THIS specific client. A non-flagged client is never blocked (CLN 12).
 */
export async function isRestrictedAtEntity(
  clinicianId: string,
  entityType: string,
  entityId: string
): Promise<boolean> {
  const rows = await getRestrictedEntities(clinicianId);
  const et = String(entityType || "").toLowerCase();
  const eid = String(entityId || "");
  return rows.some((r) => r.entityType === et && r.entityId === eid);
}
