import { useRef, useState } from "react";
import { Check, Loader2, Plus, Upload, XCircle } from "lucide-react";
import { toast } from "sonner";
import {
  useApproveCertificate, useCertificates, useRejectCertificate, useSaveCertificate,
} from "../../hooks/useClinicianCompliance";
import { clinicianService } from "../../services/api";
import { COMPLIANCE_ACCEPT, COMPLIANCE_FILE_HINT, reviewedVersion, uploadProblem, type ComplianceRow } from "../../lib/complianceDocuments";
import { fmtDate } from "../../lib/formatters";
import { Btn, FormField, StatusBadge } from "../../pages/super-admin/Clinician-Management/panels/shared";
import { ReviewModal } from "./ReviewModal";

interface Props {
  clinicianId: string;
  entry: ComplianceRow;
  canUpload: boolean;
  canReview?: boolean;
}

/** The certificates under a document such as Mandatory Training: it is valid when all of them are (CMP 04). */
export function ComplianceCertificates({ clinicianId, entry, canUpload, canReview = false }: Props) {
  const { data: certificates = [] } = useCertificates(clinicianId, entry.docId);
  const saveM    = useSaveCertificate(clinicianId);
  const approveM = useApproveCertificate(clinicianId);
  const rejectM  = useRejectCertificate(clinicianId);

  const [form, setForm]     = useState<{ certificateId: string | null; name: string; expiryDate: string; file: File | null } | null>(null);
  const [review, setReview] = useState<{ mode: "approve" | "reject"; certificate: any } | null>(null);
  const opened = useRef<Record<string, string>>({});

  const save = async () => {
    if (!form) return;
    const problem = !form.name.trim() ? "Enter the name of the certificate" : uploadProblem(form.file, form.expiryDate, !!entry.dateRequired);
    if (problem) { toast.error(problem); return; }
    try {
      await saveM.mutateAsync({
        entry, certificateId: form.certificateId, file: form.file!,
        data: { name: form.name.trim(), ...(form.expiryDate && { expiryDate: form.expiryDate }) },
      });
      toast.success("Certificate uploaded");
      setForm(null);
    } catch (e: any) {
      toast.error(e?.response?.data?.message || "Failed to upload the certificate");
    }
  };

  const open = (certificate: any) =>
    clinicianService.openComplianceFile(clinicianId, entry.docId!, certificate._id)
      .then(() => { opened.current[certificate._id] = certificate.version; })
      .catch((e: any) => toast.error(e?.response?.data?.message || "Failed to open the file"));

  return (
    <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Certificates ({certificates.length})</p>
        {canUpload && !form && (
          <Btn variant="outline" size="sm" onClick={() => setForm({ certificateId: null, name: "", expiryDate: "", file: null })}>
            <Plus size={12} /> Add certificate
          </Btn>
        )}
      </div>

      {certificates.map((c) => (
        <div key={c._id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-800 break-words">{c.name}</p>
            {c.expiryDate && <p className="text-[11px] text-slate-500">Expires {fmtDate(c.expiryDate)}</p>}
            {c.rejectReason && <p className="text-[11px] text-red-600">Rejected: {c.rejectReason}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge status={c.expiring ? "expiring" : c.status} />
            {c.hasFile && <Btn variant="ghost" size="sm" onClick={() => open(c)}>View</Btn>}
            {canUpload && c.status !== "uploaded" && (
              <Btn variant="ghost" size="sm" onClick={() => setForm({ certificateId: c._id, name: c.name, expiryDate: "", file: null })}>
                <Upload size={12} /> Replace
              </Btn>
            )}
            {canReview && c.status === "uploaded" && (
              <>
                <Btn variant="success" size="sm" onClick={() => setReview({ mode: "approve", certificate: c })}><Check size={12} /> Approve</Btn>
                <Btn variant="danger" size="sm" onClick={() => setReview({ mode: "reject", certificate: c })}><XCircle size={12} /> Reject</Btn>
              </>
            )}
          </div>
        </div>
      ))}
      {certificates.length === 0 && !form && <p className="text-xs text-slate-500">No certificates uploaded yet.</p>}

      {form && (
        <div className="space-y-3 rounded-lg border border-blue-200 bg-white p-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <FormField label="Certificate name" value={form.name} onChange={(name) => setForm({ ...form, name })} required />
            <FormField label="Certificate expiry date" type="date" value={form.expiryDate} onChange={(expiryDate) => setForm({ ...form, expiryDate })} required={entry.dateRequired} />
          </div>
          <input
            type="file" accept={COMPLIANCE_ACCEPT} aria-label="Certificate file"
            onChange={(e) => setForm({ ...form, file: e.target.files?.[0] ?? null })}
            className="block w-full text-sm text-slate-600"
          />
          <p className="text-[11px] text-slate-500">{COMPLIANCE_FILE_HINT}</p>
          <div className="flex gap-2">
            <Btn size="sm" onClick={save} disabled={saveM.isPending}>
              {saveM.isPending ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />} Upload
            </Btn>
            <Btn variant="ghost" size="sm" onClick={() => setForm(null)}>Cancel</Btn>
          </div>
        </div>
      )}

      {review && (
        <ReviewModal
          mode={review.mode} name={review.certificate.name} expirable={entry.expirable} dateRequired={entry.dateRequired} expiryDate={review.certificate.expiryDate}
          pending={approveM.isPending || rejectM.isPending}
          onApprove={(expiryDate) => approveM.mutateAsync({ docId: entry.docId!, certificateId: review.certificate._id, version: reviewedVersion(opened.current, review.certificate._id, review.certificate.version), expiryDate })}
          onReject={(reason) => rejectM.mutateAsync({ docId: entry.docId!, certificateId: review.certificate._id, version: reviewedVersion(opened.current, review.certificate._id, review.certificate.version), reason })}
          onClose={() => setReview(null)}
        />
      )}
    </div>
  );
}
