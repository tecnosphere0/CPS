import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { trainingService } from "../services/api";
import { QK } from "../lib/queryKeys";

/** The figures and lists of Module 07. Every change of a session, an alert, a resource or CPPE makes all of them old. */
export const useTracker = () => useQuery({ queryKey: QK.TRAINING("tracker"), queryFn: trainingService.tracker });
export const useSessionList = (filter: Record<string, string | number>) =>
  useQuery({ queryKey: QK.TRAINING("sessions", filter), queryFn: () => trainingService.sessions(filter), placeholderData: keepPreviousData });
export const useMissedLog = (filter: Record<string, string>) =>
  useQuery({ queryKey: QK.TRAINING("missed-log", filter), queryFn: () => trainingService.missedLog(filter), placeholderData: keepPreviousData });
export const useCompetencies = () => useQuery({ queryKey: QK.TRAINING("competencies"), queryFn: () => trainingService.competencies().then((r) => r.competencies) });
export const useFramework = (clinicianId?: string) =>
  useQuery({ queryKey: QK.TRAINING("framework", { clinicianId: clinicianId ?? "" }), queryFn: () => trainingService.framework(clinicianId!), enabled: !!clinicianId });
export const useAlerts = () => useQuery({ queryKey: QK.TRAINING("mhra"), queryFn: () => trainingService.alerts().then((r) => r.alerts) });
export const useAcknowledgements = (alertId: string) =>
  useQuery({ queryKey: QK.TRAINING("mhra", { alertId }), queryFn: () => trainingService.acknowledgements(alertId).then((r) => r.acknowledgements) });
export const useResources = () => useQuery({ queryKey: QK.TRAINING("resources"), queryFn: () => trainingService.resources().then((r) => r.resources) });
export const useCppeList = (filter: Record<string, string> = {}) =>
  useQuery({ queryKey: QK.TRAINING("cppe", filter), queryFn: () => trainingService.cppe(filter), placeholderData: keepPreviousData });

export const useCppeSettings = () => useQuery({ queryKey: QK.TRAINING("cppe-settings"), queryFn: () => trainingService.cppeSettings().then((r) => r.settings) });

/** A change; the lists are read again after it, and with a clinician their sessions too. */
export function useTrainingChange<T = void>(change: (input: T) => Promise<any>, clinicianId?: string) {
  const qc = useQueryClient();
  return useMutation<any, Error, T>({
    mutationFn: change,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QK.TRAINING() });
      if (clinicianId) qc.invalidateQueries({ queryKey: QK.CLINICIAN_SUPERVISION(clinicianId) });
    },
  });
}

/**
 * The form of a session. The server logs each reading of it, so it has its own key: it is read when someone opens it,
 * and a saved form comes back with the answer instead of being read again.
 */
export function useSessionForm(sessionId: string, open: boolean) {
  const qc = useQueryClient();
  const key = ["supervision-form", sessionId];
  const query = useQuery({ queryKey: key, queryFn: () => trainingService.form(sessionId).then((r) => r.form), enabled: open, staleTime: Infinity, gcTime: 0 });
  return { ...query, keep: (form: any) => qc.setQueryData(key, form) };
}
