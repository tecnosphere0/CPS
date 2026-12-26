import React from "react";
import { useClinicianLeave } from "../../hooks/useClinicianLeave";
import { useClinicianCompliance } from "../../hooks/useClinicianCompliance";
import type { ComplianceRow } from "../../lib/complianceDocuments";
import { Badge } from "../../components/ui/Badge";
import { LoadingFallback } from "../../components/ui/Spinner";

const statusColor: Record<string, "success" | "warning" | "danger" | "blue" | "default"> = {
  expiring: "warning",
  expired: "danger",
  missing: "danger",
  rejected: "danger",
  uploaded: "blue",
  approved: "success",
};

export default function ClinicianCompliancePage() {
  const { data: leaveData, isLoading: leaveLoading } = useClinicianLeave();
  const clinicianId = leaveData?.clinicianId;

  const { data, isLoading } = useClinicianCompliance(clinicianId);

  const docs: ComplianceRow[] = data?.checklist || [];
  const validCount = docs.filter((d) => d.status === "approved").length;
  const pct = data?.percentage ?? 0;

  if (leaveLoading || isLoading) {
    return <LoadingFallback text="Loading compliance documents..." />;
  }

  if (!clinicianId) {
    return <p className="text-sm text-slate-600">No clinician profile linked.</p>;
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 pb-12">
      <h1 className="text-2xl font-bold text-slate-900">My Compliance</h1>
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <p className="text-sm font-semibold text-slate-700">Overall compliance</p>
        <div className="mt-2 h-3 rounded-full bg-slate-100">
          <div className="h-3 rounded-full bg-emerald-600" style={{ width: `${pct}%` }} />
        </div>
        <p className="text-xs text-slate-500 mt-1">{pct}% · {validCount} of {docs.length} required documents approved</p>
      </div>
      <div className="space-y-3">
        {docs.map((doc) => {
          const status = doc.expiring ? "expiring" : doc.status;
          return (
          <div
            key={doc._id}
            className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3"
          >
            <div>
              <p className="font-semibold text-slate-800">{doc.name}</p>
              {doc.expiryDate && (
                <p className="text-xs text-slate-500">{doc.status === "expired" ? "Expired" : "Expires"} {String(doc.expiryDate).slice(0, 10)}</p>
              )}
              {doc.rejectReason && <p className="text-xs text-red-600">Rejected: {doc.rejectReason}</p>}
            </div>
            <Badge color={statusColor[status] || "default"}>{status}</Badge>
          </div>
          );
        })}
        {docs.length === 0 && !isLoading && (
          <p className="text-sm text-slate-500">No compliance documents are required.</p>
        )}
      </div>
    </div>
  );
}


