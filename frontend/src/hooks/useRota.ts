import { useMutation, useQuery, useQueryClient, QueryClient, UseQueryResult, UseMutationResult, keepPreviousData } from "@tanstack/react-query";
import { rotaService } from "../services/api/rotaService";
import { QK } from "../lib/queryKeys";

/* ─── Query Key Helpers ──────────────────────────────────────────────────── */
const keyRotaList = (params: any) => (QK.ROTA_LIST ? QK.ROTA_LIST(params) : ["rota", "list", params]);
const keyRota = (id: string | number) => (QK.ROTA ? QK.ROTA(id) : ["rota", "shift", id]);
const keyCompliance = (id: string | number) => ["rota", "compliance", id];
const keyRestricted = (clinicianId: string | number, practiceId: string | number) => ["rota", "restricted", clinicianId, practiceId];
const unwrap = (response: any) => response.data?.data ?? response.data;

/** What is on screen is out of date when somebody else changed it first: the server then answers 404 or 409. */
const refreshAfterConflict = (qc: QueryClient, err: any) => {
  if ([404, 409].includes(err?.response?.status)) qc.invalidateQueries({ queryKey: ["rota"] });
};

/** Gaps and cover also change without this user: by the job, by approved leave and by other people. */
const GAPS_STALE_AFTER = 1000 * 30;

export interface RotaParams {
  month?: number | string;
  year?: number | string;
  [key: string]: any;
}

export interface RotaShift {
  id?: string | number;
  [key: string]: any;
}

export interface TimesheetEntry {
  id?: string | number;
  [key: string]: any;
}

/* ─── Queries ────────────────────────────────────────────────────────────── */

export const useRotaList = (params: RotaParams = {}): UseQueryResult<any, Error> =>
  useQuery({
    placeholderData: keepPreviousData,
    queryKey: keyRotaList(params),
    queryFn: () => {
      const { month, year, ...rest } = params || {};
      // @ts-ignore
      return rotaService.getRotaGrid(month, year, rest).then((r: any) => r.data);
    },
  });

export const useMonthlyRota = (month: number | string, year: number | string): UseQueryResult<any, Error> =>
  useQuery({
    placeholderData: keepPreviousData,
    queryKey: ["rota", "monthly", month, year],
    queryFn: () => rotaService.getMonthlyRota(month, year).then(unwrap),
    enabled: !!month && !!year,
  });

/** Practices to pick from in the shift form: every role that edits the rota may read this list. */
export const useRotaPractices = (): UseQueryResult<any[], Error> =>
  useQuery({
    queryKey: ["rota", "practices"],
    queryFn: () => rotaService.getPractices().then(unwrap),
    staleTime: 1000 * 60 * 5,
  });

/** Clinicians to pick from, by name: every role that views the rota may read this list. */
export const useRotaClinicians = (): UseQueryResult<any[], Error> =>
  useQuery({
    queryKey: ["rota", "clinicians"],
    queryFn: () => rotaService.getClinicians().then(unwrap),
    staleTime: 1000 * 60 * 5,
  });

export const useRotaGaps = (): UseQueryResult<any, Error> =>
  useQuery({
    queryKey: ["rota", "gaps"],
    queryFn: () => rotaService.getRotaGaps().then(unwrap),
  });

export const useMyRotaAll = (): UseQueryResult<any, Error> =>
  useQuery({
    queryKey: ["myRota", "all"],
    queryFn: () => rotaService.getMyRotaAll().then(unwrap),
    staleTime: 1000 * 60 * 2,
  });

export const useMyRota = (month?: number | string | null, year?: number | string | null, options: any = {}): UseQueryResult<any, Error> => {
  const scopeAll = options.scope === "all" || month == null || year == null;
  return useQuery({
    placeholderData: keepPreviousData,
    queryKey: scopeAll ? ["myRota", "all"] : ["myRota", month, year],
    queryFn: () =>
      scopeAll
        ? rotaService.getMyRotaAll().then(unwrap)
        : rotaService.getMyRota({ month, year }).then(unwrap),
    enabled: scopeAll ? true : !!month && !!year,
    ...options,
  });
};

export const useMyTimesheetAll = (): UseQueryResult<any, Error> =>
  useQuery({
    queryKey: ["myTimesheet", "all"],
    queryFn: () => rotaService.getMyTimesheetAll().then(unwrap),
    staleTime: 1000 * 60 * 2,
  });

export const useMyTimesheet = (month?: number | string | null, year?: number | string | null, options: any = {}): UseQueryResult<any, Error> => {
  const scopeAll = options.scope === "all" || month == null || year == null;
  return useQuery({
    placeholderData: keepPreviousData,
    queryKey: scopeAll ? ["myTimesheet", "all"] : ["myTimesheet", month, year],
    queryFn: () =>
      scopeAll
        ? rotaService.getMyTimesheetAll().then(unwrap)
        : rotaService.getMyTimesheet({ month, year }).then(unwrap),
    enabled: scopeAll ? true : !!month && !!year,
    ...options,
  });
};

export const usePendingTimesheets = (): UseQueryResult<any, Error> =>
  useQuery({
    queryKey: ["pendingTimesheets"],
    queryFn: () => rotaService.getPendingTimesheets().then(unwrap),
  });

export const useTimesheetDetail = (id: string | number): UseQueryResult<any, Error> =>
  useQuery({
    queryKey: ["timesheetDetail", id],
    queryFn: () => rotaService.getTimesheetDetail(id).then(unwrap),
    enabled: !!id,
  });

export const useClinicianTimesheet = (clinicianId: string | number, month: number | string, year: number | string): UseQueryResult<any, Error> =>
  useQuery({
    placeholderData: keepPreviousData,
    queryKey: ["clinicianTimesheet", clinicianId, month, year],
    queryFn: () => rotaService.getClinicianTimesheet(clinicianId, month, year).then(unwrap),
    enabled: !!clinicianId && !!month && !!year,
  });

export const useRota = (id: string | number, options: any = {}): UseQueryResult<RotaShift, Error> =>
  useQuery<RotaShift, Error>({
    queryKey: keyRota(id),
    queryFn: () => rotaService.getRotaById(id).then((r: any) => r.data),
    enabled: !!id,
    ...options,
  });

export const useClinicianRota = (clinicianId: string | number, month: number | string, year: number | string, params: any = {}): UseQueryResult<any, Error> =>
  useQuery({
    placeholderData: keepPreviousData,
    queryKey: ["rota", "clinician", clinicianId, { month, year, ...params }],
    queryFn: () =>
      rotaService.getClinicianRota(clinicianId, month, year, params).then((r: any) => r.data),
    enabled: !!clinicianId && !!month && !!year,
  });

export const useGapReport = (days: number = 14): UseQueryResult<any, Error> =>
  useQuery({
    queryKey: QK.ROTA_GAPS ? QK.ROTA_GAPS({ days }) : ["rota", "gaps", { days }],
    queryFn: () => rotaService.getGapReport(days).then((r: any) => r.data),
  });

/* ─── Gaps and cover (ROT 08 to ROT 11) ──────────────────────────────────── */

export type GapWindow = "14d" | "28d" | "2m" | "3m" | "6m";
export type CoverWindow = "1m" | "6w" | "2m" | "3m";

export interface RotaGap {
  /** What the booking of cover is sent with: the id of the gap's shift, or of the gap when it has no shift. */
  id: string;
  gap_id: string;
  shift_id: string | null;
  date: string;
  start_time: string | null;
  end_time: string | null;
  hours: number | null;
  practice_id: string;
  practice_name: string | null;
  client_id: string | null;
  client_name: string | null;
  clinical_system: string | null;
  reason: "approved_leave" | "sick" | "vacancy";
  /** Who is off; null for a vacancy. */
  clinician_name: string | null;
  urgency_band: "red" | "amber" | "yellow" | "grey";
  hours_until: number;
  within_48h: boolean;
  urgency: "critical" | "urgent" | "normal";
  responsible_ops_manager: string | null;
  responsible_ops_manager_name: string;
  /** Null for a gap that somebody raised by hand, without a shift or a base pattern. */
  base_pattern_id?: string | null;
  cover_request: { id: string; status: string; email_sent_at: string | null; experience_options: string[] } | null;
  /** False for an ops manager on a client of somebody else. */
  can_edit: boolean;
}

export interface GapTracker {
  from: string; to: string; total: number;
  /** Within 48 hours, and within 24 hours. */
  urgent: number; critical: number;
  by_band: Record<RotaGap["urgency_band"], number>;
  by_month: { month: string; total: number; hours: number }[];
  ops_managers: { id: string; name: string }[];
  gaps: RotaGap[];
}

export const useGapTracker = (params: { window: GapWindow; ops_manager?: string; reason?: string }, options: any = {}): UseQueryResult<GapTracker, Error> =>
  useQuery<GapTracker, Error>({
    placeholderData: keepPreviousData,
    queryKey: ["rota", "gaps", params],
    queryFn: () => rotaService.getGapTracker(params).then(unwrap),
    staleTime: GAPS_STALE_AFTER,
    ...options,
  });

export interface CoverRequestRow {
  id: string; gap_id: string; shift_id: string | null; base_pattern_id?: string | null; status: string;
  raised_at: string; email_sent_at: string | null; experience_options: string[];
  date: string; start_time: string | null; end_time: string | null; hours_needed: number | null;
  practice_id: string; practice_name: string | null; clinical_system: string | null; reason: RotaGap["reason"];
  responsible_ops_manager_name: string;
  hours_until: number;
  /** ROT 09: still open 24 hours before the shift. */
  unfilled_alert: boolean;
  filled_by_name: string | null; filled_at: string | null;
  can_edit: boolean;
}

export interface CoverTracker { status: string; total: number; alerts: number; experience_choices: string[]; requests: CoverRequestRow[] }

/** Requests for shifts from today on; status is open, filled, cancelled or all. */
export const useCoverTracker = (params: { status?: string } = {}, options: any = {}): UseQueryResult<CoverTracker, Error> =>
  useQuery<CoverTracker, Error>({
    placeholderData: keepPreviousData,
    queryKey: ["rota", "cover-requests", "tracker", params],
    queryFn: () => rotaService.getCoverTracker(params).then(unwrap),
    staleTime: GAPS_STALE_AFTER,
    ...options,
  });

export const useSetExperienceOptions = (options: any = {}): UseMutationResult<any, Error, { id: string; experience_options: string[] }> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, experience_options }) => rotaService.setExperienceOptions(id, experience_options).then(unwrap),
    onSuccess: (...args: any[]) => {
      qc.invalidateQueries({ queryKey: ["rota", "cover-requests"] });
      options.onSuccess?.(...args);
    },
    onError: options.onError,
  });
};

/** Closes a cover request that is not needed any more, or opens it again. */
export const useSetCoverStatus = (options: any = {}): UseMutationResult<any, Error, { id: string; status: "open" | "cancelled" }> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status }) => rotaService.setCoverStatus(id, status).then((r: any) => r.data),
    onSuccess: (...args: any[]) => {
      qc.invalidateQueries({ queryKey: ["rota"] });
      options.onSuccess?.(...args);
    },
    onError: (err: Error, vars: any, ctx: any) => {
      refreshAfterConflict(qc, err);
      options.onError?.(err, vars, ctx);
    },
  });
};

export interface CoverFigures {
  hours_needed: number; hours_filled: number; hours_not_filled: number;
  /** Null when no hours are needed. */
  percent_covered: number | null; percent_not_covered: number | null;
  slots: number; slots_filled: number; open_gaps: number;
  /** Part of hours_not_filled: slots of a month for which no rota has been generated yet. */
  hours_not_generated: number;
}

export interface CoverDashboard extends CoverFigures {
  from: string; to: string;
  by_ops_manager: (CoverFigures & { id: string | null; name: string })[];
  by_reason: Record<RotaGap["reason"], { gaps: number; hours: number }>;
  ops_managers: { id: string; name: string }[];
}

/** `ops_manager` is an id or "unassigned". A month and year take the place of the window. */
export const useCoverDashboard = (params: { window?: CoverWindow; month?: number; year?: number; ops_manager?: string }): UseQueryResult<CoverDashboard, Error> =>
  useQuery({
    placeholderData: keepPreviousData,
    queryKey: ["rota", "cover-dashboard", params],
    queryFn: () => rotaService.getCoverDashboard(params).then(unwrap),
    staleTime: GAPS_STALE_AFTER,
  });

export interface GapClinician {
  id: string; fullName: string; clinicianType: string;
  /** False when the pre-start checklist is incomplete: the booking can only be saved as provisional. */
  can_confirm: boolean; missing: string[];
  worked_here_before: boolean;
}

export interface GapClinicianFilters { available_only?: boolean; system?: string; type?: string; cppe?: string; workstream?: string; competency?: string }

/** Clinicians who can cover the gap. Restricted clinicians and people who work or are off at that time are left out. */
export const useGapClinicians = (
  gapId: string | null, filters: GapClinicianFilters
): UseQueryResult<{ clinicians: GapClinician[]; total: number }, Error> =>
  useQuery({
    placeholderData: keepPreviousData,
    queryKey: ["rota", "gap-clinicians", gapId, filters],
    queryFn: () => rotaService.getGapClinicians(gapId!, filters as Record<string, unknown>).then(unwrap),
    enabled: !!gapId,
  });

/* ─── Daily breakdown (ROT 02) ───────────────────────────────────────────── */

export interface Absence { clinician_id: string; clinician_name: string; practices: { id: string; name: string | null }[] }
export interface DailyBreakdown {
  date: string;
  counts: { annual_leave: number; sick: number; cppe_training: number };
  annual_leave: Absence[]; sick: Absence[]; cppe_training: Absence[];
}

export const useDailyBreakdown = (date: string, options: any = {}): UseQueryResult<DailyBreakdown, Error> =>
  useQuery<DailyBreakdown, Error>({
    placeholderData: keepPreviousData,
    queryKey: ["rota", "daily-breakdown", date],
    queryFn: () => rotaService.getDailyBreakdown(date).then(unwrap),
    ...options,
  });

/* ─── Confirm and send (ROT 03) ──────────────────────────────────────────── */

export interface MonthClient {
  client_id: string; client_type: "PCN" | "Practice"; client_name: string;
  shifts: number; provisional_shifts: number;
  workforce_confirmed_at: string | null; workforce_confirmed_by_name: string | null;
  ops_confirmed_at: string | null; ops_confirmed_by_name: string | null;
  /** That side confirmed, but the rota was changed after it: it has to confirm again. */
  workforce_changed_since: boolean; ops_changed_since: boolean;
  is_confirmed: boolean;
  responsible_ops_manager_name: string;
  has_contacts: boolean;
  /** Only for the roles that send. */
  contact_emails?: string[];
  /** Newest first. */
  sends: { id: string; sent_at: string; sent_by_name: string | null; sent_by_type: "user" | "job"; recipient_emails?: string[]; is_update: boolean;
    /** Pending while it is being sent; unconfirmed when nobody knows whether the client has it. */
    delivery_status?: "pending" | "sent" | "unconfirmed" }[];
  /** Null when it is not known what the client was sent. */
  changed_since_send: boolean | null;
  can_edit: boolean;
}

export interface MonthStatus {
  month: number; year: number;
  /** The day of each month on which the rota of the next month is sent. */
  send_day: number | null;
  /** The day the job sends this month's rota; null when no send day is set, or when that date had passed when it was. */
  send_date: string | null;
  clients: MonthClient[];
}

export const useMonthStatus = (month: number, year: number): UseQueryResult<MonthStatus, Error> =>
  useQuery({
    placeholderData: keepPreviousData,
    queryKey: ["rota", "month-status", month, year],
    queryFn: () => rotaService.getMonthStatus(month, year).then(unwrap),
  });

/** `by` is only for a super_admin, who says whether they confirm for "ops" or "workforce". */
export const useConfirmRota = (options: any = {}): UseMutationResult<any, Error, { client_id: string; month: number; year: number; by?: "ops" | "workforce" }> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data) => rotaService.confirmRota(data).then((r: any) => r.data),
    onSuccess: (...args: any[]) => {
      qc.invalidateQueries({ queryKey: ["rota"] });
      options.onSuccess?.(...args);
    },
    onError: options.onError,
  });
};

export interface ConfirmShiftsResult {
  confirmed: number;
  not_confirmed: { shift_id: string; date: string; clinician_id: string; clinician_name: string | null; practice_name: string | null; reason: string }[];
}

/** Confirms the provisional shifts of a client's month; each one is checked as when it is confirmed by itself. */
export const useConfirmClientShifts = (options: any = {}): UseMutationResult<{ message?: string; data: ConfirmShiftsResult }, Error, { client_id: string; month: number; year: number }> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data) => rotaService.confirmClientShifts(data).then((r: any) => r.data),
    onSuccess: (...args: any[]) => {
      qc.invalidateQueries({ queryKey: ["rota"] });
      options.onSuccess?.(...args);
    },
    onError: options.onError,
  });
};

export const useRotaSettings = (options: any = {}): UseQueryResult<{ send_day: number | null }, Error> =>
  useQuery<{ send_day: number | null }, Error>({ queryKey: ["rota", "settings"], queryFn: () => rotaService.getRotaSettings().then(unwrap), ...options });

export const useSaveRotaSettings = (options: any = {}): UseMutationResult<any, Error, number | null> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (sendDay: number | null) => rotaService.saveRotaSettings(sendDay).then((r: any) => r.data),
    onSuccess: (...args: any[]) => {
      qc.invalidateQueries({ queryKey: ["rota"] });
      options.onSuccess?.(...args);
    },
    onError: options.onError,
  });
};

export const useCoverRequests = (params: any = {}): UseQueryResult<any, Error> =>
  useQuery({
    placeholderData: keepPreviousData,
    queryKey: QK.ROTA_COVER_REQUESTS
      ? QK.ROTA_COVER_REQUESTS(params)
      : ["rota", "cover-requests", params],
    queryFn: () => rotaService.getCoverRequests(params).then((r: any) => r.data),
  });

export const useComplianceCheck = (clinicianId: string | number, options: any = {}): UseQueryResult<any, Error> =>
  useQuery({
    queryKey: keyCompliance(clinicianId),
    queryFn: () =>
      rotaService.checkMandatoryCompliance(clinicianId).then((r: any) => r.data),
    enabled: !!clinicianId && (options.enabled ?? false),
    staleTime: 1000 * 60 * 2, // 2 min — compliance status changes infrequently
    ...options,
  });

export const useRestrictedClinicianCheck = (clinicianId: string | number, practiceId: string | number, options: any = {}): UseQueryResult<any, Error> =>
  useQuery({
    queryKey: keyRestricted(clinicianId, practiceId),
    queryFn: () =>
      rotaService.checkRestrictedClinician(clinicianId, practiceId).then((r: any) => r.data),
    enabled: !!clinicianId && !!practiceId && (options.enabled ?? false),
    staleTime: 1000 * 60 * 5, // 5 min
    ...options,
  });

/* ─── Mutations ──────────────────────────────────────────────────────────── */

export const useCreateRota = (options: any = {}): UseMutationResult<any, Error, any> => {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: (data: any) => rotaService.createShift(data).then((r: any) => r.data),
    onSuccess: (result: any, vars: any, ctx: any) => {
      qc.invalidateQueries({ queryKey: ["rota"] });
      options.onSuccess?.(result, vars, ctx);
    },
    onError: (err: Error, vars: any, ctx: any) => {
      options.onError?.(err, vars, ctx);
    },
  });
};

export const useCreateBulkRota = (options: any = {}): UseMutationResult<any, Error, any> => {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: (data: any) => rotaService.createBulkShifts(data).then((r: any) => r.data),
    onSuccess: (result: any, vars: any, ctx: any) => {
      qc.invalidateQueries({ queryKey: ["rota"] });
      options.onSuccess?.(result, vars, ctx);
    },
    onError: (err: Error, vars: any, ctx: any) => {
      options.onError?.(err, vars, ctx);
    },
  });
};

export const useUpdateRota = (options: any = {}): UseMutationResult<any, Error, { id: string | number; data: any }> => {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }: { id: string | number; data: any }) =>
      rotaService.updateShift(id, data).then((r: any) => r.data),
    onSuccess: (result: any, { id }: { id: string | number }, ctx: any) => {
      qc.setQueryData(keyRota(id), result);
      qc.invalidateQueries({ queryKey: keyRota(id) });
      qc.invalidateQueries({ queryKey: ["rota"] });
      options.onSuccess?.(result, { id }, ctx);
    },
    onError: (err: Error, vars: any, ctx: any) => {
      refreshAfterConflict(qc, err);
      options.onError?.(err, vars, ctx);
    },
  });
};

export const useUpdateShiftStatus = (options: any = {}): UseMutationResult<any, Error, { id: string | number; status: string }> => {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: ({ id, status }: { id: string | number; status: string }) =>
      rotaService.updateShiftStatus(id, { status }).then((r: any) => r.data),
    onSuccess: (result: any, { id }: { id: string | number }, ctx: any) => {
      qc.setQueryData(keyRota(id), result);
      qc.invalidateQueries({ queryKey: ["rota"] });
      options.onSuccess?.(result, { id }, ctx);
    },
    onError: (err: Error, vars: any, ctx: any) => {
      options.onError?.(err, vars, ctx);
    },
  });
};

export const useDeleteRota = (options: any = {}): UseMutationResult<any, Error, string | number> => {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: (id: string | number) => rotaService.deleteShift(id).then((r: any) => r.data),
    onSuccess: (_result: any, id: string | number, ctx: any) => {
      qc.removeQueries({ queryKey: keyRota(id) });
      qc.invalidateQueries({ queryKey: ["rota"] });
      options.onSuccess?.(_result, id, ctx);
    },
    onError: (err: Error, vars: any, ctx: any) => {
      refreshAfterConflict(qc, err);
      options.onError?.(err, vars, ctx);
    },
  });
};

export const useAssignCover = (options: any = {}): UseMutationResult<any, Error, any> => {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: (data: any) => rotaService.assignCover(data).then((r: any) => r.data),
    onSuccess: (result: any, vars: any, ctx: any) => {
      qc.invalidateQueries({ queryKey: ["rota"] });
      options.onSuccess?.(result, vars, ctx);
    },
    onError: (err: Error, vars: any, ctx: any) => {
      refreshAfterConflict(qc, err);
      options.onError?.(err, vars, ctx);
    },
  });
};

export const useAssignCoverToShift = (options: any = {}): UseMutationResult<any, Error, { gapShiftId: string | number; clinicianId: string | number; [key: string]: any }> => {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: ({ gapShiftId, clinicianId, ...rest }: { gapShiftId: string | number; clinicianId: string | number; [key: string]: any }) =>
      rotaService
        .assignCover({ original_gap_id: gapShiftId, clinician_id: clinicianId, is_cover: true, ...rest })
        .then((r: any) => r.data),
    onSuccess: (result: any, { gapShiftId }: { gapShiftId: string | number }, ctx: any) => {
      qc.invalidateQueries({ queryKey: keyRota(gapShiftId) });
      qc.invalidateQueries({ queryKey: ["rota"] });
      options.onSuccess?.(result, { gapShiftId }, ctx);
    },
    onError: (err: Error, vars: any, ctx: any) => {
      options.onError?.(err, vars, ctx);
    },
  });
};

export const useSendRotaToClient = (options: any = {}): UseMutationResult<any, Error, { clientId: string | number; data: any }> => {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: ({ clientId, data }: { clientId: string | number; data: any }) =>
      rotaService.sendRotaToClient(clientId, data).then((r: any) => r.data),
    onSuccess: (result: any, vars: any, ctx: any) => {
      qc.invalidateQueries({ queryKey: ["rota"] });
      options.onSuccess?.(result, vars, ctx);
    },
    onError: (err: Error, vars: any, ctx: any) => {
      refreshAfterConflict(qc, err);
      options.onError?.(err, vars, ctx);
    },
  });
};

export const useGenerateRota = (options: any = {}): UseMutationResult<any, Error, { month: number | string; year: number | string }> => {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: ({ month, year }: { month: number | string; year: number | string }) =>
      rotaService.generateMonthlyRota(month, year).then((r: any) => r.data),
    onSuccess: (result: any, vars: any, ctx: any) => {
      qc.invalidateQueries({ queryKey: ["rota"] });
      options.onSuccess?.(result, vars, ctx);
    },
    onError: (err: Error, vars: any, ctx: any) => {
      options.onError?.(err, vars, ctx);
    },
  });
};

export const useSendRotaToClients = (options: any = {}): UseMutationResult<any, Error, { month: number | string; year: number | string }> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ month, year }: { month: number | string; year: number | string }) => rotaService.sendRotaToClients(month, year).then(unwrap),
    onSuccess: (result: any, vars: any, ctx: any) => {
      qc.invalidateQueries({ queryKey: ["rota"] });
      options.onSuccess?.(result, vars, ctx);
    },
    onError: options.onError,
  });
};

export const useUpsertTimesheetEntryForShift = (options: any = {}): UseMutationResult<any, Error, { shiftId: string | number; data: any }> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ shiftId, data }: { shiftId: string | number; data: any }) =>
      rotaService.upsertTimesheetEntryForShift(shiftId, data).then(unwrap),
    onSuccess: (result: any, vars: any, ctx: any) => {
      qc.invalidateQueries({ queryKey: ["myTimesheet"] });
      qc.invalidateQueries({ queryKey: ["myRota"] });
      options.onSuccess?.(result, vars, ctx);
    },
    onError: options.onError,
  });
};

export const useUpdateTimesheetEntry = (options: any = {}): UseMutationResult<any, Error, { entryId: string | number; data: any }> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ entryId, data }: { entryId: string | number; data: any }) => rotaService.updateTimesheetEntry(entryId, data).then(unwrap),
    onSuccess: (result: any, vars: any, ctx: any) => {
      qc.invalidateQueries({ queryKey: ["myTimesheet"] });
      options.onSuccess?.(result, vars, ctx);
    },
    onError: options.onError,
  });
};

export const useSubmitTimesheet = (options: any = {}): UseMutationResult<any, Error, string | number> & { isLoading: boolean } => {
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: (timesheetId: string | number) => rotaService.submitTimesheet(timesheetId).then(unwrap),
    onSuccess: (result: any, vars: any, ctx: any) => {
      qc.invalidateQueries({ queryKey: ["myTimesheet"] });
      qc.invalidateQueries({ queryKey: ["pendingTimesheets"] });
      options.onSuccess?.(result, vars, ctx);
    },
    onError: options.onError,
  });
  return { ...mutation, isLoading: mutation.isPending } as any;
};

export const useApproveTimesheetRota = (options: any = {}): UseMutationResult<any, Error, string | number> => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string | number) => rotaService.approveTimesheet(id).then(unwrap),
    onSuccess: (result: any, id: string | number, ctx: any) => {
      qc.invalidateQueries({ queryKey: ["pendingTimesheets"] });
      qc.invalidateQueries({ queryKey: ["timesheetDetail", id] });
      qc.invalidateQueries({ queryKey: ["clinicianTimesheet"] });
      options.onSuccess?.(result, id, ctx);
    },
    onError: options.onError,
  });
};

export const useRejectTimesheetRota = (options: any = {}): UseMutationResult<any, Error, { id: string | number; reason: string }> => {
  const qc = useQueryClient();
  return useMutation({
    // @ts-ignore
    mutationFn: ({ id, reason }: { id: string | number; reason: string }) => rotaService.rejectTimesheet(id, reason).then(unwrap),
    onSuccess: (result: any, { id }: { id: string | number }, ctx: any) => {
      qc.invalidateQueries({ queryKey: ["pendingTimesheets"] });
      qc.invalidateQueries({ queryKey: ["timesheetDetail", id] });
      qc.invalidateQueries({ queryKey: ["clinicianTimesheet"] });
      options.onSuccess?.(result, { id }, ctx);
    },
    onError: options.onError,
  });
};

export { useApproveTimesheetRota as useApproveTimesheet, useRejectTimesheetRota as useRejectTimesheet };



