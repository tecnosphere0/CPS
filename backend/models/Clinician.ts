import { createModel } from "../lib/model.js";

/**
 * Clinician model — Module 3 (Clinician Management)
 *
 * Stored in `app_records` with model = "Clinician".
 * Mirrors the SQL spec at backend/sql/clinicians/001_create_clinicians.sql
 * but uses the project's JSONB record layer instead of a dedicated table.
 */

const Clinician = createModel({
  modelName: "Clinician",
  refs: {
    user:       { model: "User" },
    opsLead:    { model: "User" },
    supervisor: { model: "User" },
    createdBy:  { model: "User" },
  },
  defaults: {
    // ── Identity (linked User account is optional) ──────────
    user:           null,
    fullName:       "",
    clinicianType:  "Pharmacist",   // Pharmacist | Technician | IP (see CLINICIAN_TYPES)
    gphcNumber:     "",
    gphcExpiry:     null,           // §6.1 GPhC registration expiry (ISO date or null)
    smartCard:      "",

    // ── Record status & derived compliance (§6.1) ──────────
    status:                "onboarding",  // active | inactive | onboarding (CLINICIAN_STATUSES)
    compliancePercentage:  0,             // DERIVED/display figure from compliance docs (0–100)

    // ── Contact ─────────────────────────────────────────────
    phone:          "",
    email:          "",
    addressLine1:   "",
    addressLine2:   "",
    city:           "",
    postcode:       "",

    emergencyContacts: [],   // [{ name, relationship, phone, email }]

    // ── Contract (§6.1; §10 pt2 — employment-type, single by default) ──
    contractType:   "employed", // employed | contractor | limited_company (CLINICIAN_CONTRACT_TYPES)
    noticePeriod:   "",         // e.g. "1 month"
    workingHours:   0,          // weekly contracted hours (number)
    startDate:      null,
    endDate:        null,

    // ── Availability & shadowing (§6.2 Tab9; §10 pt9 — weekly pattern) ──
    availability: {
      shape: "weekly",          // "weekly" | "dates" (AVAILABILITY_SHAPE)
      days:  [],                // ["Mon","Tue",...] for a weekly pattern
      hours: 0,                 // available hours per week
      notes: "",
    },
    shadowing: {
      days:  [],                // days offered to shadow new starters
      times: "",                // e.g. "Tue/Wed mornings"
    },

    // ── People links ────────────────────────────────────────
    opsLead:        null,
    supervisor:     null,

    // ── Skills / specialism ─────────────────────────────────
    specialisms:        [],    // ["Diabetes", "Asthma", ...]
    futurePotential:    "",
    scopeWorkstreams:   [],    // ["SMR", "EHCH", ...]
    shadowingAvailable: false,
    systemsInUse:       [],    // ["EMIS", "SystmOne", "ICE", "AccuRx", ...]

    // ── Onboarding (checklist + welcome pack metadata) ──────
    onboarding: {
      welcomePackSent:   false,
      welcomePackSentAt: null,
      welcomePackSentBy: null,
      mobilisationPlan:  false,
      systemsRequested:  false,
      smartcardOrdered:  false,
      contractSigned:    false,
      indemnityVerified: false,
      inductionBooked:   false,
      notes:             "",
    },

    // ── CPPE training tracker ───────────────────────────────
    cppeStatus: {
      enrolled:     false,
      exempt:       false,
      completed:    false,
      startDate:    null, // §6.2 Tab7 CPPE start (drives the §10 pt8 28-day/18-month deadlines)
      enrolledAt:   null,
      completedAt:  null,
      progressPct:  0,
      modules:      [],   // [{ name, status, completedAt }]
      notes:        "",
    },

    // ── Flags ───────────────────────────────────────────────
    isRestricted:   false,
    restrictReason: "",
    isActive:       true,

    // ── Misc ────────────────────────────────────────────────
    notes:      "",
    createdBy:  null,
  },
});

export default Clinician;
