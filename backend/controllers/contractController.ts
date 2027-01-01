/**
 * controllers/contractController.ts — Module 04 (Contract Management) API (Step 2).
 *
 * Builds on the Step 1 data model (models/Contract, models/ContractAdjustment) and the existing
 * JSON `app_records` runtime layer. Cross-cutting rules applied on every route:
 *   - RBAC (AUTH 06 / §10 pt13, CONFIRMED 16 Dec): super_admin everything; ops_manager views all +
 *     edits contracts they are RESPONSIBLE for (responsibleOpsManager); director views all + approves
 *     renewals (no create/edit/delete); finance read-only to contract records; others blocked.
 *     Route-level allowRoles + requireContractManage enforce writes; reads are not owner-scoped.
 *   - Validation (AUTH 14): Zod-validated upstream; the controller additionally refuses an unknown
 *     client (client_id must be an existing PCN/Practice) before any write — nothing is saved.
 *   - Audit (AUTH 09 / CON 11): every create/update/delete writes a before/after audit entry with
 *     entity_id (logAudit) and appends a `contract`-type entry to the client's contact history.
 *   - Money (A-money / CON 09): amounts are entered in pounds and stored as integer pence
 *     (lib/money); reads return a `money` summary (pounds + formatted) alongside the pence fields.
 *
 * Every default enum / shape it relies on is a flagged working assumption — see config/contractConfig.ts.
 */

import { Request, Response } from "express";
import Contract from "../models/Contract.js";
import ContractAdjustment from "../models/ContractAdjustment.js";
import ContractRequiredSkill from "../models/ContractRequiredSkill.js";
import ContractClinician from "../models/ContractClinician.js";
import ContactHistory from "../models/ContactHistory.js";
import PCN from "../models/PCN.js";
import Practice from "../models/Practice.js";
import Clinician from "../models/Clinician.js";
import { logAudit } from "../middleware/auditLogger.js";
import { normalizeId, createId } from "../lib/ids.js";
import { poundsToPence, penceToPounds, formatPence } from "../lib/money.js";
import { isRestrictedAtEntity } from "../lib/clinicianRestriction.js";
import { isUuid } from "../lib/clinicianLink.js";
import { CONTRACT_MONEY_UNIT } from "../config/contractConfig.js";

/* ── helpers ─────────────────────────────────────────────────────── */

const norm = (v?: string): string => String(v || "").toLowerCase().trim();
const isOps = (req: Request): boolean => norm((req as any).user?.role) === "ops_manager";
const userId = (req: Request): string => String((req as any).user?._id || (req as any).user?.id || "");
const safeJson = (v: any) => JSON.parse(JSON.stringify(v ?? null));

const resolveClientModel = (clientType: string): any =>
  String(clientType) === "Practice" ? Practice : PCN;

/** Load a PCN/Practice client by id (null if missing / invalid). */
const loadClient = async (clientType: string, id: string): Promise<any | null> => {
  try {
    return await resolveClientModel(clientType).findById(id).lean();
  } catch {
    return null;
  }
};

/**
 * §10 pt2 ONE-SOURCE-OF-TRUTH — the contract is the only place for contract TYPE, DATES and
 * DOCUMENTS. This resolves the ACTIVE contract for a PCN/Practice client so Module 02 pages can
 * SHOW it (read from `contracts`, never from the client record). "Active" is a documented default
 * (FLAGGED for Sir): status === "active" AND isActive, newest startDate first; if none is active,
 * the newest non-deleted contract is returned so a draft/renewal is still surfaced. Returns null
 * when the client has no contract yet.
 */
const byStartDesc = (a: any, b: any): number => {
  const t = (c: any) => (c.startDate ? new Date(c.startDate).getTime() : 0);
  return t(b) - t(a);
};

/** Pick the active contract from a set for ONE client (documented rule), or null. */
const pickActiveContract = (contracts: any[]): any | null => {
  const live = (contracts || []).filter((c: any) => c.isActive !== false);
  if (live.length === 0) return null;
  const active = live.filter((c: any) => String(c.status) === "active").sort(byStartDesc);
  return active[0] || [...live].sort(byStartDesc)[0] || null;
};

/** Compact "active contract" view for Module 02 to display. */
const toActiveContractView = (chosen: any): any | null => {
  if (!chosen) return null;
  return {
    id: chosen._id,
    status: chosen.status,
    contractType: chosen.contractType,
    startDate: chosen.startDate ?? null,
    endDate: chosen.endDate ?? null,
    renewalDate: chosen.renewalDate ?? null,
    signedDate: chosen.signedDate ?? null,
    docusignStatus: chosen.docusignStatus ?? null,
    documents: chosen.contractDocuments || [],
    source: "contracts", // §10 pt2 — read from the Module 04 contracts store, not the client record
  };
};

export const getActiveContractForClient = async (
  clientType: string,
  clientId: string
): Promise<any | null> => {
  if (!clientType || !clientId) return null;
  const all = await Contract.find({ client: String(clientId), clientType: String(clientType) }).lean();
  return toActiveContractView(pickActiveContract(all || []));
};

/**
 * A contract that is running. A draft, expired or terminated one makes nobody responsible for a client
 * (Module 05 §10 pt10); one that is due for renewal or being renewed still does.
 */
const IN_FORCE = ["active", "renewal_due", "renewing"];

/** Module 05 §10 pt10 — the ops manager on the client's contract in force (a user id), or null. */
export const getResponsibleOpsManagerForClient = async (clientType: string, clientId: string): Promise<string | null> => {
  if (!clientType || !clientId) return null;
  return (await getResponsibleOpsManagersForClients(clientType, [clientId])).get(String(clientId)) || null;
};

/**
 * §10 pt2 — batch variant for LIST / hierarchy / rate-summary views: ONE scan, then the active
 * contract per client. Returns a Map keyed by client id → active-contract view (absent when a
 * client has no contract). Avoids an N+1 of getActiveContractForClient across a list.
 */
export const getActiveContractsForClients = async (
  clientType: string,
  clientIds: string[]
): Promise<Map<string, any>> => {
  const out = new Map<string, any>();
  for (const [id, contract] of await pickActiveContracts(clientType, clientIds)) out.set(id, toActiveContractView(contract));
  return out;
};

/** Module 05 — getResponsibleOpsManagerForClient for many clients; clients without one are absent. */
export const getResponsibleOpsManagersForClients = async (clientType: string, clientIds: string[]): Promise<Map<string, string>> => {
  const out = new Map<string, string>();
  for (const [id, contract] of await pickActiveContracts(clientType, clientIds, IN_FORCE)) {
    const manager = normalizeId(contract.responsibleOpsManager);
    if (manager) out.set(id, manager);
  }
  return out;
};

const pickActiveContracts = async (clientType: string, clientIds: string[], statuses?: string[]): Promise<Map<string, any>> => {
  const out = new Map<string, any>();
  const ids = Array.from(new Set((clientIds || []).map((x) => String(x)).filter(Boolean)));
  if (ids.length === 0) return out;
  const all = await Contract.find({ clientType: String(clientType), client: { $in: ids } as any }).lean();
  const byClient = new Map<string, any[]>();
  for (const c of (all || []) as any[]) {
    if (statuses && !statuses.includes(String(c.status))) continue;
    const k = String(c.client);
    if (!byClient.has(k)) byClient.set(k, []);
    byClient.get(k)!.push(c);
  }
  for (const id of ids) {
    const contract = pickActiveContract(byClient.get(id) || []);
    if (contract) out.set(id, contract);
  }
  return out;
};

/**
 * §10 pt8 — required clinical SYSTEMS come from the client's record, NOT the contract. Only the PCN
 * record carries a `requiredSystems` object (booleans + `other`); a Practice has none. Returns the
 * list of enabled system names for the contract's client (empty for a Practice — FLAGGED for Sir).
 */
const SYSTEM_LABELS: Record<string, string> = {
  emis: "EMIS", systmOne: "SystmOne", ice: "ICE", accurx: "AccuRx",
  docman: "Docman", softphone: "Softphone", vpn: "VPN",
};
const clientRequiredSystems = async (contract: any): Promise<string[]> => {
  if (String(contract?.clientType) !== "PCN") return []; // only PCN holds requiredSystems (§10 pt8)
  const client = await loadClient("PCN", contract.client);
  const rs = client?.requiredSystems;
  if (!rs || typeof rs !== "object") return [];
  const out: string[] = [];
  for (const [k, label] of Object.entries(SYSTEM_LABELS)) if (rs[k]) out.push(label);
  if (typeof rs.other === "string" && rs.other.trim()) out.push(rs.other.trim());
  return out;
};

/** Copy any provided pounds money fields onto a target object as integer pence (A-money). */
const applyMoney = (target: any, body: any): void => {
  if (body.contractValue !== undefined) target.contractValuePence = poundsToPence(body.contractValue);
  if (body.annualValue !== undefined) target.annualValuePence = poundsToPence(body.annualValue);
  if (body.hourlyRate !== undefined) target.hourlyRatePence = poundsToPence(body.hourlyRate);
  if (body.spendToDate !== undefined) target.spendToDatePence = poundsToPence(body.spendToDate);
};

/** Attach a pounds + formatted `money` summary to a contract for responses (CON 09). */
const serializeContract = (c: any): any => {
  if (!c) return c;
  const currency = c.currency || "GBP";
  return {
    ...c,
    money: {
      currency,
      // §10 Q2 — money is stored as INTEGER PENCE internally; the unit is stated on every money
      // response. The `*Pence` fields are integer pence; the plain fields are the pounds equivalent
      // (converted at this API boundary for comparison with M02/M09 plain-number money).
      unit: CONTRACT_MONEY_UNIT,
      storedAs: "integer_pence",
      contractValue: penceToPounds(c.contractValuePence),
      annualValue: penceToPounds(c.annualValuePence),
      hourlyRate: penceToPounds(c.hourlyRatePence),
      spendToDate: penceToPounds(c.spendToDatePence),
      contractValueFormatted: formatPence(c.contractValuePence, currency),
      annualValueFormatted: formatPence(c.annualValuePence, currency),
      hourlyRateFormatted: formatPence(c.hourlyRatePence, currency),
      spendToDateFormatted: formatPence(c.spendToDatePence, currency),
    },
  };
};

/**
 * Load a contract for a READ. Per §10 pt13 every role that reaches a read route may VIEW ALL
 * contracts (ops_manager and finance included) — the route's allowRoles group already gates access,
 * so there is no per-owner hiding here. Returns null only when the contract does not exist.
 */
const loadContractForRead = async (req: Request, id: any): Promise<any | null> => {
  const normId = normalizeId(id);
  if (!normId) return null;
  const c = await Contract.findById(normId).lean();
  if (!c) return null;
  return c;
};

/** CON 11 — append a `contract`-type entry to the linked client's contact history (best-effort). */
const addContractContactHistory = async (
  req: Request,
  contract: any,
  subject: string,
  notes = ""
): Promise<void> => {
  try {
    if (!contract?.client || !contract?.clientType) return;
    const now = new Date();
    await ContactHistory.create({
      entityType: contract.clientType, // "PCN" | "Practice"
      entityId: contract.client,
      type: "contract",
      subject,
      notes,
      date: now,
      time: now.toTimeString().slice(0, 5),
      // @ts-ignore
      createdBy: (req as any).user?._id,
    });
  } catch {
    /* contact-history is a side-record; never block the contract write */
  }
};

/* ── CON 01 / CON 05 / CON 09 — list + search/filter ─────────────── */

export const listContracts = async (req: Request, res: Response) => {
  try {
    const q = req.query as any;
    const filter: any = {};
    if (String(q.includeInactive) !== "true") filter.isActive = true;
    if (q.client) filter.client = String(q.client);
    if (q.clientType) filter.clientType = String(q.clientType);
    if (q.type) filter.contractType = String(q.type);
    if (q.status) filter.status = String(q.status);
    if (q.ownerUserId) filter.responsibleOpsManager = String(q.ownerUserId);
    // §10 pt13 — every permitted role (super_admin, director, ops_manager, finance) views ALL
    // contracts; there is no per-owner list scoping. ops_manager can still filter by ownerUserId.

    let contracts = await Contract.find(filter).sort({ createdAt: -1 }).lean();

    // Renewal window (CON 05): contracts whose renewalDate falls on/before now + N days.
    if (q.renewalWithinDays) {
      const days = Number(q.renewalWithinDays);
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() + days);
      contracts = contracts.filter((c: any) => {
        if (!c.renewalDate) return false;
        const d = new Date(c.renewalDate);
        return !isNaN(d.getTime()) && d.getTime() <= cutoff.getTime();
      });
    }

    // Free-text search across the obvious identity fields.
    if (q.search) {
      const needle = String(q.search).toLowerCase();
      contracts = contracts.filter((c: any) =>
        [c.title, c.reference, c.clientName, c.service, c.contractType]
          .filter(Boolean)
          .some((v: any) => String(v).toLowerCase().includes(needle))
      );
    }

    const total = contracts.length;

    // Simple pagination (page/limit); defaults to the full scoped list.
    const page = Math.max(1, Number(q.page) || 1);
    const limit = q.limit ? Math.max(1, Number(q.limit)) : total || 1;
    const start = (page - 1) * limit;
    const pageItems = q.limit ? contracts.slice(start, start + limit) : contracts;

    return res.json({ contracts: pageItems.map(serializeContract), total, page, limit });
  } catch (err: any) {
    console.error("listContracts ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to fetch contracts" });
  }
};

/* ── CON 01 / 02 / 06 / 07 — get one (with children) ─────────────── */

export const getContract = async (req: Request, res: Response) => {
  try {
    const contract = await loadContractForRead(req, req.params.id);
    if (!contract) return res.status(404).json({ message: "Contract not found" });

    const adjustments = await ContractAdjustment.find({ contract: contract._id })
      .sort({ createdAt: -1 })
      .lean();

    // CON 07 / CON 08 — required skills + assigned clinicians live in REAL relational link tables
    // (§10 Q1), not inline JSON on the contract.
    const [requiredSkills, assignedClinicians] = await Promise.all([
      ContractRequiredSkill.findByContract(String(contract._id)),
      ContractClinician.findByContract(String(contract._id)),
    ]);

    return res.json({
      contract: serializeContract(contract),
      adjustments,
      requiredSkills,
      documents: contract.contractDocuments || [],
      // CON 08 — manually assigned clinicians (A-pt10); suitability match is at /suitable-clinicians.
      assignedClinicians,
    });
  } catch (err: any) {
    console.error("getContract ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to fetch contract" });
  }
};

/* ── CON 01 — create ─────────────────────────────────────────────── */

export const createContract = async (req: Request, res: Response) => {
  try {
    const body = req.body as any;

    // client_id must be an existing PCN/Practice — refuse an unknown client, save nothing.
    const client = await loadClient(body.clientType, body.client);
    if (!client) {
      return res.status(400).json({ message: `Referenced ${body.clientType} client does not exist` });
    }

    // requiredSkills / assignedClinicians live in REAL link tables (§10 Q1) — strip them so they are
    // never written onto the contract JSON record (set via /required-skills and /assigned-clinicians).
    const { contractValue, annualValue, hourlyRate, spendToDate, requiredSkills: _rs, assignedClinicians: _ac, ...rest } = body;
    const payload: any = {
      ...rest,
      clientName: client.name || "",
      createdBy: (req as any).user._id, // recorder (audit) — NOT the owner
    };
    // §10 pt14 — ownership is the responsible ops manager. An admin may assign it in the body; if an
    // ops manager creates without naming one, they become the responsible manager by default.
    if (!payload.responsibleOpsManager && isOps(req)) payload.responsibleOpsManager = userId(req);
    applyMoney(payload, body);

    const created = await Contract.create(payload);
    const contract = await Contract.findById(created._id).lean();

    await logAudit(req, "CREATE_CONTRACT", "Contract", {
      resourceId: created._id,
      detail: `Contract created: ${contract.title} (${contract.contractType} / ${contract.clientType})`,
      before: null,
      after: safeJson(contract),
    });
    await addContractContactHistory(req, contract, `Contract created: ${contract.title}`, contract.service || "");

    return res.status(201).json({ contract: serializeContract(contract), message: "Contract created" });
  } catch (err: any) {
    console.error("createContract ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to create contract" });
  }
};

/* ── CON 01 — edit ───────────────────────────────────────────────── */

export const updateContract = async (req: Request, res: Response) => {
  try {
    const id = normalizeId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid contract id" });
    const existing = await Contract.findById(id).lean();
    if (!existing) return res.status(404).json({ message: "Contract not found" });

    const body = req.body as any;
    // requiredSkills / assignedClinicians are owned by the REAL link tables (§10 Q1) — strip them
    // from a general update so they can't re-appear on the contract JSON.
    const { contractValue, annualValue, hourlyRate, spendToDate, requiredSkills: _rs, assignedClinicians: _ac, ...rest } = body;
    const set: any = { ...rest };
    applyMoney(set, body);

    // If the client link changes, re-validate existence and refresh the denormalised name.
    if (body.client !== undefined || body.clientType !== undefined) {
      const effectiveType = body.clientType || existing.clientType;
      const effectiveClient = body.client || existing.client;
      const client = await loadClient(effectiveType, effectiveClient);
      if (!client) {
        return res.status(400).json({ message: `Referenced ${effectiveType} client does not exist` });
      }
      set.clientName = client.name || "";
    }

    const updated = await Contract.findByIdAndUpdate(id, { $set: set }, { new: true }).lean();

    await logAudit(req, "UPDATE_CONTRACT", "Contract", {
      resourceId: id,
      detail: `Contract updated: ${updated.title}`,
      before: safeJson(existing),
      after: safeJson(updated),
    });
    await addContractContactHistory(req, updated, `Contract updated: ${updated.title}`);

    return res.json({ contract: serializeContract(updated), message: "Contract updated" });
  } catch (err: any) {
    console.error("updateContract ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to update contract" });
  }
};

/* ── CON 01 — delete (soft) ──────────────────────────────────────── */

export const deleteContract = async (req: Request, res: Response) => {
  try {
    const id = normalizeId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid contract id" });
    const existing = await Contract.findById(id).lean();
    if (!existing) return res.status(404).json({ message: "Contract not found" });

    await Contract.findByIdAndUpdate(id, { $set: { isActive: false, status: "terminated" } }, { new: true });

    await logAudit(req, "DELETE_CONTRACT", "Contract", {
      resourceId: id,
      detail: `Contract soft-deleted: ${existing.title}`,
      before: safeJson(existing),
      after: { isActive: false, status: "terminated" },
    });
    await addContractContactHistory(req, existing, `Contract terminated: ${existing.title}`);

    return res.json({ message: "Contract deleted" });
  } catch (err: any) {
    console.error("deleteContract ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to delete contract" });
  }
};

/* ── CON 02 — document repository ────────────────────────────────── */

export const listContractDocuments = async (req: Request, res: Response) => {
  try {
    const contract = await loadContractForRead(req, req.params.id);
    if (!contract) return res.status(404).json({ message: "Contract not found" });
    return res.json({ documents: contract.contractDocuments || [] });
  } catch (err: any) {
    console.error("listContractDocuments ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to fetch contract documents" });
  }
};

export const addContractDocument = async (req: Request, res: Response) => {
  try {
    const id = normalizeId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid contract id" });
    const existing = await Contract.findById(id).lean();
    if (!existing) return res.status(404).json({ message: "Contract not found" });

    const body = req.body as any;
    const doc = {
      _id: createId(),
      docName: body.docName,
      docType: body.docType || "Other",
      status: body.status || (body.fileUrl ? "uploaded" : "missing"),
      fileUrl: body.fileUrl || "",
      fileName: body.fileName || "",
      mimeType: body.mimeType || "",
      fileSize: body.fileSize ?? null,
      expiryDate: body.expiryDate ?? null,
      signingStatus: body.signingStatus || "pending",
      notes: body.notes || "",
      // @ts-ignore
      uploadedBy: (req as any).user._id,
      uploadedAt: new Date(),
    };

    await Contract.findByIdAndUpdate(id, { $push: { contractDocuments: doc } }, { new: true });

    await logAudit(req, "CONTRACT_DOCUMENT_ADD", "Contract", {
      resourceId: id,
      detail: `Contract document added: ${doc.docName}`,
      before: null,
      after: safeJson({ contractId: id, document: doc }),
    });
    await addContractContactHistory(req, existing, `Contract document added: ${doc.docName}`);

    return res.status(201).json({ document: doc, message: "Document added" });
  } catch (err: any) {
    console.error("addContractDocument ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to add contract document" });
  }
};

/**
 * CON 02 — record that a user opened a contract document (who + when). Reuses the Module 02
 * document-access-log pattern: appends to documentAccessLog[] and writes a best-effort audit entry.
 */
export const logContractDocumentAccess = async (req: Request, res: Response) => {
  try {
    const id = normalizeId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid contract id" });
    const contract = await Contract.findById(id).lean();
    if (!contract) return res.status(404).json({ message: "Contract not found" });

    const documentId = String(req.params.docRef || "").trim();
    if (!documentId) return res.status(400).json({ message: "documentId is required" });
    const documentName = ((req.body as any)?.documentName && String((req.body as any).documentName).trim()) || "";

    const entry = {
      // @ts-ignore
      user: (req as any).user._id,
      // @ts-ignore
      userName: (req as any).user.name || (req as any).user.fullName || "",
      documentId,
      documentName,
      openedAt: new Date(),
    };

    await Contract.findByIdAndUpdate(id, { $push: { documentAccessLog: entry } }, { new: true });

    // Best-effort audit; never blocks the open.
    logAudit(req, "DOCUMENT_ACCESS", "Contract", {
      resourceId: id,
      detail: `Contract document opened: ${documentName || documentId}`,
      after: { contractId: id, documentId, documentName },
    }).catch(() => {});

    return res.status(201).json({ message: "Document access logged", entry });
  } catch (err: any) {
    console.error("logContractDocumentAccess ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to log document access" });
  }
};

/* ── CON 06 — mid-contract adjustments (base contract unchanged) ──── */

export const listContractAdjustments = async (req: Request, res: Response) => {
  try {
    const contract = await loadContractForRead(req, req.params.id);
    if (!contract) return res.status(404).json({ message: "Contract not found" });
    const adjustments = await ContractAdjustment.find({ contract: contract._id })
      .sort({ createdAt: -1 })
      .lean();
    return res.json({ adjustments });
  } catch (err: any) {
    console.error("listContractAdjustments ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to fetch adjustments" });
  }
};

export const addContractAdjustment = async (req: Request, res: Response) => {
  try {
    const id = normalizeId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid contract id" });
    const contract = await Contract.findById(id).lean();
    if (!contract) return res.status(404).json({ message: "Contract not found" });

    const body = req.body as any;
    // §10 pt7 — a change in HOURS PER WEEK or in VALUE (pounds → integer pence).
    const adjustment = await ContractAdjustment.create({
      contract: id,
      type: body.type,
      hoursPerWeekChange: body.hoursPerWeekChange !== undefined ? Number(body.hoursPerWeekChange) : null,
      valueChangePence: body.valueChange !== undefined ? poundsToPence(body.valueChange) : null,
      adjustedSpendPence: poundsToPence(body.adjustedSpend) ?? 0,
      startDate: body.startDate ?? null,
      endDate: body.endDate ?? null,
      reason: body.reason || "",
      approvedBy: body.approvedBy ?? null,
      createdBy: (req as any).user._id,
    });

    // NOTE: the base contract is intentionally NOT mutated — an adjustment is a separate,
    // append-only record (CON 06). Rolling it into the contract's spend is a later step.

    const basisLabel = adjustment.hoursPerWeekChange != null ? "hours/week" : "value";
    await logAudit(req, "CONTRACT_ADJUSTMENT_ADD", "Contract", {
      resourceId: id,
      detail: `Contract adjustment (${body.type}/${basisLabel}) recorded`,
      before: null,
      after: safeJson({ contractId: id, adjustment }),
    });
    await addContractContactHistory(
      req,
      contract,
      `Contract adjustment: ${body.type} (${basisLabel})`,
      body.reason || ""
    );

    return res.status(201).json({ adjustment, message: "Adjustment recorded" });
  } catch (err: any) {
    console.error("addContractAdjustment ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to record adjustment" });
  }
};

/* ── CON 07 — required skills & experience ───────────────────────── */

export const getRequiredSkills = async (req: Request, res: Response) => {
  try {
    const contract = await loadContractForRead(req, req.params.id);
    if (!contract) return res.status(404).json({ message: "Contract not found" });
    return res.json({
      // CON 07 — required skills live in the REAL contract_required_skills table (§10 Q1).
      requiredSkills: await ContractRequiredSkill.findByContract(String(contract._id)),
      // §10 pt8 — clinical systems come from the PCN record, not the contract.
      requiredSystems: await clientRequiredSystems(contract),
      requiredSystemsSource: "pcn_record",
      minClinicians: contract.minClinicians || 0,
    });
  } catch (err: any) {
    console.error("getRequiredSkills ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to fetch required skills" });
  }
};

export const setRequiredSkills = async (req: Request, res: Response) => {
  try {
    const id = normalizeId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid contract id" });
    const existing = await Contract.findById(id).lean();
    if (!existing) return res.status(404).json({ message: "Contract not found" });

    const body = req.body as any;
    const incoming = Array.isArray(body.requiredSkills) ? body.requiredSkills : [];

    // CON 07 (FIX 4) — one row per skill. A contract requires a skill or it does not; the same
    // skill cannot sit in the set twice at two different experience bars (e.g. Diabetes@2yrs AND
    // @5yrs). DECISION: reject the whole request (400) rather than silently de-duplicate or keep a
    // last-one-wins row, so the caller sees the conflict and resolves it. Skill names are matched
    // case-insensitively (suitability matching is case-insensitive too).
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const s of incoming) {
      const key = String(s?.skill || "").trim().toLowerCase();
      if (!key) continue;
      if (seen.has(key)) duplicates.add(String(s?.skill || "").trim());
      seen.add(key);
    }
    if (duplicates.size > 0) {
      return res.status(400).json({
        message: `A skill may be listed only once. Duplicate skill(s): ${[...duplicates].join(", ")}.`,
        code: "DUPLICATE_REQUIRED_SKILL",
        duplicates: [...duplicates],
      });
    }

    // CON 07 — replace the required-skills set in the REAL contract_required_skills table (§10 Q1).
    const before = await ContractRequiredSkill.findByContract(id);
    const requiredSkills = await ContractRequiredSkill.replaceForContract(id, incoming);

    // minClinicians is a contract-level scalar → stays on the contract record.
    let updated = existing;
    if (body.minClinicians !== undefined) {
      updated = await Contract.findByIdAndUpdate(id, { $set: { minClinicians: body.minClinicians } }, { new: true }).lean();
    }

    await logAudit(req, "UPDATE_CONTRACT", "Contract", {
      resourceId: id,
      detail: `Contract required skills updated: ${updated.title}`,
      before: safeJson({ requiredSkills: before }),
      after: safeJson({ requiredSkills }),
    });

    return res.json({
      contract: serializeContract(updated),
      requiredSkills,
      message: "Required skills updated",
    });
  } catch (err: any) {
    console.error("setRequiredSkills ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to update required skills" });
  }
};

/* ── CON 08 — suitable clinicians (skill-name matching + restriction hard-block + gaps) ── */

export const getSuitableClinicians = async (req: Request, res: Response) => {
  try {
    const contract = await loadContractForRead(req, req.params.id);
    if (!contract) return res.status(404).json({ message: "Contract not found" });

    // CON 07 — required skills from the REAL contract_required_skills table (§10 Q1), normalised to
    // case-insensitive name keys (§10 pt8 shape: {skill, minExperienceYears, clinicianType?}).
    const requiredSkillRows = await ContractRequiredSkill.findByContract(String(contract._id));
    const required = requiredSkillRows
      .map((s: any) => ({
        skill: String(s?.skill || "").trim(),
        key: String(s?.skill || "").trim().toLowerCase(),
        minExperienceYears: s?.minExperienceYears ?? null,
        clinicianType: s?.clinicianType ?? null,
      }))
      .filter((s: any) => s.key);

    // Restriction is keyed to the contract's client (entityType is lowercase: "pcn" | "practice").
    const entityType = String(contract.clientType || "").toLowerCase();
    const entityId = String(contract.client || "");

    const clinicians = await Clinician.find({}).lean();
    const suitable: any[] = [];
    const coveredSkillKeys = new Set<string>();

    for (const c of clinicians as any[]) {
      const cid = String(c._id ?? c.id);

      // HARD BLOCK (§10 rule 07): a clinician restricted at THIS client is NEVER offered and does
      // NOT count toward covering a required skill. Reuses the Module 03 restriction check.
      if (entityId && (await isRestrictedAtEntity(cid, entityType, entityId))) continue;

      const skillSet = new Set(
        (c.specialisms || []).map((x: any) => String(x || "").trim().toLowerCase()).filter(Boolean)
      );
      const matched = required.filter((r: any) => skillSet.has(r.key));
      if (matched.length === 0) continue; // contributes no required skill → not suitable

      matched.forEach((m: any) => coveredSkillKeys.add(m.key));
      const missing = required.filter((r: any) => !skillSet.has(r.key));
      suitable.push({
        clinicianId: cid,
        fullName: c.fullName || "",
        clinicianType: c.clinicianType || "",
        status: c.status || "",
        compliancePercentage: c.compliancePercentage ?? null,
        matchedSkills: matched.map((m: any) => m.skill),
        missingSkills: missing.map((m: any) => m.skill),
        // A-pt9: a "full match" clinician carries every required skill (experience NOT considered — see below).
        fullMatch: required.length > 0 && missing.length === 0,
      });
    }

    // Best candidates first (most required skills matched).
    suitable.sort((a, b) => b.matchedSkills.length - a.matchedSkills.length);

    // GAPS (A-pt9): required skills that NO non-restricted clinician can cover.
    const gaps = required.filter((r: any) => !coveredSkillKeys.has(r.key)).map((r: any) => r.skill);

    return res.json({
      contractId: contract._id,
      requiredSkills: requiredSkillRows,
      // §10 pt8 — clinical systems come from the PCN record, not the contract.
      requiredSystems: await clientRequiredSystems(contract),
      requiredSystemsSource: "pcn_record",
      minClinicians: contract.minClinicians || 0,
      // A-pt10 (manual; M05 bookings later) — from the REAL contract_clinicians table (§10 Q1).
      assignedClinicians: await ContractClinician.findByContract(String(contract._id)),
      suitable,
      gaps,
      matchingImplemented: true,
      // EXPERIENCE limitation — NOT fabricated: we match on skill NAME presence only. Module 03 has
      // no structured clinician experience field, so the required minExperienceYears (§10 pt8)
      // cannot be matched yet; experience matching awaits an M03 structured experience field.
      experienceMatching: {
        implemented: false,
        reason:
          "Skill-name presence only. Module 03 has no structured clinician experience field, so required minExperienceYears (§10 pt8) is not matched yet.",
      },
      assumptions: {
        "pt9":
          "A required skill is 'covered' if any non-restricted clinician lists it; a gap is a required skill no non-restricted clinician has.",
        "pt10": "assigned_clinicians is recorded manually now; automatic assignment from Module 05 bookings is later.",
      },
    });
  } catch (err: any) {
    console.error("getSuitableClinicians ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to fetch suitable clinicians" });
  }
};

/* ── CON 08 — manual assigned clinicians (A-pt10; M05 bookings later) ── */

export const setAssignedClinicians = async (req: Request, res: Response) => {
  try {
    const id = normalizeId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid contract id" });
    const existing = await Contract.findById(id).lean();
    if (!existing) return res.status(404).json({ message: "Contract not found" });

    const input = ((req.body as any).assignedClinicians || []).map((a: any) => ({
      clinicianId: String(a.clinicianId || "").trim(),
      name: a.name ? String(a.name) : "",
      note: a.note ? String(a.note) : "",
    }));

    // CON 08 (FIX 3) — validate every clinicianId BEFORE touching the table. The link table has no
    // FK (the contract record lives in app_records, the clinician in app_records too), so existence
    // is checked explicitly here or a bad id would either 500 (malformed → UUID column) or save a
    // dangling row silently. Nothing is written unless every id is a real, existing clinician.
    const malformed = input.filter((a: any) => !isUuid(a.clinicianId)).map((a: any) => a.clinicianId);
    if (malformed.length > 0) {
      return res.status(400).json({
        message: `Invalid clinicianId(s): ${malformed.join(", ")}. Each must be a valid clinician id.`,
        code: "INVALID_CLINICIAN_ID",
        invalid: malformed,
      });
    }
    const uniqueIds = [...new Set(input.map((a: any) => a.clinicianId))];
    if (uniqueIds.length > 0) {
      const found = await Clinician.find({ _id: { $in: uniqueIds } }).lean();
      const foundIds = new Set(found.map((c: any) => String(c._id ?? c.id)));
      const missing = uniqueIds.filter((cid: any) => !foundIds.has(String(cid)));
      if (missing.length > 0) {
        return res.status(404).json({
          message: `Unknown clinician(s): ${missing.join(", ")}. Nothing was saved.`,
          code: "CLINICIAN_NOT_FOUND",
          missing,
        });
      }
    }

    // CON 08 — replace the assigned-clinician set in the REAL contract_clinicians table (§10 Q1).
    const before = await ContractClinician.findByContract(id);
    const assignedClinicians = await ContractClinician.replaceForContract(id, input, userId(req) || null);

    await logAudit(req, "CONTRACT_ASSIGNED_CLINICIANS", "Contract", {
      resourceId: id,
      detail: `Contract assigned clinicians updated (${assignedClinicians.length})`,
      before: safeJson({ assignedClinicians: before }),
      after: safeJson({ assignedClinicians }),
    });

    return res.json({ assignedClinicians, message: "Assigned clinicians updated" });
  } catch (err: any) {
    console.error("setAssignedClinicians ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to update assigned clinicians" });
  }
};

/* ── CON 09 — finance summary (annual value + adjustment/spend data for M09) ── */

export const getContractFinanceSummary = async (req: Request, res: Response) => {
  try {
    const contract = await loadContractForRead(req, req.params.id);
    if (!contract) return res.status(404).json({ message: "Contract not found" });

    const adjustments = await ContractAdjustment.find({ contract: contract._id }).sort({ createdAt: -1 }).lean();
    const adjustedSpendTotalPence = adjustments.reduce(
      (sum: number, a: any) => sum + (Number(a.adjustedSpendPence) || 0),
      0
    );
    const currency = contract.currency || "GBP";
    const spendToDatePence = contract.spendToDatePence ?? null;

    return res.json({
      contractId: contract._id,
      currency,
      // §10 Q2 — every money figure here is INTEGER PENCE (the `*Pence` fields); the plain fields are
      // the pounds equivalent, converted at this boundary for M09/M13 which use plain-number money.
      moneyUnit: CONTRACT_MONEY_UNIT,
      annualValuePence: contract.annualValuePence ?? null,
      annualValue: penceToPounds(contract.annualValuePence),
      annualValueFormatted: formatPence(contract.annualValuePence, currency),
      contractValuePence: contract.contractValuePence ?? null,
      contractValue: penceToPounds(contract.contractValuePence),
      contractValueFormatted: formatPence(contract.contractValuePence, currency),
      spendToDatePence,
      spendToDate: penceToPounds(spendToDatePence),
      spendToDateFormatted: formatPence(spendToDatePence, currency),
      adjustments: adjustments.map((a: any) => ({
        id: String(a._id),
        type: a.type,
        hoursPerWeekChange: a.hoursPerWeekChange ?? null,
        valueChangePence: a.valueChangePence ?? null,
        adjustedSpendPence: a.adjustedSpendPence ?? 0,
        startDate: a.startDate ?? null,
        endDate: a.endDate ?? null,
        reason: a.reason || "",
      })),
      adjustedSpendTotalPence,
      effectiveSpendWithAdjustmentsPence: (Number(spendToDatePence) || 0) + adjustedSpendTotalPence,
      note: "CON 09 data for the Finance Dashboard (Module 09/13). The 'spend exceeds contract value' alert is Module 09.",
      assumptions: {
        "A-pt11":
          "Which spend figure drives the M09 over-spend check (spendToDate alone, or spendToDate + adjustedSpend total) is pending CPS — both are exposed here.",
      },
    });
  } catch (err: any) {
    console.error("getContractFinanceSummary ERROR:", err?.message);
    return res.status(500).json({ message: "Failed to fetch finance summary" });
  }
};
