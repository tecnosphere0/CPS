/**
 * lib/complianceImport.ts: the one-off import of the Excel compliance trackers (CMP 12, section 10 pt16).
 *
 * A tracker row says that a document is held; the file itself is not in the tracker. So each imported document is
 * approved with "no file on record", counts as compliant until it expires, and is on the chase list until its
 * file is attached. A row that does not match exactly one clinician and one document type is reported, never
 * guessed. What is on record already is left as it is, so the import can be run again after a correction.
 */
import readXlsxFile from "read-excel-file/node";
import Clinician from "../models/Clinician.js";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";
import { TRACKER_COLUMNS, TRACKER_STATUSES } from "../config/complianceCatalogue.js";
import { logAudit } from "../middleware/auditLogger.js";
import { activeCatalogue, documentsByClinician, isFor, isPastExpiry, recalcCompliancePercentage, ukDay } from "./clinicianCompliance.js";
import { applyGphcExpiry, catalogueEntryFor, expiryDateFor } from "./complianceReview.js";
import { toDateColumn } from "./tableStore.js";

type Column = keyof typeof TRACKER_COLUMNS;

export interface TrackerRow {
  /** Where the row is, for the report: file, sheet and row number. */
  where: string;
  clinician: string;
  email: string;
  document: string;
  expiry: unknown;
  status: string;
}

export interface ImportItem {
  where: string;
  clinicianId: string;
  clinicianName: string;
  entry: any;
  expiryDate: string | null;
  status: "approved" | "expired";
  /** The empty record that is filled in, if the clinician has one. */
  existing: any;
}

export interface ImportPlan {
  add: ImportItem[];
  /** The clinician has this document on record already. */
  onRecord: string[];
  /** The tracker says that the document is not held. */
  notHeld: string[];
  /** The same document again, in a row that says the same. */
  repeated: string[];
  problems: Array<{ where: string; problem: string }>;
}

const text = (value: unknown): string => String(value ?? "").replace(/\s+/g, " ").trim();
const word = (value: unknown): string => text(value).toLowerCase();
const isOneOf = (words: readonly string[], value: unknown): boolean => words.includes(word(value));

/* ── Reading ─────────────────────────────────────────────────────────────── */

/** The rows of every sheet that has the four columns; the headings are looked for in the first ten rows. */
export async function readTracker(file: string, label: string): Promise<{ rows: TrackerRow[]; skipped: string[] }> {
  const rows: TrackerRow[] = [];
  const skipped: string[] = [];
  for (const { sheet, data } of (await readXlsxFile(file)) as Array<{ sheet: string; data: unknown[][] }>) {
    const columnIn = (cells: unknown[], column: Column) => cells.findIndex((cell) => isOneOf(TRACKER_COLUMNS[column], cell));
    const heading = data.slice(0, 10).findIndex((cells) =>
      (["clinician", "document", "expiry", "status"] as Column[]).every((column) => columnIn(cells, column) >= 0));
    if (heading < 0) { skipped.push(`${label}, sheet "${sheet}"`); continue; }
    const at = (cells: unknown[], column: Column) => cells[columnIn(data[heading], column)];
    data.slice(heading + 1).forEach((cells, i) => {
      if (cells.every((cell) => text(cell) === "")) return;
      rows.push({
        where: `${label}, sheet "${sheet}", row ${heading + i + 2}`,
        clinician: text(at(cells, "clinician")), email: word(at(cells, "email")), document: text(at(cells, "document")),
        expiry: at(cells, "expiry"), status: text(at(cells, "status")),
      });
    });
  }
  return { rows, skipped };
}

/** An Excel date, "2027-03-31" or the UK form "31/03/2027", as "YYYY-MM-DD"; null when there is none. Throws for anything else. */
export function trackerDate(value: unknown): string | null {
  if (value instanceof Date) return toDateColumn(value, "expiry date");
  const written = word(value);
  if (["", "-", "n/a", "none"].includes(written)) return null;
  const uk = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(written);
  return toDateColumn(uk ? `${uk[3]}-${uk[2].padStart(2, "0")}-${uk[1].padStart(2, "0")}` : written, "expiry date");
}

/* ── Planning ────────────────────────────────────────────────────────────── */

/** What the import would do with these rows. Writes nothing. */
export async function planImport(rows: TrackerRow[]): Promise<ImportPlan> {
  const [clinicians, docsOf, catalogue] = await Promise.all([(Clinician as any).find({}).lean(), documentsByClinician(), activeCatalogue()]);
  const plan: ImportPlan = { add: [], onRecord: [], notHeld: [], repeated: [], problems: [] };
  const byDocument = new Map<string, ImportItem[]>();

  for (const row of rows) {
    const refuse = (problem: string) => { plan.problems.push({ where: row.where, problem }); };

    const people = clinicians.filter((c: any) => word(c.fullName) === word(row.clinician) && (!row.email || word(c.email) === row.email));
    if (people.length !== 1) { refuse(`${people.length ? "More than one clinician is" : "No clinician is"} called "${row.clinician}"${row.email ? " with this email address" : ""}`); continue; }
    const clinician = people[0];
    const entry = catalogueEntryFor(catalogue, { docKey: "", docName: row.document });
    if (!entry) { refuse(`"${row.document}" is not in the document catalogue`); continue; }

    if (isOneOf(TRACKER_STATUSES.notHeld, row.status)) { plan.notHeld.push(row.where); continue; }
    const saysExpired = isOneOf(TRACKER_STATUSES.expired, row.status);
    if (!saysExpired && !isOneOf(TRACKER_STATUSES.held, row.status)) { refuse(`The status "${row.status}" is not known`); continue; }

    let given: string | null;
    try { given = trackerDate(row.expiry); } catch { refuse(`"${text(row.expiry)}" is not a date`); continue; }
    const date = expiryDateFor(entry, given);
    if ("refused" in date) { refuse(date.refused); continue; }
    const past = isPastExpiry(date);
    if (saysExpired && date.expiryDate && !past) { refuse("The status is expired and the expiry date has not passed"); continue; }

    const own = (docsOf.get(String(clinician._id)) ?? []).filter((doc) => isFor(doc, entry));
    if (own.some((doc) => doc.status !== "missing" || doc.fileUrl)) { plan.onRecord.push(row.where); continue; }

    const key = `${clinician._id}|${entry._id}`;
    const item: ImportItem = {
      where: row.where, clinicianId: String(clinician._id), clinicianName: clinician.fullName, entry,
      expiryDate: date.expiryDate, status: saysExpired || past ? "expired" : "approved", existing: own[0] ?? null,
    };
    byDocument.set(key, [...(byDocument.get(key) ?? []), item]);
  }

  for (const items of byDocument.values()) {
    const same = items.every((i) => i.expiryDate === items[0].expiryDate && i.status === items[0].status);
    if (same) { plan.add.push(items[0]); plan.repeated.push(...items.slice(1).map((i) => i.where)); }
    else for (const { where, clinicianName, entry } of items) {
      plan.problems.push({ where, problem: `"${entry.name}" of ${clinicianName} is in ${items.length} rows that do not agree` });
    }
  }
  return plan;
}

/* ── Writing ─────────────────────────────────────────────────────────────── */

/** Creates the planned documents, with one audit entry for the import. Returns how many there are. */
export async function runImport(plan: ImportPlan): Promise<number> {
  const added: any[] = [];
  const gphcExpiry: any[] = [];
  try {
    for (const { clinicianId, entry, expiryDate, status, existing } of plan.add) {
      const fields = {
        clinician: clinicianId, catalogueId: entry._id, docName: entry.name, docKey: entry._id, status, expiryDate, noFileOnRecord: true,
        uploadedBy: "import", approvedAt: new Date().toISOString(), notes: `Imported from the compliance tracker on ${ukDay()}`,
      };
      const doc = existing
        ? await (ClinicianComplianceDoc as any).findByIdAndUpdate(existing._id, fields, { new: true })
        : await (ClinicianComplianceDoc as any).create(fields);
      added.push({ docId: doc._id, clinicianId, document: entry.name, status, expiryDate });
      const change = await applyGphcExpiry(clinicianId, entry);
      if (change) gphcExpiry.push({ clinicianId, ...change });
    }
  } finally {
    // Also after a failure: what was written before it stays, and the next run goes on from there.
    if (added.length) {
      for (const id of new Set(added.map((a) => a.clinicianId))) await recalcCompliancePercentage(id);
      await logAudit(null, "IMPORT_COMPLIANCE_TRACKER", "ClinicianComplianceDoc", {
        detail: `Imported ${added.length} documents from the compliance tracker, with no file on record`,
        before: null,
        after: { saved: added.length, documents: added, ...(gphcExpiry.length && { gphcExpiry }) },
      });
    }
  }
  return added.length;
}
