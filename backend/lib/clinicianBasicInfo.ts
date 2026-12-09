/**
 * lib/clinicianBasicInfo.ts — CLN 02 daily "missing Basic-Info detail" reminder.
 *
 * Finds active clinicians with any required Basic-Info field empty. Required fields +
 * recipients come from config (§10 pt3 flagged defaults). The reminder is raised until the
 * field is filled. Delivery channel is Module 06/12 — here it only computes/triggers.
 */
import Clinician from "../models/Clinician.js";
import { BASIC_INFO_REQUIRED_FIELDS, COMPLIANCE_REMINDER_DAYS } from "../config/clinicianConfig.js";

const DAY_MS = 86_400_000;

export interface BasicInfoReminder {
  clinicianId: string;
  fullName: string;
  missing: string[];
}

export interface GphcExpiryAlert {
  clinicianId: string;
  fullName: string;
  gphcExpiry: string;
  daysUntil: number;
  expired: boolean;
}

/**
 * CLN 02 — GPhC renewal date triggers expiry alerts. Fires for active clinicians whose
 * gphc_expiry is already past, or whose whole-days-until-expiry equals one of the agreed
 * reminder points (§10 pt1 flagged schedule). Reuses the CRON_SECRET expiry pattern.
 */
export async function gphcExpiryAlerts(now = Date.now()): Promise<GphcExpiryAlert[]> {
  const points = new Set<number>(COMPLIANCE_REMINDER_DAYS as readonly number[]);
  const clinicians: any[] = await (Clinician as any).find({}).lean();
  const out: GphcExpiryAlert[] = [];
  for (const c of clinicians || []) {
    if (c.isActive === false || !c.gphcExpiry) continue;
    const t = new Date(c.gphcExpiry).getTime();
    if (Number.isNaN(t)) continue;
    const daysUntil = Math.ceil((t - now) / DAY_MS);
    const expired = t < now;
    if (expired || points.has(daysUntil)) {
      out.push({ clinicianId: String(c._id ?? c.id), fullName: c.fullName || "", gphcExpiry: c.gphcExpiry, daysUntil, expired });
    }
  }
  return out;
}

export async function basicInfoReminders(): Promise<BasicInfoReminder[]> {
  const clinicians: any[] = await (Clinician as any).find({}).lean();
  const out: BasicInfoReminder[] = [];
  for (const c of clinicians || []) {
    if (c.isActive === false) continue; // leavers/inactive are not chased
    const missing = (BASIC_INFO_REQUIRED_FIELDS as readonly string[]).filter((f) => {
      const v = (c as any)[f];
      return v === undefined || v === null || String(v).trim() === "";
    });
    if (missing.length) out.push({ clinicianId: String(c._id ?? c.id), fullName: c.fullName || "", missing });
  }
  return out;
}
