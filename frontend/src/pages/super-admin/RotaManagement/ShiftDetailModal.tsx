import React, { useId, useState } from "react";
import { AlertTriangle, CheckCircle2, Pencil, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "../../../context/AuthContext";
import { canDeleteShift, canEditRota } from "../../../config/rotaRoleVisibility";
import { useComplianceCheck, useDeleteRota, useRotaPractices, useUpdateRota } from "../../../hooks/useRota";
import { Button } from "../../../components/ui/Button";
import { Dialog, DialogCloseButton, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import { NativeSelect } from "../../../components/ui/select";
import { Textarea } from "../../../components/ui/textarea";
import { CalendarShift, STATUS_LABELS, bookingLabel, isBooking, isOwnClient, isUpcomingBooking, takesClinicianOff } from "./rotaCalendar";
import { formatDate, formatTimes } from "./rotaDates";
import { Ask, FormError, useReturnFocus } from "./rotaStates";
import { StatusBadge } from "./rotaStatusStyles";

const SERVICE_CODES = ["PCN", "GP", "EA"];
const LABEL = "mb-1 block text-sm font-semibold text-slate-700";

/** The pre-start documents that are missing: without them a booking cannot be confirmed (ROT 06). */
function MissingDocuments({ clinicianId }: { clinicianId: string }) {
  const { data, isLoading, isError } = useComplianceCheck(clinicianId, { enabled: true });
  const missing: string[] = data?.data?.missing ?? [];
  if (isLoading) return <p role="status" className="text-sm text-slate-600">Checking the pre-start documents…</p>;
  if (isError) return <p className="text-sm text-slate-600">The pre-start documents could not be checked. They are checked again when you confirm.</p>;
  if (!missing.length && data?.data?.passed === false) return (
    <p className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
      <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0" /> This booking cannot be confirmed yet. {data.data.problem}
    </p>
  );
  if (!missing.length) return (
    <p className="flex items-center gap-2 text-sm text-emerald-800"><CheckCircle2 size={16} aria-hidden="true" className="shrink-0" /> The pre-start checklist is complete.</p>
  );
  return (
    <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
      <p className="flex items-center gap-2 font-semibold"><AlertTriangle size={16} aria-hidden="true" className="shrink-0" /> This booking cannot be confirmed yet. Missing pre-start documents:</p>
      <ul className="mt-1 list-disc pl-9">{missing.map((name) => <li key={name}>{name}</li>)}</ul>
    </div>
  );
}

export interface ShiftDetailModalProps {
  shift: CalendarShift;
  onClose: () => void;
  /** Given when the shift is an open gap that this user may cover. */
  onBookCover?: () => void;
  /** Opens the form with the date, times, practice and clinician; the caller closes its own dialogs first. */
  onEdit: () => void;
}

/** Render with the shift's id as key: the form starts with the values of that shift. */
export default function ShiftDetailModal({ shift, onClose, onBookCover, onEdit }: ShiftDetailModalProps) {
  const id = useId();
  const { user } = useAuth();
  const role = user?.role;
  const isEditor = canEditRota(role);
  const canEdit = isEditor && isOwnClient(role, String(user?._id ?? user?.id ?? ""), shift);
  const returnFocus = useReturnFocus();

  const [status, setStatus] = useState(shift.status);
  const [notes, setNotes] = useState(shift.workstreams_notes ?? "");
  const [serviceCode, setServiceCode] = useState("");
  const [asking, setAsking] = useState<"cancel" | "delete" | "gap" | null>(null);

  const done = (message: string) => ({ onSuccess: (reply: any) => { toast.success(reply?.message || message); onClose(); } });
  const update = useUpdateRota();
  const remove = useDeleteRota();
  const save = (data: Record<string, unknown>, message = "Shift updated") => {
    remove.reset();
    update.mutate({ id: shift.id, data }, done(message));
  };

  const ask = (action: "cancel" | "delete" | "gap") => {
    update.reset();
    remove.reset();
    setAsking(action);
  };

  // Cover takes the service code of the practice (ROT 04). It is asked for when the practice has no type yet.
  const { data: practices } = useRotaPractices();
  const practice = practices?.find((p) => String(p._id ?? p.id) === shift.practice_id);
  const askServiceCode = status === "cover" && shift.status !== "cover" && !!practice && !practice.practiceType && !shift.service_code;

  const isPending = update.isPending || remove.isPending;
  const isChanged = status !== shift.status || notes !== (shift.workstreams_notes ?? "");
  // Without its clinician, the clinician gets the same email as for a cancelled shift.
  const takesOff = takesClinicianOff(shift, { ...shift, status });
  const asked = asking === "gap" && !takesOff ? null : asking;
  const getsEmail = isUpcomingBooking(shift) ? " The clinician gets an email that says it is cancelled." : "";
  const saveForm = () => save({ status, workstreams_notes: notes, ...(askServiceCode && { service_code: serviceCode }) });
  const isConfirmed = bookingLabel(shift) === "Confirmed";
  const error = update.error ?? remove.error;

  const facts: [string, string | number | null | undefined][] = [
    ["Times", formatTimes(shift.start_time, shift.end_time)],
    ["Hours", shift.hours],
    ["Practice", shift.practice_name],
    ["Client", shift.client_name],
    ["Ops manager", shift.responsible_ops_manager_name],
    ["Clinical system", shift.clinical_system],
    ["Service code", shift.service_code],
  ];

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="gap-0 bg-white" {...returnFocus}>
        <DialogHeader className="pr-12">
          <DialogTitle className="leading-snug">{shift.clinician_name || "Shift"}</DialogTitle>
          <DialogDescription className="text-slate-600">{formatDate(shift.date)}</DialogDescription>
          <div className="pt-1"><StatusBadge shift={shift} /></div>
        </DialogHeader>
        <DialogCloseButton className="p-3 opacity-100" />

        <div className="space-y-4 px-4 py-4 sm:px-6">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
            {facts.filter(([, value]) => value != null && value !== "").map(([name, value]) => (
              <div key={name} className="min-w-0">
                <dt className="text-xs font-bold text-slate-600">{name}</dt>
                <dd className="break-words text-sm text-slate-900">{value}</dd>
              </div>
            ))}
          </dl>

          {isEditor && !canEdit && <p className="text-sm text-slate-600">You can only change the rota of your own clients.</p>}

          {canEdit && isBooking(shift.status) && (
            <section aria-labelledby={`${id}-booking`} className="space-y-3 rounded-xl border border-slate-200 p-3">
              <h3 id={`${id}-booking`} className="text-sm font-bold text-slate-900">This booking is {isConfirmed ? "confirmed" : "provisional"}</h3>
              {!isConfirmed && <MissingDocuments clinicianId={shift.clinician_id} />}
              <Button
                variant={isConfirmed ? "outline" : "primary"}
                className="h-10"
                disabled={isPending || isChanged}
                onClick={() => save({ booking_status: isConfirmed ? "provisional" : "confirmed" }, isConfirmed ? "Booking set back to provisional" : "Booking confirmed")}
              >
                {isConfirmed ? "Set back to provisional" : "Confirm booking"}
              </Button>
              {isChanged && <p className="text-sm text-slate-600">Save your changes first.</p>}
            </section>
          )}

          {onBookCover && <Button className="h-10" onClick={onBookCover}><UserPlus size={14} aria-hidden="true" /> Book cover for this shift</Button>}

          {canEdit && (
            <div>
              <label htmlFor={`${id}-status`} className={LABEL}>Status</label>
              <NativeSelect id={`${id}-status`} value={status} onChange={(e) => setStatus(e.target.value)} className="h-11 bg-white py-2 focus-visible:ring-blue-600">
                {/* Cancelling has its own button, which says that the clinician gets an email. */}
                {Object.entries({ ...STATUS_LABELS, gap: "Gap (nobody booked)" })
                  .filter(([value]) => value !== "cancelled" || shift.status === "cancelled")
                  .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </NativeSelect>
            </div>
          )}

          {canEdit && askServiceCode && (
            <div>
              <label htmlFor={`${id}-code`} className={LABEL}>Service code of the cover (this practice has no practice type yet)</label>
              <NativeSelect id={`${id}-code`} value={serviceCode} onChange={(e) => setServiceCode(e.target.value)} className="h-11 bg-white py-2 focus-visible:ring-blue-600">
                <option value="">Choose a code</option>
                {SERVICE_CODES.map((code) => <option key={code} value={code}>{code}</option>)}
              </NativeSelect>
            </div>
          )}

          {canEdit ? (
            <div>
              <label htmlFor={`${id}-notes`} className={LABEL}>Notes</label>
              <Textarea id={`${id}-notes`} rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} className="bg-white focus-visible:ring-blue-600" />
            </div>
          ) : notes && (
            <div>
              <h3 className="text-xs font-bold text-slate-600">Notes</h3>
              <p className="whitespace-pre-line break-words text-sm text-slate-900">{notes}</p>
            </div>
          )}

          {asked === "cancel" && (
            <Ask question={`Cancel this shift?${getsEmail}`} confirmLabel="Yes, cancel the shift" isPending={update.isPending}
              onConfirm={() => save({ status: "cancelled" }, "Shift cancelled")} onKeep={() => setAsking(null)} />
          )}
          {asked === "gap" && (
            <Ask question={`Take ${shift.clinician_name || "the clinician"} off this shift?${getsEmail}`} confirmLabel="Yes, make it a gap" isPending={update.isPending}
              onConfirm={saveForm} onKeep={() => setAsking(null)} />
          )}
          {asked === "delete" && (
            <Ask question={`Delete this shift? It cannot be brought back.${getsEmail}`} confirmLabel="Yes, delete the shift" isPending={remove.isPending}
              onConfirm={() => { update.reset(); remove.mutate(shift.id, done("Shift deleted")); }} onKeep={() => setAsking(null)} />
          )}
          {error && <FormError error={error} />}
        </div>

        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 px-4 py-4 sm:px-6">
          {canEdit && !asked && (
            <div className="mr-auto flex flex-wrap gap-2">
              <Button variant="outline" className="h-10" disabled={isPending} onClick={onEdit}><Pencil size={14} aria-hidden="true" /> Edit shift</Button>
              {shift.status !== "cancelled" && <Button variant="outline" className="h-10 !text-red-700" disabled={isPending} onClick={() => ask("cancel")}>Cancel shift</Button>}
              {canDeleteShift(role, shift.date) && <Button variant="outline" className="h-10 !text-red-700" disabled={isPending} onClick={() => ask("delete")}>Delete</Button>}
            </div>
          )}
          <Button variant="outline" className="h-10" onClick={onClose}>Close</Button>
          {canEdit && !asked && (
            <Button
              className="h-10"
              disabled={isPending || !isChanged || (askServiceCode && !serviceCode)}
              onClick={() => (takesOff ? ask("gap") : saveForm())}
            >
              Save changes
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
