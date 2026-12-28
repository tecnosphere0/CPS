import React from "react";
import { Check, FileText } from "lucide-react";
import { toast } from "sonner";
import { clinicianService } from "../../services/api";
import { fmtDate } from "../../lib/formatters";
import { refusalText } from "../../config/training";

const Part = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div>
    <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">{title}</p>
    {children}
  </div>
);

/** What was written in a session: the notes, action items, original documents and reflection. For the roles that may read it. */
export default function SessionContent({ session }: { session: any }) {
  const { notes, actionItems = [], documents = [], reflection } = session;
  const open = (documentId?: string) =>
    clinicianService.openSupervisionFile(session._id, documentId).catch((err: any) => toast.error(refusalText(err, "The file could not be opened")));
  const fileButton = "inline-flex items-center gap-1.5 text-sm font-semibold text-blue-700 hover:underline min-h-11 sm:min-h-0 break-all text-left";

  return (
    <div className="mt-3 pt-3 border-t border-slate-100 space-y-3">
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

      {documents.length > 0 && (
        <Part title="Original document">
          <ul>
            {documents.map((d: any) => (
              <li key={d._id}>
                <button type="button" className={fileButton} onClick={() => open(d._id)}>
                  <FileText size={14} className="shrink-0" /> {d.fileName} · version {d.version}{d.archivedAt ? " · archived" : ""}
                </button>
              </li>
            ))}
          </ul>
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
