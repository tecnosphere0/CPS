import { apiClient } from "./client";
import { AxiosResponse } from "axios";

const base = "/v1/rota";

export const rotaService = {
  generateRota: (month: number | string, year: number | string): Promise<AxiosResponse> => apiClient.post(`${base}/generate`, { month, year }),
  getMonthlyRota: (month: number | string, year: number | string): Promise<AxiosResponse> => apiClient.get(base, { params: { month, year } }),
  getPractices: (): Promise<AxiosResponse> => apiClient.get(`${base}/practices`),
  getClinicians: (): Promise<AxiosResponse> => apiClient.get(`${base}/clinicians`),
  getRotaGaps: (): Promise<AxiosResponse> => apiClient.get(`${base}/gaps`),
  sendRotaToClients: (month: number | string, year: number | string): Promise<AxiosResponse> => apiClient.post(`${base}/send-to-clients`, { month, year }),

  getMyRota: (params: Record<string, unknown> = {}): Promise<AxiosResponse> => apiClient.get(`${base}/my`, { params }),
  getMyRotaAll: (): Promise<AxiosResponse> => apiClient.get(`${base}/my`, { params: { scope: "all" } }),
  getMyTimesheet: (params: Record<string, unknown> = {}): Promise<AxiosResponse> => apiClient.get(`${base}/timesheet/my`, { params }),
  getMyTimesheetAll: (): Promise<AxiosResponse> => apiClient.get(`${base}/timesheet/my`, { params: { scope: "all" } }),
  updateTimesheetEntry: (entryId: string | number, data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.put(`${base}/timesheet/entry/${entryId}`, data),
  upsertTimesheetEntryForShift: (shiftId: string | number, data: Record<string, unknown>): Promise<AxiosResponse> =>
    apiClient.put(`${base}/timesheet/shift/${shiftId}`, data),
  submitTimesheet: (timesheetId: string | number): Promise<AxiosResponse> => apiClient.post(`${base}/timesheet/${timesheetId}/submit`),

  getPendingTimesheets: (): Promise<AxiosResponse> => apiClient.get(`${base}/timesheets/pending`),
  getClinicianTimesheet: (clinicianId: string | number, month: number | string, year: number | string): Promise<AxiosResponse> =>
    apiClient.get(`${base}/timesheets/clinician/${clinicianId}`, { params: { month, year } }),
  getTimesheetDetail: (id: string | number): Promise<AxiosResponse> => apiClient.get(`${base}/timesheets/${id}/detail`),
  approveTimesheet: (id: string | number): Promise<AxiosResponse> => apiClient.post(`${base}/timesheets/${id}/approve`),
  rejectTimesheet: (id: string | number, reason: string): Promise<AxiosResponse> => apiClient.post(`${base}/timesheets/${id}/reject`, { rejection_reason: reason }),

  // ── Grid & diary ──────────────────────────────────────────────────────────
  getRotaGrid: (month: number | string, year: number | string, params: Record<string, unknown> = {}): Promise<AxiosResponse> =>
    apiClient.get(base, { params: { month, year, ...params } }),

  getClinicianRota: (clinicianId: string | number, month: number | string, year: number | string, params: Record<string, unknown> = {}): Promise<AxiosResponse> =>
    apiClient.get(`${base}/clinician/${clinicianId}`, {
      params: { month, year, ...params },
    }),

  getRotaById: (id: string | number): Promise<AxiosResponse> => apiClient.get(`${base}/shift/${id}`),

  // ── Shift CRUD ────────────────────────────────────────────────────────────
  createShift: (data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.post(`${base}/shift`, data),
  createBulkShifts: (data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.post(`${base}/bulk`, data),

  updateShift: (id: string | number, data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.patch(`${base}/shift/${id}`, data),

  updateShiftStatus: (id: string | number, data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.patch(`${base}/shift/${id}`, data),

  deleteShift: (id: string | number): Promise<AxiosResponse> => apiClient.delete(`${base}/shift/${id}`),

  // ── Generate ──────────────────────────────────────────────────────────────
  generateMonthlyRota: (month: number | string, year: number | string): Promise<AxiosResponse> =>
    apiClient.post(`${base}/generate`, { month, year }),

  // ── Gaps ──────────────────────────────────────────────────────────────────
  getGapReport: (days: number = 14): Promise<AxiosResponse> =>
    apiClient.get(`${base}/gaps`, { params: { days } }),

  // ── Cover ─────────────────────────────────────────────────────────────────
  assignCover: (data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.post(`${base}/cover`, data),

  getCoverRequests: (params: Record<string, unknown> = {}): Promise<AxiosResponse> =>
    apiClient.get(`${base}/cover-requests`, { params }),

  // ── Compliance / restriction checks ──────────────────────────────────────
  checkRestrictedClinician: (clinicianId: string | number, practiceId: string | number): Promise<AxiosResponse> =>
    apiClient.get(`${base}/checks/restricted`, {
      params: { clinicianId, practiceId },
    }),

  checkMandatoryCompliance: (clinicianId: string | number): Promise<AxiosResponse> =>
    apiClient.get(`${base}/checks/compliance`, { params: { clinicianId } }),

  // ── Gap tracker, cover tracker and cover gap dashboard (ROT 08 to ROT 11) ─
  getGapTracker: (params: Record<string, unknown>): Promise<AxiosResponse> => apiClient.get(`${base}/gaps`, { params }),
  getCoverTracker: (params: Record<string, unknown>): Promise<AxiosResponse> => apiClient.get(`${base}/cover-requests`, { params }),
  getCoverDashboard: (params: Record<string, unknown>): Promise<AxiosResponse> => apiClient.get(`${base}/cover-dashboard`, { params }),
  getGapClinicians: (gapId: string, params: Record<string, unknown>): Promise<AxiosResponse> => apiClient.get(`${base}/gaps/${gapId}/clinicians`, { params }),
  setCoverStatus: (coverRequestId: string, status: string): Promise<AxiosResponse> => apiClient.put(`/v1/cover/${coverRequestId}/status`, { status }),
  setExperienceOptions: (coverRequestId: string, experience_options: string[]): Promise<AxiosResponse> =>
    apiClient.patch(`/v1/cover/${coverRequestId}/experience`, { experience_options }),

  // ── Daily breakdown (ROT 02) ──────────────────────────────────────────────
  getDailyBreakdown: (date: string): Promise<AxiosResponse> => apiClient.get(`${base}/daily-breakdown`, { params: { date } }),

  // ── Confirm and send (ROT 03) ─────────────────────────────────────────────
  getMonthStatus: (month: number, year: number): Promise<AxiosResponse> => apiClient.get(`${base}/month-status`, { params: { month, year } }),
  confirmRota: (data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.post(`${base}/confirmations`, data),
  confirmClientShifts: (data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.post(`${base}/confirm-shifts`, data),
  getRotaSettings: (): Promise<AxiosResponse> => apiClient.get(`${base}/settings`),
  saveRotaSettings: (send_day: number | null): Promise<AxiosResponse> => apiClient.put(`${base}/settings`, { send_day }),

  // ── Send rota to client ───────────────────────────────────────────────────
  sendRotaToClient: (clientId: string | number, data: Record<string, unknown>): Promise<AxiosResponse> =>
    apiClient.post(`${base}/send/${clientId}`, data),
};

export default rotaService;
