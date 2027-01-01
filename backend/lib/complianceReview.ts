/**
 * lib/complianceReview.ts: the rules of a review (CMP 02, section 10 pt6): which catalogue entry a document is
 * for, when it needs an expiry date, and what an approval or a rejection sets off.
 */
import crypto from "crypto";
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

/**
 * What a reviewer decides on: this file, this date, this document. The decision sends it back, so that one about a
 * file that was replaced in the meantime is refused.
 */
export const reviewVersion = (record: any): string =>
  crypto.createHash("sha256").update(JSON.stringify([record.storagePath || record.fileUrl, record.uploadedAt, record.expiryDate, record.catalogueId ?? record.document, record.docName ?? record.name]))
    .digest("hex").slice(0, 24);

/** Why this record cannot be approved or rejected now, or null when it can: only an upload that waits for review can. */
export function decisionRefusal(record: any, version: string): string | null {
  if (record.status === "missing") return "Nothing has been uploaded for this document yet";
  if (record.status !== "uploaded") return `This was already decided: it is ${record.status}. A new upload starts a new review.`;
  return reviewVersion(record) === version ? null : "This document was changed after you opened it. Look at the latest version before you decide.";
}

const isGphc = (entry: any): boolean => Boolean(entry) && goesBy(entry, "gphc");

/**
 * The expiry date to keep for a document of this entry, or why there must be one. A document that does not
 * expire has none. The catalogue says which expire; while that is not decided (section 10 pt22) a date is
 * optional, except for GPhC, whose date becomes the clinician's gphc_expiry, and for training, whose certificates
 * each have their own expiry (CMP 04).
 */
export function expiryDateFor(entry: any, date: string | null): { expiryDate: string | null } | { refused: string } {
  if (entry?.expirable === false) return { expiryDate: null };
  if (!date && (entry?.expirable === true || entry?.category === "training" || isGphc(entry))) return { refused: `An expiry date is required for "${entry.name}"` };
  return { expiryDate: date || null };
}

/** The approved GPhC document is the one source of the clinician's gphc_expiry. Returns the change, or null when there is none. */
export async function applyGphcExpiry(clinicianId: string, entry: any): Promise<{ before: string | null; after: string } | null> {
  if (!isGphc(entry)) return null;
  const [clinician, docs] = await Promise.all([
    (Clinician as any).findById(clinicianId).lean(), (ClinicianComplianceDoc as any).find({ clinician: clinicianId }).lean(),
  ]);
  const { current, status } = documentState(entry, docs);
  if (!["approved", "expired"].includes(status) || !current.expiryDate || current.expiryDate === clinician.gphcExpiry) return null;
  await (Clinician as any).findByIdAndUpdate(clinicianId, { gphcExpiry: current.expiryDate });
  return { before: clinician.gphcExpiry ?? null, after: current.expiryDate };
}

/** The same after a review of one document, with its audit entry. */
export async function syncGphcExpiry(req: Request, clinicianId: string, entry: any): Promise<void> {
  const change = await applyGphcExpiry(clinicianId, entry);
  if (!change) return;
  await logAudit(req as any, "UPDATE_GPHC_EXPIRY", "Clinician", {
    resourceId: clinicianId, clinician_id: clinicianId,
    detail: `GPhC expiry of clinician ${clinicianId} set from the approved document`,
    before: { gphcExpiry: change.before }, after: { gphcExpiry: change.after },
  });
}

/** Where to write to a clinician: the address on their record or, without one, of their account. */
export const clinicianEmail = async (clinician: any): Promise<string> =>
  clinician.email || (clinician.user && (await (User as any).findById(String(clinician.user?._id ?? clinician.user)).lean())?.email) || "";

/** Emails the clinician why their document was rejected. A failure does not undo the rejection; returns whether it was sent. */
export async function sendRejection(clinician: any, document: string, reason: string): Promise<boolean> {
  try {
    const email = await clinicianEmail(clinician);
    if (!email) return false;
    await sendComplianceRejectedEmail({ name: clinician.fullName, email, document, reason });
    return true;
  } catch (err: any) {
    console.error("[compliance] the rejection email could not be sent:", err.message);
    return false;
  }
}
