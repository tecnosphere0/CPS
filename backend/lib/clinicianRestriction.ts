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
import { query } from "../config/db.js";
import RestrictedClinician from "../models/RestrictedClinician.js";
import { clientForPractice, clientsForPractices } from "./rotaGaps.js";

export interface RestrictedEntity {
  entityType: string; // "practice" | "pcn" | "surgery"
  entityId: string;
  reason: string;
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
    reason: String(r.reason || "").trim(),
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

/** Every id the rota may know this person by: a shift can hold the id of the clinician record or of its user account. */
export async function idsOfClinician(clinicianId: string): Promise<string[]> {
  return (await idsOfClinicians([clinicianId])).get(clinicianId)!;
}

/** The same for many people at once. */
export async function idsOfClinicians(clinicianIds: string[]): Promise<Map<string, string[]>> {
  const { rows } = await query(
    `SELECT id, data->>'user' AS user_id, data->>'userId' AS legacy_user_id FROM app_records
      WHERE model = 'Clinician' AND (id = ANY($1) OR data->>'user' = ANY($1) OR data->>'userId' = ANY($1))`,
    [clinicianIds]
  );
  const known = rows.map((r: any) => [r.id, r.user_id, r.legacy_user_id].filter(Boolean) as string[]);
  const byId = new Map<string, string[]>();
  for (const ids of known) for (const id of ids) byId.set(id, [...(byId.get(id) || []), ...ids]);
  return new Map(clinicianIds.map((id) => [id, [...new Set([id, ...(byId.get(id) || [])])]]));
}

/**
 * Module 05 ROT 05 — may this clinician be booked at this practice? A restriction at the practice blocks that
 * practice only; one at its PCN blocks every practice under the PCN (§10 pt8). The reason is for the person
 * who makes the booking, never for the clinician.
 */
export async function restrictionAtPractice(
  clinicianId: string, practiceId: string
): Promise<{ blocked: boolean; level: "practice" | "pcn" | null; reason: string }> {
  const { client_id, client_type } = await clientForPractice(practiceId);
  const pcnId = client_type === "PCN" ? client_id : null;
  for (const id of await idsOfClinician(clinicianId)) {
    for (const r of await getRestrictedEntities(id)) {
      const level = r.entityType === "pcn" ? "pcn" : "practice";
      if (r.entityId !== (level === "pcn" ? pcnId : practiceId)) continue;
      return { blocked: true, level, reason: r.reason || `Clinician is restricted at this ${level === "pcn" ? "PCN" : "practice"}` };
    }
  }
  return { blocked: false, level: null, reason: "" };
}

/** The same check for many slots at once: who is restricted at these practices, without the reason. */
export async function restrictionsAtPractices(practiceIds: string[]): Promise<(clinicianIds: string[], practiceId: string) => boolean> {
  const clients = await clientsForPractices(practiceIds);
  const blocked = new Set<string>();
  for (const r of (await (RestrictedClinician as any).find({ isActive: true }).lean()) as any[]) {
    blocked.add(`${String(r.entityType || "").toLowerCase() === "pcn" ? "pcn" : "practice"}|${r.entityId}|${r.clinician}`);
  }
  return (clinicianIds, practiceId) => {
    const client = clients.get(practiceId);
    return clinicianIds.some((id) => blocked.has(`practice|${practiceId}|${id}`) || (client?.client_type === "PCN" && blocked.has(`pcn|${client.client_id}|${id}`)));
  };
}
