import React, { useState } from "react";
import { toast } from "sonner";
import { useAuth } from "../../../context/AuthContext";
import { canDeleteShift } from "../../../config/rotaRoleVisibility";
import { useDeleteRota, useSetCoverStatus, useUpdateRota } from "../../../hooks/useRota";
import { Button } from "../../../components/ui/Button";
import EditShiftModal from "./EditShiftModal";
import { CoverDialog, TOUCH } from "./CoverParts";
import { formatDay, formatTimes, type GapToChange } from "./coverHelpers";
import { Ask, FormError } from "./rotaStates";

/** A gap has no clinician, so it is not on the calendar: this is where it is corrected, closed or deleted. */
export default function GapChangeDialog({ gap, onClose }: { gap: GapToChange; onClose: () => void }) {
  const role = useAuth().user?.role;
  const [step, setStep] = useState<"edit" | "not needed" | "delete" | null>(null);
  const done = (message: string) => ({ onSuccess: (reply: any) => { toast.success(reply?.message || message); onClose(); } });
  const update = useUpdateRota();
  const close = useSetCoverStatus();
  const remove = useDeleteRota();
  const error = update.error ?? close.error ?? remove.error;

  const ask = (next: "not needed" | "delete") => { update.reset(); close.reset(); remove.reset(); setStep(next); };
  const closeGap = () => gap.shift_id
    ? update.mutate({ id: gap.shift_id, data: { status: "cancelled" } }, done("Gap closed"))
    : close.mutate({ id: gap.request_id!, status: "cancelled" }, done("Gap closed"));

  if (step === "edit" && gap.shift_id) return <EditShiftModal shiftId={gap.shift_id} onClose={onClose} />;

  return (
    <CoverDialog
      onClose={onClose}
      title="Change this gap"
      description={`${gap.practice_name || "Practice not named"}, ${formatDay(gap.date)}, ${formatTimes(gap.start_time, gap.end_time)}`}
      footer={<div className="flex justify-end"><Button variant="outline" className={TOUCH} onClick={onClose}>Close</Button></div>}
    >
      {step === null && (
        <div className="flex flex-wrap gap-2">
          {gap.shift_id && <Button className={TOUCH} onClick={() => setStep("edit")}>Edit the shift</Button>}
          <Button variant="outline" className={TOUCH} onClick={() => ask("not needed")}>Not needed any more</Button>
          {gap.shift_id && canDeleteShift(role, gap.date) && <Button variant="outline" className={`!text-red-700 ${TOUCH}`} onClick={() => ask("delete")}>Delete the shift</Button>}
        </div>
      )}
      {step === "not needed" && (
        <Ask question={gap.shift_id
          ? "Is this shift not needed any more? It is cancelled, and nobody is asked to cover it."
          : "Is this cover not needed any more? Its cover request is closed, and nobody is asked to cover it."}
          confirmLabel="Yes, close the gap" keepLabel="Keep the gap" isPending={update.isPending || close.isPending} onConfirm={closeGap} onKeep={() => setStep(null)} />
      )}
      {step === "delete" && gap.shift_id && (
        <Ask question="Delete this shift? It cannot be brought back. When it comes from a base pattern, the slot shows as a gap again: then choose “Not needed any more” instead."
          confirmLabel="Yes, delete the shift" keepLabel="Keep the gap" isPending={remove.isPending} onConfirm={() => remove.mutate(gap.shift_id!, done("Shift deleted"))} onKeep={() => setStep(null)} />
      )}
      {error && <FormError error={error} />}
    </CoverDialog>
  );
}
