/**
 * controllers/contractSigningController.ts — Module 04 CON 03 DocuSign signing (Step 4).
 *
 * Builds the signing flow on the provider SEAM (services/docusignService) so it works with NO real
 * DocuSign account. Covers: send-for-signature (idempotent), retry-with-backoff + clear outage
 * message (SOW 6), a CRON_SECRET-guarded poll endpoint that reconciles envelope status, and a
 * webhook STUB (DocuSign Connect) that stays inert until CPS configures a secret. When an envelope
 * completes, the signed copy is stored into the contract repository via the existing storageService
 * (mechanism now; the real signed file arrives in live mode).
 *
 * RBAC (A-pt13): the send endpoint is mounted behind manage + requireContractManage("id"), so
 * finance/clinician are refused and ops_manager is scoped to its own contracts. The cron + webhook
 * are guarded by CRON_SECRET / a webhook secret, not by a user session (consistent with the
 * existing clinician/auth cron pattern).
 */

import { Request, Response } from "express";
import Contract from "../models/Contract.js";
import ContactHistory from "../models/ContactHistory.js";
import { logAudit } from "../middleware/auditLogger.js";
import { normalizeId, createId } from "../lib/ids.js";
import { safeEqualSecret } from "../lib/safeEqualSecret.js";
import { uploadBufferToStorage } from "../services/storageService.js";
import {
  docusignService,
  withDocuSignRetry,
  DocuSignUnavailableError,
  DocuSignNotConfiguredError,
} from "../services/docusignService.js";
import { CONTRACT_DOCUSIGN_RETRY, mapDocusignStatus } from "../config/contractConfig.js";

const safeJson = (v: any) => JSON.parse(JSON.stringify(v ?? null));

/** CON 11 — append a `contract` contact-history entry for the linked client (best-effort). */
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
      // @ts-ignore — system actor on the cron path has no req.user
      createdBy: (req as any).user?._id ?? null,
    });
  } catch {
    /* side-record only; never block the signing flow */
  }
};

/**
 * Store the signed copy into the contract document repository (CON 02/03). In mock/dev mode there
 * is no real DocuSign file, so a placeholder is uploaded via storageService to exercise the
 * mechanism; in live mode the real signed PDF is fetched and stored the same way. Best-effort: a
 * storage hiccup records the document ref without a fileUrl rather than failing the reconcile.
 */
const storeSignedCopy = async (contract: any, envelopeId: string): Promise<any> => {
  const id = String(contract._id ?? contract.id);
  const now = new Date();
  let fileUrl = "";
  let fileName = `signed-${id}.txt`;
  let mimeType = "text/plain";
  let fileSize: number | null = null;
  try {
    const body = Buffer.from(
      `SIGNED COPY (mechanism placeholder)\nContract: ${id}\nEnvelope: ${envelopeId}\nSigned: ${now.toISOString()}\n` +
        `The real signed PDF is fetched from DocuSign and stored here once the live integration is enabled.\n`,
      "utf8"
    );
    const up = await uploadBufferToStorage(body, fileName, mimeType);
    fileUrl = up.fileUrl || "";
    fileName = up.fileName || fileName;
    mimeType = up.mimeType || mimeType;
    fileSize = up.fileSize ?? null;
  } catch {
    /* keep going — record the signed-document ref even if the placeholder upload failed */
  }
  return {
    _id: createId(),
    docName: "Signed Contract (DocuSign)",
    docType: "Signed Contract",
    status: "signed",
    fileUrl,
    fileName,
    mimeType,
    fileSize,
    expiryDate: null,
    signingStatus: "signed",
    docusignEnvelopeId: envelopeId,
    notes: "Stored automatically on envelope completion.",
    uploadedBy: null,
    uploadedAt: now,
  };
};

/** Apply a provider "completed" envelope to a contract: canonical status=signed, timestamps, copy. */
const applyCompletion = async (
  req: Request,
  contract: any,
  signedAt: string | null,
  nativeStatus = "completed"
): Promise<any> => {
  const id = String(contract._id ?? contract.id);
  const envelopeId = contract?.docusignEnvelope?.envelopeId || "";
  const signedDoc = await storeSignedCopy(contract, envelopeId);
  const when = signedAt ? new Date(signedAt) : new Date();

  const updated = await Contract.findByIdAndUpdate(
    id,
    {
      $set: {
        docusignStatus: "signed", // canonical (§6.1)
        docusignStatusNative: nativeStatus,
        "docusignEnvelope.signedAt": when,
        signedDate: when,
      },
      $push: { contractDocuments: signedDoc },
    },
    { new: true }
  ).lean();

  await logAudit(req, "CONTRACT_DOCUSIGN_COMPLETED", "Contract", {
    resourceId: id,
    detail: `Contract signing completed (envelope ${envelopeId})`,
    before: { docusignStatus: contract.docusignStatus },
    after: { docusignStatus: "signed", signedAt: when, signedDocumentId: signedDoc._id },
  });
  await addContractContactHistory(req, updated || contract, "Contract signed (DocuSign)", `Envelope ${envelopeId}`);
  return updated;
};

/* ── shared send helper (used by the manual send + the renewal approval) ── */

export interface SigningResult {
  idempotent: boolean;
  envelopeId: string;
  docusignStatus: string;
  contract: any;
}

/**
 * Create (or return) a signing envelope for a contract via the provider seam. Idempotent — a
 * contract already out for signature (or signed) keeps its existing envelope. Retries only a
 * transient outage (SOW 6). Throws DocuSignUnavailableError / DocuSignNotConfiguredError for the
 * caller to map to a response. Reused by both POST /:id/send-for-signature and renewal approval.
 */
export const createSigningEnvelope = async (req: Request, contract: any): Promise<SigningResult> => {
  const id = String(contract._id ?? contract.id);
  const existingEnvelope = contract?.docusignEnvelope?.envelopeId || "";
  const status = contract.docusignStatus;

  // IDEMPOTENCY: never create a second envelope for a contract already sent/signed.
  if (existingEnvelope && (status === "sent" || status === "signed")) {
    return { idempotent: true, envelopeId: existingEnvelope, docusignStatus: status, contract };
  }

  const result = await withDocuSignRetry(() => docusignService.sendForSignature(contract), CONTRACT_DOCUSIGN_RETRY);
  const canonical = mapDocusignStatus(result.status); // native "sent" → canonical "sent"
  const now = new Date();

  const updated = await Contract.findByIdAndUpdate(
    id,
    {
      $set: {
        docusignStatus: canonical,
        docusignStatusNative: result.status,
        docusignEnvelope: { envelopeId: result.envelopeId, sentAt: now, signedAt: null },
      },
    },
    { new: true }
  ).lean();

  await logAudit(req, "CONTRACT_SEND_FOR_SIGNATURE", "Contract", {
    resourceId: id,
    detail: `Contract sent for signature (envelope ${result.envelopeId})`,
    before: { docusignStatus: status || "pending", envelopeId: existingEnvelope || null },
    after: { docusignStatus: canonical, envelopeId: result.envelopeId },
  });
  await addContractContactHistory(req, updated, "Contract sent for signature (DocuSign)", `Envelope ${result.envelopeId}`);

  return { idempotent: false, envelopeId: result.envelopeId, docusignStatus: canonical, contract: updated };
};

/* ── CON 03 — POST /:id/send-for-signature ───────────────────────────── */

export const sendForSignature = async (req: Request, res: Response) => {
  try {
    const id = normalizeId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid contract id" });
    const contract = await Contract.findById(id).lean();
    if (!contract) return res.status(404).json({ message: "Contract not found" });

    let out;
    try {
      out = await createSigningEnvelope(req, contract);
    } catch (err: any) {
      if (err instanceof DocuSignUnavailableError) {
        return res.status(503).json({
          message: "DocuSign is temporarily unavailable; the contract was not sent. Please try again shortly.",
          code: err.code,
          retryable: true,
        });
      }
      if (err instanceof DocuSignNotConfiguredError) {
        return res.status(503).json({ message: err.message, code: err.code, retryable: false, pendingCps: true });
      }
      throw err;
    }

    return res.status(out.idempotent ? 200 : 201).json({
      message: out.idempotent ? "Contract already sent for signature" : "Contract sent for signature",
      idempotent: out.idempotent,
      envelopeId: out.envelopeId,
      docusignStatus: out.docusignStatus,
      contract: out.contract,
    });
  } catch (err: any) {
    console.error("sendForSignature ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to send contract for signature" });
  }
};

/* ── CON 03 — poll cron: GET|POST /cron/docusign-status (CRON_SECRET) ── */

export const docusignStatusCron = async (req: Request, res: Response) => {
  const authHeader = req.headers.authorization;
  const expected = process.env.CRON_SECRET ? `Bearer ${process.env.CRON_SECRET}` : undefined;
  if (!safeEqualSecret(authHeader, expected)) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }

  try {
    // Reconcile only envelopes still out for signature.
    const pending = await Contract.find({ docusignStatus: "sent" }).lean();
    const outstanding = pending.filter((c: any) => c?.docusignEnvelope?.envelopeId);

    let completed = 0;
    let stillPending = 0;
    let errors = 0;

    for (const c of outstanding) {
      const envelopeId = (c as any).docusignEnvelope.envelopeId;
      try {
        const remote = await docusignService.getStatus(envelopeId);
        const canonical = mapDocusignStatus(remote.status); // native → §6.1 canonical
        if (canonical === "signed") {
          await applyCompletion(req, c, remote.signedAt ?? null, remote.status);
          completed++;
        } else if (canonical === "expired") {
          await Contract.findByIdAndUpdate((c as any)._id, {
            $set: { docusignStatus: "expired", docusignStatusNative: remote.status },
          });
          await logAudit(req, "CONTRACT_DOCUSIGN_STATUS", "Contract", {
            resourceId: String((c as any)._id),
            detail: `Contract signing ${remote.status} → expired (envelope ${envelopeId})`,
            before: { docusignStatus: "sent" },
            after: { docusignStatus: "expired", native: remote.status },
          });
        } else {
          stillPending++;
        }
      } catch (err: any) {
        // Provider unavailable / not configured → skip this one and keep reconciling the rest.
        errors++;
      }
    }

    return res.json({ success: true, checked: outstanding.length, completed, stillPending, errors });
  } catch (err: any) {
    console.error("docusignStatusCron ERROR:", err?.message);
    return res.status(500).json({ success: false, error: err?.message });
  }
};

/* ── CON 03 — webhook STUB: POST /webhook/docusign (DocuSign Connect) ── */

/**
 * Scaffold only. Polling (the cron above) is the recommended primary path given the serverless
 * constraints; a DocuSign Connect webhook is OPTIONAL and FLAGGED for Sir/CPS. This endpoint stays
 * inert until DOCUSIGN_WEBHOOK_SECRET is configured — it never processes an unauthenticated event.
 */
export const docusignWebhook = async (req: Request, res: Response) => {
  const secret = process.env.DOCUSIGN_WEBHOOK_SECRET;
  if (!secret) {
    return res.status(200).json({
      received: false,
      processed: false,
      message:
        "DocuSign Connect webhook is not configured (pending CPS). Polling via /api/contracts/cron/docusign-status is the active reconciliation path.",
    });
  }
  // Even once a secret exists, parsing/verifying a live Connect payload is part of the live
  // integration (pending CPS). We acknowledge receipt but do not fabricate processing.
  const provided = req.headers["x-docusign-signature-1"] || req.headers["x-authorization-digest"];
  if (!safeEqualSecret(typeof provided === "string" ? provided : "", secret)) {
    return res.status(401).json({ received: false, processed: false, message: "Invalid webhook signature" });
  }
  return res.status(202).json({
    received: true,
    processed: false,
    message: "DocuSign Connect payload processing is pending the live integration (§10 pt6).",
  });
};
