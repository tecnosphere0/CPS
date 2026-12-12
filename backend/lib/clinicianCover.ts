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
  from?: string;        // "HH:MM" — window start (CLN 11 time-range, §10 pt9)
  to?: string;          // "HH:MM" — window end
  ownerId?: string;     // Review #10 — scope to one ops_manager's own staff (createdBy)
}

function matchesCppe(c: any, want: string): boolean {
  const s = c?.cppeStatus || {};
  const w = lc(want);
  if (w === "enrolled") return !!s.enrolled;
  if (w === "completed") return !!s.completed;
  if (w === "exempt") return !!s.exempt;
  return true;
}

/** Parse "HH:MM" to minutes-since-midnight, or null if not a valid time. */
function toMinutes(t?: string): number | null {
  if (!t) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t).trim());
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** Per-day availability ranges (§10 pt9 provisional shape): availability.ranges = [{day,from,to}]. */
function availabilityRanges(c: any): Array<{ day: string; from: number; to: number }> {
  const a = c?.availability || {};
  const out: Array<{ day: string; from: number; to: number }> = [];
  if (Array.isArray(a.ranges)) {
    for (const r of a.ranges) {
      const f = toMinutes(r?.from), t = toMinutes(r?.to);
      if (r?.day && f != null && t != null) out.push({ day: lc(r.day), from: f, to: t });
    }
  }
  return out;
}

/**
 * CLN 11 — available clinicians matching ALL supplied filters (AND). A clinician appears
 * only if every provided filter matches. Only ACTIVE clinicians are coverable (review #5:
 * inactive + onboarding are excluded). When a day + time window (from/to) is supplied, a
 * clinician matches only if one of their availability ranges for that day COVERS the window
 * (review #8 / §10 pt9).
 */
export async function coverSearch(f: CoverFilters): Promise<any[]> {
  let clinicians: any[] = await (Clinician as any).find({}).lean();

  // Review #5 (CLN 11) — only active clinicians can provide cover.
  clinicians = clinicians.filter((c) => lc(c.status) === "active");

  // Review #10 — ops_manager own-staff scoping (createdBy) when an owner is supplied.
  if (f.ownerId) clinicians = clinicians.filter((c) => String(c.createdBy || "") === String(f.ownerId));

  if (f.type) clinicians = clinicians.filter((c) => lc(c.clinicianType) === lc(f.type));
  if (f.cppe) clinicians = clinicians.filter((c) => matchesCppe(c, f.cppe!));
  if (f.day) {
    const wantDay = lc(f.day);
    const winFrom = toMinutes(f.from);
    const winTo   = toMinutes(f.to);
    const haveWindow = winFrom != null && winTo != null;
    clinicians = clinicians.filter((c) => {
      const legacyDays = (c.availability?.days || []).map(lc);
      const ranges = availabilityRanges(c).filter((r) => r.day === wantDay);
      const dayMatch = legacyDays.includes(wantDay) || ranges.length > 0;
      if (!dayMatch) return false;
      // §10 pt9 (review #8): a supplied time window requires a covering range on that day.
      if (haveWindow) return ranges.some((r) => r.from <= (winFrom as number) && r.to >= (winTo as number));
      return true;
    });
  }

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
