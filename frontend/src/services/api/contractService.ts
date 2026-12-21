import apiClient from "./client";
import { AxiosResponse } from "axios";

/**
 * services/api/contractService.ts — Module 04 (Contract Management) API client.
 * Thin Axios wrapper over the Step 2 /api/contracts endpoints. All access control
 * (A-pt13 RBAC, ops ownership) is enforced server-side; the UI mirrors it for display.
 */
const base = "/contracts";

export const contractService = {
  /* ── Contracts (CON 01) ─────────────────────────────── */
  getAll:  (params: Record<string, unknown> = {}): Promise<AxiosResponse> => apiClient.get(base, { params }),
  getById: (id: string | number): Promise<AxiosResponse> => apiClient.get(`${base}/${id}`),
  create:  (data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.post(base, data),
  update:  (id: string | number, data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.put(`${base}/${id}`, data),
  delete:  (id: string | number): Promise<AxiosResponse> => apiClient.delete(`${base}/${id}`),

  /* ── Documents (CON 02) ─────────────────────────────── */
  getDocuments: (id: string | number): Promise<AxiosResponse> => apiClient.get(`${base}/${id}/documents`),
  addDocument:  (id: string | number, data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.post(`${base}/${id}/documents`, data),
  logDocumentAccess: (id: string | number, docRef: string, data: Record<string, unknown> = {}): Promise<AxiosResponse> =>
    apiClient.post(`${base}/${id}/documents/${docRef}/access`, data),

  /* ── Adjustments (CON 06) ───────────────────────────── */
  getAdjustments: (id: string | number): Promise<AxiosResponse> => apiClient.get(`${base}/${id}/adjustments`),
  addAdjustment:  (id: string | number, data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.post(`${base}/${id}/adjustments`, data),

  /* ── Required skills (CON 07) ───────────────────────── */
  getRequiredSkills: (id: string | number): Promise<AxiosResponse> => apiClient.get(`${base}/${id}/required-skills`),
  setRequiredSkills: (id: string | number, data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.put(`${base}/${id}/required-skills`, data),

  /* ── Suitable clinicians (CON 08 — route only, matching is a later module) ── */
  getSuitableClinicians: (id: string | number): Promise<AxiosResponse> => apiClient.get(`${base}/${id}/suitable-clinicians`),

  /* ── Renewal approval (CON 04 — director/super_admin, renewing status only) ── */
  approveRenewal: (id: string | number, data: Record<string, unknown> = {}): Promise<AxiosResponse> =>
    apiClient.post(`${base}/${id}/renewal/approve`, data),
};

export default contractService;
