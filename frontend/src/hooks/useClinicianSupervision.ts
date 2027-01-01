import { useMutation, useQuery, useQueryClient, UseMutationResult, UseQueryResult } from "@tanstack/react-query";
import { clinicianService } from "../services/api";
import { QK } from "../lib/queryKeys";

type Fields = Record<string, unknown>;

/** The sessions of a clinician, without their notes. */
export const useClinicianSupervision = (id: string): UseQueryResult<any, Error> =>
  useQuery({
    queryKey: QK.CLINICIAN_SUPERVISION(id),
    queryFn:  () => clinicianService.getSupervisions(id).then((r) => r.data),
    enabled:  !!id,
  });

/** One session with its notes. The server logs each opening, so it is asked for only when someone opens it. */
export const useSupervisionSession = (clinicianId: string, sessionId: string | null): UseQueryResult<any, Error> =>
  useQuery({
    queryKey: [...QK.CLINICIAN_SUPERVISION(clinicianId), sessionId],
    queryFn:  () => clinicianService.getSupervision(sessionId!).then((r) => r.data.session),
    enabled:  !!sessionId,
    refetchOnWindowFocus: false,
  });

export const useSupervisors = (enabled: boolean): UseQueryResult<{ _id: string; name: string }[], Error> =>
  useQuery({
    queryKey: QK.TRAINING("supervisors"),
    queryFn:  () => clinicianService.getSupervisors().then((r) => r.data.supervisors),
    enabled,
  });

/** A change to a session; the list and an open session are read again after it. */
function useSessionChange<T>(clinicianId: string, change: (input: T) => Promise<{ data: any }>): UseMutationResult<any, Error, T> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: T) => change(input).then((r) => r.data),
    onSuccess:  () => {
      qc.invalidateQueries({ queryKey: QK.TRAINING() });
      return qc.invalidateQueries({ queryKey: QK.CLINICIAN_SUPERVISION(clinicianId) });
    },
  });
}

export const useAddSession = (clinicianId: string) =>
  useSessionChange<Fields>(clinicianId, (data) => clinicianService.addSupervision(clinicianId, data));
export const useUpdateSession = (clinicianId: string) =>
  useSessionChange<{ sessionId: string; data: Fields }>(clinicianId, ({ sessionId, data }) => clinicianService.updateSupervision(sessionId, data));
export const useSetSessionStatus = (clinicianId: string) =>
  useSessionChange<{ sessionId: string; data: Fields }>(clinicianId, ({ sessionId, data }) => clinicianService.setSupervisionStatus(sessionId, data));
export const useSetSessionRag = (clinicianId: string) =>
  useSessionChange<{ sessionId: string; data: Fields }>(clinicianId, ({ sessionId, data }) => clinicianService.setSupervisionRag(sessionId, data));
export const useSaveReflection = (clinicianId: string) =>
  useSessionChange<{ sessionId: string; text: string; submit: boolean; file?: File | null }>(clinicianId, ({ sessionId, ...data }) => clinicianService.saveReflection(sessionId, data));
export const useDeleteSession = (clinicianId: string) =>
  useSessionChange<string>(clinicianId, (sessionId) => clinicianService.deleteSupervision(sessionId));
