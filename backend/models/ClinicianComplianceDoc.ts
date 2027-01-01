import { createModel } from "../lib/model.js";
import { createTableStore } from "../lib/tableStore.js";
import { ensureClinicianRow } from "../lib/syncClinicianStub.js";
import { query } from "../config/db.js";

/**
 * ClinicianComplianceDoc — one compliance document of one clinician (CMP 02).
 * Stored in the table `clinician_compliance_docs`, linked to `clinicians` and to the catalogue.
 */

/** The catalogue entry a document is for: the one in its key or, without one, the one it is named after. */
async function findCatalogueId(docKey: string, docName: string): Promise<string | null> {
  const result = await query(
    `SELECT id FROM compliance_catalogue
      WHERE id::text = $1 OR lower(name) = lower(btrim($2)) OR lower(btrim($2)) IN (SELECT lower(a) FROM unnest(aliases) a)
      ORDER BY (id::text = $1) DESC, (lower(name) = lower(btrim($2))) DESC LIMIT 1`,
    [docKey || "", docName || ""]
  );
  return result.rows[0]?.id ?? null;
}

const store = createTableStore({
  table: "clinician_compliance_docs",
  indexed: ["clinician"],
  columns: [
    { field: "clinician",      column: "clinician_id",      type: "uuid" },
    { field: "catalogueId",    column: "catalogue_id",      type: "uuid" },
    { field: "docName",        column: "doc_name",          type: "text" },
    { field: "docKey",         column: "doc_key",           type: "text" },
    { field: "status",         column: "status",            type: "text", notNull: true },
    { field: "fileUrl",        column: "file_url",          type: "text" },
    { field: "fileName",       column: "file_name",         type: "text" },
    { field: "storagePath",    column: "storage_path",      type: "text" },
    { field: "bucket",         column: "bucket",            type: "text" },
    { field: "expiryDate",     column: "expiry_date",       type: "date" },
    { field: "mandatory",      column: "mandatory",         type: "boolean" },
    { field: "noFileOnRecord", column: "no_file_on_record", type: "boolean", notNull: true },
    { field: "uploadedBy",     column: "uploaded_by",       type: "textNull" },
    { field: "uploadedAt",     column: "uploaded_at",       type: "timestamp" },
    { field: "approvedBy",     column: "approved_by",       type: "userRef" },
    { field: "approvedAt",     column: "approved_at",       type: "timestamp" },
    { field: "rejectedBy",     column: "rejected_by",       type: "userRef" },
    { field: "rejectedAt",     column: "rejected_at",       type: "timestamp" },
    { field: "rejectReason",   column: "reject_reason",     type: "text" },
    { field: "notes",          column: "notes",             type: "text" },
  ],
  async write(record) {
    await ensureClinicianRow(String(record.clinician?._id ?? record.clinician ?? ""));
    if (!record.catalogueId) record.catalogueId = await findCatalogueId(record.docKey, record.docName);
    if (!record.docKey) record.docKey = record.catalogueId ?? "";
    if (record.fileUrl) record.noFileOnRecord = false;
    return record;
  },
});

const ClinicianComplianceDoc = createModel({
  modelName: "ClinicianComplianceDoc",
  store,
  refs: {
    clinician:  { model: "Clinician" },
    approvedBy: { model: "User" },
    rejectedBy: { model: "User" },
  },
  defaults: {
    clinician:      null,
    catalogueId:    null,              // the catalogue entry; found from docKey / docName when not given
    docName:        "",                // e.g. "DBS Certificate"
    docKey:         "",                // the catalogue id or a slug for the doc type
    status:         "missing",         // missing | uploaded | approved | expired | rejected
    fileUrl:        "",
    fileName:       "",
    storagePath:    "",
    bucket:         "",
    expiryDate:     null,              // "YYYY-MM-DD"
    mandatory:      true,
    noFileOnRecord: false,             // imported without a file (section 10 pt16)
    uploadedBy:     "clinician",       // "clinician" | "ops" | user id
    uploadedAt:     null,
    approvedBy:     null,
    approvedAt:     null,
    rejectedBy:     null,
    rejectedAt:     null,
    rejectReason:   "",
    notes:          "",
  },
});

export default ClinicianComplianceDoc;
