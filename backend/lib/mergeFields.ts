/**
 * lib/mergeFields.ts — Module 02 / CLI 08 (Email Templates)
 *
 * Merge-field (auto-fill) support for email templates. EXACTLY four placeholders
 * are supported per spec; anything else is an unknown placeholder and must be
 * rejected/flagged:
 *
 *   {{clientName}}   → Client Name
 *   {{pcnName}}      → PCN/INT Name   (the configurable PCN/INT label is a DISPLAY
 *                                      concern handled on the frontend via
 *                                      useTerminology; the token itself is fixed)
 *   {{contactName}}  → Contact Name
 *   {{date}}         → Date
 *
 * Pure functions — no I/O — so they are trivially unit-testable and reusable by
 * both the validation layer and the render endpoint.
 */

export const ALLOWED_PLACEHOLDERS = ["clientName", "pcnName", "contactName", "date"] as const;
export type MergeFieldKey = (typeof ALLOWED_PLACEHOLDERS)[number];

export interface MergeContext {
  clientName?: string;
  pcnName?: string;
  contactName?: string;
  date?: string;
}

/** A fresh regex per call — never share a /g regex instance (stateful lastIndex). */
const tokenRegex = (): RegExp => /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

/** Every placeholder key referenced in `text` (in order, with duplicates). */
export const extractPlaceholders = (text: string): string[] => {
  const out: string[] = [];
  if (!text) return out;
  const re = tokenRegex();
  let match: RegExpExecArray | null;
  while ((match = re.exec(String(text))) !== null) out.push(match[1]);
  return out;
};

/** Distinct placeholder keys across all given texts that are NOT in the allowed set. */
export const findUnknownPlaceholders = (...texts: string[]): string[] => {
  const allowed = new Set<string>(ALLOWED_PLACEHOLDERS as readonly string[]);
  const unknown = new Set<string>();
  for (const t of texts) {
    for (const key of extractPlaceholders(t)) {
      if (!allowed.has(key)) unknown.add(key);
    }
  }
  return [...unknown];
};

/**
 * Resolve the four supported placeholders from `ctx`. Known tokens with no value
 * resolve to "" (empty); unknown tokens are left untouched so a caller that skipped
 * validation still produces visible, debuggable output rather than silent data loss.
 */
export const renderMergeFields = (text: string, ctx: MergeContext = {}): string => {
  if (!text) return "";
  const values: Record<MergeFieldKey, string> = {
    clientName:  ctx.clientName  ?? "",
    pcnName:     ctx.pcnName     ?? "",
    contactName: ctx.contactName ?? "",
    date:        ctx.date        ?? "",
  };
  return String(text).replace(tokenRegex(), (whole, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? values[key as MergeFieldKey] : whole
  );
};

export default { ALLOWED_PLACEHOLDERS, extractPlaceholders, findUnknownPlaceholders, renderMergeFields };
