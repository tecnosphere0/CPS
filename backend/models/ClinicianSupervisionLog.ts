import { createModel } from "../lib/model.js";
import { createTableStore } from "../lib/tableStore.js";
import { ensureClinicianRow } from "../lib/syncClinicianStub.js";

/**
 * ClinicianSupervisionLog: the supervision sessions as the Module 03 routes know them, stored in the
 * table `supervisions` (TRN 01). Only the columns these routes use are mapped, so a save here never
 * changes the others, such as the session's status. The `status` some old records have is free text, not
 * that column: like actionItems it is kept in legacy_fields. Module 07 step 2 replaces these routes.
 */
const store = createTableStore({
  table: "supervisions",
  extra: "legacy_fields",
  indexed: ["clinician"],
  columns: [
    { field: "clinician",             column: "clinician_id",            type: "uuid" },
    { field: "supervisor",            column: "supervisor_id",           type: "userRef" },
    { field: "sessionDate",           column: "scheduled_date",          type: "date" },
    { field: "type",                  column: "type",                    type: "textNull", values: ["monthly", "remote", "reflection_incident"] },
    { field: "ragStatus",             column: "rag_status",              type: "textNull", values: ["red", "amber", "green"] },
    { field: "ragManual",             column: "rag_manual",              type: "boolean", notNull: true },
    { field: "notes",                 column: "notes",                   type: "text", notNull: true },
    { field: "reflection",            column: "reflection_text",         type: "textNull" },
    { field: "reflectionSubmittedAt", column: "reflection_submitted_at", type: "timestamp" },
    { field: "reflectionStatus",      column: "reflection_status",       type: "textNull" },
    { field: "createdBy",             column: "created_by",              type: "userRef" },
  ],
  async write(record) {
    await ensureClinicianRow(String(record.clinician?._id ?? record.clinician ?? ""));
    // The text decides: one that was submitted without it stays pending. A draft (a status, no time) stays a draft.
    const hasText = /\S/.test(String(record.reflection ?? ""));
    if (hasText && (record.reflectionSubmittedAt || !record.reflectionStatus)) record.reflectionStatus = "completed";
    else if (record.reflectionSubmittedAt || ["remote", "reflection_incident"].includes(record.type)) record.reflectionStatus ??= "pending";
    record.notes ??= ""; // null empties it
    return record;
  },
});

const ClinicianSupervisionLog = createModel({
  modelName: "ClinicianSupervisionLog",
  store,
  refs: {
    clinician:  { model: "Clinician" },
    supervisor: { model: "User" },
    createdBy:  { model: "User" },
  },
  defaults: {
    clinician:    null,
    sessionDate:  null,      // "YYYY-MM-DD"
    ragStatus:    "green",   // red | amber | green
    ragManual:    true,      // these routes only take a colour chosen by a person (TRN 02)
    notes:        "",
    actionItems:  [],        // [{ text, dueDate, done }]
    supervisor:   null,
    createdBy:    null,
  },
});

export default ClinicianSupervisionLog;
