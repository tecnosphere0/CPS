import React from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, ArrowRight, CalendarOff, LucideIcon, RefreshCw } from "lucide-react";
import type { UseQueryResult } from "@tanstack/react-query";
import { Button } from "../ui/Button";
import { useAuth } from "../../context/AuthContext";
import { canViewGaps } from "../../config/rotaRoleVisibility";
import { RotaGap, useCoverTracker, useDailyBreakdown, useGapTracker } from "../../hooks/useRota";
import { plural, ukToday } from "./rotaHome";

const GAP_BANDS: { band: RotaGap["urgency_band"]; label: string; dot: string }[] = [
  { band: "red",    label: "Red: within 14 days",     dot: "bg-red-600" },
  { band: "amber",  label: "Amber: 15 to 28 days",    dot: "bg-orange-500" },
  { band: "yellow", label: "Yellow: 29 to 60 days",   dot: "bg-yellow-400" },
  { band: "grey",   label: "Grey: more than 60 days", dot: "bg-slate-400" },
];

interface RotaCardProps<T> {
  title: string;
  icon: LucideIcon;
  iconClass: string;
  to: string;
  linkText: string;
  query: UseQueryResult<T, Error>;
  children: (data: T) => React.ReactNode;
}

/** The whole card is the click area of its one link, so the link also works when the figures fail to load. */
function RotaCard<T>({ title, icon: Icon, iconClass, to, linkText, query, children }: RotaCardProps<T>) {
  const { data, isError, isFetching, refetch } = query;
  return (
    <article className="relative flex min-w-0 flex-col rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition-shadow hover:border-slate-300 hover:shadow-md">
      <h3 className="mb-3 flex items-center gap-2.5 text-sm font-bold text-slate-800">
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${iconClass}`}>
          <Icon size={17} aria-hidden="true" />
        </span>
        {title}
      </h3>

      <div className="flex-1 text-sm text-slate-700">
        {isError ? (
          <div role="alert" className="space-y-2">
            <p className="text-red-700">{title} could not be loaded.</p>
            <Button variant="outline" size="sm" className="relative z-10 sm:min-h-10" isLoading={isFetching} onClick={() => refetch()}>
              Try again<span className="sr-only">: {title}</span>
            </Button>
          </div>
        ) : data ? (
          children(data)
        ) : (
          <p role="status" className="text-slate-500">Loading…</p>
        )}
      </div>

      <Link
        to={to}
        className="mt-3 inline-flex min-h-10 items-center gap-1.5 self-start text-sm font-semibold text-blue-700 focus-visible:outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-blue-600"
      >
        {linkText} <ArrowRight size={14} className="shrink-0" aria-hidden="true" />
      </Link>
    </article>
  );
}

const Total = ({ children }: { children: React.ReactNode }) => (
  <p className="mb-2 text-2xl font-extrabold tracking-tight text-slate-800">{children}</p>
);

const Figure = ({ label, value, dot }: { label: string; value: number; dot?: string }) => (
  <div className="flex items-center justify-between gap-3 py-0.5">
    <dt className="flex min-w-0 items-center gap-2">
      {dot && <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${dot}`} aria-hidden="true" />}
      {label}
    </dt>
    <dd className="font-bold tabular-nums text-slate-900">{value}</dd>
  </div>
);

const Warning = ({ children }: { children: React.ReactNode }) => (
  <p className="mt-2 flex items-start gap-1.5 font-semibold text-red-700">
    <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
    <span>{children}</span>
  </p>
);

function RotaCards() {
  const offToday = useDailyBreakdown(ukToday());
  const gaps = useGapTracker({ window: "6m" });
  const cover = useCoverTracker({ status: "open" });

  return (
    <section aria-labelledby="rota-home-title">
      <h2 id="rota-home-title" className="mb-3 text-base font-bold text-slate-800">Rota today and ahead</h2>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
        <RotaCard title="Off today" icon={CalendarOff} iconClass="bg-purple-50 text-purple-700" to="/dashboard/rota/daily" linkText="Open the daily breakdown" query={offToday}>
          {({ counts }) => (
            <>
              <Total>{counts.annual_leave + counts.sick + counts.cppe_training} off</Total>
              <dl>
                <Figure label="On annual leave" value={counts.annual_leave} />
                <Figure label="Off sick" value={counts.sick} />
                <Figure label="On a CPPE course" value={counts.cppe_training} />
              </dl>
            </>
          )}
        </RotaCard>

        <RotaCard title="Rota gaps" icon={AlertTriangle} iconClass="bg-orange-50 text-orange-700" to="/dashboard/rota?tab=gaps" linkText="Open the gap tracker" query={gaps}>
          {(tracker) => {
            const within48Hours = tracker.gaps.filter((gap) => gap.within_48h).length;
            return (
              <>
                <Total>{plural(tracker.total, "gap")} <span className="block text-sm font-medium tracking-normal text-slate-600">in the next 6 months</span></Total>
                <dl>
                  {GAP_BANDS.map(({ band, label, dot }) => (
                    <Figure key={band} label={label} value={tracker.by_band[band] ?? 0} dot={dot} />
                  ))}
                </dl>
                {within48Hours > 0 ? <Warning>{within48Hours} within 48 hours</Warning> : <p className="mt-2 text-slate-600">None within 48 hours</p>}
              </>
            );
          }}
        </RotaCard>

        <RotaCard title="Cover requests" icon={RefreshCw} iconClass="bg-blue-50 text-blue-700" to="/dashboard/rota?tab=cover" linkText="Open the cover tracker" query={cover}>
          {({ total, alerts }) => (
            <>
              <Total>{total} open</Total>
              {alerts > 0 ? (
                <Warning>{alerts} unfilled, {alerts === 1 ? "starts" : "start"} in less than 24 hours</Warning>
              ) : (
                <p className="text-slate-600">None that start in less than 24 hours</p>
              )}
            </>
          )}
        </RotaCard>
      </div>
    </section>
  );
}

/** ROT 02, 08 and 09 on the home page: who is off today, the gaps and the open cover requests. */
export default function RotaHomePanel() {
  const { user } = useAuth();
  return canViewGaps(user?.role) ? <RotaCards /> : null;
}
