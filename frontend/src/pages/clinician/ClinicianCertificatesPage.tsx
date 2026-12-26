import React, { useRef, useState } from "react";
import { useAppSelector } from "../../hooks/redux";
import { LoadingFallback } from "../../components/ui/Spinner";
import {
  useClinicianCompliance,
  useClinicianComplianceGroups,
  useSaveClinicianDoc,
} from "../../hooks/useClinicianCompliance";
import {
  ShieldCheck, ShieldAlert, ShieldX, Clock, Upload, FileText,
  CheckCircle2, XCircle, AlertTriangle, Paperclip, Loader2,
  RefreshCcw, AlertCircle, FileBadge
} from "lucide-react";
import { toast } from "sonner";
import {
  COMPLIANCE_ACCEPT, COMPLIANCE_FILE_HINT, clinicianMayUpload, complianceSections, hasCertificates, uploadProblem, type ComplianceRow,
} from "../../lib/complianceDocuments";
import { ComplianceCertificates } from "../../components/compliance/ComplianceCertificates";

const STATUS_CONFIG: Record<string, any> = {
  missing: {
    label    : "Required",
    badgeCls : "badge-red",
    cardBdr  : "border-red-200",
    Icon     : AlertTriangle,
    iconCls  : "bg-red-50 text-red-500",
  },
  uploaded: {
    label    : "Under Review",
    badgeCls : "badge-amber",
    cardBdr  : "border-amber-200",
    Icon     : Clock,
    iconCls  : "bg-amber-50 text-amber-500",
  },
  approved: {
    label    : "Approved",
    badgeCls : "badge-green",
    cardBdr  : "border-green-200",
    Icon     : ShieldCheck,
    iconCls  : "bg-green-50 text-green-600",
  },
  rejected: {
    label    : "Rejected — Reupload Required",
    badgeCls : "badge-red",
    cardBdr  : "border-red-200",
    Icon     : ShieldX,
    iconCls  : "bg-red-50 text-red-500",
  },
  expiring: {
    label    : "Expiring Soon",
    badgeCls : "badge-amber",
    cardBdr  : "border-amber-200",
    Icon     : Clock,
    iconCls  : "bg-amber-50 text-amber-500",
  },
  expired: {
    label    : "Expired",
    badgeCls : "badge-amber",
    cardBdr  : "border-orange-200",
    Icon     : ShieldAlert,
    iconCls  : "bg-orange-50 text-orange-500",
  },
};

const fmtDate = (d: string | Date | null | undefined) => {
  if (!d) return "—";
  try {
    const raw      = String(d);
    const datePart = raw.includes("T") ? raw.split("T")[0] : raw;
    const [y, m, day] = datePart.split("-");
    if (y && m && day) return `${day}/${m}/${y}`;
    return datePart;
  } catch {
    return String(d);
  }
};

export default function ClinicianCertificatesPage() {
  const user        = useAppSelector((s: any) => s.auth.user);
  const clinicianId = user?.clinicianId;
  const fileInputRefs   = useRef<Record<string, HTMLInputElement | null>>({});
  const [selectedFiles, setSelectedFiles] = useState<Record<string, File>>({});
  const [expiryDates,   setExpiryDates]   = useState<Record<string, string>>({});
  const [uploadingId,   setUploadingId]   = useState<string | null>(null);

  const { data, isLoading, error } = useClinicianCompliance(clinicianId);
  const { data: groupsData }       = useClinicianComplianceGroups(clinicianId);
  const checklist: ComplianceRow[] = data?.checklist || [];
  const docs     = complianceSections(checklist, groupsData?.groups, data?.docs).flatMap((s) => s.docs);
  const approved = checklist.filter((d) => d.status === "approved").length;

  const { mutateAsync: saveDoc } = useSaveClinicianDoc(clinicianId);

  const handleFileChange = (id: string, file?: File) => {
    if (file) {
      setSelectedFiles((prev) => ({ ...prev, [id]: file }));
    }
  };

  const handleUpload = async (doc: ComplianceRow) => {
    const id         = doc._id;
    const file       = selectedFiles[id];
    const expiryDate = doc.expirable === false ? "" : expiryDates[id] || "";
    const problem    = uploadProblem(file, expiryDate, !!doc.dateRequired);
    if (problem) { toast.error(problem); return; }
    setUploadingId(id);
    try {
      await saveDoc({ docId: doc.docId, file, data: { docName: doc.name, ...(!doc.other && { docKey: id }), ...(expiryDate && { expiryDate }) } });
      toast.success("Document uploaded. It counts once it has been approved.");
      setSelectedFiles((prev) => { const n = { ...prev }; delete n[id]; return n; });
      setExpiryDates((prev) => { const n = { ...prev }; delete n[id]; return n; });
    } catch (err: any) {
      toast.error(err.response?.data?.message || "Failed to upload document. Please try again.");
    } finally { setUploadingId(null); }
  };

  if (!clinicianId)
    return (
      <div className="flex flex-col items-center justify-center min-h-[400px] text-center px-6">
        <div className="w-14 h-14 rounded-2xl bg-slate-100 flex items-center justify-center mb-3">
          <AlertCircle size={24} className="text-slate-400" />
        </div>
        <p className="text-sm font-bold text-slate-600">Account not linked</p>
        <p className="text-xs text-slate-400 mt-1 max-w-xs">
          Your account is not linked to a clinician profile. Contact your administrator.
        </p>
      </div>
    );

  if (isLoading) return <LoadingFallback text="Loading documents..." />;

  if (error)
    return (
      <div className="alert-error m-4 animate-scale-in">
        <XCircle size={16} className="text-red-500 mt-0.5 shrink-0" />
        <p className="text-sm font-medium text-red-600">
          Failed to load compliance documents. Please try again.
        </p>
      </div>
    );

  return (
    <div className="max-w-full mx-auto px-2 py-6 space-y-6 animate-fade-up">

      {/* ── Page header ── */}
      <div className="card p-5 border-l-4 border-l-blue-500">
        <div className="flex items-center gap-2.5 mb-1">
          <div className="w-9 h-9 rounded-xl gradient-blue-indigo flex items-center justify-center
            shadow-[0_4px_12px_rgba(59,130,246,0.3)]">
            <FileBadge size={16} className="text-white" />
          </div>
          <h1 className="page-title">My Certificates</h1>
        </div>
        <p className="text-[13px] text-slate-500 ml-[2.875rem]">
          Upload required compliance documents for admin review. All must be approved before shift assignment.
        </p>
      </div>

      {/* Progress bar */}
      {docs.length > 0 && (
        <div className="card p-5 animate-scale-in">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-[13px] font-bold text-slate-700">Compliance Progress</h2>
            <span className="text-[12px] font-medium text-slate-500">
              {data?.percentage ?? 0}% · {approved} of {checklist.length} approved
            </span>
          </div>
          <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-blue-500 rounded-full transition-all duration-700 ease-out"
              style={{ width: `${data?.percentage ?? 0}%` }}
            />
          </div>
        </div>
      )}

      {/* Empty state */}
      {docs.length === 0 && (
        <div className="card flex flex-col items-center justify-center py-16 text-center">
          <div className="w-14 h-14 rounded-2xl bg-slate-100 flex items-center justify-center mb-3">
            <FileText size={24} className="text-slate-300" />
          </div>
          <p className="text-sm font-bold text-slate-500">No documents required</p>
          <p className="text-xs text-slate-400 mt-1">
            No compliance documents are required for you at the moment
          </p>
        </div>
      )}

      {/* ── Document cards ── */}
      <div className="space-y-3">
        {docs.map((doc) => {
          const id              = doc._id;
          const status          = doc.expiring ? "expiring" : doc.status;
          const cfg             = STATUS_CONFIG[status] || STATUS_CONFIG.missing;
          const { Icon }        = cfg;
          const certificates    = hasCertificates(doc) && !doc.hasFile;
          const uploadable      = !certificates && clinicianMayUpload(doc);
          const isUploading     = uploadingId === id;
          const chosenFile      = selectedFiles[id];
          const rejectionReason = doc.renewal?.status === "rejected" ? doc.renewal.rejectReason : doc.status === "rejected" && doc.rejectReason;

          return (
            <div key={id}
              className={`card overflow-hidden transition-all duration-300 animate-scale-in border ${cfg.cardBdr}`}>
              <div className="p-5">
                {/* Top row */}
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${cfg.iconCls}`}>
                      <Icon size={18} strokeWidth={2} />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-[13.5px] font-bold text-slate-800 truncate">
                        {doc.name}
                      </h3>
                      <div className="flex flex-wrap gap-3 mt-1">
                        {doc.expiryDate && (
                          <span className="text-[11px] text-slate-400 flex items-center gap-1">
                            <Clock size={10} /> Expiry: {fmtDate(doc.expiryDate)}
                          </span>
                        )}
                        {status === "uploaded" && doc.uploadedAt && (
                          <span className="text-[11px] text-slate-400 flex items-center gap-1">
                            <Upload size={10} /> Uploaded: {fmtDate(doc.uploadedAt)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <span className={`badge shrink-0 ${cfg.badgeCls}`}>{cfg.label}</span>
                </div>

                {/* Rejection reason */}
                {rejectionReason && (
                  <div className="mt-3 flex items-start gap-2.5 p-3
                    bg-red-50 border border-red-100 rounded-xl">
                    <AlertTriangle size={13} className="text-red-500 mt-0.5 shrink-0" />
                    <div>
                      <p className="text-[11px] font-bold text-red-700 mb-0.5 uppercase tracking-wide">
                        Rejection Reason
                      </p>
                      <p className="text-[12.5px] text-red-600">{rejectionReason}</p>
                    </div>
                  </div>
                )}

                {/* Upload section */}
                {uploadable && (
                  <div className="mt-4 pt-4 border-t border-slate-100">
                    <input
                      type="file"
                      className="hidden"
                      ref={(el) => { fileInputRefs.current[id] = el; }}
                      onChange={(e) => handleFileChange(id, e.target.files?.[0])}
                      accept={COMPLIANCE_ACCEPT}
                      aria-label={`File for ${doc.name}`}
                    />
                    <div className="flex items-center gap-3 flex-wrap">
                      {doc.expirable !== false && (
                        <label className="flex items-center gap-2 text-[12px] font-semibold text-slate-600">
                          Expiry date{doc.dateRequired && <span className="text-red-500">*</span>}
                          <input
                            type="date"
                            value={expiryDates[id] || ""}
                            onChange={(e) => setExpiryDates((prev) => ({ ...prev, [id]: e.target.value }))}
                            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-[12.5px] text-slate-700"
                          />
                        </label>
                      )}
                      <button
                        type="button"
                        onClick={() => fileInputRefs.current[id]?.click()}
                        className="btn btn-ghost gap-2"
                      >
                        <Paperclip size={13} />
                        {chosenFile ? chosenFile.name : "Choose File"}
                      </button>
                      {chosenFile && (
                        <button
                          type="button"
                          onClick={() => handleUpload(doc)}
                          disabled={isUploading}
                          className="btn btn-primary"
                        >
                          {isUploading
                            ? <><Loader2 size={13} className="spin-arc" /> Uploading…</>
                            : status === "rejected"
                              ? <><RefreshCcw size={13} /> Reupload</>
                              : <><Upload size={13} /> Upload</>}
                        </button>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-400 mt-2">
                      {COMPLIANCE_FILE_HINT}
                    </p>
                  </div>
                )}

                {certificates && (
                  <ComplianceCertificates clinicianId={clinicianId} entry={doc} canUpload={doc.clinicianCanUpload !== false} />
                )}

                {/* Status messages */}
                {status === "approved" && (
                  <div className="mt-3 flex items-center gap-2 text-[12.5px] text-green-600 font-medium">
                    <CheckCircle2 size={13} />
                    This document has been checked and approved.
                  </div>
                )}
                {(status === "uploaded" || doc.renewal?.status === "uploaded") && (
                  <div className="mt-3 flex items-center gap-2 text-[12.5px] text-amber-600 font-medium">
                    <Clock size={13} />
                    {doc.renewal ? "Your renewal is under review. The current document counts until it expires." : "Under review. It counts once it has been approved."}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}


