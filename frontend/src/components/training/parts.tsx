/** What the screens of training and supervision share (Module 07 section 7). */
import { useId, useRef, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertCircle, AlertTriangle, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { NOT_CONFIRMED, refusalText } from "../../config/training";
import { COMPLIANCE_ACCEPT, COMPLIANCE_FILE_HINT } from "../../lib/complianceDocuments";
import { RagBadge } from "../../pages/super-admin/Clinician-Management/panels/shared";

export const inputCls = "min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200";
export const linkCls = "font-semibold text-blue-700 hover:underline";
export const cardCls = "rounded-2xl border border-slate-200 bg-white p-4 sm:p-5";
export const labelCls = "mb-1 block text-xs font-bold text-slate-600";

export const Problem = ({ error }: { error: unknown }) => (
  <p role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-700">
    <AlertCircle size={16} className="mt-0.5 shrink-0" aria-hidden /> {refusalText(error, "This could not be loaded. Please try again.")}
  </p>
);

/** Something a person must look at. */
export const Flag = ({ children }: { children: ReactNode }) => (
  <span className="flex items-start gap-1 text-xs font-semibold text-amber-800"><AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden /> <span>{children}</span></span>
);

export const PageHead = ({ icon: Icon, title, intro, children }: { icon: LucideIcon; title: string; intro: string; children?: ReactNode }) => (
  <div className="flex flex-wrap items-start justify-between gap-3">
    <div className="min-w-0">
      <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-800"><Icon size={26} className="shrink-0" aria-hidden /> {title}</h1>
      <p className="mt-1 text-sm text-slate-600">{intro}</p>
    </div>
    {children}
  </div>
);

export function Choose({ label, value, onChange, options, all }: { label: string; value: string; onChange: (value: string) => void; options: [string, string][]; all?: string }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className={labelCls}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={inputCls}>
        {all && <option value="">{all}</option>}
        {options.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select>
    </div>
  );
}

export function TextInput({ label, value, onChange, ...input }: { label: string; value: string; onChange: (value: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className={labelCls}>{label}{input.required && <span className="text-red-600"> *</span>}</label>
      <input id={id} value={value} onChange={(e) => onChange(e.target.value)} className={inputCls} {...input} />
    </div>
  );
}

export function FileInput({ label, onChange, required }: { label: string; onChange: (file: File | null) => void; required?: boolean }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className={labelCls}>{label}{required && <span className="text-red-600"> *</span>}</label>
      <input id={id} type="file" accept={COMPLIANCE_ACCEPT} aria-describedby={`${id}-hint`} onChange={(e) => onChange(e.target.files?.[0] ?? null)}
        className={`${inputCls} file:mr-3 file:rounded-lg file:border-0 file:bg-blue-50 file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-blue-700`} />
      <p id={`${id}-hint`} className="mt-1 text-xs text-slate-600">{COMPLIANCE_FILE_HINT}</p>
    </div>
  );
}

/** Numbers that are also the filter of the list below them. */
export function CountButtons({ label, value, onChange, choices }: { label: string; value: string; onChange: (value: string) => void; choices: [string, string, number | undefined, string?][] }) {
  return (
    <div role="group" aria-label={label} className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-[repeat(auto-fit,minmax(0,1fr))]">
      {choices.map(([key, name, count, tone = "text-slate-800"]) => (
        <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)}
          className={`min-h-11 rounded-2xl border p-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${value === key ? "border-blue-600 bg-blue-50" : "border-slate-200 bg-white hover:bg-slate-50"}`}>
          <span className="block text-xs font-semibold text-slate-600">{name}</span>
          <span className={`block text-xl font-bold ${tone}`}>{count ?? "–"}</span>
        </button>
      ))}
    </div>
  );
}

/** The colour, and that nobody has confirmed it when the system set it. */
export const Rag = ({ status, autoConfirmed }: { status?: string | null; autoConfirmed?: boolean }) => (
  <span className="inline-flex flex-col items-start gap-1">
    <RagBadge status={status || "none"} />
    {autoConfirmed && <span className="rounded-md border border-dashed border-amber-500 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800">{NOT_CONFIRMED}</span>}
  </span>
);

export const PersonLink = ({ to, name }: { to: string; name?: string | null }) => <Link to={to} className={linkCls}>{name || "—"}</Link>;

/** The filters of a screen are kept in its address, so a filtered view can be shared and survives a reload. */
export function useAddressValues(): [(name: string) => string, (values: Record<string, string>) => void] {
  const [params, setParams] = useSearchParams();
  return [
    (name) => params.get(name) ?? "",
    (values) => setParams((now) => {
      const next = new URLSearchParams(now);
      for (const [name, value] of Object.entries(values)) { if (value) next.set(name, value); else next.delete(name); }
      return next;
    }, { replace: true }),
  ];
}

/** Runs a change and says how it went. Gives back whether it worked. */
export async function attempt(change: Promise<any>, done: string | ((answer: any) => string), failed: string): Promise<boolean> {
  try {
    const answer = await change;
    toast.success(typeof done === "string" ? done : done(answer));
    return true;
  } catch (err) {
    toast.error(refusalText(err, failed));
    return false;
  }
}
/** What happened with the emails of a new alert or resource. */
export const emailedText = (what: string) => ({ emailed }: any): string => {
  if (!emailed) return `${what}. The emails could not be sent yet; the daily job tries again.`;
  const waiting = emailed.failed + emailed.left;
  return [`${what}. ${emailed.sent} ${emailed.sent === 1 ? "email" : "emails"} sent`, waiting && `${waiting} follow with the daily job`, emailed.noRecipient && `${emailed.noRecipient} without an email address`]
    .filter(Boolean).join(", ") + ".";
};

export const openFile = (opening: Promise<void>) => opening.catch((err) => { toast.error(refusalText(err, "The file could not be opened")); });

/** A button that asks for a file and sends it at once. */
export function UploadButton({ children, onFile, disabled }: { children: ReactNode; onFile: (file: File) => void; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={input} type="file" accept={COMPLIANCE_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden="true"
        onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) onFile(file); }} />
      <button type="button" disabled={disabled} onClick={() => input.current?.click()}
        className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-700 hover:bg-blue-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50 sm:min-h-0">
        {children}
      </button>
    </>
  );
}
