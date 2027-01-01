import React, { ReactNode, useId, useState } from "react";
import { UserCheck } from "lucide-react";
import { toast } from "sonner";
import { useAssignCover, useGapClinicians, useRotaPractices, type GapClinician } from "../../../hooks/useRota";
import { useDebounce } from "../../../hooks/useDebounce";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Label } from "../../../components/ui/label";
import { Textarea } from "../../../components/ui/textarea";
import { CoverDialog, ErrorMessage, ExperienceTags, FIELD, FIELD_LABEL, FilterSelect, labelOptions, Loading, QueryError, TOUCH } from "./CoverParts";
import { CLINICIAN_TYPES, clinicianFilters, clinicianTypeLabel, count, formatDay, formatHours, formatTimes, serverMessage, timesProblem } from "./coverHelpers";

export interface CoverTarget {
  /** Sent as gapId: the id of the gap's shift, or of the gap when it has no shift. */
  id: string;
  practice_id: string;
  practice_name?: string | null;
  date: string;
  start_time: string | null;
  end_time: string | null;
  hours: number | null;
  clinical_system?: string | null;
  experience_options?: string[];
}

export interface CoverBookingModalProps {
  open: boolean;
  onClose: () => void;
  gap: CoverTarget | null;
  onAssign?: () => void;
}

const CLINICAL_SYSTEMS = ["EMIS", "SystmOne", "Vision", "AccuRx", "ICE"];
const CPPE_STATUSES = { enrolled: "Enrolled", completed: "Completed", exempt: "Exempt" };
const SERVICE_CODES: Record<string, string> = { PCN: "Primary Care Network", GP: "General practice", EA: "Enhanced access" };
const LEGEND = "mb-2 text-sm font-semibold text-slate-700";

/** Each gap starts with an empty form. */
export default function CoverBookingModal({ open, gap, ...props }: CoverBookingModalProps) {
  return open && gap ? <BookingDialog key={gap.id} gap={gap} {...props} /> : null;
}

function BookingDialog({ gap, onClose, onAssign }: { gap: CoverTarget; onClose: () => void; onAssign?: () => void }) {
  const id = useId();
  const [availableOnly, setAvailableOnly] = useState(true);
  const [system, setSystem] = useState("");
  const [type, setType] = useState("");
  const [cppe, setCppe] = useState("");
  const [workstream, setWorkstream] = useState("");
  const [competency, setCompetency] = useState("");
  const [clinicianId, setClinicianId] = useState("");
  const [wantsConfirmed, setWantsConfirmed] = useState(false);
  const [chosenCode, setChosenCode] = useState("");
  const [notes, setNotes] = useState("");
  const [start, setStart] = useState(gap.start_time?.slice(0, 5) ?? "");
  const [end, setEnd] = useState(gap.end_time?.slice(0, 5) ?? "");
  const [reason, setReason] = useState("");
  const [needsAccess, setNeedsAccess] = useState(false);

  const search = useGapClinicians(gap.id, clinicianFilters({
    available_only: availableOnly, system, type, cppe, workstream: useDebounce(workstream, 350), competency: useDebounce(competency, 350),
  }));
  const clinicians = search.data?.clinicians ?? [];
  // A clinician whom the filters took off the list is no longer chosen.
  const clinician = clinicians.find((c) => c.id === clinicianId);
  const mustBeProvisional = clinician?.can_confirm === false;
  const confirmed = wantsConfirmed && !mustBeProvisional;

  const practices = useRotaPractices();
  const practice = practices.data?.find((p) => String(p._id) === gap.practice_id);
  const serviceCode: string = practice?.practiceType || chosenCode;

  const book = useAssignCover({
    onSuccess: (reply: any) => {
      toast.success(reply?.message || "Cover booked");
      onClose();
      onAssign?.();
    },
  });
  const setStatus = (toConfirmed: boolean) => { setWantsConfirmed(toConfirmed); book.reset(); };
  const submit = () => {
    if (!clinician) return;
    book.mutate({
      gapId: gap.id, clinicianId: clinician.id, serviceCode, bookingStatus: confirmed ? "confirmed" : "provisional", workstreamsNotes: notes.trim(),
      ...(start && { startTime: start, endTime: end }), coverReason: reason.trim(), accessRequestNeeded: needsAccess,
    });
  };

  const wrongTimes = timesProblem(start, end);
  const missing = [!clinician && "a clinician", !serviceCode && "a service code"].filter(Boolean).join(" and ");
  const systems = gap.clinical_system && !CLINICAL_SYSTEMS.includes(gap.clinical_system) ? [gap.clinical_system, ...CLINICAL_SYSTEMS] : CLINICAL_SYSTEMS;

  return (
    <CoverDialog
      onClose={onClose}
      title="Find cover"
      description={[gap.practice_name || practice?.name || "Practice not named", formatDay(gap.date), formatTimes(gap.start_time, gap.end_time), formatHours(gap.hours)].join(", ")}
      footer={
        <>
          {book.isError && clinician && <ErrorMessage>{serverMessage(book.error, "The cover could not be booked. Try again.")}</ErrorMessage>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <p id={`${id}-missing`} className="mr-auto basis-full text-sm text-slate-600 empty:hidden sm:basis-auto">{missing ? `Choose ${missing} to book.` : wrongTimes}</p>
            <Button variant="outline" className={TOUCH} onClick={onClose}>Cancel</Button>
            <Button className={TOUCH} onClick={submit} disabled={!!missing || !!wrongTimes} isLoading={book.isPending} aria-describedby={`${id}-missing`}>
              {!book.isPending && <UserCheck size={16} aria-hidden />} Book cover
            </Button>
          </div>
        </>
      }
    >
      {(gap.clinical_system || !!gap.experience_options?.length) && (
        <dl className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm sm:grid-cols-2">
          {gap.clinical_system && <div><dt className="font-semibold text-slate-700">Clinical system of the practice</dt><dd>{gap.clinical_system}</dd></div>}
          {!!gap.experience_options?.length && (
            <div><dt className="mb-1 font-semibold text-slate-700">Experience needed</dt><dd><ExperienceTags options={gap.experience_options} /></dd></div>
          )}
        </dl>
      )}

      <div role="group" aria-label="Filter the clinicians" className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <FilterSelect label="Clinical system" value={system} onChange={setSystem}>
            <option value="">Any system</option>
            {systems.map((name) => <option key={name}>{name}</option>)}
          </FilterSelect>
          <FilterSelect label="Clinician type" value={type} onChange={setType}>
            <option value="">Any type</option>
            {labelOptions(CLINICIAN_TYPES)}
          </FilterSelect>
          <FilterSelect label="CPPE" value={cppe} onChange={setCppe}>
            <option value="">Any CPPE status</option>
            {labelOptions(CPPE_STATUSES)}
          </FilterSelect>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor={`${id}-workstream`} className={FIELD_LABEL}>Workstream</Label>
            <Input id={`${id}-workstream`} value={workstream} onChange={(e) => setWorkstream(e.target.value)} className={FIELD} />
          </div>
          <div>
            <Label htmlFor={`${id}-competency`} className={FIELD_LABEL}>Competency</Label>
            <Input id={`${id}-competency`} value={competency} onChange={(e) => setCompetency(e.target.value)} className={FIELD} />
          </div>
        </div>
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-slate-900">
          <input type="checkbox" className="h-5 w-5 shrink-0 accent-blue-600" checked={availableOnly} onChange={(e) => setAvailableOnly(e.target.checked)} />
          Only clinicians who marked themselves available at this time
        </label>
      </div>

      <fieldset className="min-w-0">
        <legend className={LEGEND}>Clinician</legend>
        <p className="mb-2 text-sm text-slate-600">Clinicians who are restricted at this practice, or who work or are off at this time, are not in this list.</p>
        {search.isPending && <Loading text="Looking for clinicians" />}
        {search.isError && <QueryError query={search} text="The clinicians could not be loaded." />}
        {search.data && (
          <>
            <p role="status" className="mb-2 text-sm font-semibold text-slate-700">
              {search.isPlaceholderData ? "Updating the list" : `${count(search.data.total, "clinician")} found`}
            </p>
            {clinicians.length === 0 && availableOnly && (
              <div className="space-y-2 text-sm text-slate-700">
                <p>Clinicians who did not mark this time as available may still be able to work.</p>
                <Button variant="outline" className={TOUCH} onClick={() => setAvailableOnly(false)}>Show all clinicians who are free</Button>
              </div>
            )}
            {clinicians.length === 0 && !availableOnly && <p className="text-sm text-slate-700">Try fewer filters.</p>}
            {clinicians.length > 0 && (
              <div className="max-h-72 divide-y divide-slate-200 overflow-y-auto rounded-xl border border-slate-300">
                {clinicians.map((c) => (
                  <Choice key={c.id} name={`${id}-clinician`} checked={c.id === clinicianId} onChange={() => { setClinicianId(c.id); book.reset(); }}>
                    <ClinicianDetails clinician={c} />
                  </Choice>
                ))}
              </div>
            )}
          </>
        )}
      </fieldset>

      <fieldset>
        <legend className={LEGEND}>Booking status</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          <Choice boxed name={`${id}-status`} checked={!confirmed} onChange={() => setStatus(false)}>Provisional</Choice>
          <Choice boxed name={`${id}-status`} checked={confirmed} onChange={() => setStatus(true)} disabled={mustBeProvisional} describedBy={`${id}-provisional`}>Confirmed</Choice>
        </div>
        <p id={`${id}-provisional`} className="mt-2 text-sm text-slate-700 empty:hidden">
          {mustBeProvisional && `${clinician.fullName} can only be booked as provisional: the pre-start checklist is not complete.`}
        </p>
      </fieldset>

      {practices.isPending ? <Loading text="Loading the practice type" />
        : practices.isError ? <QueryError query={practices} text="The practice type could not be loaded." />
        : practice?.practiceType ? (
          <p className="text-sm text-slate-700"><span className="font-semibold">Service code:</span> {serviceCode}, from the practice type</p>
        ) : (
          <fieldset>
            <legend className={LEGEND}>Service code (this practice has no practice type, so choose one)</legend>
            <div className="grid gap-2 sm:grid-cols-3">
              {Object.entries(SERVICE_CODES).map(([code, name]) => (
                <Choice key={code} boxed name={`${id}-code`} checked={chosenCode === code} onChange={() => setChosenCode(code)}>
                  <span className="font-semibold">{code}</span> <span className="text-slate-600">{name}</span>
                </Choice>
              ))}
            </div>
          </fieldset>
        )}

      <fieldset>
        <legend className={LEGEND}>Times of the cover</legend>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor={`${id}-start`} className={FIELD_LABEL}>Start</Label>
            <Input id={`${id}-start`} type="time" value={start} onChange={(e) => { setStart(e.target.value); book.reset(); }} aria-describedby={`${id}-times`} className={FIELD} />
          </div>
          <div>
            <Label htmlFor={`${id}-end`} className={FIELD_LABEL}>End</Label>
            <Input id={`${id}-end`} type="time" value={end} onChange={(e) => { setEnd(e.target.value); book.reset(); }} aria-describedby={`${id}-times`} className={FIELD} />
          </div>
        </div>
        <p id={`${id}-times`} role="status" className="mt-2 text-sm text-amber-900 empty:hidden">{wrongTimes}</p>
      </fieldset>

      <div>
        <Label htmlFor={`${id}-reason`} className={FIELD_LABEL}>Reason for the cover (optional)</Label>
        <Input id={`${id}-reason`} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} className={FIELD} />
      </div>
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-slate-900">
        <input type="checkbox" className="h-5 w-5 shrink-0 accent-blue-600" checked={needsAccess} onChange={(e) => setNeedsAccess(e.target.checked)} />
        System access request needed
      </label>

      <div>
        <Label htmlFor={`${id}-notes`} className={FIELD_LABEL}>Notes (optional)</Label>
        <Textarea id={`${id}-notes`} rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} className={FIELD} />
      </div>
    </CoverDialog>
  );
}

function Choice({ name, checked, onChange, disabled, describedBy, boxed, children }: {
  name: string; checked: boolean; onChange: () => void; disabled?: boolean; describedBy?: string; boxed?: boolean; children: ReactNode;
}) {
  return (
    <label className={`flex min-h-11 items-start gap-3 px-3 py-2.5 text-sm ${boxed ? "rounded-xl border border-slate-300" : ""} ${
      disabled ? "cursor-not-allowed bg-slate-100 text-slate-600" : `cursor-pointer text-slate-900 ${checked ? "bg-blue-50" : "hover:bg-slate-50"}`
    }`}>
      <input type="radio" name={name} checked={checked} onChange={onChange} disabled={disabled} aria-describedby={describedBy} className="mt-0.5 h-5 w-5 shrink-0 accent-blue-600" />
      <span className="min-w-0 break-words">{children}</span>
    </label>
  );
}

function ClinicianDetails({ clinician }: { clinician: GapClinician }) {
  return (
    <>
      <span className="block font-semibold">{clinician.fullName}</span>
      <span className="block text-slate-600">{clinicianTypeLabel(clinician.clinicianType)}</span>
      {clinician.worked_here_before && <span className="block text-emerald-800">Has worked here before</span>}
      {!clinician.can_confirm && (
        <span className="block text-amber-900">Can only be booked as provisional. {clinician.missing.length ? `Missing: ${clinician.missing.join(", ")}` : "No document is marked as required before the start"}</span>
      )}
    </>
  );
}
