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
 * Resolve supported placeholders from `ctx`. A token is substituted ONLY when its
 * key is present in `ctx` (even with "" — an explicit empty value). A supported
 * token whose key is ABSENT from `ctx` is left intact, so a multi-stage pipeline can
 * resolve some fields now (e.g. clientName/pcnName/date from the entity at compose
 * time) and leave others (e.g. contactName) to be filled per-recipient at send time.
 * Unknown tokens are always left untouched.
 */
export const renderMergeFields = (text: string, ctx: MergeContext = {}): string => {
  if (!text) return "";
  const allowed = new Set<string>(ALLOWED_PLACEHOLDERS as readonly string[]);
  return String(text).replace(tokenRegex(), (whole, key: string) => {
    if (allowed.has(key) && Object.prototype.hasOwnProperty.call(ctx, key)) {
      const v = (ctx as Record<string, unknown>)[key];
      return v === undefined || v === null ? "" : String(v);
    }
    return whole; // unknown token, or supported token not provided in ctx → leave intact
  });
};

/**
 * Final-send safety net: remove any REMAINING supported merge tokens (resolving them
 * to empty) so a recipient never receives a literal {{token}}. Because renderMergeFields
 * deliberately leaves unprovided tokens intact for multi-stage resolution, an unwired
 * call site or a missing field (e.g. a Direct practice with no linked PCN) could leave
 * a raw {{pcnName}} — this strips it at the very last step. Unknown tokens are left as-is
 * (they were never a merge field and should remain visible for debugging).
 */
export const stripKnownMergeTokens = (text: string): string => {
  if (!text) return "";
  const allowed = new Set<string>(ALLOWED_PLACEHOLDERS as readonly string[]);
  return String(text).replace(tokenRegex(), (whole, key: string) => (allowed.has(key) ? "" : whole));
};

export default { ALLOWED_PLACEHOLDERS, extractPlaceholders, findUnknownPlaceholders, renderMergeFields, stripKnownMergeTokens };
