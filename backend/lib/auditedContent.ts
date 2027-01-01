/**
 * lib/auditedContent.ts: what the audit log says about text that can hold clinical cases or health details (TRN 12).
 *
 * The audit log is kept for good, more roles read it than the sessions, and it is part of a personal data export. So it
 * says that such a text was there, how long it was and whether it changed, and never what it said. The hash is made with a
 * key (HMAC), so that a short text, a registration number for instance, cannot be found by trying them all.
 */
import { keyedHash } from "./crypto.js";

/** Free text, and JSON that holds it, by the name the audit log gives a field. */
const CONTENT = new Set(["notes", "reflectionText", "clinicalCases", "selfAssessment", "exemptReason", "gphcNumber"]);
/** JSON whose own keys are not content: each value is taken apart. */
const HOLDS_CONTENT = new Set(["legacyFields", "content", "answers", "actionItems"]);

const isEmpty = (value: any) => value === null || value === undefined || value === "" || (typeof value === "object" && !Object.keys(value).length);
/** `characters` is the length of the text, or of the JSON. */
const sealed = (value: any): any => {
  if (isEmpty(value)) return value;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return { characters: text.length, hash: keyedHash(text) };
};

/** A record as the audit log may keep it. */
export function auditedContent(record: any): any {
  if (!record || typeof record !== "object") return record;
  return Object.fromEntries(Object.entries(record).map(([name, value]) => {
    if (CONTENT.has(name)) return [name, sealed(value)];
    if (!HOLDS_CONTENT.has(name) || isEmpty(value)) return [name, value];
    if (Array.isArray(value)) return [name, sealed(value)];
    return [name, typeof value === "object" ? Object.fromEntries(Object.entries(value as object).map(([key, inner]) => [key, sealed(inner)])) : sealed(value)];
  }));
}
