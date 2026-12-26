import { AlertTriangle, ArrowRight, Clock } from "lucide-react";
import { Link } from "react-router-dom";
import { useClinicianCompliance } from "../../hooks/useClinicianCompliance";
import { countChecklist, daysLeftText } from "../../lib/complianceOverview";
import { fmtDate } from "../../lib/formatters";
import { ComplianceBar } from "./ComplianceBar";

interface Reminder { document: string; expiryDate: string; daysLeft: number }

/** On the clinician's home page: their own percentage, what they must do, and their expiry reminders (CMP 10). */
export function MyComplianceCard({ clinicianId }: { clinicianId?: string }) {
  const { data, isError } = useClinicianCompliance(clinicianId ?? "");
  if (isError) return <p role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-700">Your compliance could not be loaded. Please try again later.</p>;
  if (!data) return null;

  const { approved, missing, expired, rejected, underReview } = countChecklist(data.checklist);
  const reminders: Reminder[] = data.reminders ?? [];
  const counts: Array<[number, string, string]> = [
    [missing, "missing", "text-red-700"], [expired, "expired", "text-red-700"], [rejected, "rejected", "text-red-700"],
    [underReview, "under review", "text-blue-700"], [approved, "approved", "text-green-700"],
  ];

  return (
    <section aria-labelledby="my-compliance" className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 id="my-compliance" className="font-semibold text-slate-800">My Compliance</h3>
        <Link to="/portal/clinician/compliance" className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-blue-700 hover:underline sm:min-h-0">
          View my documents <ArrowRight size={14} aria-hidden />
        </Link>
      </div>
      <ComplianceBar percentage={data.percentage ?? 0} label="My compliance" />
      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm font-medium">
        {counts.filter(([n]) => n > 0).map(([n, label, colour]) => <li key={label} className={colour}>{n} {label}</li>)}
      </ul>

      {reminders.length > 0 && (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3">
          <h4 className="text-sm font-bold text-amber-900">Reminders</h4>
          <ul className="mt-1 divide-y divide-amber-200/70">
            {reminders.map(({ document, expiryDate, daysLeft }) => (
              <li key={document} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-2 text-sm text-amber-900">
                <span className="flex min-w-0 items-center gap-1.5 font-semibold">
                  {daysLeft < 0 ? <AlertTriangle size={14} className="shrink-0" aria-hidden /> : <Clock size={14} className="shrink-0" aria-hidden />} {document}
                </span>
                <span>{daysLeftText(daysLeft)} · {fmtDate(expiryDate)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {(reminders.length > 0 || missing + expired + rejected > 0) && (
        <Link to="/portal/clinician/certificates" className="mt-4 inline-flex min-h-11 items-center rounded-xl bg-blue-600 px-4 py-2 text-sm font-bold text-white hover:bg-blue-700">
          Upload documents
        </Link>
      )}
    </section>
  );
}
