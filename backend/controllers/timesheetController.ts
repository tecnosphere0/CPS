import { Request, Response, NextFunction } from "express";
import { logManualOverride } from "../middleware/auditLogger.js";
import { asyncHandler } from "../lib/asyncHandler.js";
import { query } from "../config/db.js";
import { calculateFTE, calculateHours, compareHours } from "../lib/timesheetCalc.js";
import Timesheet from "../models/Timesheet.js";
import TimesheetEntry from "../models/TimesheetEntry.js";
import { sumShiftsPerDay } from "../lib/timesheetPrefill.js";
import { toDateOnly } from "../lib/dateOnly.js";
import { syncTimesheetToXero } from "../lib/xeroSync.js";

const ok   = (res: Response, data: any, message = "OK", status = 200) =>
  res.status(status).json({ success: true, data, message });
const fail = (res: Response, status: number, message: string) =>
  res.status(status).json({ success: false, message });

const userId      = (req: Request) => (req as any).user?._id || (req as any).user?.id;
const clinicianId = (req: Request) =>
  (req as any).user?.clinicianId || (req as any).user?.clinician_id || userId(req);

function withEntryMeta(entry: any) {
  const comparison = compareHours(entry.expected_hours, entry.actual_hours);
  return {
    ...entry,
    surgery_name: entry.surgery_name || "Surgery",
    difference:   comparison.difference,
    flag_color:   comparison.flag_color,
  };
}

async function fetchEntries(timesheet_id: any) {
  const entries: any[] = await TimesheetEntry.findByTimesheet(timesheet_id);
  return entries.map((e) => withEntryMeta(e));
}

async function ensureDraftTimesheet(req: Request, month: number, year: number) {
  const cid = clinicianId(req);

  let timesheet: any = await Timesheet.findByClinicianMonth(cid, month, year);
  if (!timesheet) {
    timesheet = await Timesheet.create({ clinician_id: cid, month, year, status: "draft" });
  }

  // Shifts are confirmed one after the other, so days are added until the timesheet is handed in.
  if (!["draft", "rejected"].includes(timesheet.status)) return timesheet;
  const existingEntries: any[] = await TimesheetEntry.findByTimesheet(timesheet.id);
  const filled = new Set(existingEntries.map((e) => `${e.surgery_id}|${toDateOnly(e.shift_date)}`));

  const shiftsResult = await query(
    `SELECT
        s.practice_id, s.date, s.start_time, s.end_time, s.hours, s.status, s.is_cover, s.service_code,
        p.name AS surgery_name
      FROM shifts s
      LEFT JOIN practices p ON p.id::text = s.practice_id
      WHERE s.clinician_id = $1
        AND s.date >= make_date($3::int, $2::int, 1)
        AND s.date <  make_date($3::int, $2::int, 1) + INTERVAL '1 month'
        AND s.status IN ('working', 'cover')
        AND s.booking_status = 'confirmed' -- ROT 16
      ORDER BY s.date ASC, s.start_time ASC`,
    [String(cid), month, year]
  );

  const shifts = shiftsResult.rows;
  if (shifts.length === 0) return timesheet;

  // An entry is found again by its practice, so a shift whose practice is not a known id gets none.
  const entries = sumShiftsPerDay(shifts).filter((day) => day.practice_id && !filled.has(`${day.practice_id}|${day.date}`)).map((day) => ({
    timesheet_id:   timesheet.id,
    clinician_id:   cid,
    surgery_id:     day.practice_id,
    surgery_name:   day.shifts[0].surgery_name ?? null,
    shift_date:     day.date,
    start_time:     null,
    end_time:       null,
    actual_hours:   null,
    expected_hours: day.hours,
    is_cover:       day.is_cover,
    project_code:   day.is_cover ? "COVER" : null,
    service_code:   day.is_cover && ["PCN", "GP", "EA"].includes(day.shifts[0].service_code) ? day.shifts[0].service_code : null,
    notes:          "",
  }));

  if (entries.length) await TimesheetEntry.upsert(entries);
  return timesheet;
}

async function updateTotal(timesheet_id: any) {
  const total_hours = await TimesheetEntry.calculateTotalHours(timesheet_id);
  await Timesheet.updateStatus(timesheet_id, { total_hours });
  return total_hours;
}

export const getMyTimesheet = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const month = Number(req.params.month || req.query.month);
  const year  = Number(req.params.year  || req.query.year);
  if (!month || !year) return fail(res, 400, "month and year are required");

  const timesheet = await ensureDraftTimesheet(req, month, year);
  const entries   = await fetchEntries(timesheet.id);
  return ok(res, { timesheet, entries });
});

export const updateTimesheetEntry = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const { start_time, end_time, notes = "" } = req.body || {};
  if (start_time && end_time && calculateHours(start_time, end_time) === null) {
    return fail(res, 400, "start_time must be before end_time");
  }

  const current: any = await (TimesheetEntry as any).findByIdWithStatus(req.params.id, clinicianId(req));
  if (!current) return fail(res, 404, "Timesheet entry not found");
  if (!["draft", "rejected"].includes(current.timesheet_status)) {
    return fail(res, 409, "Only draft or rejected timesheets can be edited");
  }

  const entry: any    = await TimesheetEntry.updateHours(req.params.id, { start_time, end_time, notes });
  const total_hours = await updateTotal(entry.timesheet_id);
  return ok(res, { entry: withEntryMeta(entry), total_hours }, "Timesheet entry updated");
});

export const submitTimesheet = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const cid = clinicianId(req);
  let timesheet: any = null;

  if (req.body?.timesheetId || req.body?.timesheet_id) {
    const result = await query(
      `SELECT * FROM timesheets WHERE id = $1 AND clinician_id = $2 LIMIT 1`,
      [req.body.timesheetId || req.body.timesheet_id, cid]
    );
    timesheet = result.rows[0] || null;
  } else if (req.body?.month && req.body?.year) {
    timesheet = await Timesheet.findByClinicianMonth(cid, req.body.month, req.body.year);
  }

  if (!timesheet) return fail(res, 404, "Timesheet not found");
  if (!["draft", "rejected"].includes(timesheet.status))
    return fail(res, 409, "Timesheet cannot be submitted");

  const entries = await TimesheetEntry.findByTimesheet(timesheet.id);
  if (!entries.length) return fail(res, 400, "Cannot submit an empty timesheet");

  const incomplete = entries.filter((e: any) => !e.start_time || !e.end_time);
  if (incomplete.length) return fail(res, 400, "All entries must have start_time and end_time");

  const badCover = entries.filter(
    (e: any) => e.is_cover && (e.project_code !== "COVER" || !e.service_code)
  );
  if (badCover.length)
    return fail(res, 400, "Cover entries must have project_code='COVER' and service_code");

  const total_hours = await updateTotal(timesheet.id);
  const submitted   = await Timesheet.updateStatus(timesheet.id, {
    status:           "submitted",
    submitted_at:     new Date().toISOString(),
    rejected_at:      null,
    rejected_by:      null,
    rejection_reason: null,
    total_hours,
  });

  return ok(res, submitted, "Timesheet submitted");
});

export const getPendingTimesheets = asyncHandler(async (_req: Request, res: Response, next: NextFunction) => {
  const timesheets = await Timesheet.getPending();
  const data = await Promise.all(
    timesheets.map(async (sheet: any) => {
      const entries = await fetchEntries(sheet.id);
      return {
        ...sheet,
        clinician_name: sheet.clinician_name || "Clinician",
        role:           sheet.clinician_type  || sheet.contract_type || "",
        surgery_names:  [...new Set(entries.map((e) => e.surgery_name).filter(Boolean))],
      };
    })
  );
  return ok(res, data);
});

export const getTimesheetDetail = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const result = await query(
    `SELECT ts.*,
            COALESCE(c.full_name, c.email, ts.clinician_id::text) AS clinician_name,
            c.clinician_type,
            c.contract_type
       FROM timesheets ts
       LEFT JOIN clinicians c ON c.id = ts.clinician_id
      WHERE ts.id = $1
      LIMIT 1`,
    [req.params.id]
  );

  if (!result.rows[0]) return fail(res, 404, "Timesheet not found");

  const timesheet      = result.rows[0];
  const entries        = await fetchEntries(timesheet.id);
  const total_expected = Math.round(
    entries.reduce((s, e) => s + Number(e.expected_hours || 0), 0) * 100
  ) / 100;
  const total_actual   = Math.round(
    entries.reduce((s, e) => s + Number(e.actual_hours   || 0), 0) * 100
  ) / 100;

  return ok(res, {
    timesheet,
    entries,
    summary: {
      total_expected,
      total_actual,
      difference: Math.round((total_actual - total_expected) * 100) / 100,
      fte:        calculateFTE(total_actual),
    },
  });
});

export const approveTimesheet = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  if (req.body?.overrideReason || req.body?.isOverride) {
    await logManualOverride({
      resource: "Timesheet",
      resourceId: String(req.params.id),
      reason: req.body?.overrideReason || "Manager manual timesheet override",
      before: { status: "pending" },
      after: { status: "approved" },
      req: req as any,
    });
  }
  const approved = await Timesheet.approve(req.params.id, userId(req));
  if (!approved) return fail(res, 404, "Timesheet not found");
  syncTimesheetToXero(approved.id, userId(req)).catch(e => console.error("Xero Timesheet sync failed:", e));
  return ok(res, approved, "Timesheet approved");
});

export const rejectTimesheet = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const reason = String(req.body?.rejection_reason || req.body?.reason || "").trim();
  if (!reason) return fail(res, 400, "rejection_reason is required");
  const rejected = await Timesheet.reject(req.params.id, userId(req), reason);
  if (!rejected) return fail(res, 404, "Timesheet not found");
  return ok(res, rejected, "Timesheet rejected");
});

export const getTimesheetHistory = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const history = await Timesheet.getHistory(req.query || {});
  return ok(res, history);
});

export const adminGetClinicianTimesheet = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const month = Number(req.query.month);
  const year  = Number(req.query.year);
  const sheet = await Timesheet.findByClinicianMonth(req.params.clinicianId, month, year);
  if (!sheet) return ok(res, { timesheet: null, entries: [] });
  const entries = await fetchEntries(sheet.id);
  return ok(res, { timesheet: sheet, entries });
});

export const adminGetTimesheets        = getTimesheetHistory;
export const adminGetPendingTimesheets = getPendingTimesheets;
export const adminGetTimesheetDetail   = getTimesheetDetail;
export const adminApproveTimesheetPost = approveTimesheet;
export const adminRejectTimesheetPost  = rejectTimesheet;
export const adminApproveTimesheet     = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  if (req.body?.action === "rejected") {
    const reason = String(req.body?.rejection_reason || req.body?.reason || "").trim();
    if (!reason) return fail(res, 400, "rejection_reason is required");
    const rejected = await Timesheet.reject(req.params.id, userId(req), reason);
    return ok(res, rejected, "Timesheet rejected");
  }
  const approved = await Timesheet.approve(req.params.id, userId(req));
  if (!approved) return fail(res, 404, "Timesheet not found");
  syncTimesheetToXero(approved.id, userId(req)).catch(e => console.error("Xero Timesheet sync failed:", e));
  return ok(res, approved, "Timesheet approved");
});
