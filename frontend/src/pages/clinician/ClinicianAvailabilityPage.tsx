import React, { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAppSelector } from "../../hooks/redux";
import { clinicianService } from "../../services/api/clinicianService";
import { canSetOwnAvailability } from "../../config/clinicianRoleVisibility";
import {
  DAYS, type Day, type AvailabilityForm as Form,
  blankAvailabilityForm as blankForm, formFromAvailability,
  availabilityFromForm, hasInvalidRange,
} from "../../lib/availability";
import { LoadingFallback } from "../../components/ui/Spinner";
import { CalendarClock, AlertCircle, Save, Loader2, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";

/**
 * CLN 11 (review #9) — Clinician self-service availability for extra shifts.
 *
 * A clinician marks the days they are free and, per day, an optional time range
 * (from–to). Saved via PUT /clinicians/:id/availability (clinician self only — the
 * API/route already restricts this to the own record). The per-day range shape
 * (§10 pt9) is a FLAGGED provisional default; `days` is kept for backward-compat.
 * No management-only data is shown here (no leave balances, no other clinicians).
 */

export default function ClinicianAvailabilityPage() {
  const user = useAppSelector((s: any) => s.auth.user);
  const clinicianId = user?.clinicianId;
  const role = String(user?.role || "");
  const qc = useQueryClient();

  const { data, isLoading, error } = useQuery({
    queryKey: ["clinician", clinicianId, "self-availability"],
    queryFn: () => clinicianService.getById(clinicianId).then((r) => r.data),
    enabled: !!clinicianId && canSetOwnAvailability(role),
  });

  const stored = useMemo(
    () => (data?.clinician || data?.data || data || {})?.availability,
    [data]
  );

  const [form, setForm] = useState<Form>(blankForm());
  useEffect(() => { setForm(formFromAvailability(stored)); }, [stored]);

  const save = useMutation({
    mutationFn: () => clinicianService.setAvailability(clinicianId, availabilityFromForm(form)),
    onSuccess: () => {
      toast.success("Availability saved");
      qc.invalidateQueries({ queryKey: ["clinician", clinicianId, "self-availability"] });
    },
    onError: (err: any) => toast.error(err?.response?.data?.message || "Could not save availability"),
  });

  const toggle = (d: Day) => setForm((f) => ({ ...f, [d]: { ...f[d], enabled: !f[d].enabled } }));
  const setTime = (d: Day, k: "from" | "to") => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [d]: { ...f[d], [k]: e.target.value } }));

  const invalidRange = hasInvalidRange(form);

  if (!clinicianId)
    return (
      <div className="flex flex-col items-center justify-center min-h-[400px] text-center px-6">
        <div className="w-14 h-14 rounded-2xl bg-slate-100 flex items-center justify-center mb-3">
          <AlertCircle size={24} className="text-slate-400" />
        </div>
        <p className="text-sm font-bold text-slate-600">Account not linked</p>
        <p className="text-xs text-slate-400 mt-1 max-w-xs">
          Your account is not linked to a clinician profile. Contact your administrator.
        </p>
      </div>
    );

  if (isLoading) return <LoadingFallback text="Loading availability..." />;

  return (
    <div className="w-full max-w-2xl mx-auto px-2 py-6 space-y-6 animate-fade-up">
      {/* Header */}
      <div className="card p-5 border-l-4 border-l-blue-500">
        <div className="flex items-center gap-2.5 mb-1">
          <div className="w-9 h-9 rounded-xl gradient-blue-indigo flex items-center justify-center
            shadow-[0_4px_12px_rgba(59,130,246,0.3)]">
            <CalendarClock size={16} className="text-white" />
          </div>
          <h1 className="page-title">My Availability</h1>
        </div>
        <p className="text-[13px] text-slate-500 ml-[2.875rem]">
          Mark the days you are free for extra shifts, with an optional time range per day.
          Your Ops team uses this to find cover.
        </p>
      </div>

      {error && (
        <div className="alert-error m-0">
          <AlertCircle size={16} className="text-red-500 mt-0.5 shrink-0" />
          <p className="text-sm font-medium text-red-600">Could not load your current availability — you can still set it below.</p>
        </div>
      )}

      {/* Day rows */}
      <div className="card p-4 sm:p-5 space-y-2">
        {DAYS.map((d) => (
          <div
            key={d}
            className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 py-2 border-b border-slate-100 last:border-b-0"
          >
            <label className="flex items-center gap-2 min-w-0 sm:w-40 cursor-pointer">
              <input
                type="checkbox"
                checked={form[d].enabled}
                onChange={() => toggle(d)}
                aria-label={`Available on ${d}`}
                className="w-4 h-4 rounded border-slate-300 text-blue-600 shrink-0"
              />
              <span className="text-sm font-semibold text-slate-700 truncate">{d}</span>
            </label>
            <div className="flex items-center gap-2 flex-wrap">
              <input
                type="time"
                value={form[d].from}
                onChange={setTime(d, "from")}
                disabled={!form[d].enabled}
                aria-label={`${d} available from`}
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm disabled:bg-slate-50 disabled:text-slate-300"
              />
              <span className="text-slate-400 text-sm">–</span>
              <input
                type="time"
                value={form[d].to}
                onChange={setTime(d, "to")}
                disabled={!form[d].enabled}
                aria-label={`${d} available to`}
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm disabled:bg-slate-50 disabled:text-slate-300"
              />
            </div>
          </div>
        ))}
        <p className="text-[11px] text-slate-400 pt-1">
          Leave the times blank to mark the whole day as available.
        </p>
      </div>

      {invalidRange && (
        <p className="text-[12px] text-red-600 font-medium" role="alert">
          A “from” time must be earlier than its “to” time.
        </p>
      )}

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => save.mutate()}
          disabled={save.isPending || invalidRange}
          className="btn btn-primary"
        >
          {save.isPending
            ? <><Loader2 size={14} className="spin-arc" /> Saving…</>
            : <><Save size={14} /> Save availability</>}
        </button>
        {save.isSuccess && !save.isPending && (
          <span className="text-[12.5px] text-green-600 font-medium flex items-center gap-1">
            <CheckCircle2 size={13} /> Saved
          </span>
        )}
      </div>
    </div>
  );
}
