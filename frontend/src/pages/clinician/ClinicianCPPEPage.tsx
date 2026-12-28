/** ClinicianCPPEPage.tsx: the clinician's own CPPE: days left, months remaining and modules (TRN 09, TRN 13). */
import { GraduationCap } from "lucide-react";
import { ComplianceBar } from "../../components/compliance/ComplianceBar";
import { cardCls, PageHead, Problem } from "../../components/training/parts";
import { LoadingFallback } from "../../components/ui/Spinner";
import { cppeDays, cppeProgressLabel, cppeStatusLabel } from "../../config/training";
import { useAuth } from "../../context/AuthContext";
import { useClinicianCPPE } from "../../hooks/useClinicianCPPE";
import { fmtDate } from "../../lib/formatters";

export default function ClinicianCPPEPage() {
  const { user } = useAuth();
  const clinicianId = (user?.clinicianId as string) || "";
  const { data, isLoading, error } = useClinicianCPPE(clinicianId);
  if (!clinicianId) return <p className="text-sm text-slate-600">No clinician profile linked. Contact admin to link your login.</p>;
  if (isLoading) return <LoadingFallback text="Loading CPPE progress..." />;

  const cppe = data?.cppe;
  const figures: [string, string][] = cppe ? [
    ["Status", cppeStatusLabel(cppe.status)],
    ["Days left", cppe.daysKnown ? `${cppe.daysLeft} of ${cppe.maxDays}` : "Not known"],
    ["Months remaining", cppe.monthsRemaining ?? "—"],
    ["Progress", cppe.progress ? cppeProgressLabel(cppe.progress) : "—"],
  ] : [];
  const modules: any[] = cppe?.modules ?? [];
  return (
    <div className="max-w-4xl space-y-5 pb-12">
      <PageHead icon={GraduationCap} title="My CPPE Progress" intro="Your CPPE course, the days used and the time that remains." />
      {error ? <Problem error={error} /> : ["not_enrolled", "exempt"].includes(cppe.status) ? (
        <p className={`${cardCls} text-sm text-slate-700`}>
          {cppe.status === "exempt" ? "You are exempt from CPPE." : "You are not enrolled in CPPE yet. Compliance and Training records the enrolment."}
        </p>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {figures.map(([label, value]) => (
              <div key={label} className={cardCls}><dt className="text-xs font-semibold text-slate-600">{label}</dt><dd className="mt-1 text-lg font-bold text-slate-800">{value}</dd></div>
            ))}
          </dl>
          <div className={`${cardCls} space-y-2 text-sm text-slate-700`}>
            <p>Course start: {fmtDate(cppe.startDate)}{cppe.courseEndsOn && ` · course end: ${fmtDate(cppe.courseEndsOn)}`}{cppe.completedAt && ` · completed: ${fmtDate(cppe.completedAt)}`}</p>
            <p>Days: {cppeDays(cppe)}{!cppe.daysKnown && ". They are shown here once all your approved CPPE days are counted."}</p>
          </div>
          {modules.length > 0 && (
            <section aria-labelledby="modules" className={cardCls}>
              <h2 id="modules" className="mb-2 text-base font-bold text-slate-800">Modules</h2>
              <ComplianceBar percentage={cppe.progressPct ?? 0} label="Modules completed" />
              <ul className="mt-3 divide-y divide-slate-100">
                {modules.map((m, i) => (
                  <li key={i} className="flex justify-between gap-3 py-2 text-sm"><span className="font-medium text-slate-700">{m.name}</span><span className="text-slate-600">{String(m.status ?? "pending").replace("_", " ")}</span></li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
