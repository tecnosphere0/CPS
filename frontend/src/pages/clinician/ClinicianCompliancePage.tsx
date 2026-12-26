import { Link } from "react-router-dom";
import { ComplianceBar } from "../../components/compliance/ComplianceBar";
import { LoadingFallback } from "../../components/ui/Spinner";
import { useAuth } from "../../context/AuthContext";
import { useClinicianCompliance } from "../../hooks/useClinicianCompliance";
import type { ComplianceRow } from "../../lib/complianceDocuments";
import { countChecklist, rejectionOf } from "../../lib/complianceOverview";
import { fmtDate } from "../../lib/formatters";
import { StatusBadge } from "../super-admin/Clinician-Management/panels/shared";

/** The clinician's own documents: status, expiry date, rejection reason and percentage (CMP 10). */
export default function ClinicianCompliancePage() {
  const { user } = useAuth();
  const { data, isLoading, isError } = useClinicianCompliance(user?.clinicianId);

  if (!user?.clinicianId) return <p className="text-sm text-slate-600">No clinician profile linked.</p>;
  if (isLoading) return <LoadingFallback text="Loading compliance documents..." />;
  if (isError) return <p role="alert" className="text-sm font-semibold text-red-700">Your documents could not be loaded. Please try again later.</p>;

  const docs: ComplianceRow[] = data?.checklist ?? [];
  return (
    <div className="mx-auto max-w-4xl space-y-6 pb-12">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-slate-900">My Compliance</h1>
        <Link to="/portal/clinician/certificates" className="inline-flex min-h-11 items-center rounded-xl bg-blue-600 px-4 py-2 text-sm font-bold text-white hover:bg-blue-700">Upload documents</Link>
      </div>
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <p className="mb-2 text-sm font-semibold text-slate-700">Overall compliance</p>
        <ComplianceBar percentage={data?.percentage ?? 0} label="My compliance" />
        <p className="mt-1 text-xs text-slate-600">{countChecklist(docs).approved} of {docs.length} required documents approved</p>
      </div>
      {docs.length === 0 && <p className="text-sm text-slate-600">No compliance documents are required.</p>}
      <ul className="space-y-3">
        {docs.map((doc) => {
          const rejection = rejectionOf(doc);
          return (
            <li key={doc._id} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
              <div className="min-w-0">
                <p className="font-semibold text-slate-800">{doc.name}</p>
                {doc.expiryDate && <p className="text-xs text-slate-600">{doc.status === "expired" ? "Expired" : "Expires"} {fmtDate(doc.expiryDate)}</p>}
                {doc.renewal?.status === "uploaded" && <p className="text-xs text-blue-700">Your renewal is under review</p>}
                {rejection && <p className="break-words text-xs font-medium text-red-700">{doc.renewal ? "Renewal rejected" : "Rejected"}: {rejection}</p>}
              </div>
              <span className="shrink-0"><StatusBadge status={doc.expiring ? "expiring" : doc.status} /></span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
