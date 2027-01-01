import React, { useState } from "react";
import { toast } from "sonner";
import { useClinicianLeave } from "../../hooks/useClinicianLeave";
import { useClinicianSupervision, useSaveReflection, useSupervisionSession } from "../../hooks/useClinicianSupervision";
import { Button } from "../../components/ui/Button";
import { LoadingFallback } from "../../components/ui/Spinner";
import SessionContent from "../../components/clinician/SessionContent";
import { FileInput } from "../../components/training/parts";
import { uploadProblem } from "../../lib/complianceDocuments";
import { fmtDate } from "../../lib/formatters";
import { FROM_CALENDAR, NOT_CONFIRMED, RAG_COLOURS, reflectionLabel, refusalText, sessionStatusLabel, sessionTitle, sessionTypeLabel } from "../../config/training";

const RAG_CLASS: Record<string, string> = {
  green: "bg-green-100 text-green-700",
  amber: "bg-amber-100 text-amber-700",
  red: "bg-red-100 text-red-700",
};

/** The clinician's own reflection: a draft can be saved; once submitted it is locked. */
function ReflectionForm({ clinicianId, session }: { clinicianId: string; session: any }) {
  const saveM = useSaveReflection(clinicianId);
  // Filled once: the session is read again after each save, and that must not replace what is being typed.
  const [text, setText] = useState<string>(session.reflection.text || "");
  const [file, setFile] = useState<File | null>(null);

  const save = async (submit: boolean) => {
    const problem = file && uploadProblem(file, "", false);
    if (problem) { toast.error(problem); return; }
    try {
      await saveM.mutateAsync({ sessionId: session._id, text, submit, file });
      setFile(null);
      toast.success(submit ? "Reflection submitted" : "Draft saved");
    } catch (err) {
      toast.error(refusalText(err, "The reflection was not saved. Please try again."));
    }
  };
  const id = `reflection_${session._id}`;
  return (
    <div className="mt-3 space-y-2">
      <label htmlFor={id} className="block text-sm font-semibold text-slate-700">My reflection</label>
      <textarea id={id} rows={5} value={text} onChange={(e) => setText(e.target.value)} className="w-full border border-slate-200 rounded-lg p-3 text-sm" />
      {/* A new input after each save, so that the file sent does not stay in it. */}
      <FileInput key={session.reflection.fileName ?? "none"} label={session.reflection.fileName ? `File (optional): ${session.reflection.fileName} is saved, another one replaces it` : "File (optional)"} onChange={setFile} />
      {session.reflectionOverdueOn && <p className="text-sm font-semibold text-slate-700">Deadline: {fmtDate(session.reflectionOverdueOn)}</p>}
      <p className="text-xs text-slate-500">Only you can read a draft. After you submit it, your reflection is locked and cannot be changed.</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={saveM.isPending || !text.trim()} onClick={() => save(false)}>Save draft</Button>
        <Button size="sm" disabled={saveM.isPending || !text.trim()} onClick={() => save(true)}>Submit reflection</Button>
      </div>
    </div>
  );
}

function Session({ clinicianId, session }: { clinicianId: string; session: any }) {
  const [open, setOpen] = useState(false);
  const detail = useSupervisionSession(clinicianId, open ? session._id : null);
  const toWrite = !!session.reflectionStatus && session.reflectionStatus !== "completed";
  const colour = session.status && RAG_COLOURS.find(([value]) => value === session.ragStatus)?.[1];
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-slate-800">{sessionTitle(session)}</span>
        {/* The colours of an older entry had another meaning, so it is shown without a claim about attendance. */}
        <span className={`text-xs font-semibold px-3 py-1 rounded-full ${(session.status && RAG_CLASS[session.ragStatus]) || "bg-slate-100 text-slate-600"}`}>
          {sessionStatusLabel(session.status)}
        </span>
      </div>
      <p className="mt-2 text-sm text-slate-600">
        {[
          sessionTypeLabel(session.type), `Supervisor: ${session.supervisorName || "not recorded"}`,
          colour && `RAG: ${colour}`, session.autoConfirmed && NOT_CONFIRMED, session.source === "calendar" && FROM_CALENDAR, reflectionLabel(session.reflectionStatus),
        ].filter(Boolean).join(" · ")}
      </p>
      <Button className="mt-3" size="sm" variant={toWrite && !open ? "primary" : "outline"} onClick={() => setOpen(!open)}>
        {open ? "Close" : toWrite ? "Open and write reflection" : "Open"}
      </Button>
      {open && (detail.data ? (
        <>
          <div className="mt-3 border-t border-slate-100 pt-3"><SessionContent session={detail.data} /></div>
          {toWrite && detail.data.reflection?.status !== "completed" && <ReflectionForm clinicianId={clinicianId} session={detail.data} />}
        </>
      ) : (
        <p className="mt-3 text-sm text-slate-500">{detail.isError ? refusalText(detail.error, "The session could not be opened") : "Loading…"}</p>
      ))}
    </li>
  );
}

export default function ClinicianSupervisionPage({ title = "My Supervision", types }: { title?: string; types?: string[] }) {
  const { data: leaveData, isLoading: leaveLoading } = useClinicianLeave();
  const clinicianId = leaveData?.clinicianId;
  const { data, isLoading, isError } = useClinicianSupervision(clinicianId);

  if (leaveLoading || isLoading) return <LoadingFallback text="Loading sessions..." />;
  if (!clinicianId) return <p className="text-sm text-slate-600">No clinician profile linked. Contact admin to link your login.</p>;

  const sessions: any[] = (data?.sessions || []).filter((s: any) => !types || types.includes(s.type));
  return (
    <div className="mx-auto max-w-full space-y-6 pb-12">
      <h1 className="text-2xl font-bold text-slate-900">{title}</h1>
      {isError ? (
        <p className="text-sm text-slate-600">Your sessions could not be loaded. Please try again.</p>
      ) : sessions.length === 0 ? (
        <p className="text-sm text-slate-500">No supervision sessions recorded yet.</p>
      ) : (
        <ul className="space-y-4">{sessions.map((s) => <Session key={s._id} clinicianId={clinicianId} session={s} />)}</ul>
      )}
    </div>
  );
}
