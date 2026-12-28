import React from "react";
import { Archive, Check, FileText, Upload } from "lucide-react";
import { clinicianService, trainingService } from "../../services/api";
import { fmtDate, fmtTimestamp } from "../../lib/formatters";
import { REFLECTION_TYPES, reflectionLabel } from "../../config/training";
import { useTrainingChange } from "../../hooks/useTraining";
import { useConfirm } from "../../contexts/ConfirmContext";
import { uploadProblem } from "../../lib/complianceDocuments";
import { attempt, openFile, UploadButton } from "../training/parts";
import { toast } from "sonner";

const Part = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div>
    <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">{title}</p>
    {children}
  </div>
);

/** The versions of the original. It is locked: a change is a new version, and only a super_admin can archive one (TRN 05, TRN 16). */
function Original({ session, manage, archive, children }: { session: any; manage?: boolean; archive?: boolean; children: (document: any) => React.ReactNode }) {
  const confirm = useConfirm();
  const { documents = [] } = session;
  const addM = useTrainingChange((file: File) => trainingService.addOriginal(session._id, file), session.clinicianId);
  const archiveM = useTrainingChange((documentId: string) => trainingService.archiveOriginal(session._id, documentId), session.clinicianId);
  if (!documents.length && !manage) return null;

  const add = (file: File) => {
    const problem = uploadProblem(file, "", false);
    if (problem) toast.error(problem);
    else attempt(addM.mutateAsync(file), (answer) => `Version ${answer.document.version} uploaded and locked`, "The document was not uploaded");
  };
  const putAway = async (document: any) => {
    if (await confirm({ title: `Archive version ${document.version} of the original?`, description: "The clinician no longer sees it. It is kept, and the archive cannot be undone here." }))
      attempt(archiveM.mutateAsync(document._id), "Version archived", "The version was not archived");
  };
  return (
    <Part title="Original document">
      {documents.length > 0 && (
        <ul className="mb-2 space-y-1">
          {documents.map((d: any) => (
            <li key={d._id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {children(d)}
              {manage && <span className="text-xs text-slate-600">{[fmtTimestamp(d.uploadedAt), d.uploadedByName].filter(Boolean).join(", ")}</span>}
              {archive && !d.archivedAt && (
                <button type="button" onClick={() => putAway(d)} disabled={archiveM.isPending} className="inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-slate-600 hover:underline sm:min-h-0">
                  <Archive size={12} aria-hidden /> Archive<span className="sr-only"> version {d.version}</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {manage && !session.emptyMonth && (
        <>
          <UploadButton onFile={add} disabled={addM.isPending}><Upload size={13} aria-hidden /> {addM.isPending ? "Uploading…" : documents.length ? "Upload a new version" : "Upload the original"}</UploadButton>
          <p className="mt-1 text-xs text-slate-600">
            An uploaded original is locked.{REFLECTION_TYPES.includes(session.type) && !session.reflection?.sharedOn && " The first one is shared with the clinician, and the 7 days for the reflection start."}
          </p>
        </>
      )}
    </Part>
  );
}

/** What was written in a session: the notes, action items, original documents and reflection. For the roles that may read it. */
export default function SessionContent({ session, manage, archive }: { session: any; manage?: boolean; archive?: boolean }) {
  const { notes, actionItems = [], reflection } = session;
  const open = (documentId?: string) => openFile(clinicianService.openSupervisionFile(session._id, documentId));
  const fileButton = "inline-flex items-center gap-1.5 text-sm font-semibold text-blue-700 hover:underline min-h-11 sm:min-h-0 break-all text-left";

  return (
    <div className="space-y-3">
      <Part title="Notes">
        <p className="text-sm text-slate-700 whitespace-pre-wrap break-words">{notes || "No notes"}</p>
      </Part>

      {actionItems.length > 0 && (
        <Part title="Action items">
          <ul className="space-y-1">
            {actionItems.map((a: any, i: number) => (
              <li key={i} className="flex items-start gap-2 text-sm text-slate-600">
                <span aria-hidden="true" className={`mt-1 w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${a.done ? "bg-green-100 border-green-400" : "border-slate-300"}`}>
                  {a.done && <Check size={8} className="text-green-600" />}
                </span>
                <span>
                  <span className="sr-only">{a.done ? "Done: " : "Open: "}</span>
                  <span className={a.done ? "line-through opacity-70" : ""}>{a.text}</span>
                  {a.dueDate && <span className="text-slate-500"> · due {fmtDate(a.dueDate)}</span>}
                </span>
              </li>
            ))}
          </ul>
        </Part>
      )}

      <Original session={session} manage={manage} archive={archive}>
        {(d) => (
          <button type="button" className={fileButton} onClick={() => open(d._id)}>
            <FileText size={14} className="shrink-0" /> {d.fileName} · version {d.version}{d.archivedAt ? " · archived" : ""}
          </button>
        )}
      </Original>

      {manage && reflection?.sharedOn && reflection.status !== "completed" && (
        <Part title="Reflection">
          <p className="text-sm text-slate-700">{reflectionLabel(reflection.status)}. Shared {fmtDate(reflection.sharedOn)}, due {fmtDate(session.reflectionOverdueOn)}.</p>
        </Part>
      )}
      {reflection?.status === "completed" && (
        <Part title={`Reflection, submitted ${fmtDate(reflection.submittedAt)}`}>
          <p className="text-sm text-slate-700 whitespace-pre-wrap break-words bg-slate-50 rounded-lg p-3">{reflection.text}</p>
          {reflection.fileName && (
            <button type="button" className={fileButton} onClick={() => open()}>
              <FileText size={14} className="shrink-0" /> {reflection.fileName}
            </button>
          )}
        </Part>
      )}
    </div>
  );
}
