import React, { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertTriangle, BarChart3, Calendar, CalendarCheck, Clock, LucideIcon, Mail, RefreshCw, UserPlus, Users, X } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "../../../context/AuthContext";
import { useConfirm } from "../../../contexts/ConfirmContext";
import { canGenerateRota, canSendRota, canViewBreakdown, canViewGaps } from "../../../config/rotaRoleVisibility";
import { useGapTracker, useGenerateRota, useSendRotaToClients } from "../../../hooks/useRota";
import { Button } from "../../../components/ui/Button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../../components/ui/tabs";
import ClinicianDiaryView from "./ClinicianDiaryView";
import CoverDashboardView from "./CoverDashboardView";
import CoverTrackerView from "./CoverTrackerView";
import GapReportView from "./GapReportView";
import MonthlyCalendarView from "./MonthlyCalendarView";
import RotaConfirmView from "./RotaConfirmView";
import RotaFilters from "./RotaFilters";
import WeeklyView from "./WeeklyView";
import { NO_FILTERS } from "./rotaCalendar";
import { formatMonth, monthOf, ukToday } from "./rotaDates";
import { describeSendResult, serverMessage } from "./rotaMessages";
import { FOCUS_RING } from "./rotaStates";
import { RotaTab, openTab, rotaTabs } from "./rotaTabs";

const TAB_ICONS: Record<RotaTab, LucideIcon> = {
  monthly: Calendar, weekly: Clock, gaps: AlertTriangle, cover: UserPlus, dashboard: BarChart3, confirm: CalendarCheck, diary: Users,
};

/** Shifts of a pattern that were left out and that somebody has to look at. */
const NOT_MADE = [
  ["restricted", "for a restricted clinician"],
  ["double_booking", "because of a double booking"],
  ["other_leave", "on other leave"],
  ["left", "for a clinician who has left"],
  ["covered", "because cover is already booked"],
];

const onError = (err: unknown) => toast.error(serverMessage(err));

/* ── The three counters, which lead to the gaps ──────────────────────── */

function GapCounters() {
  const { data, isError, refetch } = useGapTracker({ window: "14d" }, { enabled: true });
  if (isError) return (
    <p role="alert" className="mb-4 flex flex-wrap items-center gap-3 text-sm text-red-800">
      The number of gaps could not be loaded. <Button variant="outline" className="h-10" onClick={() => refetch()}>Try again</Button>
    </p>
  );
  const counters = [
    { label: "Gaps in the next 14 days", value: data?.total, colour: "border-slate-300 bg-white text-slate-900" },
    { label: "Urgent: within 48 hours", value: data?.urgent, colour: "border-amber-300 bg-amber-50 text-amber-900" },
    { label: "Critical: within 24 hours", value: data?.critical, colour: "border-red-300 bg-red-50 text-red-900" },
  ];
  return (
    <ul className="mb-4 grid grid-cols-3 gap-2 sm:gap-3">
      {counters.map(({ label, value, colour }) => (
        <li key={label}>
          <Link to="?tab=gaps" className={`flex h-full flex-col justify-between rounded-xl border p-3 hover:shadow-md sm:p-4 ${colour} ${FOCUS_RING}`}>
            <span className="text-xs font-bold">{label}</span>
            <span className="mt-1 text-2xl font-black sm:text-3xl">{value ?? "…"}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/* ── What "Send to clients" did ──────────────────────────────────────── */

function SendResult({ result, title, onClose }: { result: ReturnType<typeof describeSendResult>; title: string; onClose: () => void }) {
  return (
    <div className={`mb-4 rounded-2xl border p-4 text-sm text-slate-900 ${result.failed ? "border-red-300 bg-red-50" : result.sent.length ? "border-emerald-300 bg-emerald-50" : "border-amber-300 bg-amber-50"}`}>
      <div className="flex items-start justify-between gap-3">
        <p className="font-bold">{title}: {result.title}</p>
        <Button variant="ghost" className="h-10 w-10 shrink-0 !px-0" aria-label="Close this message" onClick={onClose}><X size={16} aria-hidden="true" /></Button>
      </div>
      {result.sent.length > 0 && <><p className="mt-2 font-semibold">Sent to</p><ul className="list-disc pl-5">{result.sent.map((line) => <li key={line}>{line}</li>)}</ul></>}
      {result.skipped.length > 0 && <><p className="mt-2 font-semibold">Not sent to</p><ul className="list-disc pl-5">{result.skipped.map((line) => <li key={line}>{line}</li>)}</ul></>}
    </div>
  );
}

export default function RotaPage() {
  const ask = useConfirm();
  const role = useAuth().user?.role;
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = openTab(searchParams.get("tab"), role);
  const [date, setDate] = useState(ukToday);
  const [filters, setFilters] = useState(NO_FILTERS);
  const { month, year } = monthOf(date);
  const title = formatMonth(month, year);

  // On a phone the open tab can be outside the part of the row that is on screen.
  const tabRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = tabRow.current;
    const tab = row?.querySelector<HTMLElement>("[data-state=active]");
    if (row && tab) row.scrollLeft = tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2;
  }, [activeTab]);

  const generate = useGenerateRota({
    onSuccess: (r: any) => {
      const added = `${r?.data?.created ?? 0} shifts added to the rota`;
      const notMade = NOT_MADE.filter(([key]) => r?.data?.skipped_by_reason?.[key]).map(([key, label]) => `${r.data.skipped_by_reason[key]} ${label}`);
      if (notMade.length) toast.warning(`${added}. Not made: ${notMade.join(", ")}`);
      else toast.success(added);
    },
    onError,
  });
  const sendAll = useSendRotaToClients({ onError });
  const sentMonth = sendAll.variables && formatMonth(Number(sendAll.variables.month), Number(sendAll.variables.year));

  const askGenerate = async () => {
    if (await ask({
      title: `Generate the rota of ${title}?`,
      description: "Only shifts that are missing are added. Shifts that are already there do not change.",
      confirmText: "Generate rota",
      destructive: false,
    })) generate.mutate({ month, year });
  };
  const askSend = async () => {
    if (await ask({
      title: `Send the rota of ${title} to clients?`,
      description: "This emails a PDF of the month to every client whose rota both people have confirmed and that has not been sent yet.",
      confirmText: "Send to clients",
      destructive: false,
    })) sendAll.mutate({ month, year });
  };
  const changeTab = (tab: string) => setSearchParams((params) => {
    const next = new URLSearchParams(params);
    next.set("tab", tab);
    return next;
  });

  return (
    <Tabs value={activeTab} onValueChange={changeTab}>
      <div className="-mx-4 border-b border-slate-200 bg-white sm:-mx-6">
        <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-5 sm:px-6">
          <div>
            <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">Rota and bookings</h1>
            {canViewBreakdown(role) && (
              <Link to="/dashboard/rota/daily" className={`inline-flex min-h-10 items-center rounded-lg text-sm font-semibold text-blue-700 underline-offset-2 hover:underline ${FOCUS_RING}`}>
                Daily breakdown: who is off today
              </Link>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canSendRota(role) && (
              <Button variant="outline" className="h-10" isLoading={sendAll.isPending} onClick={askSend}>
                {!sendAll.isPending && <Mail size={15} aria-hidden="true" />} Send to clients
              </Button>
            )}
            {canGenerateRota(role) && (
              <Button className="h-10" isLoading={generate.isPending} onClick={askGenerate}>
                {!generate.isPending && <RefreshCw size={15} aria-hidden="true" />} Generate rota
              </Button>
            )}
          </div>
        </div>

        <div className="border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6">
          <RotaFilters
            date={date}
            onDateChange={setDate}
            view={activeTab === "monthly" || activeTab === "weekly" ? activeTab : null}
            filters={filters}
            onFiltersChange={setFilters}
          />
        </div>

        <TabsList ref={tabRow} aria-label="Rota views" className="relative flex w-full flex-nowrap justify-start gap-1 overflow-x-auto rounded-none border-0 border-t border-slate-200 bg-white px-4 py-1.5 sm:w-full sm:px-6">
          {rotaTabs(role).map(({ key, label }) => {
            const Icon = TAB_ICONS[key];
            return (
              <TabsTrigger key={key} value={key} className="flex-none text-slate-700 hover:bg-slate-100 focus-visible:ring-inset focus-visible:ring-blue-600 data-[state=active]:bg-blue-700 data-[state=active]:text-white data-[state=active]:focus-visible:ring-white sm:min-h-10 sm:flex-none">
                <Icon size={15} aria-hidden="true" /> {label}
              </TabsTrigger>
            );
          })}
        </TabsList>
      </div>

      <div className="pt-5">
        <div role="status">
          {sendAll.data && <SendResult title={sentMonth ?? title} result={describeSendResult(sendAll.data)} onClose={() => sendAll.reset()} />}
        </div>
        {canViewGaps(role) && <GapCounters />}
        <TabsContent value="monthly" className="mt-0"><MonthlyCalendarView date={date} filters={filters} /></TabsContent>
        <TabsContent value="weekly" className="mt-0"><WeeklyView date={date} onDateChange={setDate} filters={filters} /></TabsContent>
        {canViewGaps(role) && (
          <>
            <TabsContent value="gaps" className="mt-0"><GapReportView /></TabsContent>
            <TabsContent value="cover" className="mt-0"><CoverTrackerView /></TabsContent>
            <TabsContent value="dashboard" className="mt-0"><CoverDashboardView /></TabsContent>
          </>
        )}
        <TabsContent value="confirm" className="mt-0"><RotaConfirmView month={month} year={year} /></TabsContent>
        <TabsContent value="diary" className="mt-0"><ClinicianDiaryView /></TabsContent>
      </div>
    </Tabs>
  );
}
