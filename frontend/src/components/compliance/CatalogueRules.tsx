import { useState } from "react";

/** The rules of a catalogue document (CMP 01), edited the same way on the catalogue's list and detail pages. */

export interface CatalogueRulesValue {
  category: string;
  requiredFor: string[];
  /** null: not decided yet. */
  expirable: boolean | null;
  preStartRequired: boolean;
  /** Days before the expiry date on which a reminder goes out (CMP 08). */
  reminderDays: number[];
}

export const CLINICIAN_TYPES: [string, string][] = [["technician", "Technician"], ["ip", "IP"], ["pharmacist", "Pharmacist"]];
const CATEGORIES: [string, string][] = [
  ["identity", "Identity"], ["dbs", "DBS"], ["insurance", "Insurance"], ["training", "Training"],
  ["clinical", "Clinical"], ["other", "Other"],
];

export const rulesOf = (doc: any): CatalogueRulesValue => ({
  category: doc?.category ?? "other",
  requiredFor: doc?.requiredFor ?? CLINICIAN_TYPES.map(([type]) => type),
  expirable: doc?.expirable ?? null,
  preStartRequired: doc?.preStartRequired ?? false,
  reminderDays: doc?.reminderDays ?? [30, 14, 7, 0],
});

/** "30, 14, 7" as days: whole numbers from 0 to 365, the first reminder first. Null when it is anything else. */
export function reminderDaysFrom(text: string): number[] | null {
  const parts = text.split(",").map((part) => part.trim()).filter(Boolean);
  if (!parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 365)) return null;
  return [...new Set(parts.map(Number))].sort((a, b) => b - a);
}

export const reminderDaysText = (days: number[] = []): string => (days.length ? `${days.join(", ")} days before expiry` : "No reminders");

export const requiredForText = (requiredFor: string[] = []): string =>
  requiredFor.length === 0 ? "Optional"
    : requiredFor.length === CLINICIAN_TYPES.length ? "All clinicians"
      : CLINICIAN_TYPES.filter(([type]) => requiredFor.includes(type)).map(([, label]) => label).join(", ");

export const expiresText = (expirable: boolean | null | undefined): string =>
  expirable === true ? "Expires" : expirable === false ? "Does not expire" : "Not decided";

const labelCls = "mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-500";
const selectCls = "w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm focus:border-blue-400 focus:outline-none";

/** What is typed is kept while it is not a list of days yet. */
function ReminderDays({ days, onChange }: { days: number[]; onChange: (days: number[]) => void }) {
  const [text, setText] = useState(days.join(", "));
  const wrong = reminderDaysFrom(text) === null;
  return (
    <label className="block">
      <span className={labelCls}>Reminders, days before expiry</span>
      <input
        value={text} aria-invalid={wrong} placeholder="30, 14, 7, 0" className={selectCls}
        onChange={(e) => { setText(e.target.value); const read = reminderDaysFrom(e.target.value); if (read) onChange(read); }}
        onBlur={() => setText(days.join(", "))}
      />
      <span className={`mt-1.5 block text-xs ${wrong ? "text-red-600" : "text-slate-500"}`}>
        {wrong ? "Use whole numbers from 0 to 365, separated by commas." : "0 is the day it expires. Leave empty for no reminders to the clinician."}
      </span>
    </label>
  );
}

export function CatalogueRules({ value, onChange }: { value: CatalogueRulesValue; onChange: (change: Partial<CatalogueRulesValue>) => void }) {
  const categories = CATEGORIES.some(([key]) => key === value.category) ? CATEGORIES : [...CATEGORIES, [value.category, value.category]];
  const toggle = (type: string, on: boolean) =>
    onChange({ requiredFor: CLINICIAN_TYPES.map(([t]) => t).filter((t) => (t === type ? on : value.requiredFor.includes(t))) });

  return (
    <div className="space-y-4">
      <fieldset>
        <legend className={labelCls}>Required for</legend>
        <div className="flex flex-wrap gap-4">
          {CLINICIAN_TYPES.map(([type, label]) => (
            <label key={type} className="flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-700">
              <input type="checkbox" checked={value.requiredFor.includes(type)} onChange={(e) => toggle(type, e.target.checked)} className="h-4 w-4 accent-blue-600" />
              {label}
            </label>
          ))}
        </div>
        <p className="mt-1.5 text-xs text-slate-500">
          {value.requiredFor.length ? "Counts towards the percentage of these clinicians." : "Optional: does not count towards any percentage."}
        </p>
      </fieldset>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <label>
          <span className={labelCls}>Expiry</span>
          <select
            value={value.expirable === null ? "" : String(value.expirable)}
            onChange={(e) => onChange({ expirable: e.target.value === "" ? null : e.target.value === "true" })}
            className={selectCls}
          >
            <option value="">Not decided</option>
            <option value="true">Expires (a date is required)</option>
            <option value="false">Does not expire</option>
          </select>
        </label>
        <label>
          <span className={labelCls}>Category</span>
          <select value={value.category} onChange={(e) => onChange({ category: e.target.value })} className={selectCls}>
            {categories.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
      </div>
      <ReminderDays days={value.reminderDays} onChange={(reminderDays) => onChange({ reminderDays })} />
      <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-700">
        <input type="checkbox" checked={value.preStartRequired} onChange={(e) => onChange({ preStartRequired: e.target.checked })} className="h-4 w-4 accent-blue-600" />
        Pre-start: must be approved before a booking can be confirmed
      </label>
    </div>
  );
}
