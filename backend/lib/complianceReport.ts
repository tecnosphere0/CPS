/**
 * lib/complianceReport.ts: the compliance list, the report and the expiry view (CMP 09), the uploads that wait for a
 * review (CMP 02) and the chase list (CMP 12). All are about the clinicians the user may see, narrowed by the same
 * filters, and use the rules of lib/clinicianCompliance.ts.
 */
import { query } from "../config/db.js";
import Clinician from "../models/Clinician.js";
import User from "../models/User.js";
import { COMPLIANCE_EXPIRY_BANDS } from "../config/clinicianConfig.js";
import { CATALOGUE_CLINICIAN_TYPES } from "../config/complianceCatalogue.js";
import { complianceRole, isOwnStaff } from "./complianceAccess.js";
import {
  activeCatalogue, daysUntil, documentState, documentsByClinician, evaluateCompliance, isCurrentClinician, percentageOf, requiredDocuments, statusOn, ukDay,
} from "./clinicianCompliance.js";
import { currentClients, type NamedRecord } from "./clinicianClients.js";

export interface ComplianceFilters { opsManager?: string; client?: string; clinicianType?: string; document?: string; search?: string }

const lower = (value: any): string => String(value ?? "").toLowerCase();
const LAST = "9999-12-31";
const byDateThenName = (a: any, b: any): number =>
  (a.expiryDate ?? LAST).localeCompare(b.expiryDate ?? LAST) || String(a.clinicianName).localeCompare(String(b.clinicianName));

/** The current clinicians this user may see, narrowed by the filters. */
async function visibleClinicians(user: any, { opsManager, client, clinicianType, search }: ComplianceFilters = {}) {
  const today = ukDay();
  const [clinicians, users, clientsOf] = await Promise.all([(Clinician as any).find({}).lean(), (User as any).find({}).lean(), currentClients(today)]);
  const names = new Map<string, string>(users.map((u: any) => [String(u._id), u.fullName || u.name || ""]));
  return clinicians
    .filter((c: any) => isCurrentClinician(c, today))
    .filter((c: any) => complianceRole(user) !== "ops_manager" || isOwnStaff(c, user))
    .map((c: any) => {
      const clients = new Map<string, NamedRecord>();
      for (const person of [c._id, c.user]) for (const found of clientsOf.get(String(person)) ?? []) clients.set(found._id, found);
      return {
        _id: c._id, fullName: c.fullName, clinicianType: c.clinicianType,
        opsLead: c.opsLead ?? null, opsLeadName: names.get(String(c.opsLead)) ?? "", clients: [...clients.values()],
      };
    })
    .filter((c: any) => !opsManager || String(c.opsLead ?? "") === opsManager)
    .filter((c: any) => !client || c.clients.some((x: NamedRecord) => x._id === client))
    .filter((c: any) => !clinicianType || lower(c.clinicianType) === lower(clinicianType))
    .filter((c: any) => !search || lower(c.fullName).includes(lower(search)))
    .sort((a: any, b: any) => String(a.fullName).localeCompare(String(b.fullName)));
}

/** What the filters can be set to: only what occurs among the clinicians this user may see. */
export async function filterOptions(user: any) {
  const [clinicians, catalogue] = await Promise.all([visibleClinicians(user), activeCatalogue()]);
  const [opsManagers, clients] = [new Map<string, string>(), new Map<string, string>()];
  for (const c of clinicians) {
    if (c.opsLead && c.opsLeadName) opsManagers.set(String(c.opsLead), c.opsLeadName);
    for (const { _id, name } of c.clients) clients.set(_id, name);
  }
  const sorted = (map: Map<string, string>): NamedRecord[] => [...map].map(([_id, name]) => ({ _id, name })).sort((a, b) => a.name.localeCompare(b.name));
  return {
    opsManagers: sorted(opsManagers), clients: sorted(clients),
    clinicianTypes: [...CATALOGUE_CLINICIAN_TYPES], documents: catalogue.map(({ _id, name }) => ({ _id, name })),
  };
}

/** The clinicians with their documents. With a document in the filters: those who must hold it. */
async function withDocuments(user: any, filters: ComplianceFilters) {
  const [clinicians, docsOf, catalogue] = await Promise.all([visibleClinicians(user, filters), documentsByClinician(), activeCatalogue()]);
  const entry = filters.document ? catalogue.find((e) => e._id === filters.document) ?? null : undefined;
  return {
    catalogue, entry,
    rows: clinicians
      .filter((c: any) => entry === undefined || (entry !== null && requiredDocuments([entry], c.clinicianType).length > 0))
      .map((clinician: any) => ({ clinician, docs: docsOf.get(String(clinician._id)) ?? [] })),
  };
}
const withoutClients = ({ clients, ...clinician }: any) => clinician;

/** The list: the percentage of each clinician and, with a document in the filters, the state of that document. */
export async function complianceList(user: any, filters: ComplianceFilters) {
  const { catalogue, entry, rows } = await withDocuments(user, filters);
  return rows.map(({ clinician, docs }: any) => {
    const { percentage, required, valid } = evaluateCompliance(clinician.clinicianType, docs, catalogue);
    const row = { ...withoutClients(clinician), percentage, required, valid };
    if (!entry) return row;
    const { status, expiring, current } = documentState(entry, docs);
    return { ...row, document: { name: entry.name, status, expiring, expiryDate: current?.expiryDate ?? null } };
  });
}

/**
 * The report (section 10 pt5, pt11): who is fully compliant, who is not and why, and the overall percentage. With a
 * document in the filters it is about that document only.
 */
export async function complianceReport(user: any, filters: ComplianceFilters) {
  const [{ catalogue, entry, rows }, options] = await Promise.all([withDocuments(user, filters), filterOptions(user)]);
  const results = rows.map(({ clinician, docs }: any) =>
    ({ ...withoutClients(clinician), ...evaluateCompliance(clinician.clinicianType, docs, entry ? [entry] : catalogue) }));
  const sum = (field: string): number => results.reduce((n: number, r: any) => n + r[field], 0);
  const fullyCompliant = results.filter((r: any) => !r.shortfalls.length);
  const notCompliant = results.filter((r: any) => r.shortfalls.length);
  const nameIn = (list: NamedRecord[], id?: string) => id && (list.find((x) => x._id === id)?.name ?? "Unknown");
  return {
    asOf: ukDay(),
    filters: {
      opsManager: nameIn(options.opsManagers, filters.opsManager) || null, client: nameIn(options.clients, filters.client) || null,
      clinicianType: filters.clinicianType || null, document: nameIn(options.documents, filters.document) || null, search: filters.search || null,
    },
    overallPercentage: results.length ? percentageOf(sum("valid"), sum("required")) : 0,
    totalClinicians: results.length, fullyCompliantCount: fullyCompliant.length, notCompliantCount: notCompliant.length,
    fullyCompliant, notCompliant,
  };
}
export type ComplianceReport = Awaited<ReturnType<typeof complianceReport>>;

/** The expiry view (section 10 pt11): the documents that have expired or expire within 30 days, in bands. */
export async function expiryBands(user: any, filters: ComplianceFilters) {
  const today = ukDay();
  const [clinicians, docsOf, catalogue] = await Promise.all([visibleClinicians(user, filters), documentsByClinician(), activeCatalogue()]);
  const bands = COMPLIANCE_EXPIRY_BANDS.map((band) => ({ ...band, documents: [] as any[] }));
  for (const c of clinicians) {
    for (const entry of catalogue) {
      if (filters.document && entry._id !== filters.document) continue;
      const { current, status } = documentState(entry, docsOf.get(String(c._id)) ?? [], today);
      if (!current?.expiryDate || !["approved", "expired"].includes(status)) continue;
      const daysLeft = daysUntil(current.expiryDate, today);
      bands.find((b) => daysLeft >= b.from && daysLeft <= b.to)?.documents.push({
        clinicianId: c._id, clinicianName: c.fullName, clinicianType: c.clinicianType, opsLeadName: c.opsLeadName,
        catalogueId: entry._id, document: entry.name, status, expiryDate: current.expiryDate, daysLeft,
      });
    }
  }
  return bands.map(({ key, documents }) => ({ key, documents: documents.sort(byDateThenName) }));
}

/** The uploads that wait for a decision (section 7, Review screen), the longest wait first. */
export async function reviewQueue(user: any, filters: ComplianceFilters) {
  const { rows } = await query(
    `SELECT d.id, d.clinician_id, d.catalogue_id, COALESCE(c.name, d.doc_name) AS document, NULL AS certificate, d.uploaded_at, d.created_at, to_char(d.expiry_date, 'YYYY-MM-DD') AS expiry_date
       FROM clinician_compliance_docs d LEFT JOIN compliance_catalogue c ON c.id = d.catalogue_id
      WHERE d.status = 'uploaded' AND NOT EXISTS (SELECT 1 FROM compliance_certificates t WHERE t.document_id = d.id)
     UNION ALL
     SELECT d.id, d.clinician_id, d.catalogue_id, COALESCE(c.name, d.doc_name), t.name, t.uploaded_at, t.created_at, to_char(t.expiry_date, 'YYYY-MM-DD')
       FROM compliance_certificates t JOIN clinician_compliance_docs d ON d.id = t.document_id LEFT JOIN compliance_catalogue c ON c.id = d.catalogue_id
      WHERE t.status = 'uploaded'`);
  const clinicians = new Map<string, any>((await visibleClinicians(user, filters)).map((c: any) => [String(c._id), c]));
  return rows
    .filter((r: any) => clinicians.has(r.clinician_id) && (!filters.document || r.catalogue_id === filters.document))
    .map((r: any) => {
      const c = clinicians.get(r.clinician_id);
      return {
        docId: r.id, document: r.document, certificate: r.certificate, uploadedAt: new Date(r.uploaded_at ?? r.created_at).toISOString(), expiryDate: r.expiry_date,
        clinicianId: c._id, clinicianName: c.fullName, clinicianType: c.clinicianType, opsLeadName: c.opsLeadName,
      };
    })
    .sort((a: any, b: any) => a.uploadedAt.localeCompare(b.uploadedAt));
}

/**
 * The documents with "no file on record", soonest expiry first. One whose file has since been approved as another
 * upload is no longer chased.
 */
export async function chaseList(user: any, filters: ComplianceFilters) {
  const [clinicians, docsOf] = await Promise.all([visibleClinicians(user, filters), documentsByClinician()]);
  return clinicians.flatMap((c: any) => {
    const docs = docsOf.get(String(c._id)) ?? [];
    const hasFile = (doc: any) => docs.some((d) => d.fileUrl && d.catalogueId === doc.catalogueId && statusOn(d) === "approved");
    return docs.filter((d) => d.noFileOnRecord && !hasFile(d) && (!filters.document || d.catalogueId === filters.document)).map((d) => ({
      docId: d._id, catalogueId: d.catalogueId, document: d.docName, status: statusOn(d), expiryDate: d.expiryDate,
      clinicianId: c._id, clinicianName: c.fullName, clinicianType: c.clinicianType, opsLeadName: c.opsLeadName,
    }));
  }).sort(byDateThenName);
}
