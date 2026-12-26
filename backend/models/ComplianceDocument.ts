import { createModel } from "../lib/model.js";
import { createTableStore } from "../lib/tableStore.js";
import { applicableToOf, requiredForFrom } from "../config/complianceCatalogue.js";

/**
 * ComplianceDocument model: the catalogue of clinician documents (CMP 01).
 * Stored in the table `compliance_catalogue`.
 *
 * UPDATED (Apr 2026):
 *   - Added: defaultReminderDays  (was in seed but missing from model)
 *   - Added: notes                (admin notes per document type)
 *   - Added: visibleToClinicianl  (clinician self-upload — blueprint section 06)
 *   - Added: clinicianCanUpload   (blueprint: "clinicians upload their own certs")
 *   - Kept:  all existing fields unchanged
 */

const store = createTableStore({
  table: "compliance_catalogue",
  columns: [
    { field: "name",                column: "name",                  type: "text", notNull: true },
    { field: "aliases",             column: "aliases",               type: "array", notNull: true },
    { field: "description",         column: "description",           type: "text", notNull: true },
    { field: "category",            column: "category",              type: "text", notNull: true },
    { field: "requiredFor",         column: "required_for",          type: "array", notNull: true },
    { field: "preStartRequired",    column: "pre_start_required",    type: "boolean", notNull: true },
    { field: "expirable",           column: "expires",               type: "boolean" },
    { field: "defaultExpiryDays",   column: "default_validity_days", type: "integer" },
    { field: "defaultReminderDays", column: "default_reminder_days", type: "integer" },
    { field: "reminderDays",        column: "reminder_days",         type: "array", notNull: true },
    { field: "displayOrder",        column: "display_order",         type: "integer", notNull: true },
    { field: "active",              column: "active",                type: "boolean", notNull: true },
    { field: "autoSendOnBooking",   column: "auto_send_on_booking",  type: "boolean", notNull: true },
    { field: "clinicianCanUpload",  column: "clinician_can_upload",  type: "boolean", notNull: true },
    { field: "visibleToClinician",  column: "visible_to_clinician",  type: "boolean", notNull: true },
    { field: "templateFileUrl",     column: "template_file_url",     type: "text", notNull: true },
    { field: "templateFileName",    column: "template_file_name",    type: "text", notNull: true },
    { field: "notes",               column: "notes",                 type: "text", notNull: true },
    { field: "createdBy",           column: "created_by",            type: "userRef" },
    { field: "updatedBy",           column: "updated_by",            type: "userRef" },
  ],
  read: (record) => ({ ...record, mandatory: record.requiredFor.length > 0, applicableTo: applicableToOf(record.requiredFor) }),
  write: (record) => ({ ...record, requiredFor: record.requiredFor ?? requiredForFrom(record) }),
});

const ComplianceDocument = createModel({
  modelName: "ComplianceDocument",
  store,
  defaults: {
    // ── Core ───────────────────────────────────────────────
    name:        "",
    description: "",

    // ── Categorisation ─────────────────────────────────────
    category:     "other",       // "identity" | "dbs" | "insurance" | "training" | "clinical" | "other"
    aliases:      [],            // other names the same document is stored under
    // Who must hold it: `requiredFor` (technician | ip | pharmacist; empty = optional). `mandatory`
    // and `applicableTo` are worked out from it (config/complianceCatalogue.ts).
    displayOrder: 0,

    // ── Rules ──────────────────────────────────────────────
    expirable:        null,      // null = not decided yet (section 10 pt22)
    active:           true,

    // ── Expiry & reminders ─────────────────────────────────
    defaultExpiryDays:  null,    // no assumed validity (section 10 pt22)
    defaultReminderDays: 28,     // NEW: was in seed but missing from model
    reminderDays:       [30, 14, 7, 0],

    // ── Booking rules ──────────────────────────────────────
    autoSendOnBooking: false,    // auto-send to clinician on booking
    preStartRequired:  false,    // must be complete before first shift

    // ── Clinician self-upload ──────────────────────────────
    // Blueprint section 06: "clinicians upload their own certificates directly"
    clinicianCanUpload:   true,  // NEW: can clinician upload this themselves?
    visibleToClinician:   true,  // NEW: can clinician see this document's status?

    // ── Template ───────────────────────────────────────────
    templateFileUrl:  "",
    templateFileName: "",

    // ── Admin notes ────────────────────────────────────────
    notes: "",                   // NEW: internal admin notes about this doc type

    // ── Meta ───────────────────────────────────────────────
    createdBy: null,
    updatedBy: null,
  },
});

export default ComplianceDocument;