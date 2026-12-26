import { createModel } from "../lib/model.js";
import { createTableStore } from "../lib/tableStore.js";

/**
 * ComplianceCertificate — one certificate under a clinician's document, such as a course under
 * Mandatory Training (CMP 04). Stored in the table `compliance_certificates`.
 */
const store = createTableStore({
  table: "compliance_certificates",
  indexed: ["document"],
  columns: [
    { field: "document",       column: "document_id",       type: "uuid" },
    { field: "name",           column: "name",              type: "text", notNull: true },
    { field: "status",         column: "status",            type: "text", notNull: true },
    { field: "fileUrl",        column: "file_url",          type: "text" },
    { field: "fileName",       column: "file_name",         type: "text" },
    { field: "storagePath",    column: "storage_path",      type: "text" },
    { field: "bucket",         column: "bucket",            type: "text" },
    { field: "expiryDate",     column: "expiry_date",       type: "date" },
    { field: "noFileOnRecord", column: "no_file_on_record", type: "boolean", notNull: true },
    { field: "uploadedBy",     column: "uploaded_by",       type: "textNull" },
    { field: "uploadedAt",     column: "uploaded_at",       type: "timestamp" },
    { field: "approvedBy",     column: "approved_by",       type: "userRef" },
    { field: "approvedAt",     column: "approved_at",       type: "timestamp" },
    { field: "rejectedBy",     column: "rejected_by",       type: "userRef" },
    { field: "rejectedAt",     column: "rejected_at",       type: "timestamp" },
    { field: "rejectReason",   column: "reject_reason",     type: "text" },
  ],
});

const ComplianceCertificate = createModel({
  modelName: "ComplianceCertificate",
  store,
  refs: {
    document:   { model: "ClinicianComplianceDoc" },
    approvedBy: { model: "User" },
    rejectedBy: { model: "User" },
  },
  defaults: {
    document:       null,
    name:           "",
    status:         "uploaded",        // uploaded | approved | rejected | expired
    fileUrl:        "",
    fileName:       "",
    storagePath:    "",
    bucket:         "",
    expiryDate:     null,              // "YYYY-MM-DD"
    noFileOnRecord: false,
    uploadedBy:     null,
    uploadedAt:     null,
    approvedBy:     null,
    approvedAt:     null,
    rejectedBy:     null,
    rejectedAt:     null,
    rejectReason:   "",
  },
});

export default ComplianceCertificate;
