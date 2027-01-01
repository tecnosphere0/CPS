/**
 * controllers/rotaGapController.ts — Module 05 ROT 07 to ROT 11: the Rota Gap Tracker, the Cover Tracker, the
 * cover gap dashboard, the clinicians who can fill a gap, and the job that finds gaps.
 * The roles are checked by the routes (config/rotaConfig ROTA_ROLES); every input is validated there.
 */
import { Request, Response } from "express";
import { EXPERIENCE_OPTIONS } from "../config/rotaConfig.js";
import { fail, ok, replyHandler } from "../lib/apiReply.js";
import { cronHandler } from "../lib/cronHandler.js";
import { coverFigures } from "../lib/coverFigures.js";
import { addDays, addMonths, londonToday, startsIn, startsWithin } from "../lib/dateOnly.js";
import { cliniciansForGap } from "../lib/gapClinicians.js";
import { editablePractices, refusePractice } from "../lib/rotaAccess.js";
import { logAudit } from "../middleware/auditLogger.js";
import CoverRequest from "../models/CoverRequest.js";
import Gap from "../models/Gap.js";
import { runDailyGapDetection } from "../services/rotaGapService.js";

/** The last day of "the next 14 days", "the next 2 months" and so on. */
const windowEnd = (from: string, window: string): string => {
  const n = Number.parseInt(window, 10);
  if (window.endsWith("m")) return addMonths(from, n);
  return addDays(from, window.endsWith("w") ? n * 7 : n);
};

/** GET /api/v1/rota/gaps?window= — ROT 08. `days` is the older way to say how far ahead. */
export const getGapTracker = replyHandler(async (req: Request, res: Response) => {
  const { window, days, ops_manager, reason } = req.query as any;
  const from = londonToday();
  const to = window ? windowEnd(from, window) : addDays(from, days || 14);
  const all = await Gap.findOpen({ from, to });
  const gaps = all.filter((g) =>
    (!reason || g.reason === reason) && (!ops_manager || (g.responsible_ops_manager || "unassigned") === ops_manager));

  const own = await editablePractices(req, gaps.map((g) => g.practice_id));
  const requests = await CoverRequest.forGaps(gaps.map((g) => g.id));
  const rows = gaps.map((g) => {
    const { hours } = startsIn(g.date, g.start_time);
    const within_48h = startsWithin(48, g.date, g.start_time);
    const request = requests.get(g.id);
    return {
      // What the booking of cover is sent with: the id of the gap's shift, or of the gap when it has no shift.
      id: g.shift_id || g.id,
      gap_id: g.id, shift_id: g.shift_id, base_pattern_id: g.base_pattern_id, date: g.date, shift_date: g.date, start_time: g.start_time, end_time: g.end_time, hours: g.hours,
      practice_id: g.practice_id, practice_name: g.practice_name, client_id: g.client_id, client_name: g.client_name,
      clinical_system: g.clinical_system, service_code: g.service_code, status: "gap",
      reason: g.reason, clinician_name: g.clinician_id ? g.clinician_name || "Clinician" : null,
      urgency_band: g.urgency_band, hours_until: hours, within_48h,
      urgency: startsWithin(24, g.date, g.start_time) ? "critical" : within_48h ? "urgent" : "normal",
      responsible_ops_manager: g.responsible_ops_manager, responsible_ops_manager_name: g.responsible_ops_manager_name,
      cover_request: request ? { id: request.id, status: request.status, email_sent_at: request.email_sent_at, experience_options: request.experience_options } : null,
      can_edit: own.has(g.practice_id),
    };
  });

  const months = new Map<string, { month: string; total: number; hours: number }>();
  for (const g of rows) {
    const month = g.date.slice(0, 7);
    const sum = months.get(month) || { month, total: 0, hours: 0 };
    months.set(month, { month, total: sum.total + 1, hours: Math.round((sum.hours + (g.hours || 0)) * 100) / 100 });
  }
  const inBand = (band: string) => rows.filter((g) => g.urgency_band === band).length;
  const managers = new Map(all.filter((g) => g.responsible_ops_manager).map((g) => [g.responsible_ops_manager, g.responsible_ops_manager_name]));
  return ok(res, {
    from, to, total: rows.length,
    urgent: rows.filter((g) => g.within_48h).length,
    critical: rows.filter((g) => g.urgency === "critical").length,
    by_band: { red: inBand("red"), amber: inBand("amber"), yellow: inBand("yellow"), grey: inBand("grey") },
    by_month: [...months.values()],
    ops_managers: [...managers].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
    gaps: rows,
  });
});

/** GET /api/v1/rota/cover-requests?status= — ROT 09, for shifts from today on. */
export const getCoverTracker = replyHandler(async (req: Request, res: Response) => {
  const status = String(req.query.status || "open");
  const found = await CoverRequest.find({ status: status === "all" ? undefined : status, from: londonToday() });
  const own = await editablePractices(req, found.map((r) => r.practice_id));
  const requests = found.map((r) => {
    const { hours, over } = startsIn(r.date, r.start_time, r.end_time);
    return { ...r, hours_until: hours, unfilled_alert: r.status === "open" && !over && startsWithin(24, r.date, r.start_time), can_edit: own.has(r.practice_id) };
  });
  return ok(res, {
    status, total: requests.length, alerts: requests.filter((r) => r.unfilled_alert).length,
    experience_choices: EXPERIENCE_OPTIONS, requests,
  });
});

/** PATCH /api/v1/cover/:id/experience — the experience the cover needs (ROT 07). */
export const setExperienceOptions = replyHandler(async (req: Request, res: Response) => {
  const before: any = await CoverRequest.findById(String(req.params.id));
  if (!before) return fail(res, 404, "Cover request not found");
  if (await refusePractice(req, res, before.practice_id)) return;
  const after = await CoverRequest.setExperience(before.id, req.body.experience_options);
  await logAudit(req as any, "UPDATE_COVER_REQUEST", "CoverRequest", {
    resourceId: before.id, detail: "Experience options of the cover request changed",
    before: { cover_request: before }, after: { cover_request: after },
  });
  return ok(res, after, "Experience options saved");
});

/** GET /api/v1/rota/cover-dashboard?window=|month=&year=&ops_manager= — ROT 10. */
export const getCoverDashboard = replyHandler(async (req: Request, res: Response) => {
  const { window, month, year, ops_manager } = req.query as any;
  if (month) {
    const from = `${year}-${String(month).padStart(2, "0")}-01`;
    return ok(res, await coverFigures(from, addDays(addMonths(from, 1), -1), ops_manager));
  }
  const from = londonToday();
  return ok(res, await coverFigures(from, addDays(windowEnd(from, window || "1m"), -1), ops_manager));
});

/** GET /api/v1/rota/gaps/:id/clinicians — ROT 11: who can fill the gap, from the cover search of Module 03. */
export const getGapClinicians = replyHandler(async (req: Request, res: Response) => {
  const gap: any = await Gap.findByIdOrShiftId(String(req.params.id));
  if (!gap) return fail(res, 404, "Gap not found");
  if (await refusePractice(req, res, gap.practice_id)) return;
  const clinicians = await cliniciansForGap(gap, req.query as any);
  return ok(res, { clinicians, total: clinicians.length });
});

/** GET or POST /api/v1/rota/cron/gaps — ROT 07, called by the scheduler with CRON_SECRET. */
export const gapDetectionCron = cronHandler(() => runDailyGapDetection());
