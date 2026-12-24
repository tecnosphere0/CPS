import { Request, Response, NextFunction } from "express";
import { asyncHandler } from "../lib/asyncHandler.js";
import CoverRequest, { checkStatus } from "../models/CoverRequest.js";
import Shift from "../models/Shift.js";
import { GAP_REASONS } from "../config/rotaConfig.js";
import { recordGap } from "../lib/rotaGaps.js";
import { hoursFromTimes } from "../lib/shiftHours.js";
import { isUuid } from "../lib/clinicianLink.js";

const ok = (res: Response, data: any, message = "OK", status = 200) => res.status(status).json({ success: true, data, message });
const fail = (res: Response, status: number, message: string) => res.status(status).json({ success: false, data: null, message });

export const getOpenCoverRequests = asyncHandler(async (_req: Request, res: Response, next: NextFunction) => {
  const requests = await CoverRequest.getOpen();
  return ok(res, requests);
});

export const createCoverRequest = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  // A request always belongs to a gap (one request per gap): the gap of the given shift, or a new one.
  const body = req.body || {};
  checkStatus(body.status || "open"); // before anything is written
  let slot: any = { ...body, practice_id: body.practice_id || body.surgery_id };
  if (body.shift_id) {
    slot = isUuid(body.shift_id) ? await Shift.findById(body.shift_id) : null;
    if (!slot) return fail(res, 404, "Shift not found");
  } else if (!slot.practice_id || !slot.date) {
    return fail(res, 400, "shift_id, or practice_id and date, are required");
  } else {
    slot.hours = hoursFromTimes(slot.start_time, slot.end_time);
  }
  const gap: any = await recordGap(slot, GAP_REASONS.find((r) => r === body.reason) || null);
  const { request, created } = await CoverRequest.createForGap(gap.id, {
    raised_by: (req as any).user?._id || (req as any).user?.id,
    status: body.status,
  });
  if (created) return ok(res, request, "Cover request created", 201);
  if (await CoverRequest.reopenForGap(gap.id)) {
    return ok(res, await CoverRequest.findByGapId(gap.id), "Cover request opened again");
  }
  return ok(res, request, "This gap already has a cover request");
});

export const assignCoverRequest = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const assigned = await CoverRequest.assign(
    String(req.params.id),
    req.body.clinician_id || req.body.assigned_to
  );
  return ok(res, assigned, "Cover request assigned");
});

export const updateCoverStatus = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const updated = await CoverRequest.updateStatus(String(req.params.id), req.body.status);
  return ok(res, updated, "Cover request status updated");
});
