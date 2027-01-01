import React, { ReactNode, useId, useRef } from "react";
import { AlertCircle, CalendarDays } from "lucide-react";
import { Button } from "../../../components/ui/Button";
import { LoadingFallback } from "../../../components/ui/Spinner";
import { serverMessage } from "./rotaMessages";

export const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1";

export const RotaLoading = ({ text }: { text: string }) => (
  <div role="status"><LoadingFallback text={text} /></div>
);

export const RotaError = ({ error, onRetry }: { error: unknown; onRetry: () => void }) => (
  <div role="alert" className="flex flex-col items-center gap-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-8 text-center text-sm text-red-800">
    <p>{serverMessage(error)}</p>
    <Button variant="outline" className="h-10" onClick={onRetry}>Try again</Button>
  </div>
);

export const RotaEmpty = ({ title, children }: { title: string; children?: ReactNode }) => (
  <div role="status" className="rounded-2xl border border-slate-200 bg-white px-4 py-12 text-center">
    <CalendarDays size={32} aria-hidden="true" className="mx-auto mb-3 text-slate-300" />
    <p className="text-sm font-bold text-slate-700">{title}</p>
    {children && <p className="mt-1 text-sm text-slate-600">{children}</p>}
  </div>
);

/** In a long dialog the message can be outside the part that is on screen. */
const showOnScreen = (element: HTMLElement | null) => element?.scrollIntoView({ block: "nearest" });

export const FormError = ({ error }: { error: unknown }) => (
  <div role="alert" ref={showOnScreen} className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800">
    <AlertCircle size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
    {serverMessage(error)}
  </div>
);

export interface AskProps { question: string; confirmLabel: string; keepLabel?: string; isPending: boolean; onConfirm: () => void; onKeep: () => void }

/** Asked inside the dialog: a second modal on top of it could not be reached with the mouse or keyboard. */
export function Ask({ question, confirmLabel, keepLabel = "Keep the shift", isPending, onConfirm, onKeep }: AskProps) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} ref={showOnScreen} className="rounded-xl border border-red-200 bg-red-50 p-3">
      <p id={id} className="text-sm font-semibold text-red-900">{question}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button autoFocus variant="outline" className="h-10" onClick={onKeep}>{keepLabel}</Button>
        <Button variant="danger" className="h-10" isLoading={isPending} onClick={onConfirm}>{confirmLabel}</Button>
      </div>
    </div>
  );
}

/** Props for DialogContent: a dialog without a DialogTrigger does not give the focus back to what opened it. */
export function useReturnFocus() {
  const opener = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: () => { opener.current = document.activeElement as HTMLElement | null; },
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      opener.current?.focus();
    },
  };
}
