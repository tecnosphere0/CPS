/**
 * CppeDashboardPage.tsx: CPPE progress (TRN 10): start date, days used and left, months remaining and status. The limits,
 * the days and "on track" are worked out by the API; a number it does not know is shown as "Not known".
 */
import { useState } from "react";
import { GraduationCap } from "lucide-react";
import DataTable, { type ColumnDef } from "../../components/ui/DataTable";
import { attempt, cardCls, Choose, CountButtons, Flag, PageHead, PersonLink, Problem, TextInput, useAddressValues } from "../../components/training/parts";
import { CPPE_PROGRESS, CPPE_STATUSES, cppeDays, cppeFlags, cppeProgressLabel, cppeStatusLabel, trainingAccess } from "../../config/training";
import { useAuth } from "../../context/AuthContext";
import { useCppeList, useCppeSettings, useTrainingChange } from "../../hooks/useTraining";
import { fmtDate } from "../../lib/formatters";
import { trainingService } from "../../services/api";
import { Btn } from "../super-admin/Clinician-Management/panels/shared";

const TONE: Record<string, string> = { on_track: "text-green-700", behind: "text-red-700", not_known: "text-slate-700" };

const Days = ({ record }: { record: any }) => (
  <span className="block md:min-w-36">
    <span className="block">{cppeDays(record)}</span>
    {record.daysKnown && record.maxDays > 0 && (
      <span aria-hidden className="mt-1 block h-1.5 overflow-hidden rounded-full bg-slate-200"><span className="block h-full rounded-full bg-blue-600" style={{ width: `${Math.min(100, (record.daysUsed / record.maxDays) * 100)}%` }} /></span>
    )}
  </span>
);

/** The limits for everybody (TRN 09). A clinician with limits of their own keeps those. */
function Limits({ edit }: { edit: boolean }) {
  const { data } = useCppeSettings();
  const [form, setForm] = useState<{ maxDays: string; courseMonths: string } | null>(null);
  const saveM = useTrainingChange(trainingService.saveCppeSettings);
  if (!data) return null;
  if (!form) {
    return (
      <p className="flex flex-wrap items-center gap-3 text-sm text-slate-600">
        The limits: {data.maxDays} days of CPPE in {data.courseMonths} months.
        {edit && <Btn size="sm" variant="ghost" onClick={() => setForm({ maxDays: String(data.maxDays), courseMonths: String(data.courseMonths) })}>Change the limits</Btn>}
      </p>
    );
  }
  const values = { maxDays: Number(form.maxDays), courseMonths: Number(form.courseMonths) };
  const valid = Number.isInteger(values.maxDays) && values.maxDays >= 1 && values.maxDays <= 366 && Number.isInteger(values.courseMonths) && values.courseMonths >= 1 && values.courseMonths <= 120;
  return (
    <form className={`${cardCls} space-y-3`} onSubmit={async (e) => { e.preventDefault(); if (valid && await attempt(saveM.mutateAsync(values), "Limits changed", "The limits were not saved")) setForm(null); }}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <TextInput label="Days of CPPE, at most" type="number" min={1} max={366} inputMode="numeric" required value={form.maxDays} onChange={(maxDays) => setForm({ ...form, maxDays })} />
        <TextInput label="Length of the course in months" type="number" min={1} max={120} inputMode="numeric" required value={form.courseMonths} onChange={(courseMonths) => setForm({ ...form, courseMonths })} />
      </div>
      <p className="text-sm text-slate-600">This counts at once for every clinician without a limit of their own.</p>
      <div className="flex gap-2">
        <Btn variant="ghost" onClick={() => setForm(null)}>Cancel</Btn>
        <Btn type="submit" disabled={!valid || saveM.isPending}>Save</Btn>
      </div>
    </form>
  );
}

export default function CppeDashboardPage() {
  const { user } = useAuth();
  const [value, change] = useAddressValues();
  const known = (list: [string, string][], name: string) => (list.some(([key]) => key === value(name)) ? value(name) : "");
  const status = known(CPPE_STATUSES, "status");
  const progress = known(CPPE_PROGRESS, "progress");
  const months = /^\d{1,3}$/.test(value("months")) && Number(value("months")) <= 120 ? value("months") : "";
  const { data, isLoading, error } = useCppeList({ status, progress, maxMonthsRemaining: months });
  const s = data?.summary;
  const selected = progress || (status === "enrolled" ? "enrolled" : status ? "" : "all");

  const columns: ColumnDef[] = [
    { id: "clinician", header: "Clinician", render: (r) => <PersonLink to={`/dashboard/clinicians/${r.clinicianId}?tab=cppe-status`} name={r.clinicianName} /> },
    { id: "status", header: "Status", render: (r) => cppeStatusLabel(r.status) },
    { id: "start", header: "Course start", render: (r) => <span className="whitespace-nowrap">{fmtDate(r.startDate)}</span> },
    { id: "months", header: "Months remaining", render: (r) => r.monthsRemaining ?? "—" },
    { id: "days", header: "Days", render: (r) => (r.status === "enrolled" || r.daysKnown ? <Days record={r} /> : "—") },
    { id: "progress", header: "Progress", render: (r) => (r.progress ? (
      <span className="block"><strong className={TONE[r.progress]}>{cppeProgressLabel(r.progress)}</strong>{r.daysExpected !== null && <span className="block text-xs text-slate-600">{r.daysExpected} days expected by now</span>}</span>
    ) : "—") },
    { id: "flags", header: "To look at", render: (r) => { const flags = cppeFlags(r); return flags.length ? <span className="block space-y-1">{flags.map((f) => <Flag key={f}>{f}</Flag>)}</span> : "—"; } },
  ];
  return (
    <div className="space-y-5">
      <PageHead icon={GraduationCap} title="CPPE Progress" intro={user?.role === "ops_manager" ? "The CPPE training of your own staff." : "The CPPE training of all current clinicians."} />
      {error ? <Problem error={error} /> : (
        <>
          <CountButtons label="CPPE status" value={selected} choices={[
            ["all", "All clinicians", s?.clinicians], ["enrolled", "Enrolled", s?.enrolled], ["on_track", "On track", s?.onTrack, "text-green-700"], ["behind", "Behind", s?.behind, "text-red-700"], ["not_known", "Progress not known", s?.notKnown],
          ]} onChange={(key) => change(key === "all" ? { status: "", progress: "" } : key === "enrolled" ? { status: key, progress: "" } : { status: "", progress: key })} />
          {!!s?.notKnown && <p className="text-sm text-slate-600">Progress is not known while the approved CPPE days are not counted yet (Leave Management).</p>}
          <Limits edit={trainingAccess(user?.role).manage} />
          <div className={`${cardCls} grid grid-cols-1 gap-3 sm:grid-cols-3`}>
            <TextInput label="Months remaining, at most" type="number" min={0} max={120} inputMode="numeric" value={value("months")} onChange={(next) => change({ months: next })} placeholder="Any" />
            <Choose label="Status" value={status} onChange={(next) => change({ status: next })} options={CPPE_STATUSES} all="All statuses" />
            <Choose label="Progress" value={progress} onChange={(next) => change({ progress: next })} options={CPPE_PROGRESS} all="Any progress" />
          </div>
          <DataTable columns={columns} data={data?.records} rowKey="clinicianId" loading={isLoading} initialPageSize={20} emptyTitle="No clinicians match" />
        </>
      )}
    </div>
  );
}
