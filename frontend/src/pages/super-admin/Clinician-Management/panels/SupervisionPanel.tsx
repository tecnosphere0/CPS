import React, { useState } from "react";
import { Users, Plus, Trash2, Check } from "lucide-react";
import { toast } from "sonner";
import {
  useAddSession, useClinicianSupervision, useDeleteSession, useSetSessionRag, useSetSessionStatus, useSupervisionSession, useSupervisors, useUpdateSession,
} from "../../../../hooks/useClinicianSupervision";
import { clinicianService } from "../../../../services/api";
import { Btn, FormField, Spinner, RagBadge } from "./shared";
import { ModalShell } from "../../../../components/ui/ModalShell";
import SessionContent from "../../../../components/clinician/SessionContent";
import { useConfirm } from "../../../../contexts/ConfirmContext";
import {
  RAG_COLOURS, SESSION_TYPES, reflectionLabel, refusalText, sessionStatusLabel, sessionTitle, sessionTypeLabel, statusesFor, trainingAccess,
} from "../../../../config/training";

interface ActionItem { text: string; dueDate?: string | null; done?: boolean }
interface SessionForm { _id?: string; scheduledDate: string; type: string; supervisorId: string; notes: string; actionItems: ActionItem[] }
/** "Mark as" and "Change RAG": one choice and a reason. */
interface Choice { kind: "status" | "rag"; sessionId: string; value: string; reason: string }

interface SupervisionPanelProps {
  clinicianId: string;
  role: string;
  /** The supervisor on Tab 1. */
  supervisorId?: string;
}

const needsReason = ({ kind, value }: Choice) => kind === "rag" || ["missed", "cancelled"].includes(value);

export default function SupervisionPanel({ clinicianId, role, supervisorId = "" }: SupervisionPanelProps) {
  const access = trainingAccess(role);
  const confirm = useConfirm();
  const { data, isLoading, isError } = useClinicianSupervision(clinicianId);
  const { data: supervisors = [] } = useSupervisors(access.manage);
  const [openId, setOpenId] = useState<string | null>(null);
  const opened = useSupervisionSession(clinicianId, openId);
  const addM = useAddSession(clinicianId);
  const updM = useUpdateSession(clinicianId);
  const statusM = useSetSessionStatus(clinicianId);
  const ragM = useSetSessionRag(clinicianId);
  const delM = useDeleteSession(clinicianId);

  const [form, setForm] = useState<SessionForm | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const saving = addM.isPending || updM.isPending || statusM.isPending || ragM.isPending;

  const set = (patch: Partial<SessionForm>) => setForm((f) => f && { ...f, ...patch });
  const setItem = (index: number, patch: Partial<ActionItem>) =>
    setForm((f) => f && { ...f, actionItems: f.actionItems.map((a, i) => (i === index ? { ...a, ...patch } : a)) });

  const startAdd = () => setForm({ scheduledDate: "", type: "monthly", supervisorId, notes: "", actionItems: [] });
  const startEdit = async (sessionId: string) => {
    try {
      const { session } = (await clinicianService.getSupervision(sessionId)).data;
      setForm({
        _id: sessionId, scheduledDate: session.scheduledDate || "", type: session.type || "", supervisorId: session.supervisorId || "",
        notes: session.notes || "", actionItems: session.actionItems || [],
      });
    } catch (err) {
      toast.error(refusalText(err, "The session could not be opened"));
    }
  };

  const run = async (change: Promise<unknown>, done: string, failed: string) => {
    try {
      await change;
      toast.success(done);
      setForm(null);
      setChoice(null);
    } catch (err) {
      toast.error(refusalText(err, failed));
    }
  };

  const saveForm = () => {
    if (!form) return;
    const { _id, actionItems, ...fields } = form;
    const payload = {
      // An empty choice is left out: an older entry may have no date, type or supervisor.
      ...Object.fromEntries(Object.entries(fields).filter(([name, value]) => value || name === "notes")),
      actionItems: actionItems.filter((a) => a.text.trim() || a.dueDate),
    };
    run(_id ? updM.mutateAsync({ sessionId: _id, data: payload }) : addM.mutateAsync(payload), "Supervision session saved", "The session was not saved");
  };

  const saveChoice = () => {
    if (!choice) return;
    const { kind, sessionId, value, reason } = choice;
    const why = reason.trim() || undefined;
    run(
      kind === "rag"
        ? ragM.mutateAsync({ sessionId, data: { ragStatus: value, reason: why } })
        : statusM.mutateAsync({ sessionId, data: { status: value, statusReason: why } }),
      kind === "rag" ? "RAG status changed" : "Session marked", "The change was not saved");
  };

  const remove = async (sessionId: string) => {
    if (await confirm({ title: "Delete this supervision session?" })) run(delM.mutateAsync(sessionId), "Supervision session deleted", "The session was not deleted");
  };

  if (isLoading) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center">
        <Spinner cls="border-blue-600" />
      </div>
    );
  }
  if (isError) return <p className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-sm text-slate-600">The supervision sessions could not be loaded.</p>;

  const sessions: any[] = data?.sessions || [];

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-cyan-50 flex items-center justify-center">
            <Users size={18} className="text-cyan-600" />
          </div>
          <h3 className="text-base font-bold text-slate-800">Supervision</h3>
        </div>
        {access.manage && (
          <Btn variant="outline" size="sm" onClick={startAdd}>
            <Plus size={13} /> Add session
          </Btn>
        )}
      </div>

      {sessions.length > 0 && (
        <div className="grid grid-cols-3 gap-3 mb-5">
          {[["green", "bg-green-50 text-green-700 border-green-200"], ["amber", "bg-amber-50 text-amber-700 border-amber-200"], ["red", "bg-red-50 text-red-700 border-red-200"]].map(([rag, cls]) => (
            <div key={rag} className={`rounded-xl border p-3 text-center ${cls}`}>
              <p className="text-[10px] font-bold uppercase tracking-wider">{rag}</p>
              <p className="text-2xl font-extrabold mt-0.5">{sessions.filter((s) => s.ragStatus === rag).length}</p>
            </div>
          ))}
        </div>
      )}

      {sessions.length === 0 ? (
        <p className="text-sm text-slate-500 text-center py-10">No supervision sessions yet.</p>
      ) : (
        <ul className="space-y-2">
          {sessions.map((s) => (
            <li key={s._id} className="p-3 rounded-xl border border-slate-100">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <RagBadge status={s.ragStatus || undefined} />
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-800">{sessionTitle(s)}</p>
                    <p className="text-xs text-slate-500 mt-0.5 break-words">
                      {[sessionTypeLabel(s.type), sessionStatusLabel(s.status), s.supervisorName && `Supervisor: ${s.supervisorName}`, s.ragManual && s.status && "RAG set by hand"].filter(Boolean).join(" · ")}
                    </p>
                    {(s.statusReason || reflectionLabel(s.reflectionStatus)) && (
                      <p className="text-xs text-slate-600 mt-0.5 break-words">{[s.statusReason && `Reason: ${s.statusReason}`, reflectionLabel(s.reflectionStatus)].filter(Boolean).join(" · ")}</p>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {access.readContent && (
                    <Btn variant="ghost" size="sm" onClick={() => setOpenId(openId === s._id ? null : s._id)}>{openId === s._id ? "Close" : "Open"}</Btn>
                  )}
                  {access.manage && !s.emptyMonth && <Btn variant="ghost" size="sm" onClick={() => startEdit(s._id)}>Edit</Btn>}
                  {access.manage && (s.scheduledDate || s.emptyMonth) && s.type && (
                    <Btn variant="ghost" size="sm" onClick={() => setChoice({ kind: "status", sessionId: s._id, value: s.status || "", reason: "" })}>Mark as</Btn>
                  )}
                  {access.changeRag && (
                    <Btn variant="ghost" size="sm" onClick={() => setChoice({ kind: "rag", sessionId: s._id, value: s.ragStatus || "", reason: "" })}>Change RAG</Btn>
                  )}
                  {/* A month without a session goes away when its session is entered. */}
                  {access.remove && !s.emptyMonth && (
                    <Btn variant="danger" size="sm" onClick={() => remove(s._id)}><Trash2 size={12} /><span className="sr-only">Delete the session of {sessionTitle(s)}</span></Btn>
                  )}
                </div>
              </div>
              {openId === s._id && (opened.data
                ? <SessionContent session={opened.data} />
                : <p className="mt-3 text-sm text-slate-500">{opened.isError ? refusalText(opened.error, "The session could not be opened") : "Loading…"}</p>)}
            </li>
          ))}
        </ul>
      )}

      {choice && (
        <ModalShell
          title={choice.kind === "rag" ? "Change the RAG status" : "Mark the session"}
          onClose={() => setChoice(null)}
          footer={
            <>
              <Btn variant="ghost" onClick={() => setChoice(null)} cls="flex-1">Cancel</Btn>
              <Btn onClick={saveChoice} disabled={saving || !choice.value || (needsReason(choice) && !choice.reason.trim())} cls="flex-1">
                {saving ? <Spinner /> : <Check size={14} />} Save
              </Btn>
            </>
          }
        >
          <FormField
            label={choice.kind === "rag" ? "RAG status" : "Status"}
            value={choice.value}
            onChange={(value) => setChoice({ ...choice, value })}
            options={choice.kind === "rag" ? RAG_COLOURS : statusesFor(sessions.find((s) => s._id === choice.sessionId))}
            required
          />
          <FormField label="Reason" value={choice.reason} onChange={(reason) => setChoice({ ...choice, reason })} textarea rows={3} required={needsReason(choice)} />
          {choice.kind === "status" && <p className="text-xs text-slate-500">The RAG status follows: booked is amber, attended is green, missed is red.</p>}
        </ModalShell>
      )}

      {form && (
        <ModalShell
          title={form._id ? "Edit supervision session" : "Add supervision session"}
          onClose={() => setForm(null)}
          wide
          footer={
            <>
              <Btn variant="ghost" onClick={() => setForm(null)} cls="flex-1">Cancel</Btn>
              <Btn onClick={saveForm} disabled={saving || (!form._id && (!form.scheduledDate || !form.type))} cls="flex-1">
                {saving ? <Spinner /> : <Check size={14} />} Save
              </Btn>
            </>
          }
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <FormField label="Session date" value={form.scheduledDate} onChange={(scheduledDate) => set({ scheduledDate })} type="date" required />
            <FormField label="Type" value={form.type} onChange={(type) => set({ type })} options={SESSION_TYPES} required />
          </div>
          <FormField label="Supervisor" value={form.supervisorId} onChange={(id) => set({ supervisorId: id })} options={supervisors.map((s): [string, string] => [s._id, s.name])} />
          {!form._id && <p className="text-xs text-slate-500">A session from today on is saved as booked, an earlier one as attended. Use "Mark as" for a missed or cancelled one.</p>}
          <FormField label="Session notes" value={form.notes} onChange={(notes) => set({ notes })} textarea rows={4} />

          <div>
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Action items</p>
              <Btn variant="ghost" size="sm" onClick={() => set({ actionItems: [...form.actionItems, { text: "", dueDate: "", done: false }] })}>
                <Plus size={12} /> Add
              </Btn>
            </div>
            {form.actionItems.length === 0 ? (
              <p className="text-xs text-slate-500 text-center py-3 border border-dashed border-slate-200 rounded-xl">No action items</p>
            ) : (
              <div className="space-y-2">
                {form.actionItems.map((a, i) => (
                  <div key={i} className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                    <input type="checkbox" aria-label={`Action item ${i + 1} done`} checked={!!a.done} onChange={(e) => setItem(i, { done: e.target.checked })} className="accent-blue-600 w-4 h-4 shrink-0" />
                    <input
                      aria-label={`Action item ${i + 1}`} value={a.text || ""} onChange={(e) => setItem(i, { text: e.target.value })} placeholder="Action item…"
                      className="grow basis-[calc(100%-2rem)] sm:basis-0 min-w-0 px-3 py-1.5 rounded-lg border border-slate-200 text-sm bg-white focus:outline-none focus:border-blue-400 min-h-11 sm:min-h-0"
                    />
                    <input
                      type="date" aria-label={`Action item ${i + 1} due date`} value={a.dueDate || ""} onChange={(e) => setItem(i, { dueDate: e.target.value })}
                      className="px-2 py-1.5 rounded-lg border border-slate-200 text-sm bg-white focus:outline-none focus:border-blue-400 w-36 min-h-11 sm:min-h-0"
                    />
                    <Btn variant="danger" size="sm" onClick={() => set({ actionItems: form.actionItems.filter((_, n) => n !== i) })}>
                      <Trash2 size={12} /><span className="sr-only">Remove action item {i + 1}</span>
                    </Btn>
                  </div>
                ))}
              </div>
            )}
          </div>
        </ModalShell>
      )}
    </div>
  );
}
