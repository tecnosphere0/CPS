import {
  useMutation, useQuery, useQueryClient,
  UseQueryResult, UseMutationResult, keepPreviousData,
} from "@tanstack/react-query";
import { contractService } from "../services/api";
import { QK } from "../lib/queryKeys";

/** Module 04 — Contract Management TanStack Query hooks (built on the Step 2 API). */

export const useContracts = (params: Record<string, unknown> = {}): UseQueryResult<any, Error> =>
  useQuery({
    placeholderData: keepPreviousData,
    queryKey: [...QK.CONTRACTS, params],
    queryFn: () => contractService.getAll(params).then((r) => r.data),
  });

export const useContract = (id: string): UseQueryResult<any, Error> =>
  useQuery({
    enabled: Boolean(id),
    queryKey: QK.CONTRACT(id),
    queryFn: () => contractService.getById(id).then((r) => r.data),
  });

export const useCreateContract = (): UseMutationResult<any, Error, Record<string, unknown>> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data) => contractService.create(data).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: QK.CONTRACTS }),
  });
};

export const useUpdateContract = (): UseMutationResult<any, Error, { id: string; data: Record<string, unknown> }> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }) => contractService.update(id, data).then((r) => r.data),
    onSuccess: (_, { id }) => {
      qc.invalidateQueries({ queryKey: QK.CONTRACTS });
      qc.invalidateQueries({ queryKey: QK.CONTRACT(id) });
    },
  });
};

export const useDeleteContract = (): UseMutationResult<any, Error, string> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id) => contractService.delete(id).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: QK.CONTRACTS }),
  });
};

/* ── Documents (CON 02) ─────────────────────────────── */
export const useContractDocuments = (id: string): UseQueryResult<any, Error> =>
  useQuery({
    enabled: Boolean(id),
    queryKey: QK.CONTRACT_DOCUMENTS(id),
    queryFn: () => contractService.getDocuments(id).then((r) => r.data),
  });

export const useAddContractDocument = (id: string): UseMutationResult<any, Error, Record<string, unknown>> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data) => contractService.addDocument(id, data).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QK.CONTRACT_DOCUMENTS(id) });
      qc.invalidateQueries({ queryKey: QK.CONTRACT(id) });
    },
  });
};

/* ── Adjustments (CON 06) ───────────────────────────── */
export const useContractAdjustments = (id: string): UseQueryResult<any, Error> =>
  useQuery({
    enabled: Boolean(id),
    queryKey: QK.CONTRACT_ADJUSTMENTS(id),
    queryFn: () => contractService.getAdjustments(id).then((r) => r.data),
  });

export const useAddContractAdjustment = (id: string): UseMutationResult<any, Error, Record<string, unknown>> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data) => contractService.addAdjustment(id, data).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QK.CONTRACT_ADJUSTMENTS(id) });
      qc.invalidateQueries({ queryKey: QK.CONTRACT(id) });
    },
  });
};

/* ── Required skills (CON 07) ───────────────────────── */
export const useContractRequiredSkills = (id: string): UseQueryResult<any, Error> =>
  useQuery({
    enabled: Boolean(id),
    queryKey: QK.CONTRACT_SKILLS(id),
    queryFn: () => contractService.getRequiredSkills(id).then((r) => r.data),
  });

export const useSetContractRequiredSkills = (id: string): UseMutationResult<any, Error, Record<string, unknown>> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data) => contractService.setRequiredSkills(id, data).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QK.CONTRACT_SKILLS(id) });
      qc.invalidateQueries({ queryKey: QK.CONTRACT(id) });
    },
  });
};

/* ── Suitable clinicians (CON 08 — route only) ──────── */
export const useSuitableClinicians = (id: string): UseQueryResult<any, Error> =>
  useQuery({
    enabled: Boolean(id),
    queryKey: QK.CONTRACT_SUITABLE(id),
    queryFn: () => contractService.getSuitableClinicians(id).then((r) => r.data),
  });

/* ── Renewal approval (CON 04 — director/super_admin, renewing only) ── */
export const useApproveRenewal = (id: string): UseMutationResult<any, Error, Record<string, unknown>> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data = {}) => contractService.approveRenewal(id, data).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QK.CONTRACTS });
      qc.invalidateQueries({ queryKey: QK.CONTRACT(id) });
    },
  });
};
