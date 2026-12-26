/**
 * ComplianceOverviewPage.tsx: the clinicians with their percentage, the expiry view and, for super_admin and
 * compliance_training, the report with its export and the uploads to review (CMP 09, CMP 02). The API gives an
 * ops_manager their own staff only, and nobody here gets a file.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertCircle, ClipboardCheck, Download, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { ComplianceBar } from "../../../components/compliance/ComplianceBar";
import DataTable, { type ColumnDef } from "../../../components/ui/DataTable";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../../components/ui/tabs";
import { canManageCompliance } from "../../../config/clinicianRoleVisibility";
import { useAuth } from "../../../context/AuthContext";
import {
  useComplianceExpiry, useComplianceFilterOptions, useComplianceList, useComplianceReport, useReviewQueue,
  type ComplianceListRow, type ExpiringDocument, type ReportRow, type WaitingDocument,
} from "../../../hooks/useClinicianCompliance";
import { activeFilters, daysLeftText, EXPIRY_BAND_LABELS, filtersFrom, NO_FILTERS, typeLabel, type ComplianceFilters } from "../../../lib/complianceOverview";
import { fmtDate } from "../../../lib/formatters";
import { clinicianService } from "../../../services/api";
import { Btn, Spinner, StatusBadge } from "./panels/shared";

const inputCls = "min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200";
const PAGE_SIZE = 20;

const Problem = ({ error }: { error: any }) => (
  <p role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-700">
    <AlertCircle size={16} className="mt-0.5 shrink-0" aria-hidden /> {error?.response?.data?.message || "This could not be loaded. Please try again."}
  </p>
);

const ClinicianLink = ({ id, name }: { id: string; name: string }) => (
  <Link to={`/dashboard/clinicians/${id}?tab=compliance`} className="font-semibold text-blue-700 hover:underline">{name}</Link>
);

/** The columns that every table about clinicians starts with. */
const person = <T,>(of: (row: T) => { id: string; name: string; type: string; ops: string }): Record<"clinician" | "type" | "ops", ColumnDef<T>> => ({
  clinician: { id: "clinician", header: "Clinician", render: (r) => <ClinicianLink id={of(r).id} name={of(r).name} /> },
  type: { id: "type", header: "Type", render: (r) => typeLabel(of(r).type) },
  ops: { id: "ops", header: "Ops manager", render: (r) => of(r).ops || "—" },
});

/* ── Filters ── */
interface FiltersProps { filters: ComplianceFilters; onChange: (changed: Partial<ComplianceFilters>) => void; ownStaffOnly: boolean }

function Filters({ filters, onChange, ownStaffOnly }: FiltersProps) {
  const { data: options, error } = useComplianceFilterOptions();
  const id = useId();
  const [search, setSearch] = useState(filters.search);
  // The search is sent a moment later, and must then not undo a filter that was set in the meantime.
  const latest = useRef(onChange);
  latest.current = onChange;

  useEffect(() => { setSearch((typed) => (typed.trim() === filters.search ? typed : filters.search)); }, [filters.search]);
  useEffect(() => {
    if (search.trim() === filters.search) return;
    const timer = setTimeout(() => latest.current({ search: search.trim() }), 300);
    return () => clearTimeout(timer);
  }, [search, filters.search]);

  const named = (list?: Array<{ _id: string; name: string }>) => (list ?? []).map((x): [string, string] => [x._id, x.name]);
  const selects: Array<[keyof ComplianceFilters, string, string, Array<[string, string]>]> = [
    ["opsManager", "Ops manager", "All ops managers", named(options?.opsManagers)],
    ["client", "Client", "All clients", named(options?.clients)],
    ["clinicianType", "Clinician type", "All types", (options?.clinicianTypes ?? []).map((t): [string, string] => [t, typeLabel(t)])],
    ["document", "Document", "All documents", named(options?.documents)],
  ];
  if (error) return <Problem error={error} />;
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div>
          <label htmlFor={`${id}-search`} className="mb-1 block text-xs font-bold text-slate-600">Name</label>
          <input id={`${id}-search`} type="search" value={search} maxLength={100} placeholder="Search by name" onChange={(e) => setSearch(e.target.value)} className={inputCls} />
        </div>
        {selects.filter(([key]) => !(key === "opsManager" && ownStaffOnly)).map(([key, label, all, choices]) => (
          <div key={key}>
            <label htmlFor={`${id}-${key}`} className="mb-1 block text-xs font-bold text-slate-600">{label}</label>
            <select id={`${id}-${key}`} value={filters[key]} onChange={(e) => onChange({ [key]: e.target.value })} className={inputCls}>
              <option value="">{all}</option>
              {choices.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
          </div>
        ))}
      </div>
      {Object.keys(activeFilters(filters)).length > 0 && (
        <button type="button" onClick={() => { setSearch(""); onChange(NO_FILTERS); }} className="mt-3 inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-blue-700 hover:underline sm:min-h-0">
          <X size={14} aria-hidden /> Clear filters
        </button>
      )}
    </div>
  );
}

/* ── List ── */
function ListTab({ filters }: { filters: ComplianceFilters }) {
  const { data = [], isLoading, error } = useComplianceList(filters);
  if (error) return <Problem error={error} />;
  const { clinician, type, ops } = person<ComplianceListRow>((r) => ({ id: r._id, name: r.fullName, type: r.clinicianType, ops: r.opsLeadName }));
  const columns: ColumnDef<ComplianceListRow>[] = [
    clinician, type, ops,
    ...(filters.document ? [
      { id: "status", header: data[0]?.document?.name ?? "Document", render: (r: ComplianceListRow) => <StatusBadge status={r.document?.expiring ? "expiring" : r.document?.status} /> },
      { id: "expiry", header: "Expiry date", render: (r: ComplianceListRow) => fmtDate(r.document?.expiryDate) },
    ] : []),
    { id: "valid", header: "Valid documents", render: (r) => `${r.valid} of ${r.required}` },
    { id: "compliance", header: "Compliance", cellClassName: "w-56 px-5 py-4", render: (r) => <ComplianceBar percentage={r.percentage} label={`Compliance of ${r.fullName}`} /> },
  ];
  return <DataTable columns={columns} data={data} rowKey="_id" loading={isLoading} initialPageSize={PAGE_SIZE} emptyTitle="No clinicians found" />;
}

/* ── Expiry view ── */
function ExpiryTab({ filters }: { filters: ComplianceFilters }) {
  const { data: bands = [], isLoading, error } = useComplianceExpiry(filters);
  const [shown, setShown] = useState("all");
  if (error) return <Problem error={error} />;
  const { clinician, type, ops } = person<ExpiringDocument>((r) => ({ id: r.clinicianId, name: r.clinicianName, type: r.clinicianType, ops: r.opsLeadName }));
  const columns: ColumnDef<ExpiringDocument>[] = [
    clinician,
    { id: "document", header: "Document", key: "document" },
    { id: "expiry", header: "Expiry date", render: (r) => <span className="whitespace-nowrap">{fmtDate(r.expiryDate)}</span> },
    { id: "left", header: "Time left", render: (r) => <span className={r.daysLeft < 0 ? "font-semibold text-red-700" : r.daysLeft <= 7 ? "font-semibold text-amber-800" : ""}>{daysLeftText(r.daysLeft)}</span> },
    type, ops,
  ];
  const documents = bands.filter((b) => shown === "all" || b.key === shown).flatMap((b) => b.documents);
  const choices: Array<[string, string, number]> = [
    ["all", "All", bands.reduce((n, b) => n + b.documents.length, 0)],
    ...bands.map((b): [string, string, number] => [b.key, EXPIRY_BAND_LABELS[b.key] ?? b.key, b.documents.length]),
  ];
  return (
    <div className="space-y-4">
      <div role="group" aria-label="Time until expiry" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {choices.map(([key, label, count]) => (
          <button key={key} type="button" aria-pressed={shown === key} onClick={() => setShown(key)}
            className={`min-h-11 rounded-2xl border p-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${shown === key ? "border-blue-600 bg-blue-50" : "border-slate-200 bg-white hover:bg-slate-50"}`}>
            <span className="block text-xs font-semibold text-slate-600">{label}</span>
            <span className="block text-xl font-bold text-slate-800">{count}</span>
          </button>
        ))}
      </div>
      <DataTable key={shown} columns={columns} data={documents} rowKey={(r) => `${r.clinicianId}-${r.catalogueId}`} loading={isLoading} initialPageSize={PAGE_SIZE} emptyTitle="No documents in this period" />
    </div>
  );
}

/* ── Report ── */
const Figure = ({ label, value }: { label: string; value: ReactNode }) => (
  <div className="rounded-2xl border border-slate-200 bg-white p-4">
    <dt className="text-xs font-semibold text-slate-600">{label}</dt>
    <dd className="mt-1 text-2xl font-bold text-slate-800">{value}</dd>
  </div>
);

function ReportTab({ filters }: { filters: ComplianceFilters }) {
  const { data: report, isLoading, error } = useComplianceReport(filters);
  const [exporting, setExporting] = useState<"csv" | "pdf" | null>(null);
  if (error) return <Problem error={error} />;

  const exportAs = async (format: "csv" | "pdf") => {
    setExporting(format);
    try { await clinicianService.downloadComplianceReport(format, activeFilters(filters)); }
    catch { toast.error("The report could not be exported. Please try again."); }
    finally { setExporting(null); }
  };

  const { clinician, type, ops } = person<ReportRow>((r) => ({ id: r._id, name: r.fullName, type: r.clinicianType, ops: r.opsLeadName }));
  const compliance: ColumnDef<ReportRow> = { id: "compliance", header: "Compliance", cellClassName: "w-48 px-5 py-4", render: (r) => <ComplianceBar percentage={r.percentage} label={`Compliance of ${r.fullName}`} /> };
  const shortfalls: ColumnDef<ReportRow> = {
    id: "shortfalls", header: "Documents that do not count",
    render: (r) => (
      <ul className="space-y-1.5">
        {r.shortfalls.map((s) => (
          <li key={s.document} className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <StatusBadge status={s.status} /> <span>{s.document}{s.expiryDate && ` (${fmtDate(s.expiryDate)})`}</span>
          </li>
        ))}
      </ul>
    ),
  };
  const headingCls = "mb-2 text-base font-bold text-slate-800";
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">{report && `As of ${fmtDate(report.asOf)}${report.filters.document ? ` · about ${report.filters.document} only` : ""}`}</p>
        <div className="flex gap-2">
          {(["csv", "pdf"] as const).map((format) => (
            <Btn key={format} variant="outline" onClick={() => exportAs(format)} disabled={!report || exporting !== null}>
              {exporting === format ? <Spinner cls="border-blue-600" /> : <Download size={14} aria-hidden />} Export {format.toUpperCase()}
            </Btn>
          ))}
        </div>
      </div>
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Figure label="Overall compliance" value={report ? `${report.overallPercentage}%` : "—"} />
        <Figure label="Fully compliant" value={report ? `${report.fullyCompliantCount} of ${report.totalClinicians}` : "—"} />
        <Figure label="Not fully compliant" value={report ? `${report.notCompliantCount} of ${report.totalClinicians}` : "—"} />
      </dl>
      <section>
        <h2 className={headingCls}>Not fully compliant</h2>
        <DataTable columns={[clinician, type, ops, compliance, shortfalls]} data={report?.notCompliant} rowKey="_id" loading={isLoading} initialPageSize={PAGE_SIZE} emptyTitle="No clinicians" />
      </section>
      <section>
        <h2 className={headingCls}>Fully compliant</h2>
        <DataTable columns={[clinician, type, ops, compliance]} data={report?.fullyCompliant} rowKey="_id" loading={isLoading} initialPageSize={PAGE_SIZE} emptyTitle="No clinicians" />
      </section>
    </div>
  );
}

/* ── To review ── */
function ReviewTab({ filters }: { filters: ComplianceFilters }) {
  const { data = [], isLoading, error } = useReviewQueue(filters);
  if (error) return <Problem error={error} />;
  const { clinician, type, ops } = person<WaitingDocument>((r) => ({ id: r.clinicianId, name: r.clinicianName, type: r.clinicianType, ops: r.opsLeadName }));
  const columns: ColumnDef<WaitingDocument>[] = [
    clinician,
    { id: "document", header: "Document", render: (r) => (r.certificate ? `${r.document}: ${r.certificate}` : r.document) },
    { id: "uploaded", header: "Uploaded", render: (r) => fmtDate(r.uploadedAt) },
    { id: "expiry", header: "Expiry date", render: (r) => fmtDate(r.expiryDate) },
    type, ops,
  ];
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">Open a clinician to view, approve or reject their upload.</p>
      <DataTable columns={columns} data={data} rowKey={(r) => `${r.docId}-${r.certificate ?? ""}`} loading={isLoading} initialPageSize={PAGE_SIZE} emptyTitle="Nothing to review" />
    </div>
  );
}

export default function ComplianceOverviewPage() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const manages = canManageCompliance(user?.role);
  const filters = filtersFrom(params);

  const tabs: Array<[string, string, (props: { filters: ComplianceFilters }) => ReactNode]> = [
    ["list", "Clinicians", ListTab], ["expiry", "Expiry", ExpiryTab],
    ...(manages ? [["report", "Report", ReportTab], ["review", "To review", ReviewTab]] as Array<[string, string, typeof ListTab]> : []),
  ];
  const tab = tabs.some(([key]) => key === params.get("tab")) ? params.get("tab")! : "list";

  const change = (values: Record<string, string>) =>
    setParams((now) => {
      const next = new URLSearchParams(now);
      for (const [key, value] of Object.entries(values)) { if (value) next.set(key, value); else next.delete(key); }
      return next;
    }, { replace: true });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-800"><ClipboardCheck size={26} aria-hidden /> Compliance</h1>
          <p className="mt-1 text-sm text-slate-600">{user?.role === "ops_manager" ? "The compliance of your own staff." : "The compliance of all current clinicians."}</p>
        </div>
        {manages && (
          <Link to="/dashboard/super-admin/compliance/bulk-upload" className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-bold text-blue-700 hover:bg-blue-100">
            <Upload size={14} aria-hidden /> Bulk upload
          </Link>
        )}
      </div>
      <Filters filters={filters} onChange={change} ownStaffOnly={user?.role === "ops_manager"} />
      <Tabs value={tab} onValueChange={(key) => change({ tab: key })}>
        <TabsList aria-label="Compliance views">
          {tabs.map(([key, label]) => <TabsTrigger key={key} value={key} className="data-[state=active]:!text-white">{label}</TabsTrigger>)}
        </TabsList>
        {tabs.map(([key, , View]) => <TabsContent key={key} value={key}><View filters={filters} /></TabsContent>)}
      </Tabs>
    </div>
  );
}
