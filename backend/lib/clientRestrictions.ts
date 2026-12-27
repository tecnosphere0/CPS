/**
 * lib/clientRestrictions.ts: the "Restricted" tab of a PCN or practice (CLN 12; Appendix A section 08,
 * "Clinician IDs blocked at this client + reason + date").
 *
 * The client record holds who is on the tab, by CLINICIAN id, so a clinician needs no login to be restricted.
 * The reason and the date are on the RestrictedClinician row of that clinician and client, from which Module 03
 * derives `isRestricted`.
 *
 * Lists saved earlier also hold ids of user accounts, and entries that were typed in as text
 * ({ _id: "manual-…", name, email, role, reason }). Both are still shown, and kept when the list is saved.
 */
import { Request } from "express";
import { query } from "../config/db.js";
import RestrictedClinician from "../models/RestrictedClinician.js";
import User from "../models/User.js";

export type RestrictedAt = "pcn" | "practice";

export interface RestrictedEntry {
  /** The clinician's id; for an entry without a clinician record, the id it was saved with. */
  _id: string;
  name: string;
  email: string;
  /** Clinician type or, without a clinician record, the role it was saved with. */
  role: string;
  reason: string;
  /** The UK calendar day of the restriction (YYYY-MM-DD), or null when none was recorded. */
  restrictedOn: string | null;
}

/** Rows that belong to the tab. The others were added on the clinician's own page and are never changed here. */
const TAB = "client-management";
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

const refOf = (entry: any): string => String((entry && typeof entry === "object" ? entry._id ?? entry.id : entry) ?? "").trim();
const ukDay = (at: any): string | null => {
  const date = at ? new Date(at) : null;
  return date && !Number.isNaN(date.getTime()) ? new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(date) : null;
};

/** The clinician record behind each id, which can be that of the record or of the clinician's user account. */
async function cliniciansByRef(refs: string[]): Promise<Map<string, any>> {
  const found = new Map<string, any>();
  if (!refs.length) return found;
  const { rows } = await query(
    `SELECT id, data->>'user' AS user_id, data->>'userId' AS legacy_user_id,
            data->>'fullName' AS name, data->>'email' AS email, data->>'clinicianType' AS type
       FROM app_records
      WHERE model = 'Clinician' AND (id = ANY($1) OR data->>'user' = ANY($1) OR data->>'userId' = ANY($1))
      ORDER BY created_at`,
    [refs]
  );
  for (const row of rows) for (const ref of [row.user_id, row.legacy_user_id]) if (ref && !found.has(ref)) found.set(ref, row);
  for (const row of rows) found.set(row.id, row);
  return found;
}

/** The active rows at a client by clinician; the tab's own row comes before one from the clinician's page. */
async function rowsAt(entityType: RestrictedAt, entityId: string, own = false): Promise<Map<string, any>> {
  const rows: any[] = await (RestrictedClinician as any)
    .find({ entityType, entityId, isActive: true, ...(own && { source: TAB }) }).lean();
  return new Map(rows.sort((a, b) => Number(a.source === TAB) - Number(b.source === TAB)).map((row) => [String(row.clinician), row]));
}

/** What the tab shows for a list as it is stored: the name, reason and date of each entry. */
export async function describeRestricted(entityType: RestrictedAt, entityId: string, stored: any[] | undefined): Promise<RestrictedEntry[]> {
  const list = stored ?? [];
  if (!list.length) return [];
  const [people, rows] = await Promise.all([cliniciansByRef(list.map(refOf)), rowsAt(entityType, entityId)]);
  const entries = new Map<string, RestrictedEntry>();
  for (const entry of list) {
    const ref = refOf(entry);
    const person = people.get(ref);
    const id = person?.id ?? ref;
    if (!id || entries.has(id)) continue;
    const typed = entry && typeof entry === "object" ? entry : {};
    const account = !person && !typed.name && UUID.test(ref) ? await (User as any).findById(ref).lean() : null;
    const row = rows.get(id);
    entries.set(id, {
      _id: id,
      name: person?.name || typed.name || account?.fullName || "Unknown",
      email: person?.email || typed.email || account?.email || "",
      role: person?.type || typed.role || account?.role || "",
      reason: row?.reason || typed.reason || "",
      restrictedOn: ukDay(row?.addedAt),
    });
  }
  return [...entries.values()];
}

export interface RestrictedChange {
  /** The list to store on the client. */
  list: any[];
  /** Clinicians who were not on the list yet; they need a reason. */
  added: string[];
  /** Clinicians on the list. */
  linked: string[];
  /** Ids without a clinician record, which cannot be restricted in Module 03. */
  unlinked: string[];
}

/** Works out what saving these ids does to the stored list. Nothing is written yet. */
export async function planRestricted(stored: any[] | undefined, requested: string[]): Promise<RestrictedChange> {
  const people = await cliniciansByRef([...(stored ?? []).map(refOf), ...requested]);
  const idFor = (ref: string): string => people.get(ref)?.id ?? ref;
  const before = new Map((stored ?? []).map((entry) => [idFor(refOf(entry)), entry]));
  const ids = [...new Set(requested.map((ref) => idFor(String(ref).trim())).filter(Boolean))];
  return {
    list: ids.map((id) => (people.has(id) ? id : before.get(id) ?? id)),
    added: ids.filter((id) => !before.has(id)),
    linked: ids.filter((id) => people.has(id)),
    unlinked: ids.filter((id) => !people.has(id)),
  };
}

/** Brings the rows of Module 03 in line with the list: one for each clinician on it, none for who was taken off. */
export async function syncRestrictedRows(
  req: Request, entityType: RestrictedAt, entityId: string, change: RestrictedChange, reason: string, stored: any[] | undefined
): Promise<void> {
  const by = (req as any).user?._id || null;
  const now = new Date().toISOString();
  const own = await rowsAt(entityType, entityId, true);
  const typedReason = new Map((stored ?? []).filter((e) => e && typeof e === "object").map((e) => [refOf(e), String(e.reason ?? "")]));

  for (const clinician of change.linked.filter((id) => !own.has(id))) {
    // Someone who was already on the list has no known date, and does not get the reason of the one added now.
    const isNew = change.added.includes(clinician);
    await (RestrictedClinician as any).create({
      clinician, entityType, entityId, source: TAB, isActive: true,
      reason: isNew ? reason : typedReason.get(clinician) ?? "", addedBy: isNew ? by : null, addedAt: isNew ? now : null,
    });
  }
  for (const [clinician, row] of own) {
    if (change.linked.includes(clinician)) continue;
    await (RestrictedClinician as any).findByIdAndUpdate(row._id, {
      isActive: false, removedAt: now, removedBy: by, removeReason: "Lifted via client management",
    });
  }
}
