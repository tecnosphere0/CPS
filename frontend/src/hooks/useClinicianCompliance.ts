import { useMutation, useQuery, useQueryClient, UseQueryResult, UseMutationResult } from "@tanstack/react-query";
import { clinicianService } from "../services/api";
import { QK } from "../lib/queryKeys";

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
  useComplianceMutation<{ docId: string; expiryDate: string | null }>(id, ({ docId, expiryDate }) =>
    clinicianService.approveComplianceDoc(id, docId, expiryDate));

export const useRejectClinicianDoc = (id: string) =>
  useComplianceMutation<{ docId: string; reason: string }>(id, ({ docId, reason }) => clinicianService.rejectComplianceDoc(id, docId, reason));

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
  useComplianceMutation<{ docId: string; certificateId: string; expiryDate: string | null }>(id, ({ docId, certificateId, expiryDate }) =>
    clinicianService.approveCertificate(id, docId, certificateId, expiryDate));

export const useRejectCertificate = (id: string) =>
  useComplianceMutation<{ docId: string; certificateId: string; reason: string }>(id, ({ docId, certificateId, reason }) =>
    clinicianService.rejectCertificate(id, docId, certificateId, reason));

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
