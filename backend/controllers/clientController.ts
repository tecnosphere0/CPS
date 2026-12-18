/**
 * clientController.ts  -  CPS Client Management
 */

import { Request, Response, NextFunction } from 'express';
import ICB from '../models/ICB.js';
import Federation from '../models/Federation.js';
import PCN from '../models/PCN.js';
import Practice from '../models/Practice.js';
import ContactHistory from '../models/ContactHistory.js';
import User from '../models/User.js';
import RestrictedClinician from '../models/RestrictedClinician.js';
import nodemailer from 'nodemailer';
import crypto from 'crypto';
import { logAudit } from '../middleware/auditLogger.js';
import { normalizeId } from '../lib/ids.js';
import { query } from '../config/db.js';
import { renderMergeFields, stripKnownMergeTokens } from '../lib/mergeFields.js';
import { pcnSpendRollup, parentSpendRollup } from '../lib/spendRollup.js';
import { uploadBufferToStorage } from '../services/storageService.js';
import { mergeAppRecordData, findAppRecordById } from '../config/db.js';
import { enqueueHubSpotJob, isHubSpotSyncEligible } from '../integrations/hubspot/hubspot.sync.js';
import { generatePayloadHash } from '../integrations/hubspot/hubspot.mapping.js';
import { syncClientToXero } from '../lib/xeroSync.js';
import { getActiveContractForClient, getActiveContractsForClients } from './contractController.js';

// §10 pt2 ONE-SOURCE-OF-TRUTH (confirmed 16 Dec): the Module 04 `contracts` store is the ONLY place
// for contract TYPE, DATES and DOCUMENTS. Module 02 (PCN/Practice) no longer persists these — the
// create/update writers strip them below, and the detail reads surface the ACTIVE contract from
// `contracts`. Hourly rate + rate history stay on the client until Module 09 (FLAGGED for Sir).
// A new Practice still reads `contractType` transiently to decide the Direct→ICB hierarchy, but
// does not persist it. Migrated field names:
//   PCN:      contractType, contractStartDate, contractRenewalDate, contractExpiryDate, contractDocuments
//   Practice: contractType, contractSignedDate, contractDocuments
const MIGRATED_PCN_CONTRACT_FIELDS = [
  "contractType", "contractStartDate", "contractRenewalDate", "contractExpiryDate", "contractDocuments",
];
const MIGRATED_PRACTICE_CONTRACT_FIELDS = ["contractType", "contractSignedDate", "contractDocuments"];
const stripKeys = (obj: any, keys: string[]) => { for (const k of keys) if (obj) delete obj[k]; return obj; };

/**
 * §10 pt2 — overlay the ACTIVE contract (from the contracts store) back onto a client record using
 * the ORIGINAL client field names, so list / hierarchy / rate-summary views show the SAME contract
 * info they showed before the fields moved out of Module 02. No columns dropped, no new UI; hourly
 * rate + rate history are untouched (they stay on the client until M09). `view` may be undefined
 * (client has no contract) — then the fields stay as they are (empty).
 */
const overlayClientContractFields = (record: any, view: any): any => {
  if (!record || !view) return record;
  record.contractType        = view.contractType ?? record.contractType ?? "";
  record.contractStartDate   = view.startDate    ?? null;
  record.contractRenewalDate = view.renewalDate  ?? null;
  record.contractExpiryDate  = view.endDate      ?? null;
  record.contractSignedDate  = view.signedDate   ?? null;
  if (Array.isArray(view.documents)) record.contractDocuments = view.documents;
  record.activeContract      = view; // also expose the structured view for newer consumers
  return record;
};

export async function ensureContactIds(entityId: any, entity: any, Model: any, entityType: string) {
  const buckets = ['contacts', 'decisionMakers', 'financeContacts', 'localDecisionMakers'];
  let changed = false;
  const updates: Record<string, any> = {};
  
  for (const b of buckets) {
    if (Array.isArray(entity[b])) {
      const newArray = [...entity[b]];
      let arrayChanged = false;
      newArray.forEach((c: any) => {
        if (!c._id) {
          c._id = crypto.randomUUID();
          arrayChanged = true;
          changed = true;
        } else if (typeof c._id === 'object') {
          c._id = c._id.toString();
          arrayChanged = true;
          changed = true;
        }
      });
      if (arrayChanged) {
        updates[b] = newArray;
      }
    }
  }

  if (changed) {
    try {
      if (Model.modelName) {
         await Model.findByIdAndUpdate(entityId, { $set: updates });
      } else {
         await mergeAppRecordData(Model, entityId.toString(), updates);
      }
      return { ...entity, ...updates };
    } catch (err) {
      console.warn('Failed to persist contact UUIDs:', err);
    }
  }
  return entity;
}

export async function triggerHubSpotSync(entityId: any, Model: any, entityType: string) {
  try {
    let entity;
    if (Model.modelName) {
       entity = await Model.findById(entityId).lean();
    } else {
       entity = await findAppRecordById(Model, entityId.toString());
    }
    if (!entity) return;

    if (!isHubSpotSyncEligible(entity, entityType)) return;
    if (!entity.name && !entity.practiceName) return;

    entity = await ensureContactIds(entityId, entity, Model, entityType);

    const hash = generatePayloadHash(entityId.toString(), entity, entityType);
    const idempotencyKey = `hubspot:${entityType}:${entityId.toString()}:${hash}`;
    await enqueueHubSpotJob('upsert', 'company', entityId.toString(), { entityId: entityId.toString(), entity, entityType }, idempotencyKey);

    const parentKey = `${entityType}:${entityId.toString()}`;
    for (const bucket of ['decisionMakers', 'financeContacts', 'contacts']) {
      for (const c of entity[bucket] || []) {
        if (!c._id) continue;
        const contactIdKey = `hubspot:contact:${c._id.toString()}:${hash}`;
        await enqueueHubSpotJob('upsert', 'contact', c._id.toString(), { contactId: c._id.toString(), contactData: c, parentKey, clientId: entityId.toString(), bucket }, contactIdKey);
      }
    }
  } catch (err: any) {
    console.error('HubSpot trigger error:', err.message);
  }
}

/* ── Helpers ─────────────────────────────────────────────────────── */
// @ts-ignore
const toObjectId = (id) => normalizeId(id);

// @ts-ignore
const validateObjectIdOr400 = (id, label = 'id') => {
  const objectId = toObjectId(id);
  if (!objectId) {
    const error = new Error(`Invalid ${label}`);
    (error as any).statusCode = 400;
    throw error;
  }
  return objectId;
};

// @ts-ignore
const safeJson = (value) => JSON.parse(JSON.stringify(value ?? null));

const formatComplianceGroupDetail = (beforeGroups = [], afterGroups = []) => {
  const beforeText = beforeGroups.length ? beforeGroups.join(", ") : "none";
  const afterText  = afterGroups.length  ? afterGroups.join(", ")  : "none";
  return `Compliance groups changed from [${beforeText}] to [${afterText}]`;
};

/* ══════════════════════════════════════════════════════════════════
     NEW — RATE & CONTRACT HISTORY HELPER
   Detects real changes to hourlyRate / contract dates between the
   pre-update PCN doc (`existing`) and the incoming update (`payload`),
   and mutates `payload` to append new entries to hourlyRateHistory.
   MUST run BEFORE PCN.findByIdAndUpdate(...) inside updatePCN.
══════════════════════════════════════════════════════════════════ */
// §10 pt2 — contract DATES moved to the Module 04 contracts store; only the hourly RATE is still
// tracked on the client (rate history stays until Module 09). FLAGGED for Sir.
const TRACKED_FIELDS = [
  { key: "hourlyRate",           label: "Hourly Rate"    },
];

// @ts-ignore
const trackFieldChanges = (existing, payload, userId) => {
  const newEntries = [];

  for (const { key, label } of TRACKED_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(payload, key)) continue;

    const oldVal = existing[key] ?? null;
    const newVal = payload[key] ?? null;

    // @ts-ignore
    const normalize = (v) => {
      if (v === null || v === undefined || v === "") return null;
      if (key === "hourlyRate") return Number(v);
      return new Date(v).toISOString().split("T")[0];
    };

    const oldNorm = normalize(oldVal);
    const newNorm = normalize(newVal);

    if (oldNorm === newNorm) continue;

    newEntries.push({
      field:      key,
      fieldLabel: label,
      oldValue:   oldVal,
      newValue:   newVal,
      changedAt:  new Date(),
      changedBy:  userId,
    });
  }

  if (newEntries.length > 0) {
    payload.hourlyRateHistory = [
      ...(existing.hourlyRateHistory || []),
      ...newEntries,
    ];
  }

  return newEntries;
};

const normalizeEntityType = (entityType = "") => {
  const normalized = String(entityType).trim().toLowerCase();
  if (normalized === "pcn")        return "PCN";
  if (normalized === "practice")   return "Practice";
  if (normalized === "federation") return "Federation";
  if (normalized === "icb")        return "ICB";
  const error = new Error("Invalid entityType");
  // @ts-ignore
  error.statusCode = 400;
  throw error;
};

// @ts-ignore
const getEntityModelByType = (entityType) => {
  if (entityType === "PCN")        return PCN;
  if (entityType === "Practice")   return Practice;
  if (entityType === "Federation") return Federation;
  if (entityType === "ICB")        return ICB;
  const error = new Error("Invalid entityType");
  // @ts-ignore
  error.statusCode = 400;
  throw error;
};

// @ts-ignore
// §10.2: contacts / decision-makers / finance-contacts live on every client level
// (ICB, Federation, PCN, Practice) with the same shape, so the resolver accepts all four.
const getContactableModel = (entityType) => {
  if (entityType === "ICB")        return ICB;
  if (entityType === "Federation") return Federation;
  if (entityType === "PCN")        return PCN;
  if (entityType === "Practice")   return Practice;
  const error = new Error("entityType must be ICB, Federation, PCN or Practice for this endpoint");
  // @ts-ignore
  error.statusCode = 400;
  throw error;
};

const normalizeComplianceGroup = (payload = {}) => {
  const next = { ...payload };
  if (Object.prototype.hasOwnProperty.call(payload, "complianceGroups")) {
    const complianceGroups = Array.from(
      new Set(
        // @ts-ignore
        (Array.isArray(payload.complianceGroups) ? payload.complianceGroups : [payload.complianceGroups])
          // @ts-ignore
          .map((v) => String(v || "").trim()).filter(Boolean)
      )
    );
    // @ts-ignore
    next.complianceGroups = complianceGroups;
    // @ts-ignore
    next.complianceGroup  = complianceGroups;
    return next;
  }
  if (Object.prototype.hasOwnProperty.call(payload, "complianceGroup")) {
    // @ts-ignore
    const arr = Array.isArray(payload.complianceGroup) ? payload.complianceGroup : [payload.complianceGroup];
    const complianceGroups = Array.from(new Set(arr.map((v: any) => String(v || "").trim()).filter(Boolean)));
    // @ts-ignore
    next.complianceGroup  = complianceGroups;
    // @ts-ignore
    next.complianceGroups = complianceGroups;
  }
  return next;
};

/* ── Email transport ─────────────────────────────────────────────── */
const transporter = nodemailer.createTransport({
  host:   process.env.EMAIL_HOST,
  port:   Number(process.env.EMAIL_PORT) || 587,
  secure: false,
  auth:   { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
});

// @ts-ignore
const recordView = async (Model, id, userId) => {
  try { await Model.findByIdAndUpdate(id, { $push: { viewedBy: { user: userId, viewedAt: new Date() } } }); }
  catch (_) {}
};

/* ══════════════════════════════════════════════════════════════════
   REPORTING ARCHIVE
══════════════════════════════════════════════════════════════════ */

export const getReportingArchive = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const entityType = normalizeEntityType(req.params.entityType);
    const Model      = getContactableModel(entityType);
    const entityId   = validateObjectIdOr400(req.params.entityId, `${entityType} id`);

    const { month, year } = req.query;

    const entity = await Model.findById(entityId)
      .select("name reportingArchive")
      .lean();
    if (!entity) return res.status(404).json({ message: `${entityType} not found` });

    let archive = Array.isArray(entity.reportingArchive) ? entity.reportingArchive : [];

    // @ts-ignore
    if (month) archive = archive.filter((r) => String(r.month) === String(month));
    // @ts-ignore
    if (year)  archive = archive.filter((r) => String(r.year)  === String(year));

    archive = [...archive].sort((a, b) => {
      if (b.year !== a.year) return (b.year || 0) - (a.year || 0);
      return (b.month || 0) - (a.month || 0);
    });

    res.json({ archive, total: archive.length, entityName: entity.name });
  } catch (err) {
    // @ts-ignore
    console.error("getReportingArchive ERROR:", err.message);
    // @ts-ignore
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : "Failed to fetch reporting archive" });
  }
};

export const addToReportingArchive = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const entityType = normalizeEntityType(req.params.entityType);
    const Model      = getContactableModel(entityType);
    const entityId   = validateObjectIdOr400(req.params.entityId, `${entityType} id`);

    const entity = await Model.findById(entityId).lean();
    if (!entity) return res.status(404).json({ message: `${entityType} not found` });

    const { month, year, notes, starred } = req.body;
    if (!month || !year)
      return res.status(400).json({ message: "month and year are required" });

    if (!req.file)
      return res.status(400).json({ message: "A report file is required" });

    const uploaded = await uploadBufferToStorage({
      buffer:      req.file.buffer,
      contentType: req.file.mimetype || "application/octet-stream",
      fileName:    req.file.originalname || "report.pdf",
    });

    const reportEntry = {
      month:      Number(month),
      year:       Number(year),
      reportUrl:  uploaded.publicUrl,
      fileName:   req.file.originalname || "report.pdf",
      uploadedAt: new Date(),
      // @ts-ignore
      uploadedBy: req.user._id,
      notes:      notes?.trim() || "",
      starred:    starred === "true" || starred === true,
    };

    await Model.findByIdAndUpdate(
      entityId,
      { $push: { reportingArchive: reportEntry } },
      { new: true, runValidators: false }
    );

    await ContactHistory.create({
      entityType,
      entityId: entityId,
      type:     "report",
      subject:  `Monthly Report — ${String(month).padStart(2, "0")}/${year}`,
      notes:    notes?.trim() || "",
      date:     new Date(),
      time:     new Date().toTimeString().slice(0, 5),
      starred:  true,
      // @ts-ignore
      createdBy: req.user._id,
    });

    await logAudit(req, "REPORTING_ARCHIVE_ADD", entityType, {
      resourceId: entityId,
      detail:     `Report uploaded: ${reportEntry.fileName} (${month}/${year})`,
      after:      { entityType, entityId, month, year, fileName: reportEntry.fileName },
    });

    res.status(201).json({ message: "Report added to archive", report: reportEntry });
  } catch (err) {
    // @ts-ignore
    console.error("addToReportingArchive ERROR:", err.message);
    // @ts-ignore
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : "Failed to add report" });
  }
};

export const deleteFromReportingArchive = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const entityType = normalizeEntityType(req.params.entityType);
    const Model      = getContactableModel(entityType);
    const entityId   = validateObjectIdOr400(req.params.entityId, `${entityType} id`);
    const { reportId } = req.params;

    const entity = await Model.findById(entityId).lean();
    if (!entity) return res.status(404).json({ message: `${entityType} not found` });

    const before = (entity.reportingArchive || []).length;
    await Model.findByIdAndUpdate(
      entityId,
      { $pull: { reportingArchive: { _id: reportId } } },
      { new: true, runValidators: false }
    );
    const after = await Model.findById(entityId).select("reportingArchive").lean();
    if ((after?.reportingArchive || []).length === before)
      return res.status(404).json({ message: "Report not found in archive" });

    await logAudit(req, "REPORTING_ARCHIVE_DELETE", entityType, {
      resourceId: entityId,
      detail: `Report removed from archive (reportId: ${reportId})`,
      after: { entityType, entityId, reportId },
    });

    res.json({ message: "Report deleted from archive" });
  } catch (err) {
    // @ts-ignore
    console.error("deleteFromReportingArchive ERROR:", err.message);
    // @ts-ignore
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : "Failed to delete report" });
  }
};

/* ══════════════════════════════════════════════════════════════════
   DOCUMENT ACCESS LOG (CLI 05) — "who accessed any document, and when"
   Appends to a documentAccessLog[] array on the client entity's own
   app_records record. DISPLAY/AUDIT metadata only; file storage/serving
   is untouched. Works for ICB / Federation / PCN / Practice.
══════════════════════════════════════════════════════════════════ */

export const logDocumentAccess = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const entityType = normalizeEntityType(req.params.entityType);
    const Model      = getEntityModelByType(entityType);
    const entityId   = validateObjectIdOr400(req.params.entityId, `${entityType} id`);

    const entity = await Model.findById(entityId).lean();
    if (!entity) return res.status(404).json({ message: `${entityType} not found` });

    const documentId = String(req.params.docRef || "").trim();
    if (!documentId) return res.status(400).json({ message: "documentId is required" });
    // @ts-ignore
    const documentName = (req.body?.documentName && String(req.body.documentName).trim()) || "";

    const entry = {
      // @ts-ignore
      user:         req.user._id,
      // @ts-ignore
      userName:     req.user.name || req.user.fullName || "",
      documentId,
      documentName,
      openedAt:     new Date(),
    };

    await Model.findByIdAndUpdate(
      entityId,
      { $push: { documentAccessLog: entry } },
      { new: true, runValidators: false }
    );

    // Best-effort audit; never blocks the open.
    logAudit(req, "DOCUMENT_ACCESS", entityType, {
      resourceId: entityId,
      detail:     `Document opened: ${documentName || documentId}`,
      after:      { entityType, entityId, documentId, documentName },
    }).catch(() => {});

    return res.status(201).json({ message: "Document access logged", entry });
  } catch (err) {
    // @ts-ignore
    return res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : "Failed to log document access" });
  }
};

export const getDocumentAccessLog = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const entityType = normalizeEntityType(req.params.entityType);
    const Model      = getEntityModelByType(entityType);
    const entityId   = validateObjectIdOr400(req.params.entityId, `${entityType} id`);

    const entity = await Model.findById(entityId).lean();
    if (!entity) return res.status(404).json({ message: `${entityType} not found` });

    const documentId = typeof req.query.documentId === "string" ? req.query.documentId.trim() : "";
    // @ts-ignore
    let log = Array.isArray(entity.documentAccessLog) ? [...entity.documentAccessLog] : [];
    if (documentId) log = log.filter((e: any) => String(e.documentId) === documentId);
    // Most recent first.
    log.sort((a: any, b: any) => new Date(b.openedAt).getTime() - new Date(a.openedAt).getTime());

    return res.json({ accessLog: log });
  } catch (err) {
    // @ts-ignore
    return res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : "Failed to fetch document access log" });
  }
};

/* ══════════════════════════════════════════════════════════════════
   DECISION MAKERS
══════════════════════════════════════════════════════════════════ */

export const getDecisionMakers = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const entityType = normalizeEntityType(req.params.entityType);
    const Model      = getContactableModel(entityType);
    const entityId   = validateObjectIdOr400(req.params.entityId, `${entityType} id`);

    const entity = await Model.findById(entityId)
      .select("name decisionMakers")
      .lean();
    if (!entity) return res.status(404).json({ message: `${entityType} not found` });

    res.json({ decisionMakers: entity.decisionMakers || [], entityName: entity.name });
  } catch (err) {
    // @ts-ignore
    console.error("getDecisionMakers ERROR:", err.message);
    // @ts-ignore
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : "Failed to fetch decision makers" });
  }
};

export const updateDecisionMakers = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const entityType = normalizeEntityType(req.params.entityType);
    const Model      = getContactableModel(entityType);
    const entityId   = validateObjectIdOr400(req.params.entityId, `${entityType} id`);

    const { decisionMakers } = req.body;
    if (!Array.isArray(decisionMakers))
      return res.status(400).json({ message: "decisionMakers must be an array" });

    for (const dm of decisionMakers) {
      if (!dm.name?.trim() || !dm.email?.trim())
        return res.status(400).json({ message: "Each decision maker requires at minimum name and email" });
    }

    const entity = await Model.findByIdAndUpdate(
      entityId,
      { decisionMakers },
      { new: true, runValidators: true }
    ).select("name decisionMakers").lean();
    if (!entity) return res.status(404).json({ message: `${entityType} not found` });

    await logAudit(req, "UPDATE_DECISION_MAKERS", entityType, {
      resourceId: entityId,
      detail:     `Decision makers updated for ${entityType} (${decisionMakers.length} entries)`,
      after:      { entityType, entityId, count: decisionMakers.length },
    });

    res.json({ decisionMakers: entity.decisionMakers, entityName: entity.name, message: "Decision makers updated" });
  } catch (err) {
    // @ts-ignore
    console.error("updateDecisionMakers ERROR:", err.message);
    // @ts-ignore
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : "Failed to update decision makers" });
  }
};

/* ══════════════════════════════════════════════════════════════════
   FINANCE CONTACTS
══════════════════════════════════════════════════════════════════ */

export const getFinanceContacts = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const entityType = normalizeEntityType(req.params.entityType);
    const Model      = getContactableModel(entityType);
    const entityId   = validateObjectIdOr400(req.params.entityId, `${entityType} id`);

    const entity = await Model.findById(entityId)
      .select("name financeContacts")
      .lean();
    if (!entity) return res.status(404).json({ message: `${entityType} not found` });

    res.json({ financeContacts: entity.financeContacts || [], entityName: entity.name });
  } catch (err) {
    // @ts-ignore
    console.error("getFinanceContacts ERROR:", err.message);
    // @ts-ignore
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : "Failed to fetch finance contacts" });
  }
};

export const updateFinanceContacts = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const entityType = normalizeEntityType(req.params.entityType);
    const Model      = getContactableModel(entityType);
    const entityId   = validateObjectIdOr400(req.params.entityId, `${entityType} id`);

    const { financeContacts } = req.body;
    if (!Array.isArray(financeContacts))
      return res.status(400).json({ message: "financeContacts must be an array" });

    const entity = await Model.findByIdAndUpdate(
      entityId,
      { financeContacts },
      { new: true, runValidators: true }
    ).select("name financeContacts").lean();
    if (!entity) return res.status(404).json({ message: `${entityType} not found` });

    await logAudit(req, "UPDATE_FINANCE_CONTACTS", entityType, {
      resourceId: entityId,
      detail:     `Finance contacts updated for ${entityType} (${financeContacts.length} entries)`,
      after:      { entityType, entityId, count: financeContacts.length },
    });

    res.json({ financeContacts: entity.financeContacts, entityName: entity.name, message: "Finance contacts updated" });
  } catch (err) {
    // @ts-ignore
    console.error("updateFinanceContacts ERROR:", err.message);
    // @ts-ignore
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : "Failed to update finance contacts" });
  }
};

/* ══════════════════════════════════════════════════════════════════
   CLIENT FACING DATA
══════════════════════════════════════════════════════════════════ */

export const getClientFacingData = async (req: Request, res: Response) => {
  try {
    const pcn = await PCN.findById(req.params.id)
      .populate("activeClinicians", "name role")
      .select("name clientFacingData monthlyMeetings activeClinicians")
      .lean();
    if (!pcn) return res.status(404).json({ message: "PCN not found" });

    const now = new Date();
    const upcomingMeetings = (pcn.monthlyMeetings || [])
      // @ts-ignore
      .filter((m) => m.date && new Date(m.date) >= now)
      // @ts-ignore
      .sort((a, b) => new Date(a.date) - new Date(b.date));

    res.json({
      clientFacingData:  pcn.clientFacingData  || {},
      upcomingMeetings,
      // @ts-ignore
      clinicians:        (pcn.activeClinicians || []).map((c) => ({ _id: c._id, name: c.name, role: c.role })),
      entityName:        pcn.name,
    });
  } catch (err) {
    // @ts-ignore
    console.error("getClientFacingData ERROR:", err.message);
    res.status(500).json({ message: "Failed to fetch client-facing data" });
  }
};

/**
 * §10.6 — internal, staff-facing, READ-ONLY front screen for a PCN/INT.
 * Consolidates the approved default content (identity, monthly meetings,
 * clinician meetings, documents) into one payload. No writes, no external auth.
 *
 * Clinician-meetings gap: there is no dedicated clinician-meetings record type
 * reachable in this module — the front screen surfaces the active-clinician
 * roster plus any legacy clinician-type meetings, and notes the gap rather than
 * inventing data.
 */
export const getPCNFrontScreen = async (req: Request, res: Response) => {
  try {
    const pcn: any = await PCN.findById(req.params.id)
      .populate("activeClinicians", "name role email")
      .populate("icb", "name")
      .populate("federation", "name")
      .select("name isActive priority clientFacingData monthlyMeetings reportingArchive activeClinicians icb federation")
      .lean();
    if (!pcn) return res.status(404).json({ message: "PCN not found" });

    const now = Date.now();
    const meetings = Array.isArray(pcn.monthlyMeetings) ? pcn.monthlyMeetings : [];
    const parse = (d: any) => new Date(d).getTime();

    const upcomingMeetings = meetings
      .filter((m: any) => m?.date && !Number.isNaN(parse(m.date)) && parse(m.date) >= now)
      .sort((a: any, b: any) => parse(a.date) - parse(b.date));
    const recentMeetings = meetings
      .filter((m: any) => m?.date && !Number.isNaN(parse(m.date)) && parse(m.date) < now)
      .sort((a: any, b: any) => parse(b.date) - parse(a.date))
      .slice(0, 5);

    // Legacy clinician-type meetings, if any rows still carry that type.
    const clinicianTypeMeetings = meetings.filter(
      (m: any) => String(m?.type || "").toLowerCase() === "clinician_meeting"
    );
    const clinicians = (pcn.activeClinicians || []).map((c: any) => ({
      _id: c._id, name: c.name, role: c.role, email: c.email,
    }));

    const documents = (Array.isArray(pcn.reportingArchive) ? pcn.reportingArchive : [])
      .slice()
      .sort((a: any, b: any) => (b.year !== a.year ? b.year - a.year : b.month - a.month));

    res.json({
      entity: {
        _id: String(pcn._id),
        id: String(pcn._id),
        name: pcn.name,
        status: pcn.isActive === false ? "Inactive" : "Active",
        priority: pcn.priority || "normal",
        icb: pcn.icb ? { _id: String(pcn.icb._id), name: pcn.icb.name } : null,
        federation: pcn.federation ? { _id: String(pcn.federation._id), name: pcn.federation.name } : null,
      },
      clientFacing: pcn.clientFacingData || {},
      monthlyMeetings: { upcoming: upcomingMeetings, recent: recentMeetings },
      clinicianMeetings: {
        clinicians,
        meetings: clinicianTypeMeetings,
        note: "No dedicated clinician-meetings record type is reachable in this module; showing the active-clinician roster and any legacy clinician-type meetings.",
      },
      documents,
      counts: {
        upcomingMeetings: upcomingMeetings.length,
        clinicians: clinicians.length,
        documents: documents.length,
      },
    });
  } catch (err) {
    // @ts-ignore
    console.error("getPCNFrontScreen ERROR:", err.message);
    res.status(500).json({ message: "Failed to fetch front screen" });
  }
};

export const updateClientFacingData = async (req: Request, res: Response) => {
  try {
    const { showMonthlyMeetings, showClinicianMeetings, publicNotes } = req.body;

    const pcn = await PCN.findByIdAndUpdate(
      req.params.id,
      {
        clientFacingData: {
          ...(showMonthlyMeetings   !== undefined && { showMonthlyMeetings }),
          ...(showClinicianMeetings !== undefined && { showClinicianMeetings }),
          ...(publicNotes           !== undefined && { publicNotes: publicNotes?.trim() || "" }),
          lastUpdated: new Date(),
        },
      },
      { new: true, runValidators: true }
    ).select("name clientFacingData").lean();

    if (!pcn) return res.status(404).json({ message: "PCN not found" });

    await logAudit(req, "UPDATE_CLIENT_FACING", "PCN", {
      // @ts-ignore
      resourceId: req.params.id,
      detail:     `Client-facing data updated for PCN: ${pcn.name}`,
      after:      pcn.clientFacingData,
    });

    res.json({ clientFacingData: pcn.clientFacingData, entityName: pcn.name, message: "Client-facing data updated" });
  } catch (err) {
    // @ts-ignore
    console.error("updateClientFacingData ERROR:", err.message);
    res.status(500).json({ message: "Failed to update client-facing data" });
  }
};

/* ══════════════════════════════════════════════════════════════════
   HIERARCHY
══════════════════════════════════════════════════════════════════ */
/**
 * §10.3: for an ops_manager, surface the clients they own (createdBy === their id)
 * first in list responses. No-op for every other role. Stable (preserves the existing
 * name ordering within the "mine" and "others" partitions).
 */
const sortOwnFirst = <T extends { createdBy?: any }>(arr: T[], req: Request): T[] => {
  // @ts-ignore — req.user populated by verifyToken
  const role = String(req.user?.role || "").toLowerCase().trim();
  // @ts-ignore
  const me = String(req.user?._id || "");
  if (role !== "ops_manager" || !me || !Array.isArray(arr)) return arr;
  const mine = arr.filter((x) => String(x?.createdBy || "") === me);
  const others = arr.filter((x) => String(x?.createdBy || "") !== me);
  return [...mine, ...others];
};

export const getHierarchy = async (req: Request, res: Response) => {
  try {
    const [icbs, federationsRaw, pcnsRaw, practices] = await Promise.all([
      ICB.find({ isActive: true }).sort({ name: 1 }).lean(),
      Federation.find({ isActive: true }).sort({ name: 1 }).lean(),
      PCN.find({ isActive: true }).sort({ name: 1 }).lean(),
      Practice.find({ isActive: true })
        .select("name odsCode pcn isActive contractType fte")
        .sort({ name: 1 }).lean(),
    ]);

    // §10 pt2 — practice contractType now lives in the contracts store; overlay each practice's
    // active contract so the hierarchy shows the same contract type as before.
    const hierPracticeContracts = await getActiveContractsForClients("Practice", practices.map((p: any) => String(p._id)));
    for (const p of practices) overlayClientContractFields(p, hierPracticeContracts.get(String(p._id)));

    const fedMapById   = {};
    const fedMapByName = {};
    for (const f of federationsRaw) {
      // @ts-ignore
      fedMapById[String(f._id)]                     = f;
      // @ts-ignore
      fedMapByName[f.name.trim().toLowerCase()]     = f;
    }

    const practicesByPCN = {};
    for (const pr of practices) {
      const key = String(pr.pcn);
      // @ts-ignore
      if (!practicesByPCN[key]) practicesByPCN[key] = [];
      // @ts-ignore
      practicesByPCN[key].push(pr);
    }

    const pcnsByICB = {};
    for (const pcn of pcnsRaw) {
      const icbKey = String(pcn.icb?._id || pcn.icb);
      if (!icbKey || icbKey === "null" || icbKey === "undefined") continue;
      let federation = null;
      const fedField = pcn.federation;
      if (fedField) {
        if (typeof fedField === "string") {
          // @ts-ignore
          federation = /^[0-9a-fA-F]{24}$/.test(fedField) ? fedMapById[fedField] : fedMapByName[fedField.trim().toLowerCase()];
        } else if (fedField._id) {
          // @ts-ignore
          federation = fedMapById[String(fedField._id)];
        }
      }
      // @ts-ignore
      if (!pcnsByICB[icbKey]) pcnsByICB[icbKey] = [];
      // @ts-ignore
      pcnsByICB[icbKey].push({ ...pcn, federation: federation || null, practices: practicesByPCN[String(pcn._id)] || [] });
    }

    // @ts-ignore
    const tree = icbs.map(icb => ({
      ...icb,
      // @ts-ignore
      federations: federationsRaw.filter(f => String(f.icb) === String(icb._id)),
      // @ts-ignore
      pcns:        pcnsByICB[String(icb._id)] || [],
    }));

    res.json({ tree, counts: { icbs: icbs.length, federations: federationsRaw.length, pcns: pcnsRaw.length, practices: practices.length } });
  } catch (err) {
    // @ts-ignore
    console.error("getHierarchy ERROR:", err.message, err.stack);
    // @ts-ignore
    res.status(500).json({ message: "Failed to load hierarchy" });
  }
};

/* ══════════════════════════════════════════════════════════════════
   getPCNs — BUG FIX: federation fallback
══════════════════════════════════════════════════════════════════ */
export const getPCNs = async (req: Request, res: Response) => {
  try {
    const filter = { isActive: true };
    // @ts-ignore
    if (req.query.icb)        filter.icb        = req.query.icb;
    // @ts-ignore
    if (req.query.federation) filter.federation = req.query.federation;

    const pcnsRaw = await PCN.find(filter)
      .populate("icb", "name region code")
      .populate("complianceGroup",  "name")
      .populate("complianceGroups", "name")
      .sort({ name: 1 }).lean();

    const federations = await Federation.find({ isActive: true }).select("name type icb").lean();
    const fedMapById  = {};
    const fedMapByName= {};
    for (const f of federations) {
      // @ts-ignore
      fedMapById[String(f._id)]                 = f;
      // @ts-ignore
      fedMapByName[f.name.trim().toLowerCase()] = f;
    }

    // @ts-ignore
    const pcns = pcnsRaw.map(pcn => {
      let resolvedFederation = null;
      const fedField = pcn.federation;

      if (fedField) {
        if (typeof fedField === "string") {
          resolvedFederation = /^[0-9a-fA-F]{24}$/.test(fedField)
            // @ts-ignore
            ? fedMapById[fedField]
            // @ts-ignore
            : fedMapByName[fedField.trim().toLowerCase()];
        } else if (typeof fedField === "object") {
          const fid = fedField._id || fedField.id;
          // @ts-ignore
          if (fid) resolvedFederation = fedMapById[String(fid)];
        }
      }

      const federation = resolvedFederation || (
        fedField && typeof fedField === "object" && fedField.name ? fedField : null
      );

      return { ...pcn, federation };
    });

    // §10 pt2 — contract type/dates now live in the contracts store; overlay each PCN's active
    // contract so the list shows the same contract info as before.
    const pcnContracts = await getActiveContractsForClients("PCN", pcns.map((p: any) => String(p._id)));
    for (const p of pcns) overlayClientContractFields(p, pcnContracts.get(String(p._id)));

    res.json({ pcns: sortOwnFirst(pcns, req) });
  } catch (err) {
    // @ts-ignore
    console.error("getPCNs ERROR:", err.message);
    res.status(500).json({ message: "Failed to fetch PCNs" });
  }
};

/* ── ICB CRUD ─────────────────────────────────────────────────────── */
export const getICBs = async (req: Request, res: Response) => {
  try {
    const icbs = await ICB.find({ isActive: true }).sort({ name: 1 }).lean();
    res.json({ icbs: sortOwnFirst(icbs, req) });
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch ICBs" });
  }
};

export const getICBById = async (req: Request, res: Response) => {
  try {
    const icb = await ICB.findById(req.params.id).lean();
    if (!icb) return res.status(404).json({ message: "ICB not found" });

    const [federations, pcnsRaw, directPractices] = await Promise.all([
      Federation.find({ icb: req.params.id, isActive: true }).select("name type notes").sort({ name: 1 }).lean(),
      PCN.find({ icb: req.params.id, isActive: true })
        .populate("federation", "name type")
        .select("name contractType hourlyRate annualSpend contractStartDate federation xeroCode")
        .sort({ name: 1 }).lean(),
      // §10.1: Direct practices attach straight to the ICB (no PCN parent).
      Practice.find({ icb: req.params.id, isActive: true })
        .select("name odsCode fte contractType annualSpend pcn icb").lean(),
    ]);

    // §10 pt2 — contract type/dates live in the contracts store; overlay the active contract onto
    // the PCNs and direct practices so the ICB view shows the same contract info as before.
    const icbPcnContracts = await getActiveContractsForClients("PCN", pcnsRaw.map((p: any) => String(p._id)));
    for (const p of pcnsRaw) overlayClientContractFields(p, icbPcnContracts.get(String(p._id)));
    const icbDirectContracts = await getActiveContractsForClients("Practice", directPractices.map((p: any) => String(p._id)));
    for (const p of directPractices) overlayClientContractFields(p, icbDirectContracts.get(String(p._id)));

    const practicesByPCN: Record<string, any[]> = {};
    if (pcnsRaw.length > 0) {
      // @ts-ignore
      const allPractices = await Practice.find({ pcn: { $in: pcnsRaw.map(p => p._id) }, isActive: true })
        .select("name odsCode fte contractType annualSpend pcn").lean();
      const nestedContracts = await getActiveContractsForClients("Practice", allPractices.map((p: any) => String(p._id)));
      for (const p of allPractices) overlayClientContractFields(p, nestedContracts.get(String(p._id)));
      for (const pr of allPractices) {
        const key = String(pr.pcn);
        if (!practicesByPCN[key]) practicesByPCN[key] = [];
        practicesByPCN[key].push(pr);
      }
    }

    const pcns = pcnsRaw.map((pcn: any) => {
      const practices = practicesByPCN[String(pcn._id)] || [];
      return { ...pcn, practices, spendRollup: pcnSpendRollup(pcn, practices) };
    });

    // Direct practices = those linked to the ICB with no PCN parent (avoid double-count).
    const directOnly = directPractices.filter((p: any) => !p.pcn);
    // §10.1 rule (b): ICB roll-up = Σ PCN totals + Σ Direct practices (computed, not stored).
    const spendRollup = parentSpendRollup(pcns.map((p: any) => p.spendRollup), directOnly);

    res.json({ icb: { ...icb, federations, pcns, directPractices: directOnly, spendRollup } });
  } catch (err) {
    // @ts-ignore
    console.error("getICBById ERROR:", err.message);
    res.status(500).json({ message: "Failed to fetch ICB" });
  }
};

export const createICB = async (req: Request, res: Response) => {
  try {
    const { name, region, code, notes } = req.body;
    if (!name?.trim()) return res.status(400).json({ message: "ICB name is required" });
    // @ts-ignore
    const icb = await ICB.create({ name: name.trim(), region: region || "", code: code || "", notes: notes || "", createdBy: req.user._id });
    res.status(201).json({ icb, message: "ICB created successfully" });
  } catch (err) {
    // @ts-ignore
    if (err.code === 11000) return res.status(409).json({ message: "An ICB with this name already exists" });
    res.status(500).json({ message: "Failed to create ICB" });
  }
};

export const updateICB = async (req: Request, res: Response) => {
  try {
    // Persist only the fields actually sent, so a contacts-only update doesn't blank
    // name/region/code. §10.2: contacts / decisionMakers / financeContacts included.
    const update: Record<string, any> = {};
    for (const f of ["name", "region", "code", "notes", "isActive", "website", "status", "contacts", "decisionMakers", "financeContacts"]) {
      if (Object.prototype.hasOwnProperty.call(req.body, f)) update[f] = (req.body as any)[f];
    }
    // AUTH 09 (review F6): capture the pre-edit state so the audit row carries before/after.
    const beforeIcb = await ICB.findById(req.params.id).lean();
    if (!beforeIcb) return res.status(404).json({ message: "ICB not found" });
    const icb = await ICB.findByIdAndUpdate(req.params.id, update, { new: true, runValidators: true });
    if (!icb) return res.status(404).json({ message: "ICB not found" });
    await logAudit(req, "UPDATE_ICB", "ICB", {
      resourceId: String(req.params.id),
      detail:     `ICB updated (${Object.keys(update).join(", ") || "no fields"})`,
      before:     safeJson(beforeIcb),
      after:      safeJson(icb),
    });
    res.json({ icb, message: "ICB updated" });
  } catch (err) {
    res.status(500).json({ message: "Failed to update ICB" });
  }
};

export const deleteICB = async (req: Request, res: Response) => {
  try {
    const [pcnCount, fedCount] = await Promise.all([
      PCN.countDocuments({ icb: req.params.id, isActive: true }),
      Federation.countDocuments({ icb: req.params.id, isActive: true }),
    ]);
    if (pcnCount > 0 || fedCount > 0)
      return res.status(409).json({ message: `Cannot delete — ${pcnCount} active PCN(s) and ${fedCount} federation(s) are linked` });
    await ICB.findByIdAndUpdate(req.params.id, { isActive: false });
    res.json({ message: "ICB deleted" });
  } catch (err) {
    res.status(500).json({ message: "Failed to delete ICB" });
  }
};

/* ── Federation CRUD ──────────────────────────────────────────────── */
export const getFederations = async (req: Request, res: Response) => {
  try {
    const filter = { isActive: true };
    // @ts-ignore
    if (req.query.icb) filter.icb = req.query.icb;
    const federations = await Federation.find(filter).populate("icb", "name region").sort({ name: 1 }).lean();

    // §10.1 rule (b): Federation roll-up = Σ its PCNs' totals (PCN own spend + its practices).
    if (federations.length > 0) {
      // @ts-ignore
      const fedIds = federations.map((f) => f._id);
      const pcns = await PCN.find({ federation: { $in: fedIds }, isActive: true })
        .select("annualSpend federation").lean();
      const practicesByPCN: Record<string, any[]> = {};
      if (pcns.length > 0) {
        // @ts-ignore
        const practices = await Practice.find({ pcn: { $in: pcns.map((p) => p._id) }, isActive: true })
          .select("annualSpend pcn").lean();
        for (const pr of practices) {
          const key = String(pr.pcn);
          (practicesByPCN[key] ||= []).push(pr);
        }
      }
      const rollupByFed: Record<string, number> = {};
      for (const pcn of pcns) {
        const total = pcnSpendRollup(pcn, practicesByPCN[String(pcn._id)] || []);
        const fedKey = String(pcn.federation || "");
        rollupByFed[fedKey] = (rollupByFed[fedKey] || 0) + total;
      }
      for (const f of federations) {
        // @ts-ignore
        f.spendRollup = rollupByFed[String(f._id)] || 0;
      }
    }

    res.json({ federations: sortOwnFirst(federations, req) });
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch federations" });
  }
};

export const createFederation = async (req: Request, res: Response) => {
  try {
    const { name, icb, type, notes } = req.body;
    if (!name?.trim()) return res.status(400).json({ message: "Federation name is required" });
    // @ts-ignore
    const fed = await Federation.create({ name: name.trim(), ...(icb && { icb }), type: type || "federation", notes: notes || "", createdBy: req.user._id });
    const populated = await fed.populate("icb", "name");
    res.status(201).json({ federation: populated, message: "Federation created" });
  } catch (err) {
    res.status(500).json({ message: "Failed to create federation" });
  }
};

export const updateFederation = async (req: Request, res: Response) => {
  try {
    // AUTH 09 (review F6): capture the pre-edit state so the audit row carries before/after.
    const beforeFed = await Federation.findById(req.params.id).lean();
    if (!beforeFed) return res.status(404).json({ message: "Federation not found" });
    const fed = await Federation.findByIdAndUpdate(req.params.id, req.body, { new: true, runValidators: true }).populate("icb", "name");
    if (!fed) return res.status(404).json({ message: "Federation not found" });
    await logAudit(req, "UPDATE_FEDERATION", "Federation", {
      resourceId: String(req.params.id),
      detail:     `Federation updated (${Object.keys(req.body || {}).join(", ") || "no fields"})`,
      before:     safeJson(beforeFed),
      after:      safeJson(fed),
    });
    res.json({ federation: fed, message: "Federation updated" });
  } catch (err) {
    res.status(500).json({ message: "Failed to update federation" });
  }
};

export const deleteFederation = async (req: Request, res: Response) => {
  try {
    const pcnCount = await PCN.countDocuments({ federation: req.params.id, isActive: true });
    if (pcnCount > 0) return res.status(409).json({ message: `Cannot delete — ${pcnCount} active PCN(s) are linked` });
    await Federation.findByIdAndUpdate(req.params.id, { isActive: false });
    res.json({ message: "Federation deleted" });
  } catch (err) {
    res.status(500).json({ message: "Failed to delete federation" });
  }
};

/* ══════════════════════════════════════════════════════════════════
   PCN CRUD
══════════════════════════════════════════════════════════════════ */

export const getPCNById = async (req: Request, res: Response) => {
  try {
    const pcn = await PCN.findById(req.params.id)
      .populate("icb", "name region code")
      .populate("federation", "name type")
      .populate({
        path:   "complianceGroups",
        select: "name active displayOrder documents",
        populate: { path: "documents", select: "name mandatory expirable displayOrder defaultExpiryDays defaultReminderDays active" },
      })
      .populate({
        path:   "complianceGroup",
        select: "name active displayOrder documents",
        populate: { path: "documents", select: "name mandatory expirable displayOrder defaultExpiryDays defaultReminderDays active" },
      })
      .populate("activeClinicians",    "name role")
      .populate("restrictedClinicians","name email role")
      .lean();
    if (!pcn) return res.status(404).json({ message: "PCN not found" });

    if (Array.isArray(pcn.reportingArchive)) {
      pcn.reportingArchive = [...pcn.reportingArchive]
        .sort((a, b) => {
          if (b.year !== a.year) return (b.year || 0) - (a.year || 0);
          return (b.month || 0) - (a.month || 0);
        })
        .slice(0, 3);
    }

    const practices = await Practice.find({ pcn: pcn._id, isActive: true })
      .select("name odsCode address city postcode fte contractType annualSpend systemAccessNotes isActive linkedClinicians ndaSigned dsaSigned mouReceived welcomePackSent mobilisationPlanSent templateInstalled reportsImported")
      .lean();
    pcn.practices = practices;
    // §10.1 rule (b): computed read-time roll-up = PCN's own typed spend + Σ practices.
    (pcn as any).spendRollup = pcnSpendRollup(pcn, practices);

    // §10 pt2 — surface the ACTIVE contract (type/dates/documents) from the contracts store, not
    // from the PCN record (those fields are no longer written on the client).
    (pcn as any).activeContract = await getActiveContractForClient("PCN", String(pcn._id));

    // @ts-ignore
    recordView(PCN, req.params.id, req.user._id);
    res.json({ pcn });
  } catch (err) {
    // @ts-ignore
    console.error("getPCNById ERROR:", err.message, err.stack);
    // @ts-ignore
    res.status(500).json({ message: "Failed to fetch PCN" });
  }
};

export const createPCN = async (req: Request, res: Response) => {
  try {
    delete req.body.hubspotSyncEnabled;
      delete req.body.approvalStatus;
      const { name, icb, federation, decisionMakers, financeContacts, tags, priority, clientFacingData } = req.body;
    if (!name?.trim()) return res.status(400).json({ message: "PCN name is required" });

    // CLI 01 (review F7): a PCN may only reference an ICB / Federation that actually exists.
    // Reject an unknown parent id with 400 instead of silently creating a dangling reference.
    const refExists = async (Model: any, id: string): Promise<boolean> => {
      try {
        const doc = await Model.findById(id).lean();
        return !!doc;
      } catch {
        return false;
      }
    };
    if (federation && !(await refExists(Federation, String(federation)))) {
      return res.status(400).json({ message: "Referenced federation does not exist" });
    }
    if (icb && !(await refExists(ICB, String(icb)))) {
      return res.status(400).json({ message: "Referenced ICB does not exist" });
    }

    const payload = normalizeComplianceGroup({
      ...req.body,
      decisionMakers:  decisionMakers  || [],
      financeContacts: financeContacts || [],
      tags:            Array.isArray(tags) ? tags : [],
      priority:        priority        || "normal",
      clientFacingData: clientFacingData || {},
    });
    // §10 pt2 — contract type/dates/documents live in the contracts store, never on the PCN record.
    stripKeys(payload, MIGRATED_PCN_CONTRACT_FIELDS);

    // @ts-ignore
    const pcn = await PCN.create({ ...payload, name: name.trim(), createdBy: req.user._id, hubspotSyncEnabled: true });
    const populated = await PCN.findById(pcn._id)
      .populate("icb", "name")
      .populate("federation", "name type")
      .populate("complianceGroup",  "name")
      .populate("complianceGroups", "name")
      .lean();

    await logAudit(req, "CREATE_CLIENT", "PCN", {
      resourceId: pcn._id, detail: `PCN created: ${pcn.name}`, after: safeJson(populated),
    });
    
    const email = req.body.financeContacts?.[0]?.email || req.body.contacts?.[0]?.email || req.body.decisionMakers?.[0]?.email;
    syncClientToXero(pcn._id, pcn.name, false, email).catch(e => console.error("Xero PCN sync failed:", e));
      triggerHubSpotSync(pcn._id, PCN, "pcn");
    
    res.status(201).json({ pcn: populated, message: "PCN created" });
  } catch (err) {
    // @ts-ignore
    console.error("createPCN ERROR:", err.message);
    // @ts-ignore
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : "Failed to create PCN" });
  }
};

export const updatePCN = async (req: Request, res: Response) => {
  try {
    validateObjectIdOr400(req.params.id, "PCN id");
    const existing = await PCN.findById(req.params.id)
      .populate("icb", "name region")
      .populate("federation", "name type")
      .populate("complianceGroup",  "name")
      .populate("complianceGroups", "name")
      .lean();
    if (!existing) return res.status(404).json({ message: "PCN not found" });

    delete req.body.hubspotSyncEnabled;
      let payload = normalizeComplianceGroup(req.body);

    if (
      Object.prototype.hasOwnProperty.call(payload, "complianceGroups") ||
      Object.prototype.hasOwnProperty.call(payload, "complianceGroup")
    ) {
      const previousGroups = [
        // @ts-ignore
        ...(existing.complianceGroups || []).map((g) => String(g)),
        ...(!(existing.complianceGroups || []).length && existing.complianceGroup ? [String(existing.complianceGroup)] : []),
      ].sort();
      const nextGroups = [
        // @ts-ignore
        ...(payload.complianceGroups || []).map((g) => String(g)),
        // @ts-ignore
        ...(!(payload.complianceGroups || []).length && payload.complianceGroup ? [String(payload.complianceGroup)] : []),
      ].sort();
      // @ts-ignore
      if (JSON.stringify(previousGroups) !== JSON.stringify(nextGroups)) payload.groupDocuments = [];
    }

    const selectiveMerge = {};
    if (Object.prototype.hasOwnProperty.call(req.body, "decisionMakers"))
      // @ts-ignore
      selectiveMerge.decisionMakers  = req.body.decisionMakers  || [];
    if (Object.prototype.hasOwnProperty.call(req.body, "financeContacts"))
      // @ts-ignore
      selectiveMerge.financeContacts = req.body.financeContacts || [];
    if (Object.prototype.hasOwnProperty.call(req.body, "tags"))
      // @ts-ignore
      selectiveMerge.tags            = Array.isArray(req.body.tags) ? req.body.tags : [];
    if (Object.prototype.hasOwnProperty.call(req.body, "priority"))
      // @ts-ignore
      selectiveMerge.priority        = req.body.priority || "normal";
    if (Object.prototype.hasOwnProperty.call(req.body, "clientFacingData"))
      // @ts-ignore
      selectiveMerge.clientFacingData = { ...(req.body.clientFacingData || {}), lastUpdated: new Date() };

    payload = { ...payload, ...selectiveMerge };

    // §10 pt2 — contract type/dates/documents are owned by the contracts store; never persist them
    // on the PCN record (the detail read surfaces the active contract from `contracts`).
    stripKeys(payload, MIGRATED_PCN_CONTRACT_FIELDS);

    //   Rate change tracking (hourly rate stays on the client until M09; dates moved to contracts)
    // @ts-ignore
    trackFieldChanges(existing, payload, req.user._id);

    const pcn = await PCN.findByIdAndUpdate(req.params.id, payload, { new: true, runValidators: true })
      .populate("icb", "name region")
      .populate("federation", "name type")
      .populate("complianceGroup",  "name")
      .populate("complianceGroups", "name")
      .lean();

    const beforeGroups = (existing.complianceGroups?.length ? existing.complianceGroups : (existing.complianceGroup ? [existing.complianceGroup] : []))
      // @ts-ignore
      .map((g) => g?.name).filter(Boolean);
    const afterGroups  = (pcn.complianceGroups?.length ? pcn.complianceGroups : (pcn.complianceGroup ? [pcn.complianceGroup] : []))
      // @ts-ignore
      .map((g) => g?.name).filter(Boolean);

    await logAudit(req, "UPDATE_CLIENT", "PCN", {
      resourceId: pcn._id,
      detail: beforeGroups.join("|") !== afterGroups.join("|")
        ? formatComplianceGroupDetail(beforeGroups, afterGroups)
        : `PCN updated: ${pcn.name}`,
      before: safeJson(existing),
      after:  safeJson(pcn),
    });
    triggerHubSpotSync(pcn._id, PCN, "pcn");
    res.json({ pcn, message: "PCN updated" });
  } catch (err) {
    // @ts-ignore
    console.error("updatePCN ERROR:", err.message);
    // @ts-ignore
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : "Failed to update PCN" });
  }
};

export const deletePCN = async (req: Request, res: Response) => {
  try {
    validateObjectIdOr400(req.params.id, "PCN id");
    const practiceCount = await Practice.countDocuments({ pcn: req.params.id, isActive: true });
    if (practiceCount > 0)
      return res.status(409).json({ message: `Cannot delete — ${practiceCount} active practice(s) are linked` });
    const existing = await PCN.findById(req.params.id).lean();
    await PCN.findByIdAndUpdate(req.params.id, { isActive: false });
    if (existing) {
      await logAudit(req, "DELETE_CLIENT", "PCN", {
        resourceId: existing._id, detail: `PCN soft-deleted: ${existing.name}`,
        before: safeJson(existing), after: { isActive: false },
      });
    }
    res.json({ message: "PCN deleted" });
  } catch (err) {
    // @ts-ignore
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : "Failed to delete PCN" });
  }
};

/**
 * CLN 12 (review F4): bridge the M02 "Restricted" tab to Module 03.
 *
 * The tab stores a JSON array of USER ids on the PCN/Practice document, but M03 derives
 * `isRestricted` from RestrictedClinician child rows keyed by CLINICIAN id. Without this
 * sync the two stores never intersect and an M02 restriction never reaches M03.
 *
 * This reconciles RestrictedClinician rows marked source="client-management" for the given
 * entity: it upserts an active row for each listed user that resolves to a linked clinician,
 * and deactivates rows for clinicians dropped from the list. It only touches rows it owns
 * (source="client-management"), so a manual M03 restriction is never lifted here.
 *
 * Returns the list of USER ids that could NOT be mapped to a clinician profile (unlinked
 * users), so the caller can surface that edge — such users cannot be represented in M03.
 */
const resolveClinicianIdForUserId = async (userOrClinicianId: string): Promise<string | null> => {
  const uid = String(userOrClinicianId || "").trim();
  if (!uid) return null;
  // 1. A Clinician whose profile is linked to this User id.
  try {
    const r = await query(
      `SELECT id FROM app_records
         WHERE model = 'Clinician'
           AND (data->>'user' = $1 OR data->>'userId' = $1)
         LIMIT 1`,
      [uid]
    );
    if (r.rows[0]?.id) return String(r.rows[0].id);
  } catch (_) { /* best-effort */ }
  // 2. The id may already BE a clinician record id (some callers pass clinician ids directly).
  try {
    const c = await query(
      `SELECT id FROM app_records WHERE model = 'Clinician' AND id = $1 LIMIT 1`,
      [uid]
    );
    if (c.rows[0]?.id) return String(c.rows[0].id);
  } catch (_) { /* best-effort */ }
  return null;
};

const syncEntityRestrictionsToM03 = async (
  req: Request,
  entityType: "pcn" | "practice",
  entityId: string,
  listedIds: string[]
): Promise<{ linked: string[]; unlinked: string[] }> => {
  const linked = new Set<string>();
  const unlinked: string[] = [];
  for (const raw of listedIds) {
    const cid = await resolveClinicianIdForUserId(String(raw));
    if (cid) linked.add(cid);
    else if (String(raw || "").trim()) unlinked.push(String(raw));
  }

  // Only rows this sync owns for THIS entity — never the manual M03 restrictions.
  const ownedRows: any[] = await (RestrictedClinician as any)
    .find({ entityType, entityId, isActive: true, source: "client-management" })
    .lean();
  const ownedByClinician = new Map<string, any>();
  for (const row of ownedRows) ownedByClinician.set(String(row.clinician), row);

  // Upsert: ensure each listed, resolvable clinician has an active client-management row.
  for (const cid of linked) {
    if (ownedByClinician.has(cid)) continue;
    await (RestrictedClinician as any).create({
      clinician:  cid,
      entityType,
      entityId,
      reason:     "Restricted via client management",
      source:     "client-management",
      addedBy:    (req as any).user?._id || null,
      addedAt:    new Date().toISOString(),
      isActive:   true,
    });
  }

  // Deactivate: client-management rows for clinicians no longer in the list (lifting reaches M03).
  for (const [cid, row] of ownedByClinician) {
    if (linked.has(cid)) continue;
    await (RestrictedClinician as any).findByIdAndUpdate(
      row._id,
      {
        isActive:     false,
        removedAt:    new Date().toISOString(),
        removedBy:    (req as any).user?._id || null,
        removeReason: "Lifted via client management",
      },
      { new: true }
    );
  }

  return { linked: [...linked], unlinked };
};

export const updateRestrictedClinicians = async (req: Request, res: Response) => {
  try {
    const { clinicianIds } = req.body;
    if (!Array.isArray(clinicianIds)) return res.status(400).json({ message: "clinicianIds must be an array" });
    // AUTH 09 (review F6): capture the restricted list before the change for before/after auditing.
    const beforePcn = await PCN.findById(req.params.id).select("restrictedClinicians").lean();
    if (!beforePcn) return res.status(404).json({ message: "PCN not found" });
    const pcn = await PCN.findByIdAndUpdate(req.params.id, { restrictedClinicians: clinicianIds }, { new: true })
      .populate("restrictedClinicians", "name email role");
    if (!pcn) return res.status(404).json({ message: "PCN not found" });
    // CLN 12 (review F4): propagate the restriction to Module 03.
    const sync = await syncEntityRestrictionsToM03(req, "pcn", String(req.params.id), clinicianIds.map((x: any) => String(x)));
    await logAudit(req, "UPDATE_RESTRICTED_CLINICIANS", "PCN", {
      resourceId: String(req.params.id),
      detail:     `PCN restricted-clinician list updated (${clinicianIds.length} entries)`,
      before:     { restrictedClinicians: (beforePcn.restrictedClinicians || []).map((x: any) => String(x)) },
      after:      { restrictedClinicians: clinicianIds.map((x: any) => String(x)) },
    });
    res.json({ pcn, message: "Restricted clinicians updated", restrictionSync: sync });
  } catch (err) {
    res.status(500).json({ message: "Failed to update restricted clinicians" });
  }
};

/* ── Monthly Meetings + Rollup ───────────────────────────────────── */
export const getMonthlyMeetings = async (req: Request, res: Response) => {
  try {
    const pcn = await PCN.findById(req.params.id).select("monthlyMeetings name").lean();
    if (!pcn) return res.status(404).json({ message: "PCN not found" });
    res.json({ meetings: pcn.monthlyMeetings || [], pcnName: pcn.name });
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch meetings" });
  }
};

export const upsertMonthlyMeeting = async (req: Request, res: Response) => {
  try {
    const { month, date, type, attendees, notes, status } = req.body;
    if (!month) return res.status(400).json({ message: "Month is required" });
    const pcn = await PCN.findById(req.params.id);
    if (!pcn) return res.status(404).json({ message: "PCN not found" });
    const meetings = Array.isArray(pcn.monthlyMeetings) ? [...pcn.monthlyMeetings] : [];
    const idx = meetings.findIndex(m => m.month === month && m.type === type);
    if (idx > -1) { Object.assign(meetings[idx], { date, attendees, notes, status }); }
    else { meetings.push({ month, date, type, attendees, notes, status }); }
    await PCN.findByIdAndUpdate(req.params.id, { monthlyMeetings: meetings });
    res.json({ meetings, message: "Meeting saved" });
  } catch (err) {
    res.status(500).json({ message: "Failed to save meeting" });
  }
};

/**
 * §10.10 meetings tracker — lists PCNs with their meeting status so the team can
 * see, at a glance, which clients have NO meeting booked. Meetings live only at
 * the PCN level (the only level with a meeting store), so the tracker is PCN-scoped.
 *  - booked      → has an upcoming meeting (date in the future, not cancelled)
 *  - not-booked  → no upcoming meeting
 *  - noMeeting   → the explicit "no meeting booked" flag (inverse of booked)
 * Optional ?status=booked|not-booked filters the list. ops_manager owned-first.
 */
const EXCLUDED_MEETING_STATUSES = new Set(["cancelled", "not_booked"]);

export const getMeetingTracker = async (req: Request, res: Response) => {
  try {
    const pcns = await PCN.find({ isActive: true })
      .select("name monthlyMeetings createdBy icb federation")
      .sort({ name: 1 })
      .lean();

    const now = Date.now();

    const rows = pcns.map((p: any) => {
      const meetings = Array.isArray(p.monthlyMeetings) ? p.monthlyMeetings : [];
      const upcoming = meetings
        .filter((m: any) => {
          const t = new Date(m?.date).getTime();
          const status = String(m?.status || "").toLowerCase();
          return !Number.isNaN(t) && t >= now && !EXCLUDED_MEETING_STATUSES.has(status);
        })
        .sort((a: any, b: any) => new Date(a.date).getTime() - new Date(b.date).getTime());

      const next = upcoming[0] || null;
      const booked = !!next;

      return {
        _id: String(p._id),
        id: String(p._id),
        name: p.name,
        createdBy: p.createdBy ?? null,
        booked,
        noMeeting: !booked,
        totalMeetings: meetings.length,
        nextMeeting: next
          ? { date: next.date, type: next.type || "other", status: next.status || null }
          : null,
      };
    });

    const summary = {
      total: rows.length,
      booked: rows.filter((r: any) => r.booked).length,
      notBooked: rows.filter((r: any) => !r.booked).length,
    };

    // @ts-ignore — req.query validated by meetingTrackerQuerySchema
    const filter = String(req.query.status || "").toLowerCase();
    let clients = rows;
    if (filter === "booked") clients = rows.filter((r: any) => r.booked);
    else if (filter === "not-booked") clients = rows.filter((r: any) => !r.booked);

    res.json({ clients: sortOwnFirst(clients, req), summary });
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch meetings tracker" });
  }
};

export const getPCNRollup = async (req: Request, res: Response) => {
  try {
    const pcn = await PCN.findById(req.params.id).populate("icb", "name region").populate("federation", "name type").lean();
    if (!pcn) return res.status(404).json({ message: "PCN not found" });
    const practices    = await Practice.find({ pcn: req.params.id, isActive: true }).lean();
    const complianceKeys = ["ndaSigned","dsaSigned","mouReceived","welcomePackSent","mobilisationPlanSent","confidentialityFormSigned","prescribingPoliciesShared","remoteAccessSetup","templateInstalled","reportsImported"];
    // @ts-ignore
    const complianceByPractice = practices.map(p => {
      const done = complianceKeys.filter(k => p[k]).length;
      return { practiceId: p._id, practiceName: p.name, done, total: complianceKeys.length, score: Math.round((done / complianceKeys.length) * 100) };
    });
    const avgCompliance = complianceByPractice.length
      // @ts-ignore
      ? Math.round(complianceByPractice.reduce((s, p) => s + p.score, 0) / complianceByPractice.length) : 0;
    // §10 pt2 — contract start date now lives in the contracts store; hourly rate stays on the PCN.
    const rollupContract = await getActiveContractForClient("PCN", String(pcn._id));
    res.json({ pcn, practices, rollup: { practiceCount: practices.length, avgCompliance, complianceByPractice, hourlyRate: pcn.hourlyRate, contractStartDate: rollupContract?.startDate ?? null } });
  } catch (err) {
    res.status(500).json({ message: "Failed to generate rollup report" });
  }
};

/* ══════════════════════════════════════════════════════════════════
     NEW — GET /pcn/:id/rate-history
   Full chronological rate/contract-date history for ONE client.
══════════════════════════════════════════════════════════════════ */
export const getPCNRateHistory = async (req: Request, res: Response) => {
  try {
    validateObjectIdOr400(req.params.id, "PCN id");

    const pcn = await PCN.findById(req.params.id)
      .select("name hourlyRate contractType contractStartDate contractRenewalDate contractExpiryDate hourlyRateHistory")
      .populate("hourlyRateHistory.changedBy", "name role")
      .lean();

    if (!pcn) return res.status(404).json({ message: "PCN not found" });

    const history = [...(pcn.hourlyRateHistory || [])].sort(
      // @ts-ignore
      (a, b) => new Date(b.changedAt) - new Date(a.changedAt)
    );

    // §10 pt2 — contract type/dates come from the contracts store; hourly rate + history stay here.
    const rateContract = await getActiveContractForClient("PCN", String(pcn._id));

    res.json({
      entityName: pcn.name,
      current: {
        hourlyRate:          pcn.hourlyRate,
        contractType:        rateContract?.contractType ?? "",
        contractStartDate:   rateContract?.startDate ?? null,
        contractRenewalDate: rateContract?.renewalDate ?? null,
        contractExpiryDate:  rateContract?.endDate ?? null,
      },
      history,
    });
  } catch (err) {
    // @ts-ignore
    console.error("getPCNRateHistory ERROR:", err.message);
    // @ts-ignore
    res.status(err.statusCode || 500).json({
      // @ts-ignore
      message: err.statusCode ? err.message : "Failed to fetch rate history",
    });
  }
};

/* ══════════════════════════════════════════════════════════════════
     NEW — GET /pcn/rate-history/summary
   ALL clients with current rate/dates + last change + history count.
══════════════════════════════════════════════════════════════════ */
export const getAllPCNRateSummary = async (req: Request, res: Response) => {
  try {
    const pcns = await PCN.find({ isActive: true })
      .select("name icb hourlyRate contractType contractStartDate contractRenewalDate contractExpiryDate hourlyRateHistory")
      .populate("icb", "name")
      .sort({ name: 1 })
      .lean();

    // §10 pt2 — contract type/dates come from the contracts store (one scan); hourly rate + history
    // stay on the PCN. Batch-resolve each PCN's active contract.
    const rateContracts = await getActiveContractsForClients("PCN", pcns.map((p: any) => String(p._id)));

    // @ts-ignore
    const summary = pcns.map((pcn) => {
      const history = [...(pcn.hourlyRateHistory || [])].sort(
        // @ts-ignore
        (a, b) => new Date(b.changedAt) - new Date(a.changedAt)
      );
      const lastChange = history[0] || null;
      const ctr = rateContracts.get(String(pcn._id));

      return {
        _id:                 pcn._id,
        name:                pcn.name,
        icbName:             pcn.icb?.name || null,
        contractType:        ctr?.contractType ?? "",
        hourlyRate:          pcn.hourlyRate,
        contractStartDate:   ctr?.startDate ?? null,
        contractRenewalDate: ctr?.renewalDate ?? null,
        contractExpiryDate:  ctr?.endDate ?? null,
        historyCount:        history.length,
        lastChange,
      };
    });

    res.json({ clients: summary, total: summary.length });
  } catch (err) {
    // @ts-ignore
    console.error("getAllPCNRateSummary ERROR:", err.message);
    res.status(500).json({ message: "Failed to fetch rate summary" });
  }
};

/* ══════════════════════════════════════════════════════════════════
   PRACTICE CRUD
══════════════════════════════════════════════════════════════════ */

export const getPractices = async (req: Request, res: Response) => {
  try {
    const filter = { isActive: true };
    // @ts-ignore
    if (req.query.pcn) filter.pcn = req.query.pcn;

    const practices = await Practice.find(filter)
      .populate({
        path:   "pcn",
        select: "name icb federation",
        populate: [
          { path: "icb",        select: "name region code" },
          { path: "federation", select: "name type" },
        ],
      })
      .populate("complianceGroup", "name")
      .sort({ name: 1 })
      .lean();

    // @ts-ignore
    const normalized = practices.map((p) => ({
      ...p,
      client: p.pcn ?? null,
    }));

    // §10 pt2 — overlay each practice's active contract from the contracts store.
    const practiceContracts = await getActiveContractsForClients("Practice", normalized.map((p: any) => String(p._id)));
    for (const p of normalized) overlayClientContractFields(p, practiceContracts.get(String(p._id)));

    res.json({ practices: sortOwnFirst(normalized, req) });
  } catch (err) {
    // @ts-ignore
    console.error("getPractices ERROR:", err.message);
    res.status(500).json({ message: "Failed to fetch practices" });
  }
};

export const getPracticeById = async (req: Request, res: Response) => {
  try {
    const practice = await Practice.findById(req.params.id)
      .populate({
        path:   "pcn",
        select: "name icb federation",
        populate: [
          { path: "icb",        select: "name region code" },
          { path: "federation", select: "name type"        },
        ],
      })
      .populate({
        path:   "complianceGroup",
        select: "name active displayOrder documents",
        populate: {
          path:   "documents",
          select: "name mandatory expirable displayOrder defaultExpiryDays defaultReminderDays active",
        },
      })
      .populate("linkedClinicians",     "name email role")
      .populate("restrictedClinicians", "name email role")
      .lean();
    if (!practice) return res.status(404).json({ message: "Practice not found" });

    if (Array.isArray(practice.reportingArchive)) {
      practice.reportingArchive = [...practice.reportingArchive]
        .sort((a, b) => {
          if (b.year !== a.year) return (b.year || 0) - (a.year || 0);
          return (b.month || 0) - (a.month || 0);
        })
        .slice(0, 3);
    }

    // §10 pt2 — surface the ACTIVE contract (type/dates/documents) from the contracts store, not
    // from the Practice record (those fields are no longer written on the client).
    (practice as any).activeContract = await getActiveContractForClient("Practice", String(practice._id));

    // @ts-ignore
    recordView(Practice, req.params.id, req.user._id);
    res.json({ practice });
  } catch (err) {
    // @ts-ignore
    console.error("getPracticeById ERROR:", err.message);
    res.status(500).json({ message: "Failed to fetch practice" });
  }
};

export const createPractice = async (req: Request, res: Response) => {
  try {
    delete req.body.hubspotSyncEnabled;
      delete req.body.approvalStatus;
      const { name, pcn, icb, contractType } = req.body;
    if (!name?.trim()) return res.status(400).json({ message: "Practice name is required" });

    // §10.1 hierarchy:
    //  - A "Direct" surgery attaches DIRECTLY under an ICB (no PCN parent).
    //  - Every other practice must link to an EXISTING PCN (an INT is a renamed PCN,
    //    same record type). Looking the id up in the PCN bucket inherently rejects
    //    ICB / Federation / non-existent ids — the intended refusal.
    const isDirect = String(contractType || "").trim().toLowerCase() === "direct";
    if (isDirect) {
      if (!icb) return res.status(400).json({ message: "A Direct surgery must be linked to an ICB" });
      const parentIcb = await ICB.findById(icb).lean();
      if (!parentIcb) return res.status(400).json({ message: "Direct surgery must be linked to an existing ICB" });
    } else {
      if (!pcn) return res.status(400).json({ message: "PCN is required" });
      // @ts-ignore
      const parentPcn = await PCN.findById(pcn).lean();
      if (!parentPcn) return res.status(400).json({ message: "Practice must be linked to an existing PCN" });
    }
    const payload  = normalizeComplianceGroup(req.body);
    // §10 pt2 — contractType was read above only to decide the Direct→ICB hierarchy; it (and the
    // other contract fields) are NOT persisted on the Practice — they live in the contracts store.
    stripKeys(payload, MIGRATED_PRACTICE_CONTRACT_FIELDS);
    // @ts-ignore
    const practice = await Practice.create({ ...payload, name: name.trim(), createdBy: req.user._id, hubspotSyncEnabled: true });
    const populated = await Practice.findById(practice._id)
      .populate({
        path:   "pcn",
        select: "name icb federation",
        populate: [
          { path: "icb",        select: "name region code" },
          { path: "federation", select: "name type"        },
        ],
      })
      .populate("complianceGroup", "name")
      .lean();
    await logAudit(req, "CREATE_CLIENT", "Practice", { resourceId: practice._id, detail: `Practice created: ${practice.name}`, after: safeJson(populated) });
    
    const email = req.body.financeContacts?.[0]?.email || req.body.contacts?.[0]?.email || req.body.decisionMakers?.[0]?.email;
    syncClientToXero(practice._id, practice.name, true, email).catch(e => console.error("Xero Practice sync failed:", e));
      triggerHubSpotSync(practice._id, Practice, "practice");
    res.status(201).json({ practice: populated, message: "Practice created" });
  } catch (err) {
    // @ts-ignore
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : "Failed to create practice" });
  }
};

export const updatePractice = async (req: Request, res: Response) => {
  try {
    validateObjectIdOr400(req.params.id, "Practice id");
    const existing = await Practice.findById(req.params.id)
      .populate("pcn","name").populate("complianceGroup","name")
      .populate("linkedClinicians","name email role").populate("restrictedClinicians","name email role").lean();
    if (!existing) return res.status(404).json({ message: "Practice not found" });

    delete req.body.hubspotSyncEnabled;
      const payload = normalizeComplianceGroup(req.body);
    // §10 pt2 — contract type/dates/documents are owned by the contracts store, not the Practice.
    stripKeys(payload, MIGRATED_PRACTICE_CONTRACT_FIELDS);
    if (Object.prototype.hasOwnProperty.call(payload, "complianceGroup")) {
      const existingCg = Array.isArray(existing.complianceGroup) ? existing.complianceGroup : (existing.complianceGroup ? [existing.complianceGroup] : []);
      const prev = existingCg.map((g: any) => String(g._id || g)).sort().join(",");
      // @ts-ignore
      const next = (payload.complianceGroup || []).map(String).sort().join(",");
      // @ts-ignore
      if (prev !== next) payload.groupDocuments = [];
    }  

    // CLI 01: if the parent (pcn) is being changed, it must resolve to an existing PCN.
    if (Object.prototype.hasOwnProperty.call(payload, "pcn")) {
      // @ts-ignore
      const parentPcn = payload.pcn ? await PCN.findById(payload.pcn).lean() : null;
      if (!parentPcn) return res.status(400).json({ message: "Practice must be linked to an existing PCN" });
    }
    const practice = await Practice.findByIdAndUpdate(req.params.id, payload, { new: true, runValidators: true })
  .populate({
    path:   "pcn",
    select: "name icb federation",
    populate: [
      { path: "icb",        select: "name region code" },
      { path: "federation", select: "name type"        },
    ],
  })
  .populate("complianceGroup","name")
  .populate("linkedClinicians","name email role")
  .populate("restrictedClinicians","name email role")
  .lean();

    const existingCgForAudit = Array.isArray(existing.complianceGroup) ? existing.complianceGroup : (existing.complianceGroup ? [existing.complianceGroup] : []);
    const practiceCgForAudit = Array.isArray(practice.complianceGroup) ? practice.complianceGroup : (practice.complianceGroup ? [practice.complianceGroup] : []);

    const beforeGroups = existingCgForAudit.map((g: any) => g.name).filter(Boolean);
    const afterGroups  = practiceCgForAudit.map((g: any) => g.name).filter(Boolean);
    await logAudit(req, "UPDATE_CLIENT", "Practice", {
      resourceId: practice._id,
      detail: beforeGroups.join("|") !== afterGroups.join("|")
        // @ts-ignore
        ? formatComplianceGroupDetail(beforeGroups, afterGroups)
        : `Practice updated: ${practice.name}`,
      before: safeJson(existing), after: safeJson(practice),
    });
    triggerHubSpotSync(practice._id, Practice, "practice");
    res.json({ practice, message: "Practice updated" });
  } catch (err) {
    // @ts-ignore
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : "Failed to update practice" });
  }
};

export const deletePractice = async (req: Request, res: Response) => {
  try {
    validateObjectIdOr400(req.params.id, "Practice id");
    const existing = await Practice.findById(req.params.id).lean();
    await Practice.findByIdAndUpdate(req.params.id, { isActive: false });
    if (existing) {
      await logAudit(req, "DELETE_CLIENT", "Practice", {
        resourceId: existing._id, detail: `Practice soft-deleted: ${existing.name}`,
        before: safeJson(existing), after: { isActive: false },
      });
    }
    res.json({ message: "Practice deleted" });
  } catch (err) {
    // @ts-ignore
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : "Failed to delete practice" });
  }
};

export const updatePracticeRestricted = async (req: Request, res: Response) => {
  try {
    const { clinicianIds } = req.body;
    if (!Array.isArray(clinicianIds)) return res.status(400).json({ message: "clinicianIds must be an array" });
    // AUTH 09 (review F6): capture the restricted list before the change for before/after auditing.
    const beforePractice = await Practice.findById(req.params.id).select("restrictedClinicians").lean();
    if (!beforePractice) return res.status(404).json({ message: "Practice not found" });
    const practice = await Practice.findByIdAndUpdate(req.params.id, { restrictedClinicians: clinicianIds }, { new: true })
      .populate("restrictedClinicians", "name email role");
    if (!practice) return res.status(404).json({ message: "Practice not found" });
    // CLN 12 (review F4): propagate the restriction to Module 03.
    const sync = await syncEntityRestrictionsToM03(req, "practice", String(req.params.id), clinicianIds.map((x: any) => String(x)));
    await logAudit(req, "UPDATE_RESTRICTED_CLINICIANS", "Practice", {
      resourceId: String(req.params.id),
      detail:     `Practice restricted-clinician list updated (${clinicianIds.length} entries)`,
      before:     { restrictedClinicians: (beforePractice.restrictedClinicians || []).map((x: any) => String(x)) },
      after:      { restrictedClinicians: clinicianIds.map((x: any) => String(x)) },
    });
    res.json({ practice, message: "Restricted clinicians updated", restrictionSync: sync });
  } catch (err) {
    res.status(500).json({ message: "Failed to update restricted clinicians" });
  }
};

/* ══════════════════════════════════════════════════════════════════
   CONTACT HISTORY  
══════════════════════════════════════════════════════════════════ */

// @ts-ignore
const resolveEntityId = (rawId) => {
  if (!rawId || typeof rawId !== "string" || !rawId.trim()) return null;
  return String(rawId).trim();
};

export const getContactHistory = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const entityType = normalizeEntityType(req.params.entityType);
    const entityId   = resolveEntityId(req.params.entityId);

    if (!entityId) return res.status(400).json({ message: "Invalid entityId" });

    const { type, starred, search, dateFrom, dateTo, page = 1, limit = 100 } = req.query;

    const EntityModel = getEntityModelByType(entityType);
    let entityExists = false;
    try {
      const entity = await EntityModel.findById(entityId).select("name").lean();
      entityExists = !!entity;
    } catch (lookupErr) {
      // @ts-ignore
      console.warn(`getContactHistory entity check failed: ${lookupErr.message}`);
      entityExists = true;
    }
    if (!entityExists) return res.status(404).json({ message: `${entityType} not found` });

    const filter = { entityType, entityId };
    // @ts-ignore
    if (type && type !== "all") filter.type    = type;
    // @ts-ignore
    if (starred === "true")     filter.starred = true;

    const pageNum  = Math.max(1, Number(page)  || 1);
    const limitNum = Math.min(200, Math.max(1, Number(limit) || 100));

    // Fetch the entity's FULL matching history (type/starred), then apply text search and
    // date-range in the handler across ALL entries before paginating (CLI 05). Per-record
    // history is small, so this stays correct and efficient.
    const allLogs = await ContactHistory.find(filter)
      .populate("createdBy", "name role")
      .sort({ date: -1, createdAt: -1 })
      .lean();

    // @ts-ignore
    let normalizedLogs = (allLogs || []).map((log) => ({
      ...log,
      notes:   log.notes  || log.detail       || "",
      date:    log.date   || log.contactDate  || null,
      time:    log.time   || "",
      starred: !!log.starred,
      readBy:  Array.isArray(log.readBy) ? log.readBy : [],  // CLI 05: who opened this communication
    }));

    // Case-insensitive substring search across subject, notes and outcome.
    const searchTerm = typeof search === "string" ? search.trim().toLowerCase() : "";
    if (searchTerm) {
      normalizedLogs = normalizedLogs.filter((log: any) =>
        [log.subject, log.notes, log.outcome, log.body]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(searchTerm)
      );
    }

    // Inclusive date-range filter on the entry date (compared as YYYY-MM-DD, timezone-safe).
    const fromStr = typeof dateFrom === "string" ? dateFrom.trim() : "";
    const toStr   = typeof dateTo   === "string" ? dateTo.trim()   : "";
    if (fromStr || toStr) {
      normalizedLogs = normalizedLogs.filter((log: any) => {
        if (!log.date) return false;
        const d = String(log.date).slice(0, 10);
        if (fromStr && d < fromStr) return false;
        if (toStr   && d > toStr)   return false;
        return true;
      });
    }

    const total = normalizedLogs.length;
    const skip  = (pageNum - 1) * limitNum;
    const paged = normalizedLogs.slice(skip, skip + limitNum);

    return res.json({
      logs:  paged,
      total,
      page:  pageNum,
      pages: Math.ceil(total / limitNum),
    });
  } catch (err) {
    // @ts-ignore
    console.error("getContactHistory ERROR:", err.message, err.stack);
    // @ts-ignore
    return res.status(err.statusCode || 500).json({
      // @ts-ignore
      message: err.statusCode ? err.message : "Failed to fetch contact history",
    });
  }
};

/* ── Communication access log (CLI 05) ─────────────────────────────────────
   Appends EVERY open of a contact-history (communication) entry to its existing
   readBy[] ({ user, userName, readAt }) — a complete, GDPR-style audit trail
   (SOW 9, Requirement 18). Accesses are never collapsed or dropped. Same append
   mechanism as the document access log. Model shape/storage unchanged. */
export const logCommunicationAccess = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const entityType = normalizeEntityType(req.params.entityType);
    getEntityModelByType(entityType); // validates entityType (throws 400 otherwise)
    const entityId   = resolveEntityId(req.params.entityId);
    const logId      = String(req.params.logId || "").trim();
    if (!entityId) return res.status(400).json({ message: "Invalid entityId" });
    if (!logId)    return res.status(400).json({ message: "logId is required" });

    const existing = await ContactHistory.findById(logId).lean();
    if (
      !existing ||
      String(existing.entityType) !== entityType ||
      String(existing.entityId) !== String(entityId)
    ) {
      return res.status(404).json({ message: "Communication entry not found" });
    }

    // @ts-ignore
    const userId = String(req.user._id);
    const entry = {
      user:     userId,
      // @ts-ignore
      userName: req.user.name || req.user.fullName || "",
      readAt:   new Date(),
    };

    // Append every access (audit trail) — $push auto-creates readBy if absent.
    await ContactHistory.findByIdAndUpdate(
      logId,
      { $push: { readBy: entry } },
      { new: true, runValidators: false }
    );

    return res.status(201).json({ message: "Communication access logged", entry });
  } catch (err) {
    // @ts-ignore
    return res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : "Failed to log communication access" });
  }
};

export const addContactHistory = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const entityType = normalizeEntityType(req.params.entityType);
    const entityId   = resolveEntityId(req.params.entityId);

    if (!entityId) return res.status(400).json({ message: "Invalid entityId" });

    const {
      type, subject, notes, date, time, attachments,
      outcome, followUpDate, followUpNote,
    } = req.body;

    if (!subject?.trim()) return res.status(400).json({ message: "Subject is required" });
    if (!type)            return res.status(400).json({ message: "Type is required" });

    const EntityModel = getEntityModelByType(entityType);
    const entity = await EntityModel.findById(entityId).select("name").lean();
    if (!entity) return res.status(404).json({ message: `${entityType} not found` });

    const log = await ContactHistory.create({
      entityType,
      entityId,
      type,
      subject:      subject.trim(),
      notes:        notes || "",
      date:         date  ? new Date(date) : new Date(),
      time:         time  || new Date().toTimeString().slice(0, 5),
      attachments:  attachments || [],
      outcome:      outcome?.trim()      || "",
      followUpDate: followUpDate ? new Date(followUpDate) : null,
      followUpNote: followUpNote?.trim() || "",
      // @ts-ignore
      createdBy:    req.user._id,
    });

    const populated = await ContactHistory.findById(log._id)
      .populate("createdBy", "name role")
      .lean();

    return res.status(201).json({ log: populated, message: "Log added" });
  } catch (err) {
    // @ts-ignore
    console.error("addContactHistory ERROR:", err.message);
    // @ts-ignore
    return res.status(err.statusCode || 500).json({
      // @ts-ignore
      message: err.statusCode ? err.message : "Failed to add log",
    });
  }
};

export const updateContactHistory = async (req: Request, res: Response) => {
  try {
    const {
      subject, notes, type, date, time,
      outcome, followUpDate, followUpNote,
    } = req.body;

    const log = await ContactHistory.findByIdAndUpdate(
      req.params.logId,
      {
        ...(subject      !== undefined && { subject }),
        ...(notes        !== undefined && { notes }),
        ...(type         !== undefined && { type }),
        ...(date         !== undefined && { date }),
        ...(time         !== undefined && { time }),
        ...(outcome      !== undefined && { outcome:      outcome?.trim()    || "" }),
        ...(followUpDate !== undefined && { followUpDate: followUpDate ? new Date(followUpDate) : null }),
        ...(followUpNote !== undefined && { followUpNote: followUpNote?.trim() || "" }),
      },
      { new: true }
    ).populate("createdBy", "name role");

    if (!log) return res.status(404).json({ message: "Log not found" });
    return res.json({ log, message: "Log updated" });
  } catch (err) {
    // @ts-ignore
    console.error("updateContactHistory ERROR:", err.message);
    return res.status(500).json({ message: "Failed to update log" });
  }
};

export const toggleStarred = async (req: Request, res: Response) => {
  try {
    const existing = await ContactHistory.findById(req.params.logId).lean();
    if (!existing) return res.status(404).json({ message: "Log not found" });

    const starred = !existing.starred;
    const updated = await ContactHistory.findByIdAndUpdate(
      req.params.logId,
      { starred },
      { new: true }
    ).lean();

    return res.json({ log: updated, starred, message: starred ? "Starred" : "Unstarred" });
  } catch (err) {
    return res.status(500).json({ message: "Failed to toggle star" });
  }
};

export const deleteContactHistory = async (req: Request, res: Response) => {
  try {
    const log = await ContactHistory.findByIdAndDelete(req.params.logId);
    if (!log) return res.status(404).json({ message: "Log not found" });
    return res.json({ message: "Log deleted" });
  } catch (err) {
    return res.status(500).json({ message: "Failed to delete log" });
  }
};

export const requestSystemAccess = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const entityType = normalizeEntityType(req.params.entityType);
    const entityId   = resolveEntityId(req.params.entityId);

    if (!entityId) return res.status(400).json({ message: "Invalid entityId" });

    const { systems, clinicianDetails, notes } = req.body;
    if (!systems?.length)        return res.status(400).json({ message: "At least one system must be selected" });
    if (!clinicianDetails?.name) return res.status(400).json({ message: "Clinician name is required" });

    const systemList = systems.join(", ");
    const emailBody  = `Dear Team,\n\nPlease arrange system access for:\n\nName: ${clinicianDetails.name}\nType: ${clinicianDetails.clinicianType || "N/A"}\nGPhC: ${clinicianDetails.gphcNumber || "N/A"}\nSmart Card: ${clinicianDetails.smartCardNumber || "N/A"}\nEmail: ${clinicianDetails.email || "N/A"}\nPhone: ${clinicianDetails.phone || "N/A"}\n\nSystems: ${systemList}\nNotes: ${notes || "None"}\n\nKind regards,\nCore Prescribing Solutions`.trim();

    const log = await ContactHistory.create({
      entityType,
      entityId,
      type:      "system_access",
      subject:   `System Access Request — ${clinicianDetails.name} — ${systemList}`,
      notes:     emailBody,
      date:      new Date(),
      time:      new Date().toTimeString().slice(0, 5),
      // @ts-ignore
      createdBy: req.user._id,
    });

    return res.json({ message: "System access request logged successfully", log });
  } catch (err) {
    return res.status(500).json({ message: "Failed to process system access request" });
  }
};

export const sendMassEmail = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const entityType = normalizeEntityType(req.params.entityType);
    const entityId   = resolveEntityId(req.params.entityId);

    if (!entityId) return res.status(400).json({ message: "Invalid entityId" });

    const { subject, body, recipients } = req.body;
    if (!subject?.trim()) return res.status(400).json({ message: "Subject is required" });
    if (!body?.trim())    return res.status(400).json({ message: "Body is required" });

    // @ts-ignore
    const valid = (recipients || []).filter(r => r.email?.includes("@"));
    if (!valid.length) return res.status(400).json({ message: "At least one valid recipient email is required" });

    const trackingId = crypto.randomUUID();
    const apiBase    = `${req.protocol}://${req.get("host")}`;
    const pixel      = `<img src="${apiBase}/api/clients/track/${trackingId}" width="1" height="1" style="display:none;"/>`;

    const recipientResults = [];
    let sentCount = 0;
    let failedCount = 0;
    for (const r of valid) {
      // Per-recipient personalization: resolve {{contactName}} with this recipient's
      // name. Other merge fields are already resolved at compose/render time; a
      // direct-compose body (no tokens) is left unchanged.
      const perSubject = renderMergeFields(subject, { contactName: r.name || "" });
      const perBody    = renderMergeFields(body,    { contactName: r.name || "" });
      // Safety net: strip any STILL-remaining supported merge tokens so a recipient
      // never receives a literal {{token}} (unresolved → empty).
      const safeSubject = stripKnownMergeTokens(perSubject);
      const safeBody    = stripKnownMergeTokens(perBody);
      try {
        await transporter.sendMail({
          from:    process.env.EMAIL_FROM,
          to:      r.name ? `"${r.name}" <${r.email}>` : r.email,
          subject: safeSubject,
          html:    safeBody + pixel,
        });
        // Review F8: record the TRUE per-recipient send status (previously a failure
        // was indistinguishable from a success).
        recipientResults.push({ email: r.email, name: r.name || "", status: "sent", opened: false });
        sentCount++;
      } catch (_) {
        recipientResults.push({ email: r.email, name: r.name || "", status: "failed", opened: false });
        failedCount++;
      }
    }

    await ContactHistory.create({
      entityType,
      entityId,
      type:         "email",
      subject:      `[Mass Email] ${subject}`,
      notes:        body.replace(/<[^>]+>/g, "").slice(0, 500),
      date:         new Date(),
      time:         new Date().toTimeString().slice(0, 5),
      isMassEmail:  true,
      recipients:   recipientResults,
      // Review F8: the aggregate must reflect reality — `sent` is true only if at least
      // one recipient actually received it, and per-recipient granularity is kept via
      // `recipients[].status` plus explicit sent/failed counts.
      emailTracking: {
        sent:           sentCount > 0,
        sentAt:         sentCount > 0 ? new Date() : null,
        sentCount,
        failedCount,
        recipientCount: recipientResults.length,
        trackingId,
      },
      // @ts-ignore
      createdBy:    req.user._id,
    });

    const message = failedCount
      ? `Email sent to ${sentCount} recipient(s), ${failedCount} failed`
      : `Email sent to ${sentCount} recipient(s)`;
    return res.json({ message, sentCount, failedCount, recipientCount: recipientResults.length });
  } catch (err) {
    return res.status(500).json({ message: "Failed to send email" });
  }
};

export const trackEmailOpen = async (req: Request, res: Response) => {
  try {
    await ContactHistory.findOneAndUpdate(
      { "emailTracking.trackingId": req.params.trackingId },
      { "emailTracking.opened": true, "emailTracking.openedAt": new Date() }
    );
  } catch (_) {}
  const pixel = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  res.set({ "Content-Type": "image/gif", "Cache-Control": "no-cache,no-store,must-revalidate" });
  res.end(pixel);
};

export const searchClients = async (req: Request, res: Response) => {
  try {
    // @ts-ignore
    const q = req.query.q?.trim();
    if (!q) return res.json({ results: [] });
    const regex = new RegExp(q, "i");
    const [icbs, pcns, practices] = await Promise.all([
      ICB.find({ name: regex, isActive: true }).select("name region").limit(5).lean(),
      PCN.find({ name: regex, isActive: true }).select("name").limit(5).lean(),
      Practice.find({ $or: [{ name: regex }, { odsCode: regex }], isActive: true }).select("name odsCode").limit(5).lean(),
    ]);
    res.json({
      results: [
        // @ts-ignore
        ...icbs.map(i => ({ ...i, _type: "icb" })),
        // @ts-ignore
        ...pcns.map(p => ({ ...p, _type: "pcn" })),
        // @ts-ignore
        ...practices.map(p => ({ ...p, _type: "practice" })),
      ],
    });
  } catch (err) {
    res.status(500).json({ message: "Search failed" });
  }
};
