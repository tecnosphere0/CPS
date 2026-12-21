import { createModel } from "../lib/model.js";

/**
 * Contract model — Module 04 (Contract Management).
 *
 * Runtime store: the project's JSONB record layer (lib/model createModel → `app_records`),
 * matching Module 03. The contract record itself + its adjustments stay JSON (ContractAdjustment).
 * §10 Q1 (confirmed 16 Dec): the two link tables ARE relational and written at runtime —
 * contract_required_skills (CON 07) and contract_clinicians (CON 08) are REAL Postgres tables
 * accessed via raw SQL (models/ContractRequiredSkill, models/ContractClinician), queryable BOTH
 * ways (by contract and by skill / clinician). They are standalone (contract_id is a plain UUID,
 * no FK — the contract lives in app_records). CON 08 suitability is DERIVED from the real
 * contract_required_skills rows + the Module 03 restriction check.
 *
 * A contract is the SOURCE OF TRUTH for contract lifecycle + value/spend (A-pt2). It belongs to
 * ONE client — a PCN or a Practice (A-pt3). It references the Module 02 client but does NOT
 * duplicate or migrate the M02 inline contract fields, and does NOT modify M02 writers.
 *
 * CON coverage: CON 01 (record & types), CON 04 (renewal mgmt), CON 05 (renewals-due/alerts),
 * CON 09 (value & spend — integer pence), CON 10 (renewal-presentation tracking), CON 11
 * (history & audit via AuditLog + the ContractAdjustment child). CON 02 = inline
 * `contractDocuments[]`; CON 03 = docusign fields; CON 06 = ContractAdjustment child;
 * CON 07 = contract_required_skills table; CON 08 = contract_clinicians table + derived suitability.
 *
 * Monetary fields use the `…Pence` suffix = INTEGER pence (lib/money). This diverges from M02's
 * plain numbers — FLAGGED for Sir (A-money).
 */

const Contract = createModel({
  modelName: "Contract",
  refs: {
    // `client` is polymorphic across CONTRACT_CLIENT_TYPES (PCN|Practice) → stored as a plain id
    // (+ `clientType`), resolved in Step 2 rather than via a single-model populate ref.
    createdBy:             { model: "User" },  // who recorded it (audit/history; NOT the owner)
    signedBy:              { model: "User" },
    responsibleOpsManager: { model: "User" },  // §10 pt14 owner — "edit own" keys off THIS, not createdBy
  },
  defaults: {
    // ── CON 01 — identity, client link & type ───────────────
    title:        "",                 // human-readable contract name
    reference:    "",                 // optional external/contract reference
    clientType:   "PCN",              // PCN | Practice (CONTRACT_CLIENT_TYPES, A-pt3)
    client:       null,               // id of the linked Module 02 client (one client_id)
    clientName:   "",                 // denormalised client name for display/search
    contractType: "Direct",           // ARRS | EA | Direct (CONTRACT_TYPES)
    service:      "",                 // §10 pt14 service provided under the contract
    status:       "draft",            // draft | active | renewal_due | expired | terminated

    // ── CON 04 / CON 05 — dates, renewal management & alerts ─
    startDate:            null,       // ISO date or null
    endDate:              null,       // ISO date or null (or derive from length)
    renewalDate:          null,       // next renewal/review date (drives CON 05 alerts)
    renewalDiscussionDate: null,      // A-pt14 / CON 10 — when renewal is to be discussed
    renewalTermMonths:    12,         // CONTRACT_DEFAULT_RENEWAL_TERM_MONTHS
    autoRenew:            false,      // CONTRACT_DEFAULT_AUTO_RENEW
    renewalAlerts:        [],         // fired alert ledger: [{ daysBefore, firedAt }]

    // ── CON 10 — renewal presentation tracking ──────────────
    renewalPresentationStatus: "not_started", // CONTRACT_RENEWAL_PRESENTATION_STATUSES
    renewalPresentation: {
      preparedAt:  null,
      preparedBy:  null,              // User id
      presentedAt: null,
      outcome:     "",                // e.g. "renewed" | "declined" | "pending"
      notes:       "",
    },

    // ── CON 03 — DocuSign signing (§6.1 canonical status) ───
    docusignStatus:       "pending",  // CANONICAL: pending | sent | signed | expired
    docusignStatusNative: "",         // raw DocuSign-native state (traceability)
    docusignEnvelope: {
      envelopeId: "",
      sentAt:     null,
      signedAt:   null,
    },
    signedDate: null,
    signedBy:   null,                 // internal signer/owner (User ref), if recorded

    // ── CON 04 (Step 5) — renewal workflow + A-pt5 approval gate ─
    renewalEnteredAt: null,           // when the contract entered `renewing` (idempotency marker)
    renewalApproval: {
      approved:   false,              // A-pt5: a human must approve BEFORE any auto-send
      approvedBy: null,               // User id of the approver
      approvedAt: null,
      note:       "",
    },

    // ── CON 02 — contract document repository (inline) ───────
    // [{ docName, docType, status, fileUrl, fileName, storagePath, bucket, expiryDate,
    //    version, uploadedBy, uploadedAt, signingStatus, docusignEnvelopeId, notes }]
    contractDocuments: [],

    // ── CON 09 — value & spend (INTEGER PENCE; A-money) ──────
    currency:            "GBP",
    contractValuePence:  null,        // total contract value in pence
    annualValuePence:    null,        // annualised value in pence
    hourlyRatePence:     null,        // agreed clinician hourly rate in pence
    spendToDatePence:    null,        // recorded spend against the contract in pence

    // ── CON 07 / CON 08 — required skills & assigned clinicians ──────
    // These are NOT stored on the contract JSON. §10 Q1 (confirmed 16 Dec): they are REAL relational
    // link tables — contract_required_skills { skill, minExperienceYears, clinicianType? } and
    // contract_clinicians { clinicianId, name, note, assignedBy, assignedAt } — written at runtime via
    // raw SQL (models/ContractRequiredSkill, models/ContractClinician) and queryable BOTH ways. `level`
    // skill bands are removed (§10 pt8). Required clinical SYSTEMS come from the PCN record's
    // `requiredSystems`, read from the client (not stored here).
    minClinicians:      0,            // headcount the contract needs (CON 08 gap analysis) — a scalar, stays here

    // ── §10 pt14 — ownership / new-business fields ───────────
    responsibleOpsManager: null,      // the owning ops manager (a User) — ownership, independent of createdBy
    reasonWon:             "",        // why/how the contract was won
    newBusinessOrRenewal:  "new_business", // CONTRACT_NEW_BUSINESS_TYPES: new_business | renewal

    // ── Misc ────────────────────────────────────────────────
    notes:      "",
    isActive:   true,
    createdBy:  null,                 // who recorded the contract (audit/history only)
  },
});

export default Contract;
