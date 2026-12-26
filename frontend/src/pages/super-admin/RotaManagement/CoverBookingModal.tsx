import React, { useState, useMemo } from "react";
import { useAssignCover, useComplianceCheck, useRotaPractices } from "../../../hooks/useRota";
import { toast } from "sonner";
import {
  X,
  UserCheck,
  Shield,
  Clock,
  AlertCircle,
  Loader2,
  ChevronRight,
} from "lucide-react";

/* ── Interfaces ─────────────────────────────────────────────────────── */
export interface GapShift {
  id: string;
  practice_id: string;
  date: string;
  start_time: string;
  end_time: string;
  hours_to_cover: number;
}

export interface CoverBookingModalProps {
  open: boolean;
  onClose: () => void;
  gapShift: GapShift | null;
  onAssign?: () => void;
}

/* ── Helpers ────────────────────────────────────────────────────────── */
const isValidUUID = (uuid: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uuid);

/* ── Static style maps — NO dynamic Tailwind strings ────────────────── */
const SERVICE_STYLES: Record<string, { active: string; label: string }> = {
  PCN: { active: "border-purple-300 bg-purple-50 text-purple-800", label: "Primary Care Network" },
  GP:  { active: "border-blue-300 bg-blue-50 text-blue-800",       label: "General Practice"    },
  EA:  { active: "border-indigo-300 bg-indigo-50 text-indigo-800", label: "Enhanced Access"      },
};
const SERVICE_CODES = Object.entries(SERVICE_STYLES).map(([code, s]) => ({ code, ...s }));

const EXP_LEVELS = [
  { value: "junior",       label: "Junior",       sub: "0–2 yrs"         },
  { value: "intermediate", label: "Intermediate", sub: "2–5 yrs"         },
  { value: "senior",       label: "Senior",       sub: "5+ yrs"          },
  { value: "advanced",     label: "Advanced",     sub: "5+ yrs specialist"},
];

/* ── Component ──────────────────────────────────────────────────────── */
export default function CoverBookingModal({ open, onClose, gapShift, onAssign }: CoverBookingModalProps) {
  const assignCover = useAssignCover();

  const [clinicianId,   setClinicianId]   = useState<string>("");
  const [startTime,     setStartTime]     = useState<string>((gapShift?.start_time ?? "09:00").slice(0, 5));
  const [endTime,       setEndTime]       = useState<string>((gapShift?.end_time   ?? "17:00").slice(0, 5));
  const [serviceCode,   setServiceCode]   = useState<string>("");
  const [coverReason,   setCoverReason]   = useState<string>("");
  const [accessRequest, setAccessRequest] = useState<boolean>(false);
  const [notes,         setNotes]         = useState<string>("");
  const [expLevel,      setExpLevel]      = useState<string>("intermediate");

  /* ── The service code is that of the practice; without a type on the practice it is picked here (ROT 04) ── */
  const { data: practices } = useRotaPractices();
  const practice = (practices ?? []).find((p: any) => String(p._id ?? p.id) === String(gapShift?.practice_id));
  const practiceType: string = practice?.practiceType || "";
  const code = practiceType || serviceCode;

  /* ── Pre-start checklist of the clinician: it stops confirming the booking, not saving it (ROT 06) ── */
  const { data: checklist } = useComplianceCheck(clinicianId, { enabled: isValidUUID(clinicianId) });
  const missing: string[] = checklist?.data?.missing ?? [];

  /* ── Why the booking was blocked. The API checks it: only then the attempt is logged and raises the alert (ROT 05) ── */
  const [blocked, setBlocked] = useState<{ title: string; reason: string } | null>(null);

  const title = useMemo(() => {
    if (!gapShift) return "Assign Cover";
    return new Date(gapShift.date).toLocaleDateString("en-GB", {
      weekday: "long", day: "numeric", month: "long", year: "numeric",
    });
  }, [gapShift]);

  /* ── Submit ── */
  const handleAssign = async () => {
    setBlocked(null);
    if (!isValidUUID(clinicianId)) {
      setBlocked({ title: "Clinician not found", reason: "Please enter a valid clinician UUID." });
      return;
    }
    assignCover.mutate(
      {
        gapId:              gapShift?.id,
        clinicianId,
        startTime,
        endTime,
        serviceCode:        code,
        coverReason:        coverReason,
        accessRequestNeeded: accessRequest,
        workstreamsNotes:   notes,
        projectCode:        "COVER",
        experienceLevel:    expLevel,
      },
      {
        onSuccess: (data: any) => {
          toast.success(data?.message || "Cover assigned successfully");
          onClose();
          onAssign?.();
        },
        onError: (err: any) => {
          const reply = err.response?.data;
          if (err.response?.status === 403 && reply?.data?.level) setBlocked({ title: "Booking Blocked — Restricted Clinician", reason: reply.data.reason });
          else toast.error(reply?.message || "Failed to assign cover");
        }
      }
    );
  };

  if (!open || !gapShift) return null;

  const inputCls = "h-10 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 placeholder-slate-400 transition-all focus:border-blue-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-100";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-slate-900/50 backdrop-blur-sm" onClick={onClose} />

      <div className="relative w-full max-w-lg rounded-2xl bg-white shadow-2xl ring-1 ring-slate-900/5 max-h-[90vh] flex flex-col">
        {/* ── Header ── */}
        <div className="px-5 pt-5 pb-4 border-b border-slate-100 shrink-0">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="h-9 w-9 rounded-xl bg-orange-500 flex items-center justify-center shrink-0 shadow-md">
                <UserCheck size={17} className="text-white" />
              </div>
              <div>
                <p className="text-sm font-bold text-slate-900">Assign Cover</p>
                <p className="text-xs text-slate-400 mt-0.5">{title}</p>
              </div>
            </div>
            <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors">
              <X size={15} />
            </button>
          </div>

          {/* Gap info strip */}
          <div className="mt-3 flex items-center gap-2 rounded-xl bg-orange-50 border border-orange-200 px-3 py-2">
            <AlertCircle size={14} className="text-orange-600 shrink-0" />
            <p className="text-xs font-semibold text-orange-800">
              Gap: {gapShift.hours_to_cover}h at {practice?.name ?? gapShift.practice_id}
            </p>
          </div>
        </div>

        {/* ── Scrollable body ── */}
        <div className="overflow-y-auto flex-1 px-5 py-4 space-y-5">
          {/* Clinician ID */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Clinician UUID <span className="text-red-500">*</span>
            </label>
            <div className="relative">
              <input
                value={clinicianId}
                onChange={(e) => { setClinicianId(e.target.value); setBlocked(null); assignCover.reset(); }}
                disabled={assignCover.isPending}
                className={inputCls}
                placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              />
            </div>

            {/* Restriction warning */}
            {blocked && (
              <div className="mt-2 flex items-start gap-2 rounded-xl bg-red-50 border border-red-200 p-3">
                <Shield size={15} className="text-red-600 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold text-red-800">{blocked.title}</p>
                  <p className="text-xs text-red-700 mt-0.5">{blocked.reason}</p>
                </div>
                <button type="button" onClick={() => setBlocked(null)} className="rounded-lg p-1 text-red-400 hover:bg-red-100 transition-colors">
                  <X size={13} />
                </button>
              </div>
            )}
          </div>

          {/* Time */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">Start time</label>
              <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">End time</label>
              <input type="time" value={endTime}   onChange={(e) => setEndTime(e.target.value)}   className={inputCls} />
            </div>
          </div>

          {/* Service code */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Service Code <span className="text-slate-400 font-normal">
                {practiceType ? "(from the practice type)" : "(this practice has no practice type yet)"}
              </span>
            </label>
            <div className="grid grid-cols-3 gap-2">
              {SERVICE_CODES.map(({ code: value, active, label }) => (
                <button
                  key={value}
                  type="button"
                  disabled={!!practiceType}
                  onClick={() => setServiceCode(value)}
                  className={[
                    "rounded-xl border px-2 py-2.5 text-xs font-semibold transition-all enabled:hover:scale-[1.02] enabled:active:scale-95 disabled:cursor-not-allowed",
                    code === value ? active + " shadow-sm" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50",
                  ].join(" ")}
                >
                  <p className="font-extrabold">{value}</p>
                  <p className="text-[10px] opacity-70 mt-0.5 leading-tight">{label}</p>
                </button>
              ))}
            </div>
          </div>

          {/* Cover reason */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">Cover Reason</label>
            <textarea
              value={coverReason}
              onChange={(e) => setCoverReason(e.target.value)}
              rows={2}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 placeholder-slate-400 resize-none transition-all focus:border-blue-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-100"
              placeholder="Reason for cover assignment…"
            />
          </div>

          {/* Experience level */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Experience Level <span className="text-slate-400 font-normal">(for matching)</span>
            </label>
            <div className="grid grid-cols-2 gap-2">
              {EXP_LEVELS.map(({ value, label, sub }) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setExpLevel(value)}
                  className={[
                    "rounded-xl border px-3 py-2.5 text-left text-xs transition-all hover:scale-[1.02] active:scale-95",
                    expLevel === value
                      ? "border-violet-300 bg-violet-50 text-violet-800 font-bold shadow-sm"
                      : "border-slate-200 bg-white text-slate-600 font-semibold hover:border-slate-300 hover:bg-slate-50",
                  ].join(" ")}
                >
                  <p>{label}</p>
                  <p className="text-[10px] opacity-60 mt-0.5">{sub}</p>
                </button>
              ))}
            </div>
          </div>

          {/* Pre-start checklist */}
          {checklist && (
            <div className={[
              "rounded-xl border p-3 text-xs",
              missing.length ? "border-orange-200 bg-orange-50 text-orange-800" : "border-emerald-200 bg-emerald-50 text-emerald-700",
            ].join(" ")}>
              <p className="font-bold">
                {missing.length ? "Pre-start documents missing: the cover is saved as provisional" : "No pre-start documents missing"}
              </p>
              {missing.length > 0 && (
                <ul className="mt-1.5 list-disc pl-4 space-y-0.5">
                  {missing.map((name) => <li key={name}>{name}</li>)}
                </ul>
              )}
            </div>
          )}

          {/* System access */}
          <label className="flex items-start gap-2.5 cursor-pointer group">
            <input
              type="checkbox"
              checked={accessRequest}
              onChange={(e) => setAccessRequest(e.target.checked)}
              className="w-4 h-4 mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-2 focus:ring-blue-100 cursor-pointer"
            />
            <div>
              <p className="text-xs font-bold text-slate-700 group-hover:text-slate-900 transition-colors">System access request needed</p>
              <p className="text-[11px] text-slate-400 mt-0.5">Check if clinician needs system access for this practice</p>
            </div>
          </label>

          {/* Notes */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">Additional Notes</label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 placeholder-slate-400 resize-none transition-all focus:border-blue-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-100"
              placeholder="Additional notes…"
            />
          </div>

          {/* API error */}
          {assignCover.isError && !blocked && (
            <div className="flex items-center gap-2 rounded-xl bg-red-50 border border-red-200 px-3 py-2.5 text-xs text-red-700">
              <AlertCircle size={14} className="shrink-0" />
              {String((assignCover.error as any)?.response?.data?.message ?? (assignCover.error as any)?.message ?? "Failed to assign cover")}
            </div>
          )}
        </div>

        {/* ── Footer ── */}
        <div className="px-5 pb-5 pt-4 border-t border-slate-100 shrink-0 flex items-center justify-between gap-2">
          <p className="text-[11px] text-slate-400">
            {!code && <span className="text-orange-500 font-semibold">Pick a service code to assign</span>}
          </p>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50 hover:border-slate-300 transition-all active:scale-95">
              Cancel
            </button>
            <button
              type="button"
              onClick={handleAssign}
              disabled={assignCover.isPending || !clinicianId.trim() || !code}
              className="inline-flex items-center gap-2 rounded-xl bg-orange-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-orange-700 hover:shadow-md transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {assignCover.isPending
                ? <><Loader2 size={14} className="animate-spin" />Assigning…</>
                : <><UserCheck size={14} /> Assign Cover</>
              }
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
