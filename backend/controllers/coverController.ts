import { Request, Response, NextFunction } from "express";
import { fail, ok, replyHandler } from "../lib/apiReply.js";
import { auditGapChange } from "../lib/gapAudit.js";
import { refusePractice, userIdOf } from "../lib/rotaAccess.js";
import { logAudit } from "../middleware/auditLogger.js";
import { bookCover } from "./rotaController.js";
import CoverRequest from "../models/CoverRequest.js";
import Gap, { UNFILLED_STATUSES } from "../models/Gap.js";
import Shift from "../models/Shift.js";
import { GAP_REASONS } from "../config/rotaConfig.js";
import { recordGap } from "../lib/rotaGaps.js";
import { raiseUrgentCover } from "../services/rotaGapService.js";
import { hoursFromTimes } from "../lib/shiftHours.js";
import { isUuid } from "../lib/clinicianLink.js";

export const getOpenCoverRequests = replyHandler(async (_req: Request, res: Response, next: NextFunction) => {
  const requests = await CoverRequest.getOpen();
  return ok(res, requests);
});

export const createCoverRequest = replyHandler(async (req: Request, res: Response, next: NextFunction) => {
  // A request always belongs to a gap (one request per gap): the gap of the given shift, or a new one.
  const body = req.body || {};
  let slot: any = { ...body, practice_id: body.practice_id || body.surgery_id };
  if (body.shift_id) {
    slot = isUuid(body.shift_id) ? await Shift.findById(body.shift_id) : null;
    if (!slot) return fail(res, 404, "Shift not found");
  } else if (!slot.practice_id || !slot.date) {
    return fail(res, 400, "shift_id, or practice_id and date, are required");
  } else {
    slot.hours = hoursFromTimes(slot.start_time, slot.end_time);
  }
  if (await refusePractice(req, res, slot.practice_id)) return;
  const known: any = body.shift_id ? await Gap.findByIdOrShiftId(slot.id) : null;
  if (body.shift_id && !UNFILLED_STATUSES.includes(slot.status)) return fail(res, 409, "Shift is not a gap");
  if (known && (await Gap.hasCover(known.id))) return fail(res, 409, "This gap already has cover");
  // Why someone on leave or sick is away is known from the shift; only for a gap can the reason be given.
  const reason = ["annual_leave", "sick"].includes(slot.status) ? null : GAP_REASONS.find((r) => r === body.reason) || null;
  const gap: any = await auditGapChange(req, [known?.id], slot.id || null, () => recordGap(slot, reason));
  const { request, created } = await CoverRequest.createForGap(gap.id, {
    raised_by: userIdOf(req),
  });
  const audit = (action: string, before: any, after: any) =>
    logAudit(req as any, action, "CoverRequest", {
      resourceId: request!.id, detail: `Cover request for gap ${gap.id}`,
      before: before && { cover_request: before }, after: { cover_request: after },
    });
  if (created) {
    await audit("CREATE_COVER_REQUEST", null, request);
    await raiseUrgentCover([gap.id]);
    return ok(res, request, "Cover request created", 201);
  }
  if (await CoverRequest.reopenForGap(gap.id)) {
    const reopened = await CoverRequest.findByGapId(gap.id);
    await audit("UPDATE_COVER_REQUEST", request, reopened);
    await raiseUrgentCover([gap.id]);
    return ok(res, reopened, "Cover request opened again");
  }
  return ok(res, request, "This gap already has a cover request");
});

/** Fills the request by booking the cover shift, the same way as POST /api/v1/rota/cover. */
export const assignCoverRequest = replyHandler(async (req: Request, res: Response) => {
  const request: any = await CoverRequest.findById(String(req.params.id));
  if (!request) return fail(res, 404, "Cover request not found");
  const { clinician_id, assigned_to, service_code, booking_status } = req.body;
  return bookCover(req, res, { gap_id: request.gap_id, clinician_id: clinician_id || assigned_to, service_code, booking_status });
});

/** Close a request that is not needed, or open it again. It is filled by booking the cover, not here. */
export const updateCoverStatus = replyHandler(async (req: Request, res: Response) => {
  const before: any = await CoverRequest.findById(String(req.params.id));
  if (!before) return fail(res, 404, "Cover request not found");
  if (await refusePractice(req, res, before.practice_id)) return;
  const { status } = req.body;
  if (status === "cancelled" && (await Gap.hasCover(before.gap_id))) return fail(res, 409, "Cover is booked for this request. Cancel that shift first");
  if (status === "open" && before.status !== "open" && !(await CoverRequest.reopenForGap(before.gap_id))) {
    return fail(res, 409, "Somebody works this shift, or it was cancelled, so it needs no cover");
  }
  const updated = status === "open" ? await CoverRequest.findById(before.id) : await CoverRequest.updateStatus(before.id, status);
  await logAudit(req as any, "UPDATE_COVER_REQUEST", "CoverRequest", {
    resourceId: before.id, detail: `Cover request status set to ${status}`,
    before: { cover_request: before }, after: { cover_request: updated },
  });
  if (status === "open") await raiseUrgentCover([before.gap_id]);
  return ok(res, updated, "Cover request status updated");
});
