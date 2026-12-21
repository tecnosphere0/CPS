/**
 * controllers/contractRenewalController.ts — Module 04 CON 04 / CON 05 / CON 10 (Step 5).
 *
 * Renewal management + alerts, built on the existing patterns (CRON_SECRET cron, the DocuSign seam
 * from Step 4, sendEmail/SMTP). What M04 OWNS here vs what is DEFERRED:
 *   - OWNED: the renewal workflow (enter `renewing` 120 days out, CON 04), the A-pt5 approval gate
 *     before any auto-send, the renewal send via the DocuSign seam, the 30/60/90/120-day window
 *     data (CON 05) and the CON 10 M04-side set/get (renewal_discussion_date + presentation status).
 *   - DEFERRED: the Operations Dashboard widget + PCN dashboard + KPI scorecard are MODULE 13 — we
 *     only PROVIDE the events/dates/windows. Final alert DELIVERY + recipients + frequency are
 *     MODULE 12 — we emit the events (+ an optional, FLAGGED basic email) and leave delivery to M12.
 *
 * A-pt5 (FLAGGED, pending CPS): review-first (the cron NEVER auto-sends an unreviewed renewal),
 * approver role, and alert recipients/frequency are all pending CPS confirmation.
 */

import { Request, Response } from "express";
import nodemailer from "nodemailer";
import Contract from "../models/Contract.js";
import ContactHistory from "../models/ContactHistory.js";
import { logAudit } from "../middleware/auditLogger.js";
import { normalizeId } from "../lib/ids.js";
import { safeEqualSecret } from "../lib/safeEqualSecret.js";
import { createSigningEnvelope } from "./contractSigningController.js";
import { DocuSignUnavailableError, DocuSignNotConfiguredError } from "../services/docusignService.js";
import { CONTRACT_RENEWAL_WORKFLOW_DAYS, CONTRACT_RENEWAL_WINDOW_BUCKETS } from "../config/contractConfig.js";

const DAY_MS = 86_400_000;
const norm = (v?: string): string => String(v || "").toLowerCase().trim();
const isOps = (req: Request): boolean => norm((req as any).user?.role) === "ops_manager";
const userId = (req: Request): string => String((req as any).user?._id || (req as any).user?.id || "");

/** Whole-day count until a date (ceil so a few elapsed ms don't drop a boundary day). */
const daysUntil = (d: any): number => Math.ceil((new Date(d).getTime() - Date.now()) / DAY_MS);

/** Load a contract applying ops_manager ownership scoping on reads (null → caller 404s). */
const loadScoped = async (req: Request, id: any): Promise<any | null> => {
  const normId = normalizeId(id);
  if (!normId) return null;
  const c = await Contract.findById(normId).lean();
  if (!c) return null;
  if (isOps(req) && String((c as any).createdBy || "") !== userId(req)) return null;
  return c;
};

/** CON 11 — contract contact-history entry (best-effort; system actor has no req.user). */
const addContractContactHistory = async (req: Request, contract: any, subject: string, notes = ""): Promise<void> => {
  try {
    if (!contract?.client || !contract?.clientType) return;
    const now = new Date();
    await ContactHistory.create({
      entityType: contract.clientType,
      entityId: contract.client,
      type: "contract",
      subject,
      notes,
      date: now,
      time: now.toTimeString().slice(0, 5),
      // @ts-ignore
      createdBy: (req as any).user?._id ?? null,
    });
  } catch {
    /* side-record only */
  }
};

/**
 * CON 05 alert hook. The authoritative "event" is the renewalAlerts ledger entry + audit (recorded
 * by the caller). Email delivery belongs to MODULE 12; as an OPTIONAL, clearly-FLAGGED stop-gap we
 * send a basic SMTP note ONLY when RENEWAL_ALERTS_EMAIL=1 and a recipient is configured. Never
 * throws — a delivery problem must not break the reconcile.
 */
const transporter = nodemailer.createTransport({
  host: process.env.EMAIL_HOST,
  port: parseInt(process.env.EMAIL_PORT || "587"),
  secure: false,
  auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
});

const maybeSendRenewalAlert = async (contract: any, daysLeft: number): Promise<boolean> => {
  if (String(process.env.RENEWAL_ALERTS_EMAIL || "") !== "1") return false; // M12 owns delivery (default off)
  const to = String(process.env.RENEWAL_ALERTS_TO || "").trim();
  if (!to) return false;
  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM,
      to,
      subject: `Contract renewal due in ${daysLeft} days: ${contract.title || contract._id}`,
      text:
        `Contract "${contract.title || contract._id}" (${contract.clientName || contract.clientType}) is due for ` +
        `renewal in ${daysLeft} days (renewal date ${contract.renewalDate}). It has entered the renewing workflow ` +
        `and awaits review/approval before any signature request is sent.`,
    });
    return true;
  } catch {
    return false;
  }
};

/* ── CON 04 / CON 05 — daily renewal check cron (CRON_SECRET) ─────────── */

/**
 * Enters `renewing` for any active contract whose renewal_date is within the 120-day window, EXACTLY
 * ONCE (a contract already renewing/expired/terminated is skipped). Emits a renewal event + the
 * optional alert. It deliberately does NOT auto-send — A-pt5 requires human approval first.
 */
export const renewalCron = async (req: Request, res: Response) => {
  const authHeader = req.headers.authorization;
  const expected = process.env.CRON_SECRET ? `Bearer ${process.env.CRON_SECRET}` : undefined;
  if (!safeEqualSecret(authHeader, expected)) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }

  try {
    // Fetch active contracts and filter in JS (the JSON record layer matches on equality only).
    const all = await Contract.find({ isActive: true }).lean();
    const candidates = all.filter(
      (c: any) => c.renewalDate && ["draft", "active", "renewal_due"].includes(c.status)
    );

    let enteredRenewing = 0;
    const events: any[] = [];

    for (const c of candidates) {
      const left = daysUntil((c as any).renewalDate);
      if (left > CONTRACT_RENEWAL_WORKFLOW_DAYS) continue; // not in the 120-day window yet

      const now = new Date();
      const alertEntry = { type: "renewing_started", daysBefore: left, firedAt: now };
      // Entering the renewal round resets the signing state so the renewal is a
      // FRESH signature round. A contract reaching renewal is normally already
      // signed in its prior term; without this reset createSigningEnvelope's
      // idempotency guard (sent/signed) would short-circuit the renewal send and
      // report success while sending nothing (A-pt5 / CON 04).
      await Contract.findByIdAndUpdate((c as any)._id, {
        $set: {
          status: "renewing",
          renewalEnteredAt: now,
          docusignStatus: "pending",
          docusignStatusNative: "",
          docusignEnvelope: { envelopeId: "", sentAt: null, signedAt: null },
          renewalApproval: { approved: false, approvedBy: null, approvedAt: null, note: "" },
        },
        $push: { renewalAlerts: alertEntry },
      });
      enteredRenewing++;
      events.push({ contractId: String((c as any)._id), title: (c as any).title, daysUntil: left });

      await logAudit(req, "CONTRACT_RENEWAL_STARTED", "Contract", {
        resourceId: String((c as any)._id),
        detail: `Renewal workflow started (${left} days to renewal); awaiting approval before send (A-pt5)`,
        before: { status: (c as any).status },
        after: { status: "renewing", renewalEnteredAt: now },
      });
      await addContractContactHistory(req, c, "Renewal workflow started", `${left} days to renewal`);
      await maybeSendRenewalAlert(c, left);
    }

    return res.json({ success: true, checked: candidates.length, enteredRenewing, events });
  } catch (err: any) {
    console.error("renewalCron ERROR:", err?.message);
    return res.status(500).json({ success: false, error: err?.message });
  }
};

/* ── CON 05 — 30/60/90/120 window data (for the M13 Operations Dashboard) ── */

export const renewalWindows = async (req: Request, res: Response) => {
  try {
    const all = await Contract.find({ isActive: true }).lean();
    // ops_manager sees only its own (A-pt13).
    const scoped = isOps(req) ? all.filter((c: any) => String(c.createdBy || "") === userId(req)) : all;

    const buckets: Record<string, any[]> = { "30": [], "60": [], "90": [], "120": [] };
    const overdue: any[] = [];

    for (const c of scoped as any[]) {
      if (!c.renewalDate || ["expired", "terminated"].includes(c.status)) continue;
      const left = daysUntil(c.renewalDate);
      const item = {
        id: String(c._id),
        title: c.title,
        clientName: c.clientName,
        clientType: c.clientType,
        renewalDate: c.renewalDate,
        status: c.status,
        daysUntil: left,
      };
      if (left <= 0) { overdue.push(item); continue; }
      const bucket = CONTRACT_RENEWAL_WINDOW_BUCKETS.find((b) => left <= b);
      if (bucket) buckets[String(bucket)].push(item);
    }

    return res.json({
      buckets,
      overdue,
      counts: {
        "30": buckets["30"].length,
        "60": buckets["60"].length,
        "90": buckets["90"].length,
        "120": buckets["120"].length,
        overdue: overdue.length,
      },
      windowDays: CONTRACT_RENEWAL_WINDOW_BUCKETS,
      note: "Window data for the Operations Dashboard (Module 13 renders the widget).",
    });
  } catch (err: any) {
    console.error("renewalWindows ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to fetch renewal windows" });
  }
};

/* ── CON 04 (A-pt5) — approve a renewal, THEN send via the DocuSign seam ── */

export const approveRenewal = async (req: Request, res: Response) => {
  try {
    const id = normalizeId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid contract id" });
    const contract = await Contract.findById(id).lean();
    if (!contract) return res.status(404).json({ message: "Contract not found" });

    // FIX 2 (CON 04) — a renewal can be approved ONLY while the contract is in `renewing` status.
    // Approving an active (or any non-renewing) contract is a no-op the caller did not intend: it
    // would flip renewalApproval.approved and fire the DocuSign send on a contract that is not up
    // for renewal. Refuse clearly (409) and do NOT approve or send.
    if (String((contract as any).status) !== "renewing") {
      return res.status(409).json({
        message: "A renewal can be approved only while the contract is in 'renewing' status.",
        code: "NOT_RENEWING",
        status: (contract as any).status ?? null,
      });
    }

    const now = new Date();
    const approval = {
      approved: true,
      approvedBy: (req as any).user?._id ?? null,
      approvedAt: now,
      note: String((req.body as any)?.note || ""),
    };
    const afterApprove = await Contract.findByIdAndUpdate(id, { $set: { renewalApproval: approval } }, { new: true }).lean();

    await logAudit(req, "CONTRACT_RENEWAL_APPROVED", "Contract", {
      resourceId: id,
      detail: "Renewal approved (A-pt5); sending for signature via DocuSign seam",
      before: { renewalApproval: (contract as any).renewalApproval },
      after: { renewalApproval: approval },
    });
    await addContractContactHistory(req, afterApprove, "Renewal approved", approval.note);

    // A-pt5: the send happens ONLY after approval. Reuses the Step 4 seam (idempotent).
    let signing;
    try {
      signing = await createSigningEnvelope(req, afterApprove);
    } catch (err: any) {
      if (err instanceof DocuSignUnavailableError) {
        return res.status(503).json({
          message: "Renewal approved, but DocuSign is temporarily unavailable; it was not sent. Please retry.",
          code: err.code, retryable: true, approval,
        });
      }
      if (err instanceof DocuSignNotConfiguredError) {
        return res.status(503).json({ message: err.message, code: err.code, retryable: false, pendingCps: true, approval });
      }
      throw err;
    }

    return res.status(200).json({
      message: "Renewal approved and sent for signature",
      approval,
      signing: { envelopeId: signing.envelopeId, docusignStatus: signing.docusignStatus, idempotent: signing.idempotent },
      contract: signing.contract,
    });
  } catch (err: any) {
    console.error("approveRenewal ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to approve renewal" });
  }
};

/* ── CON 10 (M04 side) — renewal discussion date + presentation status ── */

export const getRenewalPresentation = async (req: Request, res: Response) => {
  try {
    const contract = await loadScoped(req, req.params.id);
    if (!contract) return res.status(404).json({ message: "Contract not found" });
    return res.json({
      renewalDiscussionDate: contract.renewalDiscussionDate ?? null,
      renewalPresentationStatus: contract.renewalPresentationStatus || "not_started",
      renewalPresentation: contract.renewalPresentation || {},
    });
  } catch (err: any) {
    console.error("getRenewalPresentation ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to fetch renewal presentation" });
  }
};

export const setRenewalPresentation = async (req: Request, res: Response) => {
  try {
    const id = normalizeId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid contract id" });
    const existing = await Contract.findById(id).lean();
    if (!existing) return res.status(404).json({ message: "Contract not found" });

    const body = req.body as any;
    const set: any = {};
    if (body.renewalDiscussionDate !== undefined) set.renewalDiscussionDate = body.renewalDiscussionDate;
    if (body.renewalPresentationStatus !== undefined) set.renewalPresentationStatus = body.renewalPresentationStatus;
    if (body.outcome !== undefined) set["renewalPresentation.outcome"] = body.outcome;
    if (body.notes !== undefined) set["renewalPresentation.notes"] = body.notes;

    const updated = await Contract.findByIdAndUpdate(id, { $set: set }, { new: true }).lean();

    await logAudit(req, "CONTRACT_RENEWAL_PRESENTATION", "Contract", {
      resourceId: id,
      detail: `Renewal presentation updated: ${updated.renewalPresentationStatus}`,
      before: {
        renewalDiscussionDate: (existing as any).renewalDiscussionDate,
        renewalPresentationStatus: (existing as any).renewalPresentationStatus,
      },
      after: {
        renewalDiscussionDate: updated.renewalDiscussionDate,
        renewalPresentationStatus: updated.renewalPresentationStatus,
      },
    });

    return res.json({
      message: "Renewal presentation updated",
      renewalDiscussionDate: updated.renewalDiscussionDate ?? null,
      renewalPresentationStatus: updated.renewalPresentationStatus || "not_started",
      renewalPresentation: updated.renewalPresentation || {},
    });
  } catch (err: any) {
    console.error("setRenewalPresentation ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to update renewal presentation" });
  }
};
