/**
 * config/complianceCatalogue.ts — CMP 01: who a catalogue document is for.
 *
 * `requiredFor` is the only stored rule: the clinician types that must hold the document. An empty
 * list makes it optional. `mandatory` and `applicableTo` say the same thing in the words the existing
 * screens and the pre-start check use, and are worked out from it.
 */
export const CATALOGUE_CLINICIAN_TYPES = ["technician", "ip", "pharmacist"] as const;

const ALL_TYPES: string[] = [...CATALOGUE_CLINICIAN_TYPES];

/** The words for the three types, as stored on clinicians ("IP", "Pharmacist"), in the catalogue's form. */
const typeOf = (value: any): string => String(value ?? "").trim().toLowerCase();

export function applicableToOf(requiredFor: string[]): string[] {
  return requiredFor.length === 0 || requiredFor.length === ALL_TYPES.length ? ["Clinician"] : requiredFor;
}

/**
 * The clinician types a request asks for, or `current` when it says nothing about them.
 * Section 10 pt3: clinician documents only, so PCN and Practice are refused.
 */
export function requiredForFrom(
  body: { requiredFor?: any; applicableTo?: any; mandatory?: any }, current: string[] | null = null
): string[] {
  const asked = body.requiredFor ?? body.applicableTo;
  let types = current;
  if (asked !== undefined && asked !== null) {
    const values = (Array.isArray(asked) ? asked : [asked]).map(typeOf).filter(Boolean);
    const unknown = values.find((v) => !ALL_TYPES.includes(v) && v !== "clinician" && v !== "all");
    if (unknown) {
      throw Object.assign(
        new Error(`The catalogue covers clinician documents only: "${unknown}" is not a clinician type (${ALL_TYPES.join(", ")})`),
        { statusCode: 400, code: "INVALID_CLINICIAN_TYPE" });
    }
    const everyone = values.includes("clinician") || values.includes("all");
    // "applicableTo: Clinician" on an optional document says who it is for, not that it is required.
    if (body.requiredFor === undefined && everyone && current?.length === 0) types = current;
    else types = everyone ? ALL_TYPES : ALL_TYPES.filter((t) => values.includes(t));
  }
  if (body.mandatory === false) return [];
  if (body.mandatory === true && !types?.length) return ALL_TYPES;
  return types ?? ALL_TYPES;
}

/**
 * The import of the Excel compliance trackers (CMP 12): the column headings and the words in the status column
 * that are understood. ASSUMPTION, CPS to confirm with the real trackers: section 10 pt16 names the four
 * columns and not how they are written. Anything else is reported by the import and not guessed.
 */
export const TRACKER_COLUMNS = {
  clinician: ["clinician", "clinician name", "full name", "name"],
  document:  ["document type", "document", "document name"],
  expiry:    ["expiry date", "expiry", "expires", "expiration date"],
  status:    ["status", "compliance status"],
  email:     ["email", "email address", "clinician email"], // optional: tells two clinicians with one name apart
} as const;
export const TRACKER_STATUSES = {
  held:    ["approved", "valid", "compliant", "complete", "completed", "current", "in date", "received", "yes", "expiring", "expiring soon"],
  expired: ["expired", "out of date"],
  notHeld: ["missing", "not received", "outstanding", "required", "no", "none", "n/a", "not applicable"],
} as const;
