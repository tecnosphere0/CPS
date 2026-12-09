/**
 * lib/clinicianBasicInfo.ts — CLN 02 daily "missing Basic-Info detail" reminder.
 *
 * Finds active clinicians with any required Basic-Info field empty. Required fields +
 * recipients come from config (§10 pt3 flagged defaults). The reminder is raised until the
 * field is filled. Delivery channel is Module 06/12 — here it only computes/triggers.
 */
import Clinician from "../models/Clinician.js";
import { BASIC_INFO_REQUIRED_FIELDS } from "../config/clinicianConfig.js";

export interface BasicInfoReminder {
  clinicianId: string;
  fullName: string;
  missing: string[];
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
