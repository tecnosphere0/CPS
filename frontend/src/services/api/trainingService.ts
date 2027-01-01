import type { AxiosResponse } from "axios";
import apiClient from "./client";
import { openThroughLink } from "./clinicianService";

/** Training and supervision across all clinicians (Module 07). What belongs to one clinician's tabs is in clinicianService. */
const base = "/v1/training";

const only = (values: object) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== "" && value !== undefined && value !== null));
const read = <T = any>(path: string, params: object = {}): Promise<T> => apiClient.get(`${base}${path}`, { params: only(params) }).then((r) => r.data);
const answer = <T = any>(request: Promise<AxiosResponse>): Promise<T> => request.then((r) => r.data);
const withFile = (file: File, fields: Record<string, string> = {}): FormData => {
  const body = new FormData();
  Object.entries(fields).forEach(([name, value]) => body.append(name, value));
  body.append("file", file);
  return body;
};

export const trainingService = {
  /* ── Supervision (TRN 01, TRN 05, TRN 08) ── */
  tracker:       () => read("/supervision-tracker"),
  sessions:      (filter: object) => read<{ sessions: any[]; total: number }>("/supervisions", filter),
  missedLog:     (filter: object) => read<{ entries: any[]; total: number }>("/missed-log", filter),
  setRebooking:  (sessionId: string, rebookedSessionId: string | null) => answer(apiClient.put(`${base}/missed-log/${sessionId}/rebooking`, { rebookedSessionId })),
  addOriginal:   (sessionId: string, file: File) => answer(apiClient.post(`${base}/supervisions/${sessionId}/documents`, withFile(file))),
  archiveOriginal: (sessionId: string, documentId: string) => answer(apiClient.patch(`${base}/supervisions/${sessionId}/documents/${documentId}/archive`, {})),

  /* ── The monthly form (TRN 03) ── */
  startForm: (sessionId: string) => answer(apiClient.post(`${base}/supervisions/${sessionId}/form`, {})),
  form:      (sessionId: string) => read(`/supervisions/${sessionId}/form`),
  saveForm:  (sessionId: string, data: object) => answer(apiClient.put(`${base}/supervisions/${sessionId}/form`, data)),

  /* ── Competencies (TRN 04) ── */
  competencies:     () => read<{ competencies: any[] }>("/competencies"),
  saveCompetency:   ({ _id, ...data }: { _id?: string; name: string; group: string; active: boolean }) =>
    answer(_id ? apiClient.put(`${base}/competencies/${_id}`, data) : apiClient.post(`${base}/competencies`, data)),
  deleteCompetency: (id: string) => answer(apiClient.delete(`${base}/competencies/${id}`)),
  framework:        (clinicianId: string) => read(`/clinicians/${clinicianId}/competencies`),
  setCompetency:    (clinicianId: string, competencyId: string, data: object) => answer(apiClient.put(`${base}/clinicians/${clinicianId}/competencies/${competencyId}`, data)),
  requestFramework: (clinicianId: string) => answer(apiClient.post(`${base}/clinicians/${clinicianId}/competency-framework`, {})),
  saveSelfAssessment: (clinicianId: string, data: object) => answer(apiClient.put(`${base}/clinicians/${clinicianId}/competency-framework`, data)),
  reviewFramework:  (clinicianId: string) => answer(apiClient.post(`${base}/clinicians/${clinicianId}/competency-framework/review`, {})),

  /* ── MHRA alerts (TRN 06) ── */
  alerts:           () => read<{ alerts: any[] }>("/mhra-alerts"),
  createAlert:      (file: File, data: { title: string; alertDate: string }) => answer(apiClient.post(`${base}/mhra-alerts`, withFile(file, data))),
  updateAlert:      (id: string, data: { title: string; alertDate: string }) => answer(apiClient.put(`${base}/mhra-alerts/${id}`, data)),
  deleteAlert:      (id: string) => answer(apiClient.delete(`${base}/mhra-alerts/${id}`)),
  acknowledgements: (id: string) => read<{ acknowledgements: any[] }>(`/mhra-alerts/${id}/acknowledgements`),
  acknowledge:      (id: string) => answer(apiClient.post(`${base}/mhra-alerts/${id}/acknowledge`, {})),
  openAlert:        (id: string) => openThroughLink(`${base}/mhra-alerts/${id}/file-link`),

  /* ── Resources (TRN 07) ── */
  resources:      () => read<{ resources: any[] }>("/resources"),
  createResource: (file: File, data: { title: string; category: string }) => answer(apiClient.post(`${base}/resources`, withFile(file, data))),
  updateResource: (id: string, data: { title: string; category: string }) => answer(apiClient.put(`${base}/resources/${id}`, data)),
  replaceResource: (id: string, file: File) => answer(apiClient.post(`${base}/resources/${id}/versions`, withFile(file))),
  deleteResource: (id: string) => answer(apiClient.delete(`${base}/resources/${id}`)),
  openResource:   (id: string, version?: number) => openThroughLink(`${base}/resources/${id}/file-link`, version ? { version } : {}),

  /* ── CPPE (TRN 10) ── */
  cppe: (filter: object = {}) => read<{ records: any[]; total: number; summary: any }>("/cppe", filter),
  cppeSettings:     () => read<{ settings: { maxDays: number; courseMonths: number } }>("/cppe/settings"),
  saveCppeSettings: (data: { maxDays: number; courseMonths: number }) => answer(apiClient.put(`${base}/cppe/settings`, data)),
};
