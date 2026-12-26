import React, { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, BookOpen, ChevronLeft, ChevronRight, LucideIcon, Thermometer, Umbrella } from "lucide-react";
import { Absence, useDailyBreakdown } from "../../../hooks/useRota";
import PageHeader from "../../../components/shared/PageHeader";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { addDays, addMonths, formatDate, ukToday } from "./rotaDates";
import { FOCUS_RING, RotaError, RotaLoading } from "./rotaStates";

const MONTHS_AHEAD = 3;

const LISTS: { key: "annual_leave" | "sick" | "cppe_training"; title: string; none: string; Icon: LucideIcon; colour: string }[] = [
  { key: "annual_leave", title: "Annual leave", none: "Nobody is on annual leave.", Icon: Umbrella, colour: "bg-blue-100 text-blue-900" },
  { key: "sick", title: "Sick", none: "Nobody is off sick.", Icon: Thermometer, colour: "bg-red-100 text-red-900" },
  { key: "cppe_training", title: "CPPE training", none: "Nobody is on CPPE training.", Icon: BookOpen, colour: "bg-purple-100 text-purple-900" },
];

const practicesOf = ({ practices }: Absence) => practices.map((p) => p.name || "Practice without a name").join(", ") || "No practice on the rota for this day";

export default function DailyBreakdownPage() {
  const today = ukToday();
  const last = addMonths(today, MONTHS_AHEAD);
  const [date, setDate] = useState(today);
  // What is in the date field, which can be half typed or outside the range.
  const [typed, setTyped] = useState(today);
  const { data, isLoading, isPlaceholderData, isError, error, refetch } = useDailyBreakdown(date);

  const pick = (value: string) => {
    setTyped(value);
    if (value >= today && value <= last) setDate(value);
  };

  return (
    <div>
      <Link to="/dashboard/rota" className={`mb-2 inline-flex min-h-10 items-center gap-2 rounded-lg text-sm font-semibold text-blue-700 hover:underline ${FOCUS_RING}`}>
        <ArrowLeft size={16} aria-hidden="true" /> Back to the rota
      </Link>
      <PageHeader title="Daily breakdown" />

      <div className="mb-4 rounded-2xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-end gap-2">
          <Button variant="outline" className="h-11 w-11 !px-0" aria-label="Previous day" disabled={date <= today} onClick={() => pick(addDays(date, -1))}><ChevronLeft size={16} aria-hidden="true" /></Button>
          <div className="w-44">
            <label htmlFor="breakdown-date" className="mb-1 block text-sm font-semibold text-slate-700">Date</label>
            <Input id="breakdown-date" type="date" min={today} max={last} value={typed} onChange={(e) => pick(e.target.value)} aria-describedby="breakdown-range" aria-invalid={typed !== date} className="h-11 bg-white focus-visible:ring-blue-600" />
          </div>
          <Button variant="outline" className="h-11 w-11 !px-0" aria-label="Next day" disabled={date >= last} onClick={() => pick(addDays(date, 1))}><ChevronRight size={16} aria-hidden="true" /></Button>
          <Button variant="outline" className="h-11" onClick={() => pick(today)}>Today</Button>
        </div>
        <p id="breakdown-range" className={`mt-2 text-sm ${typed === date ? "text-slate-600" : "font-semibold text-red-800"}`}>
          Choose a day from today to {formatDate(last, { day: "numeric", month: "long", year: "numeric" })}.
        </p>
      </div>

      <h2 aria-live="polite" className="mb-3 text-lg font-bold text-slate-800">{formatDate(date)}{date === today && " (today)"}</h2>
      {isLoading || isPlaceholderData ? <RotaLoading text="Loading the day…" />
        : isError || !data ? <RotaError error={error} onRetry={refetch} />
        : (
          <div className="grid items-start gap-4 lg:grid-cols-3">
            {LISTS.map(({ key, title, none, Icon, colour }) => (
              <section key={key} aria-labelledby={`breakdown-${key}`} className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
                <h3 id={`breakdown-${key}`} className={`flex items-center gap-2 px-4 py-3 text-sm font-bold ${colour}`}>
                  <Icon size={16} aria-hidden="true" /> {title}: {data.counts[key]}
                </h3>
                {data[key].length === 0 ? <p className="px-4 py-4 text-sm text-slate-600">{none}</p> : (
                  <ul className="divide-y divide-slate-200">
                    {data[key].map((absence) => (
                      <li key={absence.clinician_id} className="px-4 py-3">
                        <p className="break-words text-sm font-semibold text-slate-900">{absence.clinician_name}</p>
                        <p className="break-words text-sm text-slate-600">{practicesOf(absence)}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </div>
        )}
    </div>
  );
}
