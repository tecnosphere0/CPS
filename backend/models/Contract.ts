import { createModel } from "../lib/model.js";

/**
 * Contract model — Module 04 (Contract Management).
 *
 * Runtime store: the project's JSONB record layer (lib/model createModel → `app_records`),
 * matching Module 03. A Prisma model + migration define the real `contracts` table for parity
 * (as the init migration does for M02/M03). The relational child tables
 * (contract_required_skills, contract_clinicians) are defined in Prisma for parity but are NOT
 * written at runtime — required skills live inline here, and clinician suitability (CON 08) is
 * DERIVED in Step 2. Refs are kept normalised so a later promotion to real child tables is
 * low-cost (OPEN ITEM for Sir — see contractConfig / PR description).
 *
 * A contract is the SOURCE OF TRUTH for contract lifecycle + value/spend (A-pt2). It belongs to
 * ONE client — a PCN or a Practice (A-pt3). It references the Module 02 client but does NOT
 * duplicate or migrate the M02 inline contract fields, and does NOT modify M02 writers.
 *
 * CON coverage: CON 01 (record & types), CON 04 (renewal mgmt), CON 05 (renewals-due/alerts),
 * CON 09 (value & spend — integer pence), CON 10 (renewal-presentation tracking), CON 11
 * (history & audit via AuditLog + the ContractAdjustment child). CON 02 = inline
 * `contractDocuments[]`; CON 03 = docusign fields; CON 06 = ContractAdjustment child;
 * CON 07 = structured `requiredSkills[]`; CON 08 = derived in Step 2.
 *
 * Monetary fields use the `…Pence` suffix = INTEGER pence (lib/money). This diverges from M02's
 * plain numbers — FLAGGED for Sir (A-money).
 */

const Contract = createModel({
  modelName: "Contract",
  refs: {
    // `client` is polymorphic across CONTRACT_CLIENT_TYPES (PCN|Practice) → stored as a plain id
    // (+ `clientType`), resolved in Step 2 rather than via a single-model populate ref.
    createdBy:      { model: "User" },
    signedBy:       { model: "User" },
    ownerUser:      { model: "User" },  // A-pt14 responsible ops manager (owner_user_id)
    accountManager: { model: "User" },  // A-pt14 account_manager_id
  },
  defaults: {
    // ── CON 01 — identity, client link & type ───────────────
    title:        "",                 // human-readable contract name
    reference:    "",                 // optional external/contract reference
    clientType:   "PCN",              // PCN | Practice (CONTRACT_CLIENT_TYPES, A-pt3)
    client:       null,               // id of the linked Module 02 client (one client_id)
    clientName:   "",                 // denormalised client name for display/search
    contractType: "Direct",           // ARRS | EA | Direct (CONTRACT_TYPES) — ASSUMPTION CON01
    service:      "",                 // A-pt14 service provided under the contract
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

    // ── CON 07 — required skills & experience (A-pt8) ────────
    // [{ skill, experienceYears, level }] — skill names reuse M03 specialisms vocabulary
    requiredSkills:     [],
    requiredSystems:    [],           // ["EMIS", "SystmOne", ...]
    requiredExperience: "",           // free-text supplementary requirement
    minClinicians:      0,            // headcount the contract needs (CON 08 gap analysis)

    // ── CON 08 — manually assigned clinicians (A-pt10; M05 bookings later) ──
    // [{ clinicianId, name, note, assignedAt, assignedBy }]
    assignedClinicians: [],

    // ── A-pt14 — ownership / new-business fields ─────────────
    ownerUser:      null,             // responsible ops manager (owner_user_id)
    accountManager: null,             // account_manager_id
    reasonSecured:  "",               // why/how the contract was won

    // ── Misc ────────────────────────────────────────────────
    notes:      "",
    isActive:   true,
    createdBy:  null,                 // §10 pt13 ownership scoping (ops_manager own records)
  },
});

export default Contract;
