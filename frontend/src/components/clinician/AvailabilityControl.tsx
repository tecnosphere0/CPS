import React, { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { clinicianService } from "../../services/api/clinicianService";
import { canSetOwnAvailability } from "../../config/clinicianRoleVisibility";
import { toast } from "sonner";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/**
 * CLN 11 — clinician availability for extra shifts (weekly pattern). A clinician sets
 * their own; management may too. Hidden/disabled otherwise. Calls PUT /:id/availability.
 */
export default function AvailabilityControl({
  clinicianId,
  role,
  availability,
}: {
  clinicianId: string;
  role?: string;
  availability?: { days?: string[]; hours?: number };
}) {
  const qc = useQueryClient();
  const [days, setDays] = useState<string[]>(availability?.days || []);
  const [hours, setHours] = useState<number>(availability?.hours || 0);
  const canEdit = canSetOwnAvailability(role);

  const save = useMutation({
    mutationFn: () => clinicianService.setAvailability(clinicianId, { days, hours }),
    onSuccess: () => { toast.success("Availability saved"); qc.invalidateQueries(); },
    onError: () => toast.error("Could not save availability"),
  });

  const toggle = (d: string) => setDays((p) => (p.includes(d) ? p.filter((x) => x !== d) : [...p, d]));

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
      <h3 className="text-sm font-bold text-slate-800">Availability for extra shifts</h3>
      <div className="flex flex-wrap gap-2">
        {DAYS.map((d) => (
          <button
            key={d}
            type="button"
            disabled={!canEdit}
            aria-pressed={days.includes(d)}
            aria-label={`Available on ${d}`}
            onClick={() => toggle(d)}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500
              ${days.includes(d) ? "bg-blue-600 text-white border-blue-600" : "bg-slate-50 text-slate-600 border-slate-200"}
              ${!canEdit ? "opacity-50 cursor-not-allowed" : "hover:bg-slate-100"}`}
          >
            {d}
          </button>
        ))}
      </div>
      <label className="block text-xs font-semibold text-slate-500">
        Available hours / week
        <input
          type="number"
          min={0}
          max={168}
          value={hours}
          disabled={!canEdit}
          onChange={(e) => setHours(Number(e.target.value))}
          className="mt-1 block w-28 px-3 py-2 rounded-xl border border-slate-200 text-sm text-slate-800 disabled:opacity-50"
        />
      </label>
      {canEdit && (
        <button
          type="button"
          onClick={() => save.mutate()}
          disabled={save.isPending}
          className="px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-bold disabled:opacity-60"
        >
          {save.isPending ? "Saving…" : "Save availability"}
        </button>
      )}
    </div>
  );
}
