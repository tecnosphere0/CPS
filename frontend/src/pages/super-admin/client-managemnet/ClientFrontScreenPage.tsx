import React from "react";
import { useParams, useNavigate } from "react-router-dom";
import {
  ChevronRight, ChevronLeft, Eye, Calendar, CalendarClock, Users, FileText,
  Archive, Building2, AlertCircle, Lock, CircleDot,
} from "lucide-react";
import { usePCNFrontScreen } from "../../../hooks/usePCN";
import { useTerminology } from "../../../hooks/useTerminology";

const MEETING_TYPE_LABEL: Record<string, string> = {
  monthly_review: "Monthly Review", ad_hoc: "Ad-hoc", onboarding: "Onboarding",
  other: "Other", clinician_meeting: "Clinician Meeting", governance: "Governance",
};
const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

const fmtDate = (d?: string) => {
  if (!d) return "—";
  const t = new Date(d);
  return Number.isNaN(t.getTime()) ? "—" : t.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
};

/* ── Section card ──────────────────────────────────────────────────────────── */
const Section: React.FC<{ icon: React.ReactNode; title: string; count?: number; visible?: boolean; children: React.ReactNode }> = ({
  icon, title, count, visible, children,
}) => (
  <section className="rounded-2xl border border-slate-200 bg-white shadow-sm" aria-label={title}>
    <header className="flex items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
      <h2 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-slate-500">
        {icon} {title}
        {typeof count === "number" && <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-xs text-slate-500">{count}</span>}
      </h2>
      {visible !== undefined && (
        <span
          className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold ${
            visible ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"
          }`}
          title={visible ? "Shown to client by default" : "Hidden from client by default"}
        >
          <Eye size={11} /> {visible ? "Client-visible" : "Hidden"}
        </span>
      )}
    </header>
    <div className="p-5">{children}</div>
  </section>
);

const Empty = ({ label }: { label: string }) => (
  <p className="py-6 text-center text-sm text-slate-400">{label}</p>
);

export default function ClientFrontScreenPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { pcnLabel } = useTerminology();
  const { data, isLoading, isError } = usePCNFrontScreen(id);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="h-8 w-8 animate-spin rounded-full border-[3px] border-blue-600 border-t-transparent" />
      </div>
    );
  }
  if (isError || !data) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3">
        <AlertCircle size={16} className="shrink-0 text-red-500" />
        <p className="text-sm text-red-600">Failed to load the front screen.</p>
      </div>
    );
  }

  const { entity, clientFacing = {}, monthlyMeetings = {}, clinicianMeetings = {}, documents = [] } = data;
  const upcoming = monthlyMeetings.upcoming || [];
  const recent = monthlyMeetings.recent || [];
  const clinicians = clinicianMeetings.clinicians || [];

  return (
    <div className="space-y-5 px-2 sm:px-0">
      {/* Breadcrumb + internal banner */}
      <div>
        <div className="mb-1 flex items-center gap-2 text-xs text-slate-400">
          <button onClick={() => navigate("/dashboard/super-admin/clients/pcn")} className="hover:text-blue-600">Client Management</button>
          <ChevronRight size={12} />
          <button onClick={() => navigate(`/dashboard/super-admin/clients/pcn/${id}`)} className="hover:text-blue-600">{entity?.name}</button>
          <ChevronRight size={12} />
          <span className="font-medium text-slate-600">Front Screen</span>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-bold text-slate-800 sm:text-2xl">{entity?.name}</h1>
          <button
            onClick={() => navigate(`/dashboard/super-admin/clients/pcn/${id}`)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13px] font-semibold text-slate-600 hover:bg-slate-50"
          >
            <ChevronLeft size={14} /> Back to {pcnLabel}
          </button>
        </div>
        <div className="mt-2 inline-flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-700">
          <Lock size={12} /> Internal staff view · read-only
        </div>
      </div>

      {/* Identity */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-slate-400">{pcnLabel} / INT</p>
            <p className="mt-1 text-sm font-semibold text-slate-800">{entity?.name}</p>
          </div>
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-slate-400">Status</p>
            <p className="mt-1 inline-flex items-center gap-1.5 text-sm font-semibold text-slate-800">
              <CircleDot size={13} className={entity?.status === "Active" ? "text-emerald-500" : "text-slate-400"} />
              {entity?.status}
            </p>
          </div>
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-slate-400">ICB</p>
            <p className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-slate-800">
              <Building2 size={13} className="text-slate-400" />{entity?.icb?.name || "—"}
            </p>
          </div>
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-slate-400">Federation</p>
            <p className="mt-1 text-sm font-semibold text-slate-800">{entity?.federation?.name || "—"}</p>
          </div>
        </div>
        {clientFacing.publicNotes ? (
          <div className="mt-4 rounded-xl bg-slate-50 px-4 py-3">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-400">Public Notes</p>
            <p className="mt-1 whitespace-pre-line text-sm text-slate-600">{clientFacing.publicNotes}</p>
          </div>
        ) : null}
      </section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Monthly meetings */}
        <Section icon={<Calendar size={14} />} title="Monthly Meetings" count={upcoming.length} visible={clientFacing.showMonthlyMeetings !== false}>
          {upcoming.length === 0 && recent.length === 0 ? (
            <Empty label="No meetings recorded." />
          ) : (
            <div className="space-y-3">
              {upcoming.length > 0 && (
                <div>
                  <p className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-400">Upcoming</p>
                  <ul className="space-y-2">
                    {upcoming.map((m: any, i: number) => (
                      <li key={m._id || i} className="flex items-center gap-3 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2.5">
                        <CalendarClock size={14} className="shrink-0 text-blue-500" />
                        <span className="text-sm font-semibold text-slate-800">{m.month || fmtDate(m.date)}</span>
                        <span className="text-xs text-slate-400">{fmtDate(m.date)}</span>
                        <span className="ml-auto text-xs text-slate-400">{MEETING_TYPE_LABEL[m.type] || m.type}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {recent.length > 0 && (
                <div>
                  <p className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-400">Recent</p>
                  <ul className="space-y-2">
                    {recent.map((m: any, i: number) => (
                      <li key={m._id || i} className="flex items-center gap-3 rounded-xl border border-slate-100 px-3 py-2.5">
                        <Calendar size={14} className="shrink-0 text-slate-400" />
                        <span className="text-sm font-semibold text-slate-700">{m.month || fmtDate(m.date)}</span>
                        <span className="text-xs text-slate-400">{fmtDate(m.date)}</span>
                        <span className="ml-auto text-xs text-slate-400">{MEETING_TYPE_LABEL[m.type] || m.type}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </Section>

        {/* Clinician meetings */}
        <Section icon={<Users size={14} />} title="Clinician Meetings" count={clinicians.length} visible={clientFacing.showClinicianMeetings !== false}>
          {clinicians.length === 0 ? (
            <Empty label="No active clinicians." />
          ) : (
            <ul className="space-y-2">
              {clinicians.map((c: any, i: number) => (
                <li key={c._id || i} className="flex items-center gap-3 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2.5">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-teal-100 text-xs font-bold text-teal-700">
                    {(c.name || "?").charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-800">{c.name}</p>
                    {c.role && <p className="text-xs text-slate-400">{c.role}</p>}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {clinicianMeetings.note && (
            <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-relaxed text-slate-400">
              <AlertCircle size={12} className="mt-0.5 shrink-0" /> {clinicianMeetings.note}
            </p>
          )}
        </Section>
      </div>

      {/* Documents */}
      <Section icon={<Archive size={14} />} title="Documents — Monthly Report Archive" count={documents.length}>
        {documents.length === 0 ? (
          <Empty label="No reports in the archive." />
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {documents.map((d: any, i: number) => (
              <li key={d.reportId || d._id || i} className="flex items-center gap-3 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-100">
                  <FileText size={15} className="text-blue-600" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-slate-800">{MONTHS[(d.month || 1) - 1] || `Month ${d.month}`} {d.year}</p>
                  <p className="truncate text-xs text-slate-400">{d.fileName}</p>
                </div>
                {d.reportUrl && (
                  <a href={d.reportUrl} target="_blank" rel="noreferrer"
                    className="shrink-0 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-blue-600 hover:bg-blue-50">
                    View
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
