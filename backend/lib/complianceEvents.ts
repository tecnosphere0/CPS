/**
 * lib/complianceEvents.ts: what happens in compliance and others must know about. Events are kept in the
 * existing notification store; Module 12 decides how they are delivered, and the emails come with the daily
 * job (CMP 08).
 */
import { createHash } from "crypto";
import { query } from "../config/db.js";
import Clinician from "../models/Clinician.js";
import { activeCatalogue, documentState, isFor, requiredDocuments, ukDay } from "./clinicianCompliance.js";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";

/** Always the same UUID for the same text, so an event is stored once however often it is raised. */
const idFrom = (text: string): string =>
  createHash("sha256").update(text).digest("hex").replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, "$1-$2-4$3-8$4-$5");

/**
 * Section 10 pt10: a required document has expired. For the clinician's own ops manager and for Compliance and
 * Training. Not raised when the document is not required, was renewed in time, or the clinician is not active.
 * Returns whether it was raised.
 */
export async function raiseDocumentExpired(doc: any): Promise<boolean> {
  const clinician = await (Clinician as any).findById(doc.clinician).lean();
  if (!clinician || clinician.isActive === false || clinician.status === "inactive") return false;
  const entry = requiredDocuments(await activeCatalogue(), clinician.clinicianType).find((e) => isFor(doc, e));
  if (!entry) return false;
  const docs = await (ClinicianComplianceDoc as any).find({ clinician: doc.clinician }).lean();
  if (documentState(entry, docs, ukDay()).status === "approved") return false;

  const event = {
    type: "compliance_document_expired",
    clinicianId: clinician._id, clinicianName: clinician.fullName, documentId: doc._id, document: entry.name, expiryDate: doc.expiryDate,
    message: `${entry.name} of ${clinician.fullName} expired on ${doc.expiryDate}.${entry.preStartRequired ? " New bookings cannot be confirmed until it is renewed." : ""}`,
  };
  const opsLead = clinician.opsLead?._id ?? clinician.opsLead;
  const targets = [{ audience: "admin", roles: ["compliance_training", "training"] }, ...(opsLead ? [{ userId: String(opsLead) }] : [])];
  for (const target of targets) {
    await query(
      `INSERT INTO app_records (model, id, data, created_at, updated_at) VALUES ('notification', $1, $2, NOW(), NOW()) ON CONFLICT (model, id) DO NOTHING`,
      [idFrom([event.type, doc._id, doc.expiryDate, "userId" in target ? target.userId : "roles"].join("|")),
        JSON.stringify({ ...event, ...target, read: false, createdAt: new Date().toISOString() })]
    );
  }
  return true;
}
