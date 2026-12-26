/**
 * lib/complianceReview.ts: the rules of a review (CMP 02, section 10 pt6): which catalogue entry a document is
 * for, when it needs an expiry date, and what an approval or a rejection sets off.
 */
import { Request } from "express";
import Clinician from "../models/Clinician.js";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";
import User from "../models/User.js";
import { logAudit } from "../middleware/auditLogger.js";
import { sendComplianceRejectedEmail } from "../utils/sendEmail.js";
import { documentState } from "./clinicianCompliance.js";

const word = (value: any): string => String(value ?? "").trim().toLowerCase();
const goesBy = (entry: any, name: any): boolean => [entry.name, ...(entry.aliases ?? [])].some((n) => word(n) === word(name));

/** The entry with this id or, without one, with this name: the same choice as the ClinicianComplianceDoc model makes. */
export const catalogueEntryFor = (catalogue: any[], { docKey, docName }: { docKey: string; docName: string }): any =>
  catalogue.find((e) => String(e._id) === docKey)
  ?? catalogue.find((e) => word(e.name) === word(docName))
  ?? catalogue.find((e) => goesBy(e, docName))
  ?? null;

const isGphc = (entry: any): boolean => Boolean(entry) && goesBy(entry, "gphc");

/**
 * The expiry date to keep for a document of this entry, or why there must be one. A document that does not
 * expire has none. The catalogue says which expire; while that is not decided (section 10 pt22) a date is
 * optional, except for GPhC, whose date becomes the clinician's gphc_expiry.
 */
export function expiryDateFor(entry: any, date: string | null): { expiryDate: string | null } | { refused: string } {
  if (entry?.expirable === false) return { expiryDate: null };
  if (!date && (entry?.expirable === true || isGphc(entry))) return { refused: `An expiry date is required for "${entry.name}"` };
  return { expiryDate: date || null };
}

/** The approved GPhC document is the one source of the clinician's gphc_expiry. */
export async function syncGphcExpiry(req: Request, clinicianId: string, entry: any): Promise<void> {
  if (!isGphc(entry)) return;
  const [clinician, docs] = await Promise.all([
    (Clinician as any).findById(clinicianId).lean(), (ClinicianComplianceDoc as any).find({ clinician: clinicianId }).lean(),
  ]);
  const { current, status } = documentState(entry, docs);
  if (!["approved", "expired"].includes(status) || !current.expiryDate || current.expiryDate === clinician.gphcExpiry) return;
  await (Clinician as any).findByIdAndUpdate(clinicianId, { gphcExpiry: current.expiryDate });
  await logAudit(req as any, "UPDATE_GPHC_EXPIRY", "Clinician", {
    resourceId: clinicianId, clinician_id: clinicianId,
    detail: `GPhC expiry of clinician ${clinicianId} set from the approved document`,
    before: { gphcExpiry: clinician.gphcExpiry ?? null }, after: { gphcExpiry: current.expiryDate },
  });
}

/** Emails the clinician why their document was rejected. A failure does not undo the rejection; returns whether it was sent. */
export async function sendRejection(clinician: any, document: string, reason: string): Promise<boolean> {
  try {
    const email = clinician.email || (clinician.user && (await (User as any).findById(String(clinician.user)).lean())?.email);
    if (!email) return false;
    await sendComplianceRejectedEmail({ name: clinician.fullName, email, document, reason });
    return true;
  } catch (err: any) {
    console.error("[compliance] the rejection email could not be sent:", err.message);
    return false;
  }
}
