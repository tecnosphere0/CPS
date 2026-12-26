/** Small pieces shared by the gap and cover screens. */
import React, { ReactNode, useId, useRef } from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "../../../components/ui/Button";
import { Badge } from "../../../components/ui/Badge";
import { Label } from "../../../components/ui/label";
import { NativeSelect } from "../../../components/ui/select";
import { Spinner } from "../../../components/ui/Spinner";
import { Dialog, DialogCloseButton, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "../../../components/ui/table";
import { cn } from "../../../lib/utils";
import type { RotaGap } from "../../../hooks/useRota";
import { BAND_LABELS, serverMessage, UNASSIGNED, withChosen } from "./coverHelpers";

export const FIELD = "min-h-11 border-slate-500 bg-white text-slate-900 focus-visible:ring-blue-600 sm:min-h-10";
export const FIELD_LABEL = "mb-1.5 block text-sm font-semibold normal-case tracking-normal text-slate-700";
/** At least 40px high, also on a large screen. */
export const TOUCH = "sm:!min-h-10";

export function FilterSelect({ label, value, onChange, children }: { label: string; value: string; onChange: (value: string) => void; children: ReactNode }) {
  const id = useId();
  return (
    <div className="min-w-0">
      <Label htmlFor={id} className={FIELD_LABEL}>{label}</Label>
      <NativeSelect id={id} value={value} onChange={(e) => onChange(e.target.value)} className={FIELD}>{children}</NativeSelect>
    </div>
  );
}

export const labelOptions = (labels: Record<string, string>) =>
  Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>);

export function OpsManagerSelect({ value, onChange, managers }: { value: string; onChange: (value: string) => void; managers: { id: string; name: string }[] }) {
  // Another period can have no gaps of the chosen manager; without the option the select would show "All".
  const names = useRef(new Map<string, string>());
  for (const { id, name } of managers) names.current.set(id, name);
  return (
    <FilterSelect label="Ops manager" value={value} onChange={onChange}>
      <option value="">All ops managers</option>
      {withChosen(managers, value, names.current.get(value)).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      <option value={UNASSIGNED}>Unassigned</option>
    </FilterSelect>
  );
}

export function Loading({ text }: { text: string }) {
  return (
    <p role="status" className="flex items-center justify-center gap-2 py-12 text-sm text-slate-600">
      <Spinner aria-hidden /> {text}
    </p>
  );
}

export function ErrorMessage({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800">
      <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden /> <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

export function QueryError({ query, text }: { query: { error: Error | null; isFetching: boolean; refetch: () => unknown }; text: string }) {
  return (
    <div className="flex flex-col items-start gap-3 py-4">
      <ErrorMessage>{serverMessage(query.error, text)}</ErrorMessage>
      <Button variant="outline" className={TOUCH} isLoading={query.isFetching} onClick={() => query.refetch()}>Try again</Button>
    </div>
  );
}

const BAND_STYLES: Record<RotaGap["urgency_band"], string> = {
  red: "border-red-300 bg-red-100 text-red-800",
  amber: "border-amber-400 bg-amber-200 text-amber-950",
  yellow: "border-yellow-400 bg-yellow-50 text-yellow-900",
  grey: "border-slate-300 bg-slate-100 text-slate-700",
};

export const BandBadge = ({ band }: { band: RotaGap["urgency_band"] }) => <Badge className={cn("whitespace-nowrap", BAND_STYLES[band])}>{BAND_LABELS[band]}</Badge>;

export function ExperienceTags({ options }: { options: string[] }) {
  if (!options.length) return <span className="text-slate-600">None chosen</span>;
  return (
    <ul className="flex flex-wrap gap-1.5">
      {options.map((option) => <li key={option}><Badge className="border-blue-200 bg-blue-50 text-blue-800">{option}</Badge></li>)}
    </ul>
  );
}

export function StatTile({ label, value, note, className }: { label: ReactNode; value: ReactNode; note?: string; className?: string }) {
  return (
    <div className={cn("min-w-0 rounded-xl border border-slate-200 bg-white p-4", className)}>
      <dt className="text-sm font-semibold text-slate-600">{label}</dt>
      <dd className="mt-1 text-2xl font-extrabold text-slate-900">{value}</dd>
      {note && <dd className="mt-0.5 text-xs text-slate-600">{note}</dd>}
    </div>
  );
}

/** One hue on a lighter track; the figure is always written next to it. */
export function PercentBar({ percent, label }: { percent: number; label: string }) {
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={`${percent}%`}
      className="h-2.5 w-full overflow-hidden rounded-full border border-blue-300 bg-blue-100">
      <div className="h-full rounded-r bg-blue-600" style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
    </div>
  );
}

export interface CoverColumn<T> { label: string; cell: (row: T) => ReactNode }

/** A table on a wide screen, a card per row on a smaller one. The first column names the row. */
export function CoverTable<T>({ caption, columns, rows, rowKey, action, rowClass }: {
  caption: string;
  columns: CoverColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  action?: (row: T) => ReactNode;
  rowClass?: (row: T) => string | false;
}) {
  const [name, ...rest] = columns;
  const hasActions = !!action && rows.some((row) => action(row));
  return (
    <>
      <div className="hidden overflow-hidden rounded-xl border border-slate-200 xl:block">
        <Table>
          <TableCaption className="sr-only">{caption}</TableCaption>
          <TableHeader className="bg-slate-50">
            <TableRow className="border-slate-200">
              {columns.map(({ label }) => <TableHead key={label} scope="col" className="whitespace-normal px-2.5 text-slate-600">{label}</TableHead>)}
              {hasActions && <TableHead scope="col" className="whitespace-normal px-2.5 text-slate-600">Action</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={rowKey(row)} className={cn("border-slate-200 hover:bg-slate-50", rowClass?.(row))}>
                <th scope="row" className="px-2.5 py-3 text-left align-top font-normal">{name.cell(row)}</th>
                {rest.map(({ label, cell }) => <TableCell key={label} className="px-2.5 py-3 align-top">{cell(row)}</TableCell>)}
                {hasActions && <TableCell className="px-2.5 py-3 align-top">{action(row)}</TableCell>}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <ul aria-label={caption} className="space-y-3 xl:hidden">
        {rows.map((row) => (
          <li key={rowKey(row)} className={cn("rounded-xl border border-slate-200 bg-white p-4 text-sm", rowClass?.(row))}>
            {name.cell(row)}
            <dl className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2">
              {rest.map(({ label, cell }) => (
                <div key={label} className="min-w-0 break-words">
                  <dt className="text-xs font-semibold text-slate-600">{label}</dt>
                  <dd className="mt-0.5">{cell(row)}</dd>
                </div>
              ))}
            </dl>
            {hasActions && <div className="mt-4 empty:hidden">{action(row)}</div>}
          </li>
        ))}
      </ul>
    </>
  );
}

/** Title and buttons stay in view, the content between them scrolls. */
export function CoverDialog({ onClose, title, description, children, footer }: {
  onClose: () => void; title: string; description: ReactNode; children: ReactNode; footer: ReactNode;
}) {
  // The dialog is opened from a table row and not by a DialogTrigger, so the focus is sent back by hand.
  const openedFrom = useRef<HTMLElement | null>(null);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        className="flex max-w-2xl flex-col gap-0 overflow-hidden border-slate-200 bg-white text-slate-900 sm:w-[calc(100%-2rem)]"
        onOpenAutoFocus={() => { openedFrom.current = document.activeElement as HTMLElement | null; }}
        onCloseAutoFocus={(event) => { event.preventDefault(); openedFrom.current?.focus(); }}
      >
        <DialogHeader className="shrink-0 border-slate-200 pr-14 sm:pr-14">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="text-slate-600">{description}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4 sm:px-6">{children}</div>
        <div className="shrink-0 space-y-3 border-t border-slate-200 px-4 py-4 sm:px-6">{footer}</div>
        <DialogCloseButton className="right-2 top-2 flex h-10 w-10 items-center justify-center text-slate-600 opacity-100 hover:bg-slate-100 focus:ring-blue-600" />
      </DialogContent>
    </Dialog>
  );
}
