import React, { cloneElement, isValidElement, useEffect, useId, useRef, useState } from "react";
import {
  Building2, CalendarDays, ChevronDown, Clock,
  FileText, Loader2, Plus, PoundSterling, User, X,
  AlertCircle, CheckCircle2, Edit2, Trash2,
} from "lucide-react";
import { useCreateBulkRota, useUpdateRota, useDeleteRota, useRotaClinicians, useRotaPractices } from "../../../hooks/useRota";
import { useQuery } from "@tanstack/react-query";
import { clinicianService } from "../../../services/api/clinicianService";
import { useAuth } from "../../../context/AuthContext";
import { canDeleteShift } from "../../../config/rotaRoleVisibility";
import { toast } from "sonner";
import { isUpcomingBooking, takesClinicianOff } from "./rotaCalendar";

interface AddShiftModalProps {
  open: boolean;
  onClose?: () => void;
  clinicianId?: string;
  date?: string;
  editShift?: any;
}

const STATUS_OPTIONS = [
  ["working",      "Working"],
  ["annual_leave", "Annual Leave"],
  ["sick",         "Sick"],
  ["cppe_training","CPPE"],
  ["gap",          "Gap"],
  ["cover",        "Cover"],
  ["cancelled",    "Cancelled"],
];

const CLINICAL_SYSTEMS = ["EMIS", "SystmOne", "Vision", "AccuRx", "ICE", "Other"];
const SERVICE_CODES    = ["PCN", "GP", "EA"];

const DAYS = [
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
  { value: 6, label: "Sat" },
  { value: 0, label: "Sun" },
];

const FIELD_CLASS =
  "w-full h-10 px-3 rounded-xl border border-slate-200 bg-slate-50 text-sm text-slate-800 focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 transition placeholder:text-slate-400";

const calcHours = (start: string, end: string) => {
  const [sh, sm] = String(start || "").split(":").map(Number);
  const [eh, em] = String(end   || "").split(":").map(Number);
  if (![sh, sm, eh, em].every(Number.isFinite)) return null;
  const diff = (eh * 60 + em) - (sh * 60 + sm);
  return diff > 0 ? Math.round((diff / 60) * 100) / 100 : null;
};

const WEEKDAYS = [1, 2, 3, 4, 5];

/** Monday to Friday, unless the form is opened on a day of the weekend: then that day. */
const daysFor = (date?: string): number[] => {
  const day = date ? new Date(`${String(date).slice(0, 10)}T00:00:00`).getDay() : NaN;
  return day === 0 || day === 6 ? [day] : WEEKDAYS;
};

/* ══════════════════════════════════════════════
   MAIN — AddShiftModal (also handles Edit mode)
══════════════════════════════════════════════ */
export default function AddShiftModal({ open, onClose, clinicianId, date, editShift = null }: AddShiftModalProps) {
  const isEditMode = !!editShift;

  const create = useCreateBulkRota();
  const update = useUpdateRota();
  const del    = useDeleteRota();

  const { data: cliniciansRes, isLoading: cliniciansLoading } = useRotaClinicians();
  const { data: practicesRes,  isLoading: practicesLoading  } = useRotaPractices();

  const clinicians: any[] = cliniciansRes ?? [];
  const practices: any[] = practicesRes ?? [];

  /* ── form state ── */
  const [selectedClinicianId, setSelectedClinicianId] = useState("");
  const [clinicianSearch,     setClinicianSearch]     = useState("");
  const [clinicianOpen,       setClinicianOpen]       = useState(false);
  const [selectedPracticeId,  setSelectedPracticeId]  = useState("");
  const [practiceSearch,      setPracticeSearch]      = useState("");
  const [practiceOpen,        setPracticeOpen]        = useState(false);
  const [dateFrom,            setDateFrom]            = useState("");
  const [dateTo,              setDateTo]              = useState("");
  const [daysOfWeek,          setDaysOfWeek]          = useState<number[]>(WEEKDAYS);
  const [shiftStart,          setShiftStart]          = useState("09:00");
  const [shiftEnd,            setShiftEnd]            = useState("17:00");
  const [hourlyRate,          setHourlyRate]          = useState("");
  const [rateFromMapping,     setRateFromMapping]     = useState(false);
  const [status,              setStatus]              = useState("working");
  const [clinicalSystem,      setClinicalSystem]      = useState("");
  const [serviceCode,         setServiceCode]         = useState("");
  const [notes,               setNotes]               = useState("");
  const { user } = useAuth();
  const [confirmDelete,       setConfirmDelete]       = useState(false);

  const [confirmOff,          setConfirmOff]          = useState(false);

  const [validationError, setValidationError] = useState("");

  /* ── derived ── */
  const selectedClinician = clinicians.find(c => String(c._id ?? c.id) === String(selectedClinicianId));
  const selectedPractice  = practices.find(p => String(p._id ?? p.id) === String(selectedPracticeId));
  // Cover takes its service code from the practice (ROT 04); without a type on the practice it is picked here.
  const coverCode = status === "cover" ? selectedPractice?.practiceType || "" : "";
  const totalHours = calcHours(shiftStart, shiftEnd);
  // A shift that was saved without times keeps none until both are filled in (it counts as the whole day).
  const untimed = isEditMode && !(editShift.start_time || editShift.shift_start) && !(editShift.end_time || editShift.shift_end) && !shiftStart && !shiftEnd;
  const totalCost  = hourlyRate && totalHours ? Math.round(Number(hourlyRate) * totalHours * 100) / 100 : null;

  /* ── project mappings ── */
  const { data: mappingData } = useQuery({
    queryKey: ["project-mappings", selectedClinicianId],
    queryFn:  () => clinicianService.getProjectMappings(selectedClinicianId).then((r: any) => r.data),
    enabled:  !!selectedClinicianId,
    staleTime: 60_000,
  });
  const projectMappings: any[] = mappingData?.mappings ?? [];
  const mappingHint = selectedPracticeId && selectedClinicianId
    ? projectMappings.find((m: any) => String(m.practice_id) === String(selectedPracticeId))
    : null;

  /* ── keyboard: the focus goes into the form, after the dialog it was opened from gave it back ── */
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => panel.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [open]);

  /* ── populate form on open ── */
  useEffect(() => {
    if (!open) return;
    setConfirmDelete(false);
    setConfirmOff(false);
    setValidationError("");
    if (create.reset) create.reset();
    if (update.reset) update.reset();

    if (isEditMode && editShift) {
      // pre-fill from existing shift
      const cId = String(editShift.clinician_id || "");
      setSelectedClinicianId(cId);
      const clin = clinicians.find(c => String(c._id ?? c.id) === cId);
      setClinicianSearch(clin?.fullName || clin?.name || editShift.clinician_name || "");

      const pId = String(editShift.practice_id || "");
      setSelectedPracticeId(pId);
      const prac = practices.find(p => String(p._id ?? p.id) === pId);
      setPracticeSearch(prac?.name || editShift.practice_name || editShift.surgery_name || "");

      const d = String(editShift.date || "").slice(0, 10);
      setDateFrom(d);
      setDateTo(d);
      setDaysOfWeek([new Date(d + "T00:00:00").getDay()].filter(n => !isNaN(n)));
      setShiftStart(String(editShift.start_time || editShift.shift_start || "").slice(0, 5));
      setShiftEnd(String(editShift.end_time || editShift.shift_end || "").slice(0, 5));
      setHourlyRate(editShift.hourly_rate != null ? String(editShift.hourly_rate) : "");
      setRateFromMapping(false);
      setStatus(editShift.status || "working");
      setClinicalSystem(editShift.clinical_system || "");
      setServiceCode(editShift.service_code || "");
      setNotes(editShift.workstreams_notes || editShift.notes || "");
    } else {
      // fresh add
      setSelectedClinicianId(clinicianId || "");
      setDateFrom(date || "");
      setDateTo(date || "");
      setSelectedPracticeId("");
      setPracticeSearch("");
      setClinicianSearch("");
      setDaysOfWeek(daysFor(date));
      setShiftStart("09:00");
      setShiftEnd("17:00");
      setHourlyRate("");
      setRateFromMapping(false);
      setStatus("working");
      setClinicalSystem("");
      setServiceCode("");
      setNotes("");
    }
  }, [open, isEditMode]); // eslint-disable-line

  /* ── clinician defaults (add mode only) ── */
  useEffect(() => {
    if (!selectedClinician || isEditMode) return;
    const system = selectedClinician.scope_of_practice ?? selectedClinician.scopeOfPractice ?? "";
    if (system && CLINICAL_SYSTEMS.includes(system)) setClinicalSystem(system);
    setClinicianSearch(selectedClinician.fullName || selectedClinician.name || "");
    if (!rateFromMapping) {
      const rate = selectedClinician.hourly_rate ?? selectedClinician.hourlyRate ?? "";
      if (rate !== "") setHourlyRate(String(rate));
    }
  }, [selectedClinician]); // eslint-disable-line

  /* ── rate from mapping; an existing shift keeps its own rate until its clinician or practice changes ── */
  const pairChanged = useRef(false);
  useEffect(() => {
    if (isEditMode && selectedPracticeId === String(editShift.practice_id || "") && selectedClinicianId === String(editShift.clinician_id || "")) {
      if (pairChanged.current) { // back to who and where it was: its own rate too
        setHourlyRate(editShift.hourly_rate != null ? String(editShift.hourly_rate) : "");
        setRateFromMapping(false);
      }
      pairChanged.current = false;
      return;
    }
    pairChanged.current = isEditMode && !!selectedPracticeId;
    if (!selectedPracticeId || projectMappings.length === 0) return;
    const match = projectMappings.find(m => String(m.practice_id) === String(selectedPracticeId));
    if (match?.rate != null) { setHourlyRate(String(Number(match.rate))); setRateFromMapping(true); }
  }, [selectedPracticeId, selectedClinicianId, projectMappings]); // eslint-disable-line

  /* ── filtered lists ── */
  const filteredClinicians = clinicians.filter(c => {
    const q = clinicianSearch.toLowerCase();
    return !q || String(c.fullName || c.name || "").toLowerCase().includes(q) || String(c.email || "").toLowerCase().includes(q);
  });
  const filteredPractices = practices.filter(p => {
    const q = practiceSearch.toLowerCase();
    return !q || String(p.name || "").toLowerCase().includes(q) || String(p.odsCode || p.ods_code || "").toLowerCase().includes(q);
  });

  const toggleDay = (day: number) => setDaysOfWeek(cur => cur.includes(day) ? cur.filter(d => d !== day) : [...cur, day]);
  const handleStatus = (v: string) => {
    setStatus(v);
    if (v === "gap") { setSelectedClinicianId(""); setClinicianSearch(""); }
    else if (status === "gap" && editShift?.clinician_id) { // Gap was picked by mistake: the clinician is back
      setSelectedClinicianId(String(editShift.clinician_id));
      setClinicianSearch(editShift.clinician_name || "");
    }
  };

  // The clinician who is taken off an upcoming shift gets the email of a cancelled shift: that is asked first.
  const takesOff = isEditMode && takesClinicianOff(editShift, { status, clinician_id: selectedClinicianId });
  const askOff = confirmOff && takesOff;

  /* ── submit ── */
  const handleSave = () => {
    setValidationError("");
    if (!selectedPracticeId)            { setValidationError("Please select a practice."); return; }
    if (!dateFrom)                      { setValidationError("Please select a start date."); return; }
    if (!dateTo)                        { setValidationError("Please select an end date."); return; }
    if (dateTo < dateFrom)              { setValidationError("End date must be on or after start date."); return; }
    if (!untimed && (!totalHours || totalHours <= 0)) { setValidationError("Shift end time must be after start time."); return; }
    if (!["gap", "cancelled"].includes(status) && !selectedClinicianId) { setValidationError("Please select a clinician, or set the status to Gap."); return; }
    if (status === "cover" && !coverCode && !serviceCode) { setValidationError("This practice has no practice type. Please select the service code of the cover."); return; }
    if (!isEditMode && daysOfWeek.length === 0) { setValidationError("Please select at least one day."); return; }

    if (takesOff && !confirmOff) { setConfirmOff(true); return; }

    if (isEditMode) {
      update.mutate({
        id: editShift.id,
        data: {
          status,
          date:            dateFrom,
          ...(!untimed && { start_time: shiftStart, end_time: shiftEnd }),
          hourly_rate:     hourlyRate ? Number(hourlyRate) : null,
          clinical_system: clinicalSystem || null,
          service_code:    coverCode || serviceCode || null,
          workstreams_notes: notes,
          practice_id:     selectedPracticeId,
          clinician_id:    status === "gap" ? null : (selectedClinicianId || null),
        },
      }, {
        onSuccess: (data: any) => { toast.success(data?.message || "Shift updated successfully"); onClose?.(); },
        onError: (err: any) => toast.error(err?.response?.data?.message || err?.message || "Update failed"),
      });
    } else {
      create.mutate({
        clinician_id:    status === "gap" ? null : (selectedClinicianId || null),
        clinician_name:  status === "gap" ? null : (selectedClinician?.fullName || selectedClinician?.name || null),
        practice_id:     selectedPracticeId,
        practice_name:   selectedPractice?.name || null,
        pcn_id:          selectedPractice?.pcn?._id || selectedPractice?.pcn?.id || selectedPractice?.pcn || null,
        date_from:       dateFrom,
        date_to:         dateTo,
        days_of_week:    daysOfWeek,
        shift_start:     shiftStart,
        shift_end:       shiftEnd,
        hourly_rate:     hourlyRate ? Number(hourlyRate) : null,
        status,
        clinical_system: clinicalSystem || null,
        service_code:    coverCode || serviceCode || null,
        notes,
      }, {
        onSuccess: (data: any) => {
          const count = data?.data?.created_count ?? "";
          const practice = selectedPractice?.name ?? "";
          const added = [count ? `${count} shift${count !== 1 ? "s" : ""} added` : "Shifts added", practice ? `at ${practice}` : ""].filter(Boolean).join(" ");
          // The API names the pre-start documents that are missing: the shifts are provisional then.
          if (String(data?.message || "").includes("provisional")) toast.warning(`${added}. ${data.message}`);
          else toast.success(added);
          onClose?.();
        },
        onError: (err: any) => toast.error(err?.response?.data?.message || err?.message || "Failed to create shifts"),
      });
    }
  };

  const handleDelete = () => {
    del.mutate(editShift.id, {
      onSuccess: () => { toast.success("Shift deleted"); onClose?.(); },
      onError: (err: any) => toast.error(err?.response?.data?.message || err?.message || "Delete failed"),
    });
  };

  if (!open) return null;

  const isPending = create.isPending || update.isPending;
  const canSubmit = !isPending && !!selectedPracticeId && !!dateFrom && !!dateTo && (untimed || !!totalHours) && (isEditMode || daysOfWeek.length > 0);

  return (
    <>
      

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" onClick={onClose} />
          <div ref={panel} tabIndex={-1} onKeyDown={e => { if (e.key === "Escape") onClose?.(); }} role="dialog" aria-modal="true" aria-label={isEditMode ? "Edit shift" : "Add shift"} className="relative w-full max-w-2xl rounded-2xl bg-white outline-none shadow-2xl ring-1 ring-slate-900/5 max-h-[90vh] overflow-y-auto">

            {/* Header */}
            <div className="sticky top-0 z-10 px-5 py-4 border-b border-slate-100 bg-white rounded-t-2xl flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className={`h-9 w-9 rounded-xl flex items-center justify-center shadow-md ${isEditMode ? "bg-amber-500" : "bg-indigo-600"}`}>
                  {isEditMode ? <Edit2 size={16} className="text-white" /> : <Plus size={18} className="text-white" />}
                </div>
                <div>
                  <p className="text-sm font-bold text-slate-900">{isEditMode ? "Edit Shift" : "Add Shift"}</p>
                  <p className="text-xs text-slate-500">
                    {isEditMode
                      ? new Date(String(editShift?.date || "").slice(0,10) + "T00:00:00").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })
                      : "Create one shift or a date-range rota pattern."}
                  </p>
                </div>
              </div>
              <button type="button" onClick={onClose} aria-label="Close" className="rounded-xl p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100"><X size={16} /></button>
            </div>

            <div className="px-5 py-5 space-y-5">

              {/* Clinician */}
              <SearchSelect
                label="Clinician" icon={User}
                value={clinicianOpen ? clinicianSearch : selectedClinician?.fullName || selectedClinician?.name || clinicianSearch}
                onChange={(v: string) => { setClinicianSearch(v); setClinicianOpen(true); }}
                onFocus={() => setClinicianOpen(true)}
                onBlur={() => setTimeout(() => setClinicianOpen(false), 200)}
                placeholder={cliniciansLoading ? "Loading…" : "Search clinician…"}
                disabled={status === "gap"}
                open={clinicianOpen && status !== "gap"}
                items={filteredClinicians}
                renderItem={(c: any) => c.fullName || c.name || "Unknown"}
                subItem={(c: any) => c.email || c.clinicianType}
                onSelect={(c: any) => { setSelectedClinicianId(String(c._id || c.id || "")); setClinicianSearch(c.fullName || c.name || ""); setClinicianOpen(false); setRateFromMapping(false); }}
                emptyAction={() => { handleStatus("gap"); setClinicianOpen(false); }}
                emptyLabel="No clinician (gap)"
              />

              {/* Practice */}
              <SearchSelect
                label="Practice" icon={Building2} required
                value={practiceOpen ? practiceSearch : selectedPractice?.name || practiceSearch}
                onChange={(v: string) => { setPracticeSearch(v); setPracticeOpen(true); }}
                onFocus={() => setPracticeOpen(true)}
                onBlur={() => setTimeout(() => setPracticeOpen(false), 200)}
                placeholder={practicesLoading ? "Loading…" : "Search practice…"}
                open={practiceOpen}
                items={filteredPractices}
                renderItem={(p: any) => p.name || "Unknown"}
                subItem={(p: any) => p.odsCode || p.ods_code}
                onSelect={(p: any) => {
                  setSelectedPracticeId(String(p._id || p.id || ""));
                  setPracticeSearch(p.name || "");
                  setPracticeOpen(false);
                  const samePractice = isEditMode && String(p._id || p.id || "") === String(editShift.practice_id || "");
                  setServiceCode((samePractice ? editShift.service_code : p.practiceType) || "");
                  if (p.clinicalSystem && CLINICAL_SYSTEMS.includes(p.clinicalSystem)) setClinicalSystem(p.clinicalSystem);
                }}
              />

              {/* Mapping hint */}
              {mappingHint && (
                <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-indigo-50 border border-indigo-200 text-xs text-indigo-700 font-semibold">
                  <CheckCircle2 size={13} className="text-indigo-500 shrink-0" />
                  Project mapping: <span className="font-bold">{mappingHint.project}</span>
                  &nbsp;·&nbsp;£{Number(mappingHint.rate || 0).toFixed(2)}/hr
                  {mappingHint.type && <>&nbsp;·&nbsp;{mappingHint.type}</>}
                </div>
              )}

              {/* Date range */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label={isEditMode ? "Date" : "Date From"} icon={CalendarDays} required>
                  <input type="date" value={dateFrom} onChange={e => { setDateFrom(e.target.value); if (isEditMode || !dateTo) setDateTo(e.target.value); }} className={FIELD_CLASS} />
                </Field>
                {!isEditMode && (
                  <Field label="Date To" icon={CalendarDays} required>
                    <input type="date" value={dateTo} min={dateFrom} onChange={e => setDateTo(e.target.value)} className={FIELD_CLASS} />
                  </Field>
                )}
              </div>

              {/* Days of week — only in add mode */}
              {!isEditMode && (
                <Field label="Days of Week">
                  <div className="grid grid-cols-7 gap-2">
                    {DAYS.map(day => (
                      <button key={day.value} type="button" onClick={() => toggleDay(day.value)}
                        className={`h-10 rounded-xl border text-xs font-bold transition ${daysOfWeek.includes(day.value) ? "bg-indigo-600 border-indigo-600 text-white" : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"}`}>
                        {day.label}
                      </button>
                    ))}
                  </div>
                </Field>
              )}

              {/* Times */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <Field label="Start Time" icon={Clock}>
                  <input type="time" value={shiftStart} onChange={e => setShiftStart(e.target.value)} className={FIELD_CLASS} />
                </Field>
                <Field label="End Time" icon={Clock}>
                  <input type="time" value={shiftEnd} onChange={e => setShiftEnd(e.target.value)} className={FIELD_CLASS} />
                </Field>
                <Field label="Total Hours">
                  <div className={`${FIELD_CLASS} flex items-center font-bold text-indigo-700 bg-indigo-50 border-indigo-100`}>
                    {totalHours ? `${totalHours}h` : "—"}
                  </div>
                </Field>
              </div>

              {/* Rate */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label="Hourly Rate" icon={PoundSterling}>
                  <div className="relative">
                    <input type="number" aria-label="Hourly rate" min="0" step="0.5" value={hourlyRate}
                      onChange={e => { setHourlyRate(e.target.value); setRateFromMapping(false); }}
                      className={`${FIELD_CLASS} ${rateFromMapping ? "border-indigo-300 bg-indigo-50/50" : ""}`}
                      placeholder="0.00" />
                    {rateFromMapping && (
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] font-bold text-indigo-500 pointer-events-none">mapping</span>
                    )}
                  </div>
                </Field>
                <Field label="Total Cost">
                  <div className={`${FIELD_CLASS} flex items-center font-bold text-emerald-700 bg-emerald-50 border-emerald-100`}>
                    {totalCost ? `£${totalCost.toFixed(2)}` : "—"}
                  </div>
                </Field>
              </div>

              {/* Status / Clinical System / Service Code */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <Field label="Status">
                  <select value={status} onChange={e => handleStatus(e.target.value)} className={FIELD_CLASS}>
                    {STATUS_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </Field>
                <Field label="Clinical System" icon={FileText}>
                  <select value={clinicalSystem} onChange={e => setClinicalSystem(e.target.value)} className={FIELD_CLASS}>
                    <option value="">Select…</option>
                    {CLINICAL_SYSTEMS.map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                </Field>
                <Field label="Service Code">
                  <select value={coverCode || serviceCode} disabled={!!coverCode} onChange={e => setServiceCode(e.target.value)} className={`${FIELD_CLASS} disabled:opacity-60`}>
                    <option value="">Not set</option>
                    {SERVICE_CODES.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </Field>
              </div>

              {/* Notes */}
              <Field label="Notes">
                <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={3} placeholder="Optional notes…"
                  className={`${FIELD_CLASS} min-h-24 py-3 resize-none`} />
              </Field>

              {/* The clinician is taken off (edit mode) */}
              {askOff && (
                <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3">
                  <p className="text-xs font-bold text-rose-800 mb-3">
                    {editShift.clinician_name || "The clinician"} is taken off this shift and gets an email that says it is cancelled. Save it?
                  </p>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setConfirmOff(false)}
                      className="min-h-10 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50">
                      Go back
                    </button>
                    <button type="button" onClick={handleSave} disabled={!canSubmit}
                      className="min-h-10 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-60">
                      Yes, save
                    </button>
                  </div>
                </div>
              )}

              {/* Delete confirm (edit mode) */}
              {isEditMode && confirmDelete && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3">
                  <p className="text-xs font-bold text-rose-800 mb-3">Delete this shift permanently?{isUpcomingBooking(editShift) && " The clinician gets an email that says it is cancelled."}</p>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setConfirmDelete(false)}
                      className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50">
                      Cancel
                    </button>
                    <button type="button" onClick={handleDelete} disabled={del.isPending}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-60">
                      {del.isPending ? <><Loader2 size={12} className="animate-spin" /> Deleting…</> : "Yes, delete"}
                    </button>
                  </div>
                </div>
              )}

              {/* Validation / error */}
              {validationError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 flex items-start gap-2">
                  <AlertCircle size={16} className="mt-0.5 shrink-0" />
                  <span>{validationError}</span>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="sticky bottom-0 px-5 py-4 flex items-center justify-between gap-3 border-t border-slate-100 bg-white rounded-b-2xl">
              <div>
                {isEditMode && !confirmDelete && canDeleteShift(user?.role, String(editShift?.date || "")) && (
                  <button type="button" onClick={() => setConfirmDelete(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-600 hover:bg-rose-50 transition-all">
                    <Trash2 size={13} /> Delete
                  </button>
                )}
                {!isEditMode && (
                  <p className="text-xs text-slate-400"><span className="text-rose-500">*</span> Practice, dates &amp; times required</p>
                )}
              </div>
              <div className="flex items-center gap-3">
                <button type="button" onClick={onClose}
                  className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-50">
                  Cancel
                </button>
                <button type="button" onClick={handleSave} disabled={!canSubmit || askOff}
                  className={`inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold text-white shadow-sm disabled:opacity-50 disabled:cursor-not-allowed transition-all ${isEditMode ? "bg-amber-500 hover:bg-amber-600" : "bg-indigo-600 hover:bg-indigo-700"}`}>
                  {isPending
                    ? <><Loader2 size={14} className="animate-spin" /> {isEditMode ? "Saving…" : "Creating…"}</>
                    : isEditMode ? <><Edit2 size={14} /> Save Changes</> : <><Plus size={14} /> Create Shifts</>
                  }
                </button>
              </div>
            </div>

          </div>
        </div>
      )}
    </>
  );
}

/* ── Sub-components ── */
function Field({ label, icon: Icon, required, children }: { label: string; icon?: React.ElementType; required?: boolean; children: React.ReactNode }) {
  const id = useId();
  const isInput = isValidElement(children) && ["input", "select", "textarea"].includes(children.type as string);
  return (
    <div>
      <label htmlFor={isInput ? id : undefined} className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
        {Icon && <Icon size={11} className="inline mr-1" />}
        {label}{required && <span className="text-rose-500 ml-0.5">*</span>}
      </label>
      {isInput ? cloneElement(children as React.ReactElement<{ id?: string }>, { id }) : children}
    </div>
  );
}

function SearchSelect({ label, icon, required, value, onChange, onFocus, onBlur, placeholder, disabled, open, items, renderItem, subItem, onSelect, emptyAction, emptyLabel }: any) {
  const Icon = icon;
  return (
    <Field label={label} icon={Icon} required={required}>
      <div className="relative">
        <input type="text" aria-label={label} value={value} disabled={disabled}
          onChange={e => onChange(e.target.value)} onFocus={onFocus} onBlur={onBlur}
          placeholder={placeholder}
          className={`${FIELD_CLASS} pr-9 disabled:bg-slate-100 disabled:text-slate-400`} />
        <ChevronDown size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
        {open && (
          <div className="absolute z-30 mt-1 w-full rounded-xl border border-slate-200 bg-white shadow-xl max-h-56 overflow-y-auto"
            onMouseDown={e => e.preventDefault()}>
            {emptyAction && (
              <button type="button" onClick={emptyAction}
                className="w-full px-4 py-2.5 text-left text-sm text-slate-500 hover:bg-slate-50 border-b border-slate-100">
                {emptyLabel}
              </button>
            )}
            {items.length === 0
              ? <div className="py-4 text-center text-xs text-slate-400">No results found.</div>
              : items.map((item: any) => (
                  <button key={String(item._id || item.id)} type="button" onClick={() => onSelect(item)}
                    className="w-full px-4 py-2.5 text-left hover:bg-indigo-50 border-b border-slate-50 last:border-0">
                    <p className="text-sm font-semibold text-slate-800 truncate">{renderItem(item)}</p>
                    {subItem?.(item) && <p className="text-xs text-slate-400 truncate">{subItem(item)}</p>}
                  </button>
                ))
            }
          </div>
        )}
      </div>
    </Field>
  );
}
