/**
 * controllers/clinicianComplianceExtra.ts — CLN 04 bulk upload, pre-start checklist and
 * the scheduled expiry check. Extends the existing compliance controller; reuses the
 * app_records model layer, the %-recalc lib, and the CRON_SECRET HTTP-cron pattern.
 */
import { Request, Response } from "express";
import Clinician from "../models/Clinician.js";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";
import { logAudit } from "../middleware/auditLogger.js";
import { safeEqualSecret } from "../lib/safeEqualSecret.js";
import {
  recalcCompliancePercentage,
  markExpiredComplianceDocs,
  complianceReminders,
  preStartComplete,
} from "../lib/clinicianCompliance.js";
import { basicInfoReminders, gphcExpiryAlerts } from "../lib/clinicianBasicInfo.js";
import { BASIC_INFO_REMINDER_RECIPIENTS } from "../config/clinicianConfig.js";
import { fileUrlRefusal } from "../lib/complianceFiles.js";
import { raiseDocumentExpired } from "../lib/complianceEvents.js";
import { userIdOf } from "../lib/complianceAccess.js";
import { toDateColumn } from "../lib/tableStore.js";

/** Bulk upload by compliance_training: JSON documents[] each linked to its clinician. */
export const bulkUploadCompliance = async (req: Request, res: Response) => {
  try {
    const items: any[] = req.body.documents;
    const uploadedBy = userIdOf((req as any).user);

    const results: any[] = [];
    const touched = new Set<string>();
    for (const it of items) {
      const { clinicianId, docName } = it;
      const refuse = (reason: string) => results.push({ ok: false, reason, clinicianId, docName });

      let expiryDate: string | null;
      try { expiryDate = toDateColumn(it.expiryDate, "expiryDate"); }
      catch (e: any) { refuse(e.message); continue; }

      const clinician = await (Clinician as any).findById(clinicianId).lean();
      if (!clinician) { refuse("clinician not found"); continue; }

      // Review (F3): never record an arbitrary external URL as an uploaded document.
      const refused = it.fileUrl ? await fileUrlRefusal(it.fileUrl, clinicianId, false) : null;
      if (refused) { refuse(refused); continue; }

      const doc = await (ClinicianComplianceDoc as any).create({
        clinician:  clinicianId,
        docName:    it.docName,
        docKey:     it.docKey || "",
        fileUrl:    it.fileUrl || "",
        fileName:   it.fileName || "",
        expiryDate,
        mandatory:  it.mandatory !== false,
        status:     it.fileUrl ? "uploaded" : "missing",
        uploadedBy,
        uploadedAt: new Date().toISOString(),
      });
      results.push({ ok: true, clinicianId, docId: String(doc._id ?? doc.id), docName: it.docName });
      touched.add(clinicianId);
    }

    for (const cid of touched) await recalcCompliancePercentage(cid); // CLN 04 live recalc

    const saved = results.filter((r) => r.ok).length;
    await logAudit(req, "BULK_UPLOAD_COMPLIANCE", "ClinicianComplianceDoc", {
      detail: `Bulk compliance upload: ${saved}/${items.length} saved across ${touched.size} clinicians`,
      before: null,
      after:  { saved, clinicians: touched.size, documents: results.filter((r) => r.ok).map(({ clinicianId, docId, docName }) => ({ clinicianId, docId, docName })) },
    });
    return res.status(201).json({ results, saved, clinicians: touched.size });
  } catch (err: any) {
    console.error("bulkUploadCompliance ERROR:", err?.message);
    return res.status(500).json({ message: "Bulk upload failed" });
  }
};

/** Pre-start checklist (CMP 06): the pre-start documents for the clinician's type, and which are missing. */
export const getPreStartChecklist = async (req: Request, res: Response) => {
  try {
    const result = await preStartComplete(String(req.params.id));
    return res.json(result);
  } catch (err: any) {
    console.error("getPreStartChecklist ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to compute pre-start checklist" });
  }
};

/** Scheduled expiry check (CRON_SECRET): mark expired, collect reminder points, recalc. */
export const complianceExpiryCron = async (req: Request, res: Response) => {
  const authHeader = req.headers.authorization;
  const expected = process.env.CRON_SECRET ? `Bearer ${process.env.CRON_SECRET}` : undefined;
  if (!safeEqualSecret(authHeader, expected)) return res.status(401).json({ success: false, error: "Unauthorized" });

  try {
    const now = Date.now();
    const expired = await markExpiredComplianceDocs(now);
    let alerts = 0; // for the ops manager and Compliance and Training (CMP 06)

    // Review #6 (AUTH 09): the scheduled job acts as a SYSTEM actor (no req.user), so each
    // document it transitions to "expired" is recorded with a before/after audit entry.
    for (const d of expired) {
      await logAudit(req, "EXPIRE_CLINICIAN_COMPLIANCE_DOC", "ClinicianComplianceDoc", {
        resourceId: String(d._id ?? d.id),
        clinician_id: String(d.clinician),
        detail: `System expiry: "${d.docName || d.docKey || "document"}" marked expired for clinician ${d.clinician}`,
        before: { status: d.previousStatus },
        after:  { status: "expired" },
      });
      if (await raiseDocumentExpired(d)) alerts++;
    }

    const reminders = await complianceReminders(now);
    const touched = new Set<string>(expired.map((d: any) => String(d.clinician)));
    for (const cid of touched) {
      const before: any = await (Clinician as any).findById(cid).lean();
      const pct = await recalcCompliancePercentage(cid);
      // Review #6 (AUTH 09): audit the system-driven %-recalc with before/after.
      await logAudit(req, "RECALC_COMPLIANCE_PERCENTAGE", "Clinician", {
        resourceId: String(cid),
        clinician_id: String(cid),
        detail: `System recalculated compliance % for clinician ${cid} after expiry sweep`,
        before: { compliancePercentage: before?.compliancePercentage ?? null },
        after:  { compliancePercentage: pct },
      });
    }

    // Reminder delivery (email) is Module 06/12's channel — here we only trigger/collect.
    return res.json({
      success: true,
      expired: expired.length,
      alerts,
      reminders: reminders.length,
      reminderPoints: reminders.map((r) => ({ docId: String(r.doc._id ?? r.doc.id), daysUntil: r.daysUntil })),
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message });
  }
};

/** CLN 02 — daily "missing Basic-Info detail" reminder (CRON_SECRET). Raised until filled. */
export const basicInfoReminderCron = async (req: Request, res: Response) => {
  const authHeader = req.headers.authorization;
  const expected = process.env.CRON_SECRET ? `Bearer ${process.env.CRON_SECRET}` : undefined;
  if (!safeEqualSecret(authHeader, expected)) return res.status(401).json({ success: false, error: "Unauthorized" });
  try {
    const reminders = await basicInfoReminders();
    const gphc = await gphcExpiryAlerts(); // CLN 02 — GPhC renewal expiry alerts
    return res.json({
      success: true,
      reminders: reminders.length,
      recipients: BASIC_INFO_REMINDER_RECIPIENTS,
      items: reminders,
      gphcAlerts: gphc.length,
      gphcItems: gphc,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message });
  }
};
