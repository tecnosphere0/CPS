import { createModel } from "../lib/model.js";
import { createTableStore, isUuid } from "../lib/tableStore.js";
import { syncClinicianStub } from "../lib/syncClinicianStub.js";
import { query } from "../config/db.js";
import Clinician from "./Clinician.js";

/**
 * ClinicianComplianceDoc — one compliance document of one clinician (CMP 02).
 * Stored in the table `clinician_compliance_docs`, linked to `clinicians` and to the catalogue.
 */

/** The documents hang off `clinicians`: a clinician that is only in app_records gets their row first. */
async function ensureClinicianRow(clinicianId: string): Promise<void> {
  const found = await query(`SELECT 1 FROM clinicians WHERE id = $1`, [clinicianId]);
  if (found.rows.length) return;
  const clinician = await (Clinician as any).findById(clinicianId).lean();
  if (!clinician) throw Object.assign(new Error("Clinician not found"), { statusCode: 404, code: "CLINICIAN_NOT_FOUND" });
  await syncClinicianStub(clinician);
}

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
    const clinicianId = String(record.clinician?._id ?? record.clinician ?? "");
    if (!isUuid(clinicianId)) throw Object.assign(new Error("clinician is required"), { statusCode: 400, code: "INVALID_VALUE" });
    await ensureClinicianRow(clinicianId);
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
