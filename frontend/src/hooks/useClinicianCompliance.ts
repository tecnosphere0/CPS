import { keepPreviousData, useMutation, useQuery, useQueryClient, UseQueryResult, UseMutationResult } from "@tanstack/react-query";
import { clinicianService } from "../services/api";
import { QK } from "../lib/queryKeys";
import type { BulkDraft, PlannedRow } from "../lib/complianceBulk";
import { activeFilters, NO_FILTERS, type ComplianceFilters } from "../lib/complianceOverview";

export interface ComplianceData {
  [key: string]: any;
}

export interface ComplianceGroupData {
  [key: string]: any;
}

export const useClinicianCompliance = (id: string): UseQueryResult<any, Error> =>
  useQuery<any, Error>({
    queryKey: QK.CLINICIAN_COMPLIANCE(id),
    queryFn:  () => clinicianService.getCompliance(id).then((r: { data: any }) => r.data),
    enabled:  !!id,
  });

/** A change to a document changes the percentage as well, which the clinician list also shows. */
const useComplianceMutation = <V>(id: string, mutationFn: (v: V) => Promise<{ data: any }>): UseMutationResult<any, Error, V> => {
  const qc = useQueryClient();
  return useMutation<any, Error, V>({
    mutationFn: (v) => mutationFn(v).then((r) => r.data),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: QK.CLINICIAN_COMPLIANCE(id) });
      qc.invalidateQueries({ queryKey: ["clinician", id, "compliance-groups"] });
      qc.invalidateQueries({ queryKey: QK.CLINICIANS });
    },
  });
};

/** Saves a document, with a file when there is one. Without a docId it is a new document. */
export const useSaveClinicianDoc = (id: string) =>
  useComplianceMutation<{ docId?: string | null; file?: File | null; data: Record<string, unknown> }>(id, ({ docId, file, data }) =>
    file ? clinicianService.uploadComplianceDocument(id, docId || "new", file, data) : clinicianService.upsertComplianceDoc(id, docId || "new", data));

export const useApproveClinicianDoc = (id: string) =>
  useComplianceMutation<{ docId: string; version: string; expiryDate: string | null }>(id, ({ docId, version, expiryDate }) =>
    clinicianService.approveComplianceDoc(id, docId, version, expiryDate));

export const useRejectClinicianDoc = (id: string) =>
  useComplianceMutation<{ docId: string; version: string; reason: string }>(id, ({ docId, version, reason }) =>
    clinicianService.rejectComplianceDoc(id, docId, version, reason));

/* ── Overview, expiry view and report (CMP 09), and the uploads to review ── */
interface Named { _id: string; name: string }
export interface ComplianceListRow {
  _id: string; fullName: string; clinicianType: string; opsLeadName: string; percentage: number; required: number; valid: number;
  /** Only when the list is filtered by a document. */
  document?: { name: string; status: string; expiring: boolean; expiryDate: string | null };
}
export interface ReportRow extends ComplianceListRow { shortfalls: Array<{ document: string; status: string; expiryDate: string | null }> }
export interface ComplianceReport {
  asOf: string; filters: Record<string, string | null>; overallPercentage: number;
  totalClinicians: number; fullyCompliantCount: number; notCompliantCount: number; fullyCompliant: ReportRow[]; notCompliant: ReportRow[];
}
interface AboutClinician { clinicianId: string; clinicianName: string; clinicianType: string; opsLeadName: string; document: string; expiryDate: string | null }
export interface ExpiringDocument extends AboutClinician { catalogueId: string; daysLeft: number }
export interface WaitingDocument extends AboutClinician { docId: string; certificate: string | null; uploadedAt: string }

export const useComplianceFilterOptions = () =>
  useQuery<{ opsManagers: Named[]; clients: Named[]; clinicianTypes: string[]; documents: Named[] }, Error>({
    queryKey: QK.COMPLIANCE_FILTERS,
    queryFn:  () => clinicianService.getComplianceFilters().then((r) => r.data),
  });

/** What is on screen stays there while the answer for other filters is on its way. */
const useFiltered = <T>(key: (filters: object) => readonly unknown[], fetch: (filters: Partial<ComplianceFilters>) => Promise<{ data: any }>, pick: (data: any) => T, filters: ComplianceFilters) => {
  const set = activeFilters(filters);
  return useQuery<T, Error>({ queryKey: key(set), queryFn: () => fetch(set).then((r) => pick(r.data)), placeholderData: keepPreviousData });
};

export const useComplianceList = (filters: ComplianceFilters) =>
  useFiltered<ComplianceListRow[]>(QK.COMPLIANCE_LIST, clinicianService.getComplianceList, (d) => d.clinicians, filters);
export const useComplianceExpiry = (filters: ComplianceFilters) =>
  useFiltered<Array<{ key: string; documents: ExpiringDocument[] }>>(QK.COMPLIANCE_EXPIRY, clinicianService.getComplianceExpiry, (d) => d.bands, filters);
export const useComplianceReport = (filters: ComplianceFilters) =>
  useFiltered<ComplianceReport>(QK.COMPLIANCE_REPORT, clinicianService.getComplianceReport, (d) => d, filters);
export const useReviewQueue = (filters: ComplianceFilters) =>
  useFiltered<WaitingDocument[]>(QK.COMPLIANCE_REVIEW_QUEUE, clinicianService.getReviewQueue, (d) => d.documents, filters);

/* ── Bulk upload (CMP 03) and the chase list (CMP 12) ── */
/** The current clinicians, each with their percentage. */
export const useComplianceClinicians = () => useComplianceList(NO_FILTERS);

export interface ChasedDocument {
  docId: string; catalogueId: string; document: string; status: string; expiryDate: string | null;
  clinicianId: string; clinicianName: string; clinicianType: string; opsLeadName: string;
}

export const useComplianceChaseList = (): UseQueryResult<ChasedDocument[], Error> =>
  useQuery<ChasedDocument[], Error>({
    queryKey: QK.COMPLIANCE_CHASE_LIST,
    queryFn:  () => clinicianService.getComplianceChaseList().then((r: { data: any }) => r.data.documents),
  });

export const usePreviewBulkUpload = () =>
  useMutation<{ ready: boolean; rows: PlannedRow[] }, Error, BulkDraft[]>({
    mutationFn: (drafts) => clinicianService.previewBulkUpload(drafts).then((r) => r.data),
  });

export const useSaveBulkUpload = () => {
  const qc = useQueryClient();
  return useMutation<{ saved: number; clinicians: number }, Error, BulkDraft[]>({
    mutationFn: (drafts) => clinicianService.saveBulkUpload(drafts).then((r) => r.data),
    // Covers the clinicians, their documents and the chase list: their keys all start with this one.
    onSuccess: () => qc.invalidateQueries({ queryKey: QK.CLINICIANS }),
  });
};

/* ── Certificates under a document (CMP 04) ── */
export const useCertificates = (id: string, docId?: string | null): UseQueryResult<any[], Error> =>
  useQuery<any[], Error>({
    queryKey: [...QK.CLINICIAN_COMPLIANCE(id), docId, "certificates"],
    queryFn:  () => clinicianService.getCertificates(id, docId!).then((r: { data: any }) => r.data.certificates),
    enabled:  !!id && !!docId,
  });

export const useSaveCertificate = (id: string) =>
  useComplianceMutation<{ entry: { _id: string; name: string; docId?: string | null }; certificateId?: string | null; file: File; data: Record<string, unknown> }>(
    id, async ({ entry, certificateId, file, data }) => {
      // The certificates are kept under the clinician's document, which the first one creates.
      const docId = entry.docId
        ?? (await clinicianService.upsertComplianceDoc(id, "new", { docKey: entry._id, docName: entry.name })).data.doc._id;
      return clinicianService.uploadCertificate(id, docId, certificateId ?? null, file, data);
    });

export const useApproveCertificate = (id: string) =>
  useComplianceMutation<{ docId: string; certificateId: string; version: string; expiryDate: string | null }>(id, ({ docId, certificateId, version, expiryDate }) =>
    clinicianService.approveCertificate(id, docId, certificateId, version, expiryDate));

export const useRejectCertificate = (id: string) =>
  useComplianceMutation<{ docId: string; certificateId: string; version: string; reason: string }>(id, ({ docId, certificateId, version, reason }) =>
    clinicianService.rejectCertificate(id, docId, certificateId, version, reason));

export const useClinicianComplianceGroups = (id: string): UseQueryResult<any, Error> =>
  useQuery<any, Error>({
    queryKey: ["clinician", id, "compliance-groups"],
    queryFn:  () =>
      clinicianService.getClinicianComplianceGroups(id).then((r: { data: any }) => r.data),
    enabled: !!id,
  });

export const useAssignComplianceGroups = (id: string): UseMutationResult<any, Error, { groupIds: string[] }> => {
  const qc = useQueryClient();
  return useMutation<unknown, Error, { groupIds: string[] }>({
    mutationFn: ({ groupIds }) =>
      clinicianService.assignComplianceGroups(id, groupIds).then((r: { data: any }) => r.data),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["clinician", id, "compliance-groups"] });
      qc.invalidateQueries({ queryKey: QK.CLINICIAN_COMPLIANCE(id) });
    },
  });
};
