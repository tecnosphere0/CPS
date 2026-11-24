import React, { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CalendarCheck, CalendarX, ChevronRight, Search, CalendarClock } from "lucide-react";
import DataTable from "../../../components/ui/DataTable";
import { useTerminology } from "../../../hooks/useTerminology";
import { useMeetingTracker, MeetingTrackerRow, MeetingTrackerFilter } from "../../../hooks/useMeetingTracker";

const TYPE_LABEL: Record<string, string> = {
  monthly_review: "Monthly Review",
  ad_hoc: "Ad-hoc",
  onboarding: "Onboarding",
  other: "Other",
  clinician_meeting: "Clinician Meeting",
  governance: "Governance",
};

const fmtDate = (d?: string) => {
  if (!d) return "—";
  const t = new Date(d);
  if (Number.isNaN(t.getTime())) return "—";
  return t.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
};

/* ── Stat card ─────────────────────────────────────────────────────────────── */
const Stat = ({ label, value, tone }: { label: string; value: number; tone: "slate" | "green" | "red" }) => {
  const tones = {
    slate: "bg-slate-50 text-slate-700 border-slate-200",
    green: "bg-emerald-50 text-emerald-700 border-emerald-200",
    red: "bg-red-50 text-red-700 border-red-200",
  } as const;
  return (
    <div className={`rounded-2xl border px-4 py-3 ${tones[tone]}`}>
      <p className="text-2xl font-bold leading-none">{value}</p>
      <p className="mt-1 text-xs font-semibold uppercase tracking-wider opacity-80">{label}</p>
    </div>
  );
};

export function MeetingsTrackerPage() {
  const navigate = useNavigate();
  const { pcnLabel } = useTerminology();

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"" | MeetingTrackerFilter>("");

  const { data, isLoading, isFetching } = useMeetingTracker(filter || undefined);
  const rows: MeetingTrackerRow[] = data?.clients || [];
  const summary = data?.summary || { total: 0, booked: 0, notBooked: 0 };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => r.name?.toLowerCase().includes(q));
  }, [rows, search]);

  const columns = [
    {
      id: "name",
      header: `${pcnLabel}`,
      render: (row: MeetingTrackerRow) => (
        <button
          onClick={() => navigate(`/dashboard/super-admin/clients/pcn/${row._id}`)}
          className="text-left font-semibold text-slate-800 hover:text-blue-600 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded"
        >
          {row.name}
        </button>
      ),
    },
    {
      id: "status",
      header: "Status",
      render: (row: MeetingTrackerRow) =>
        row.booked ? (
          <span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700">
            <CalendarCheck size={12} /> Booked
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-md bg-red-50 px-2.5 py-1 text-xs font-bold text-red-700">
            <CalendarX size={12} /> No meeting booked
          </span>
        ),
    },
    {
      id: "next",
      header: "Next Meeting",
      render: (row: MeetingTrackerRow) =>
        row.nextMeeting ? (
          <span className="inline-flex items-center gap-1.5 text-sm text-slate-600">
            <CalendarClock size={13} className="text-slate-400" />
            {fmtDate(row.nextMeeting.date)}
            <span className="text-xs text-slate-400">· {TYPE_LABEL[row.nextMeeting.type] || row.nextMeeting.type}</span>
          </span>
        ) : (
          <span className="text-sm text-slate-400">—</span>
        ),
      hideOnMobile: true,
    },
    {
      id: "total",
      header: "Logged",
      render: (row: MeetingTrackerRow) => (
        <span className="text-sm text-slate-500">
          {row.totalMeetings} meeting{row.totalMeetings !== 1 ? "s" : ""}
        </span>
      ),
      hideOnMobile: true,
    },
  ];

  const FilterChip = ({ value, label }: { value: "" | MeetingTrackerFilter; label: string }) => (
    <button
      onClick={() => setFilter(value)}
      aria-pressed={filter === value}
      className={`rounded-xl px-3 py-2 text-[13px] font-semibold transition-colors ${
        filter === value ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="space-y-5 px-2 sm:px-0">
      {/* Header */}
      <div>
        <div className="mb-1 flex items-center gap-2 text-xs text-slate-400">
          <button onClick={() => navigate("/dashboard/super-admin/clients")} className="transition-colors hover:text-blue-600">
            Client Management
          </button>
          <ChevronRight size={12} />
          <span className="font-medium text-slate-600">Meetings Tracker</span>
        </div>
        <h1 className="text-xl font-bold text-slate-800 sm:text-2xl">Meetings Tracker</h1>
        <p className="mt-1 text-sm text-slate-500">
          {filtered.length} visible of {summary.total} {pcnLabel}s
        </p>
      </div>

      {/* Summary */}
      <div className="grid grid-cols-3 gap-3 sm:max-w-md">
        <Stat label="Total" value={summary.total} tone="slate" />
        <Stat label="Booked" value={summary.booked} tone="green" />
        <Stat label="Not Booked" value={summary.notBooked} tone="red" />
      </div>

      {/* Controls */}
      <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="relative">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={`Search ${pcnLabel}s…`}
            aria-label="Search by name"
            className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2.5 pl-9 pr-4 text-[13px] outline-none transition-colors focus:border-blue-400 focus:bg-white"
          />
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by meeting status">
          <FilterChip value="" label="All" />
          <FilterChip value="booked" label="Booked" />
          <FilterChip value="not-booked" label="Not Booked" />
        </div>
      </div>

      <DataTable
        columns={columns}
        data={filtered}
        rowKey={(row: MeetingTrackerRow) => row._id}
        loading={isLoading || isFetching}
        loadingText="Loading tracker…"
        emptyTitle="No clients found"
        emptyDescription={search || filter ? "Try adjusting your filters." : "No PCNs to track yet."}
        initialPageSize={10}
        pageSizeOptions={[10, 20, 50]}
      />
    </div>
  );
}

export default MeetingsTrackerPage;
