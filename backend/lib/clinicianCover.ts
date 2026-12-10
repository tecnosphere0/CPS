/**
 * lib/clinicianCover.ts — CLN 11/05/06 cover search, entity access + take-off, combined leave.
 * Reads the JSON app_records layer + Module 02 client links (read-only). Clinical systems /
 * competencies source = §10 pt10 (clinician record + ClinicianScopeOfPractice).
 */
import Clinician from "../models/Clinician.js";
import ClinicianScopeOfPractice from "../models/ClinicianScopeOfPractice.js";
import ClinicianClientHistory from "../models/ClinicianClientHistory.js";
import ClinicianLeaveEntry from "../models/ClinicianLeaveEntry.js";
import { calcAllBalances } from "./leaveCalc.js";

const lc = (v: any) => String(v ?? "").toLowerCase();

export interface CoverFilters {
  system?: string;      // EMIS | SystmOne | ...
  day?: string;         // Mon | Tue | ...
  type?: string;        // technician | ip | pharmacist
  cppe?: string;        // enrolled | completed | exempt
  workstream?: string;  // SMR | EHCH | ...
}

function matchesCppe(c: any, want: string): boolean {
  const s = c?.cppeStatus || {};
  const w = lc(want);
  if (w === "enrolled") return !!s.enrolled;
  if (w === "completed") return !!s.completed;
  if (w === "exempt") return !!s.exempt;
  return true;
}

/**
 * CLN 11 — available clinicians matching ALL supplied filters (AND). A clinician appears
 * only if every provided filter matches.
 */
export async function coverSearch(f: CoverFilters): Promise<any[]> {
  let clinicians: any[] = await (Clinician as any).find({}).lean();

  if (f.type) clinicians = clinicians.filter((c) => lc(c.clinicianType) === lc(f.type));
  if (f.cppe) clinicians = clinicians.filter((c) => matchesCppe(c, f.cppe!));
  if (f.day)  clinicians = clinicians.filter((c) => (c.availability?.days || []).map(lc).includes(lc(f.day)));

  if (f.system || f.workstream) {
    const scopes: any[] = await (ClinicianScopeOfPractice as any).find({}).lean();
    const scopeByClin = new Map<string, any>();
    for (const s of scopes) scopeByClin.set(String(s.clinician), s);

    clinicians = clinicians.filter((c) => {
      const scope = scopeByClin.get(String(c._id));
      const systems = [
        ...((scope?.systemsInUse || []).map((x: any) => x?.name ?? x)),
        ...((c.systemsInUse || [])),
      ].map(lc);
      const workstreams = [
        ...((scope?.workstreams || []).map((x: any) => x?.name ?? x)),
        ...((c.scopeWorkstreams || [])),
      ].map(lc);
      if (f.system && !systems.some((s) => s.includes(lc(f.system)))) return false;
      if (f.workstream && !workstreams.some((w) => w.includes(lc(f.workstream)))) return false;
      return true;
    });
  }

  return clinicians.map((c) => ({
    id: String(c._id ?? c.id),
    fullName: c.fullName,
    clinicianType: c.clinicianType,
    availability: c.availability,
  }));
}

function entityField(entityType: string): "pcn" | "practice" {
  return lc(entityType) === "pcn" ? "pcn" : "practice"; // surgeries resolve via their practice/pcn link
}

/**
 * CLN 05 — who has access to an entity (from ClinicianClientHistory.systemAccess), plus
 * the take-off list for demobilisation (everyone with active access must be removed).
 */
export async function entityAccess(entityType: string, entityId: string): Promise<{ access: any[]; takeOff: any[] }> {
  const field = entityField(entityType);
  const histories: any[] = await (ClinicianClientHistory as any).find({ [field]: entityId }).lean();
  const active = histories.filter((h) => h.status !== "ended");

  const clinicianIds = [...new Set(active.map((h) => String(h.clinician)))];
  const clinicians: any[] = clinicianIds.length ? await (Clinician as any).find({}).lean() : [];
  const nameOf = new Map(clinicians.map((c) => [String(c._id ?? c.id), c.fullName]));

  const access = active.map((h) => ({
    clinicianId: String(h.clinician),
    clinicianName: nameOf.get(String(h.clinician)) || "",
    systemAccess: h.systemAccess || [],
    status: h.status,
  }));
  const takeOff = clinicianIds.map((cid) => ({ clinicianId: cid, clinicianName: nameOf.get(cid) || "" }));
  return { access, takeOff };
}

/**
 * CLN 06 — combined (summed) leave balance for the clinicians at one entity. MANAGEMENT
 * ONLY. Live figures fill when Module 08 ships; computed now from current leave data.
 */
export async function combinedLeaveBalance(entityType: string, entityId: string): Promise<{ clinicians: number; combined: any[] }> {
  const field = entityField(entityType);
  const histories: any[] = await (ClinicianClientHistory as any).find({ [field]: entityId }).lean();
  const clinicianIds = [...new Set(histories.map((h) => String(h.clinician)))];

  const allEntries: any[] = await (ClinicianLeaveEntry as any).find({}).lean();
  const combined = ["ARRS", "EA", "Direct"].map((contract) => ({ contract, total: 0, used: 0, remaining: 0 }));

  for (const cid of clinicianIds) {
    const entries = allEntries.filter((e) => String(e.clinician) === cid);
    for (const b of calcAllBalances(entries)) {
      const slot = combined.find((x) => x.contract === b.contract)!;
      slot.total += b.total;
      slot.used += b.used;
      slot.remaining += b.remaining;
    }
  }
  for (const s of combined) { s.used = Math.round(s.used * 10) / 10; s.remaining = Math.round(s.remaining * 10) / 10; }
  return { clinicians: clinicianIds.length, combined };
}
