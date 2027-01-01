/**
 * controllers/clinicianComplianceExtra.ts — CLN 04 pre-start checklist and
 * the scheduled expiry check. Extends the existing compliance controller; reuses the
 * app_records model layer, the %-recalc lib, and the CRON_SECRET HTTP-cron pattern.
 */
import { Request, Response } from "express";
import Clinician from "../models/Clinician.js";
import { logAudit } from "../middleware/auditLogger.js";
import { safeEqualSecret } from "../lib/safeEqualSecret.js";
import { maySeeEntry } from "../lib/complianceAccess.js";
import {
  activeCatalogue,
  recalcCompliancePercentage,
  markExpiredComplianceDocs,
  preStartComplete,
  ukHour,
} from "../lib/clinicianCompliance.js";
import { basicInfoReminders, gphcExpiryAlerts } from "../lib/clinicianBasicInfo.js";
import { BASIC_INFO_REMINDER_RECIPIENTS, COMPLIANCE_JOB_HOUR } from "../config/clinicianConfig.js";
import { raiseDocumentExpired } from "../lib/complianceEvents.js";
import { sendClinicianReminders, sendManagementAlerts, sendWeeklySummaries } from "../lib/complianceReminders.js";

/** Pre-start checklist (CMP 06): the pre-start documents for the clinician's type, and which are missing. */
export const getPreStartChecklist = async (req: Request, res: Response) => {
  try {
    const [result, catalogue] = await Promise.all([preStartComplete(String(req.params.id)), activeCatalogue()]);
    // `complete` stays true to the facts; a document that is not shown to clinicians is not named to one.
    const shown = new Set(catalogue.filter((entry) => maySeeEntry(entry, (req as any).user)).map((entry) => entry.name));
    return res.json({ ...result, required: result.required.filter((name) => shown.has(name)), missing: result.missing.filter((name) => shown.has(name)) });
  } catch (err: any) {
    console.error("getPreStartChecklist ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to compute pre-start checklist" });
  }
};

/**
 * The daily compliance job (CRON_SECRET), at 06:00 UK time (section 10 pt13): marks what has expired, stores the
 * percentages, and sends the reminders (CMP 07), the alerts and the weekly summary (CMP 08). Running it again on the
 * same day sends nothing twice.
 *
 * worker.ts calls it (GET) at 06:00, 07:00 and 08:00 UK time, so that what could not be sent is tried again. Vercel Cron,
 * where there is no worker, counts in UTC: it calls at 05:00 and 06:00, and a call before 06:00 UK time does nothing.
 * A POST, by hand, runs at any time.
 */
export const complianceExpiryCron = async (req: Request, res: Response) => {
  const authHeader = req.headers.authorization;
  const expected = process.env.CRON_SECRET ? `Bearer ${process.env.CRON_SECRET}` : undefined;
  if (!safeEqualSecret(authHeader, expected)) return res.status(401).json({ success: false, error: "Unauthorized" });

  try {
    const now = Date.now();
    // Vercel ends a request after `maxDuration` (vercel.json, 60 s): what does not fit goes with the next run.
    const stopAt = process.env.VERCEL ? now + 45_000 : Infinity;
    if (req.method === "GET" && ukHour(now) < COMPLIANCE_JOB_HOUR) {
      return res.json({ success: true, skipped: `Runs from 0${COMPLIANCE_JOB_HOUR}:00 UK time` });
    }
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
      if (await raiseDocumentExpired(d, now)) alerts++;
    }

    const touched = new Set<string>(expired.map((d: any) => String(d.clinician)));
    for (const cid of touched) {
      const before: any = await (Clinician as any).findById(cid).lean();
      const pct = await recalcCompliancePercentage(cid, now);
      // Review #6 (AUTH 09): audit the system-driven %-recalc with before/after.
      await logAudit(req, "RECALC_COMPLIANCE_PERCENTAGE", "Clinician", {
        resourceId: String(cid),
        clinician_id: String(cid),
        detail: `System recalculated compliance % for clinician ${cid} after expiry sweep`,
        before: { compliancePercentage: before?.compliancePercentage ?? null },
        after:  { compliancePercentage: pct },
      });
    }

    const reminders = await sendClinicianReminders(now, stopAt);
    const managementAlerts = await sendManagementAlerts(now, stopAt);
    const weeklySummaries = await sendWeeklySummaries(now, stopAt);
    return res.json({ success: true, expired: expired.length, alerts, reminders, managementAlerts, weeklySummaries });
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
