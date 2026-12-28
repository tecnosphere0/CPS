/**
 * RemoteReflectionsPage.tsx: the remote supervisions and incidents that ask for a reflection, with the deadline (TRN 05).
 * It lists; the original and the reflection are opened from the session, by the roles that may read them.
 */
import { Monitor } from "lucide-react";
import DataTable, { type ColumnDef } from "../../components/ui/DataTable";
import { cardCls, Choose, PageHead, PersonLink, Problem, useAddressValues } from "../../components/training/parts";
import { reflectionLabel, SESSION_TYPES, REFLECTION_TYPES, sessionPath, sessionTitle, sessionTypeLabel, supervisionTab, trainingAccess } from "../../config/training";
import { useAuth } from "../../context/AuthContext";
import { useSessionList } from "../../hooks/useTraining";
import { fmtDate } from "../../lib/formatters";

const STATUSES = ["overdue", "pending", "in_progress", "completed"];

export default function RemoteReflectionsPage() {
  const { user } = useAuth();
  const [value, change] = useAddressValues();
  const reflection = STATUSES.includes(value("reflection")) ? value("reflection") : "overdue";
  const type = REFLECTION_TYPES.includes(value("type")) ? value("type") : "";
  const { data, isLoading, error } = useSessionList({ reflection, ...(type && { type }), limit: 500 });
  const mayOpen = trainingAccess(user?.role).readContent;
  const columns: ColumnDef[] = [
    { id: "clinician", header: "Clinician", render: (s) => <PersonLink to={supervisionTab(s.clinicianId)} name={s.clinicianName} /> },
    { id: "date", header: "Session", render: (s) => (mayOpen ? <PersonLink to={sessionPath(s.clinicianId, s._id)} name={sessionTitle(s)} /> : sessionTitle(s)) },
    { id: "type", header: "Type", render: (s) => sessionTypeLabel(s.type) },
    { id: "supervisor", header: "Supervisor", render: (s) => s.supervisorName || "—" },
    { id: "shared", header: "Shared", render: (s) => (s.reflectionSharedOn ? fmtDate(s.reflectionSharedOn) : "Original not uploaded yet") },
    { id: "due", header: "Deadline", render: (s) => fmtDate(s.reflectionOverdueOn) },
    { id: "status", header: "Reflection", render: (s) => <span className={s.reflectionStatus === "overdue" ? "font-semibold text-red-700" : ""}>{reflectionLabel(s.reflectionStatus)}</span> },
  ];
  return (
    <div className="space-y-5">
      <PageHead icon={Monitor} title="Remote Supervision" intro={user?.role === "ops_manager" ? "The reflections of your own staff. They are due 7 days after the original was shared." : "The reflections of clinicians. They are due 7 days after the original was shared."} />
      <div className={`${cardCls} grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4`}>
        <Choose label="Reflection" value={reflection} onChange={(next) => change({ reflection: next })} options={STATUSES.map((s): [string, string] => [s, reflectionLabel(s)!])} />
        <Choose label="Type" value={type} onChange={(next) => change({ type: next })} options={SESSION_TYPES.filter(([key]) => REFLECTION_TYPES.includes(key))} all="Both types" />
      </div>
      {error ? <Problem error={error} /> : (
        <>
          {reflection === "overdue" && !!data?.total && <p className="text-sm text-slate-600">Exclusion from the KPI should be considered for an overdue record.</p>}
          <DataTable columns={columns} data={data?.sessions} rowKey="_id" loading={isLoading} initialPageSize={20} emptyTitle="No sessions with this status" />
        </>
      )}
    </div>
  );
}
