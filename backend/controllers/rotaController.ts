import { Request, Response, NextFunction } from "express";
/**
 * controllers/rotaController.js — Module 5 (Rota & Shift Management) — UPDATED
 *
 * ✅ ALIGNED with CPS_Rota_Management_Specification.docx
 * ✅ Business Rules enforced
 * ✅ Proper model imports
 * ✅ Complete error handling
 * ✅ FIX: getClinicianRota now uses SQL fetchRotaShifts instead of Mongoose
 * ✅ Module 05 §10 pt2: every shift is read from and written to ONE table, `shifts`
 */

import nodemailer from "nodemailer";
import { logAudit, maskEmail } from "../middleware/auditLogger.js";
import {
  normalizeClinicianId,
  resolveClinicianIdForUser,
} from "../lib/clinicianLink.js";
import { coverCoding } from "../lib/rotaPracticeEnrich.js";
import { inTransaction, query } from "../config/db.js";
import { isBooking, lockBookings, refuseConfirming, refuseRestricted, savedMessage, saveWhenFree } from "../lib/bookingRules.js";
import { preStartComplete } from "../lib/clinicianCompliance.js";
import { restrictionAtPractice } from "../lib/clinicianRestriction.js";
import { bankHolidaysOf } from "../lib/bankHolidays.js";
import { generateRota } from "../lib/rotaGeneration.js";
import { SQL_PRACTICE_NAME, SQL_CLINICAL_SYSTEM, SQL_PRACTICE_JOINS } from "../lib/sqlJoins.js";
import { addDays, londonToday, toDateOnly } from "../lib/dateOnly.js";
import { clientForPractice, closeGap, handOverCover, recordGap, reopenGap } from "../lib/rotaGaps.js";
import { hoursBetween } from "../lib/shiftHours.js";
import { sumShiftsPerDay } from "../lib/timesheetPrefill.js";
import { logBlockedBooking } from "../lib/blockedBooking.js";
import { auditGapChange } from "../lib/gapAudit.js";
import { editableClients, findRotaClient, refuseClient, refusePractice, userIdOf } from "../lib/rotaAccess.js";
import { LEAVE_STATUSES, isShiftStatus, normaliseShiftStatus } from "../config/rotaConfig.js";
import { readFile } from "fs/promises";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

import Shift from "../models/Shift.js";
import Gap, { UNFILLED_STATUSES } from "../models/Gap.js";
import CoverRequest from "../models/CoverRequest.js";
import RotaConfirmation from "../models/RotaConfirmation.js";
import RotaSend from "../models/RotaSend.js";
import Clinician from "../models/Clinician.js";
import ContactHistory from "../models/ContactHistory.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// ─── ID helpers ───────────────────────────────────────────────────────────────
const toMongoId = (v: any) => {
  if (!v) return null;
  const s = String(v).trim();
  return s.length > 0 ? s : null;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const toUUID = (v: any) => {
  if (!v) return null;
  const s = String(v).trim();
  return UUID_RE.test(s) ? s : null;
};

// @ts-ignore
const toPracticeId = (v) => {
  if (!v) return null;
  const s = String(v).trim();
  return s.length > 0 ? s : null;
};

const ok = (res: any, data: any, message = "OK", status = 200) =>
  res.status(status).json({ success: true, data, message });

// @ts-ignore
const fail = (res, status, message, data = null) =>
  res.status(status).json({ success: false, data, message });

// @ts-ignore
const parseIntStrict = (value) => {
  const n = Number.parseInt(String(value), 10);
  return Number.isFinite(n) ? n : null;
};

// @ts-ignore
const computeHours = (startTime, endTime) => {
  if (!startTime || !endTime) return null;
  const start = new Date(`1970-01-01T${startTime}Z`).getTime();
  const end = new Date(`1970-01-01T${endTime}Z`).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const diff = (end - start) / 3_600_000;
  if (!Number.isFinite(diff) || diff <= 0) return null;
  return Math.round(diff * 100) / 100;
};

export function validateCoverEntry(entry: any = {}) {
  const isCover = entry.is_cover === true || entry.is_cover === "true";

  if (isCover) {
    if (String(entry.project_code || "").trim() !== "COVER") {
      const err: any = new Error("Cover shifts must use project_code = COVER");
      err.statusCode = 400;
      throw err;
    }
    const service = String(entry.service_code || "").toUpperCase();
    if (!["PCN", "GP", "EA"].includes(service)) {
      const err: any = new Error("Cover shifts must use service_code PCN | GP | EA");
      err.statusCode = 400;
      throw err;
    }
  }

  const status = normaliseShiftStatus(entry.status, "");
  if (!isShiftStatus(status)) {
    const err: any = new Error(`Invalid shift status: "${status}"`);
    err.statusCode = 400;
    throw err;
  }

  if (status === "cover" && !isCover) {
    const err: any = new Error("status=cover requires is_cover=true");
    err.statusCode = 400;
    throw err;
  }

  if (status === "gap" && entry.clinician_id) {
    const err: any = new Error("Gap shifts must not have a clinician_id");
    err.statusCode = 400;
    throw err;
  }
}

/** GET /api/v1/rota/checks/restricted — for the person who makes a booking. The clinician is never shown the reason (§10 pt8). */
export const checkRestrictedClinicianEntry = async (req: Request, res: Response, next: NextFunction) => {
  try {
    return ok(res, await restrictionAtPractice(String(req.query.clinicianId), String(req.query.practiceId)), "Restricted clinician check");
  } catch (err: any) {
    next(err);
  }
};

/** GET /api/v1/rota/checks/compliance — the pre-start checklist of the catalogue, which a confirmed booking needs. */
export const checkMandatoryComplianceEntry = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { complete, required, missing } = await preStartComplete(String(req.query.clinicianId));
    return ok(res, { passed: complete, required, missing }, "Pre-start checklist");
  } catch (err: any) {
    next(err);
  }
};

const escapeHtml = (v: any) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** §10 pt14 — what a client gets: clinician, practice, date and times. No contact details, no leave or sickness. */
function buildRotaEmailHTML(shifts: any[], month: any, year: any) {
  const cell = "padding:8px;border:1px solid #e5e7eb;";
  const row = (tag: string, values: any[]) =>
    `<tr>${values.map((v) => `<${tag} align="left" style="${cell}">${escapeHtml(v)}</${tag}>`).join("")}</tr>`;
  const time = (t: any) => String(t || "").slice(0, 5);
  return `
    <div style="font-family:Segoe UI,Arial,sans-serif;">
      <h2 style="margin:0 0 10px;">Rota for ${String(month).padStart(2, "0")}/${year}</h2>
      <table style="border-collapse:collapse;width:100%;font-size:13px;">
        <thead>${row("th", ["Date", "Time", "Practice", "Clinician"])}</thead>
        <tbody>${shifts.map((s) => row("td", [s.date, `${time(s.start_time)} - ${time(s.end_time)}`, s.practice_name, s.clinician_name])).join("")}</tbody>
      </table>
    </div>`;
}

const transporter = nodemailer.createTransport({
  host: process.env.EMAIL_HOST,
  port: parseIntStrict(process.env.EMAIL_PORT) ?? 587,
  secure: false,
  auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
});

const monthRange = (month: any, year: any) => {
  const m = parseIntStrict(month);
  const y = parseIntStrict(year);
  if (!m || !y || m < 1 || m > 12) return null;
  const start = new Date(Date.UTC(y, m - 1, 1));
  const end = new Date(Date.UTC(y, m, 1));
  return { startDate: start.toISOString().slice(0, 10), endDate: end.toISOString().slice(0, 10) };
};

const safeJson = (v: any) => JSON.parse(JSON.stringify(v ?? null));

const normalizeTime = (t: any) => {
  if (!t) return null;
  const s = String(t).trim();
  if (!s) return null;
  return s.length === 5 ? `${s}:00` : s;
};

/** Every shift but a gap and a cancelled one needs somebody: such a shift would show on no rota and in no gap list. */
const needsClinician = (status: string) => !["gap", "cancelled"].includes(status);
const NO_CLINICIAN = "Choose a clinician, or set the status to Gap";
/** COVER is the project code of cover shifts only (ROT 04). */
const ownProjectCode = (code: any) => (String(code || "").trim().toUpperCase() === "COVER" ? null : code || null);
const conflict = (message: string) => Object.assign(new Error(message), { statusCode: 409 });
const COVERED_SHIFT = "Someone covers this shift. Cancel the cover before you move it";

/** In a transaction: keeps others from the shift, and stops when it is not the one that was read and checked before. */
async function lockUnchanged(before: any): Promise<void> {
  await query(`SELECT 1 FROM shifts WHERE id = $1 FOR UPDATE`, [before.id]);
  if (JSON.stringify(await Shift.findById(before.id)) !== JSON.stringify(before)) {
    throw conflict("This shift was changed a moment ago. Open it again and repeat your change");
  }
}
const NOT_A_BOOKING = "Only a working or cover shift with a clinician can be confirmed";

/** pt20 — a past shift is a record: only a super_admin removes it, or moves it to another day. Sends the refusal. */
async function refusePastChange(req: Request, res: Response, shift: any, message: string): Promise<boolean> {
  if (shift.date >= londonToday() || (req as any).user?.role === "super_admin") return false;
  await logAudit(req, "ACCESS_DENIED", "Shift", { resourceId: shift.id, detail: message, status: "forbidden" });
  fail(res, 403, message);
  return true;
}

/* ─── POST /api/v1/rota/bulk ────────────────────────────────────────────── */
export const createBulkShifts = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      clinician_id, clinician_name, practice_id, practice_name, pcn_id, date_from, date_to,
      shift_start, shift_end, status, clinical_system, service_code, notes,
    } = req.body;
    const rate = req.body.hourly_rate ?? null;
    const total_hours = hoursBetween(shift_start, shift_end);
    const total_cost = rate !== null && total_hours !== null ? Math.round(total_hours * rate * 100) / 100 : null;

    const weekdays = new Set(req.body.days_of_week);
    const dates: string[] = [];
    for (let date = date_from; date <= date_to; date = addDays(date, 1)) {
      if (weekdays.has(new Date(`${date}T00:00:00Z`).getUTCDay())) dates.push(date);
    }
    if (dates.length === 0) return fail(res, 400, "None of the chosen days of the week is in this date range");

    if (await refusePractice(req, res, practice_id)) return;
    const books = isBooking(status);
    const confirmed = req.body.booking_status === "confirmed";
    if (confirmed && !books) return fail(res, 400, NOT_A_BOOKING);
    const coding = status === "cover" ? await coverCoding(practice_id, req.body) : null;
    const slots = dates.map((date) => ({ clinician_id, practice_id, date, start_time: shift_start, end_time: shift_end }));
    if (books) {
      const refused = (await refuseRestricted(req, slots[0])) || (confirmed && (await refuseConfirming(req, slots[0])));
      if (refused) return fail(res, refused.status, refused.message, refused.data);
    }

    const client = await clientForPractice(practice_id);
    const save = async () => {
      const made: any[] = [];
      for (const date of dates) {
        const shift: any = await Shift.create({
          ...client,
          clinician_id:       status === "gap" ? null : clinician_id,
          practice_id,
          date,
          status,
          booking_status:     confirmed ? "confirmed" : "provisional",
          start_time:         shift_start,
          end_time:           shift_end,
          is_cover:           Boolean(coding),
          project_code:       coding ? coding.project_code : ownProjectCode(req.body.project_code),
          service_code:       coding ? coding.service_code : service_code || null,
          hourly_rate:        rate,
          clinical_system:    clinical_system || coding?.clinical_system || null,
          workstreams_notes:  notes || null,
          compliance_checked: confirmed,
          created_by:         userIdOf(req),
        });
        if (status === "gap") await recordGap(shift);
        made.push(shift);
      }
      return made;
    };
    const shifts = books ? await saveWhenFree(req, slots, save) : await inTransaction(save);

    await logAudit(req, "CREATE_SHIFTS", "Shift", {
      clinician_id: status === "gap" ? null : clinician_id,
      detail: `Created ${shifts.length} shifts (${status}) from ${date_from} to ${date_to}`,
      after:  { shifts: safeJson(shifts) },
    });

    const entries = shifts.map((s) => ({
      id: s.id, clinician_id: s.clinician_id, clinician_name: s.clinician_id ? clinician_name || null : null,
      practice_id, practice_name: practice_name || null, pcn_id: pcn_id || null, date: s.date,
      shift_start, shift_end, total_hours, hourly_rate: rate, total_cost, status: s.status,
      booking_status: s.booking_status, project_code: s.project_code,
      clinical_system: s.clinical_system, service_code: s.service_code, is_cover: s.is_cover, notes: s.workstreams_notes,
    }));
    return ok(res, { created_count: entries.length, entries }, await savedMessage(`${entries.length} shifts created`, shifts[0]), 201);
  } catch (err: any) {
    if (err.statusCode) return fail(res, err.statusCode, err.message);
    next(err);
  }
};

/* ─── GET /api/v1/rota/clinician/:id?month=&year= ──────────────────────────────── */
export const getClinicianRota = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // ✅ FIX: Accept BOTH UUID (from app_records) AND MongoDB ID (legacy)
    const clinicianId = toUUID(req.params.id) || toMongoId(req.params.id);
    if (!clinicianId) return fail(res, 400, "Invalid clinician id");

    const month = parseIntStrict(req.query.month);
    const year = parseIntStrict(req.query.year);
    if (!monthRange(month, year)) return fail(res, 400, "month and year are required");

    // ✅ FIX: Fetch from PostgreSQL (app_records) — Clinician model
    let clinician: any = null;
    if (toUUID(clinicianId)) {
      // UUID format — fetch from app_records Clinician model
      const appRecord = await query(
        `SELECT id, data FROM app_records WHERE model = 'Clinician' AND id = $1 LIMIT 1`,
        [clinicianId]
      );
      if (appRecord.rows[0]) {
        const d = appRecord.rows[0].data || {};
        clinician = {
          id: appRecord.rows[0].id,
          _id: appRecord.rows[0].id,
          fullName: d.fullName || d.name,
          email: d.email,
          clinicianType: d.clinicianType,
          contractType: d.contractType,
        };
      }
    } else {
      // MongoDB format (legacy) — try Mongoose
      try {
        const doc = await Clinician.findById(clinicianId).lean();
        clinician = doc;
      } catch (e) {
        // Continue with null
      }
    }

    if (!clinician) return fail(res, 404, "Clinician not found");

    // ✅ FIX: Fetch shifts from the SQL shifts table using fetchRotaShifts helper
    const shifts = forCaller(req, await fetchRotaShifts({ month, year, clinicianId }));

    return ok(res, {
      clinician,
      month,
      year,
      shifts,
      totalShifts: shifts.length,
    });
  } catch (err: any) {
    next(err);
  }
};

/* ─── POST /api/v1/rota/shift ──────────────────────────────────────────────── */
export const createShift = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const practiceId = toPracticeId(req.body?.practice_id);
    if (!practiceId) return fail(res, 400, "practice_id is required");
    if (!req.body?.date) return fail(res, 400, "date is required");

    const payload: any = {
      clinician_id: toUUID(req.body?.clinician_id) || toMongoId(req.body?.clinician_id) || null,
      practice_id:  practiceId,
      date:         req.body?.date,
      day_of_week:  req.body?.day_of_week || null,
      start_time:   req.body?.start_time || null,
      end_time:     req.body?.end_time || null,
      hours:
        req.body?.hours != null && req.body?.hours !== ""
          ? Number(req.body?.hours)
          : computeHours(req.body?.start_time, req.body?.end_time),
      hourly_rate:
        req.body?.hourly_rate != null && req.body?.hourly_rate !== ""
          ? Number(req.body?.hourly_rate)
          : null,
      clinical_system:     req.body?.clinical_system || null,
      status:              normaliseShiftStatus(req.body?.status),
      is_cover:            req.body?.is_cover === true || req.body?.is_cover === "true",
      project_code:        req.body?.project_code || null,
      service_code:        req.body?.service_code ? String(req.body?.service_code).toUpperCase() : null,
      original_gap_id:     toUUID(req.body?.original_gap_id) || null,
      cover_reason:        req.body?.cover_reason || null,
      confirmation_received: req.body?.confirmation_received === true || req.body?.confirmation_received === "true",
      access_request_needed: req.body?.access_request_needed === true || req.body?.access_request_needed === "true",
      client_informed:     req.body?.client_informed === true || req.body?.client_informed === "true",
      workstreams_notes:   req.body?.workstreams_notes || null,
      clinician_notified:  req.body?.clinician_notified === true || req.body?.clinician_notified === "true",
      hours_to_cover:
        req.body?.hours_to_cover != null && req.body?.hours_to_cover !== ""
          ? Number(req.body?.hours_to_cover) : null,
      hours_covered:
        req.body?.hours_covered != null && req.body?.hours_covered !== ""
          ? Number(req.body?.hours_covered) : null,
      booking_status: req.body?.booking_status || "provisional",
      source:         req.body?.source || "manual",
      source_leave_id: toUUID(req.body?.source_leave_id) || null,
      created_by:     toUUID((req as any).user?._id || (req as any).user?.id) || toMongoId((req as any).user?._id || (req as any).user?.id) || null,
    };

    if (await refusePractice(req, res, practiceId)) return;

    if (payload.is_cover || payload.status === "cover") {
      const { clinical_system, ...coding } = await coverCoding(practiceId, payload);
      Object.assign(payload, coding, { status: "cover", clinical_system: payload.clinical_system || clinical_system });
    } else payload.project_code = ownProjectCode(payload.project_code);
    validateCoverEntry(payload);

    if (!payload.clinician_id && needsClinician(payload.status)) return fail(res, 400, NO_CLINICIAN);
    const books = Boolean(payload.clinician_id) && isBooking(payload.status);
    const confirmed = payload.booking_status === "confirmed";
    if (confirmed && !books) return fail(res, 400, NOT_A_BOOKING);

    if (books) {
      const refused = (await refuseRestricted(req, payload)) || (confirmed && (await refuseConfirming(req, payload)));
      if (refused) return fail(res, refused.status, refused.message, refused.data);
      payload.compliance_checked = confirmed;
    }

    const save = async () => {
      const created: any = await Shift.create(payload);
      if (created.status === "gap") await recordGap(created);
      return created;
    };
    const shift: any = books ? await saveWhenFree(req, [payload], save) : await inTransaction(save);

    await logAudit(req, "CREATE_SHIFT", "Shift", {
      // @ts-ignore
      resourceId: shift.id,
      // @ts-ignore
      detail:     `Created shift (${shift.status}) on ${shift.date}`,
      before:     null,
      after:      { shift: safeJson(shift) },
    });

    return ok(res, shift, await savedMessage("Shift created", shift), 201);
  } catch (err: any) {
    if (err.statusCode) return fail(res, err.statusCode, err.message);
    next(err);
  }
};

/* ─── PATCH /api/v1/rota/shift/:id ─────────────────────────────────────────── */
export const updateShift = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const shiftId = toUUID(req.params.id);
    if (!shiftId) return fail(res, 400, "Invalid shift id");

    const before = await Shift.findById(shiftId);
    if (!before) return fail(res, 404, "Shift not found");

    const patch: any = {
      ...(req.body?.clinician_id !== undefined && {
        clinician_id: toUUID(req.body?.clinician_id) || toMongoId(req.body?.clinician_id) || null,
      }),
      ...((req.body?.practice_id !== undefined || req.body?.surgery_id !== undefined) && {
        practice_id: toPracticeId(req.body?.practice_id || req.body?.surgery_id),
      }),
      ...(req.body?.date        !== undefined && { date: req.body?.date }),
      ...((req.body?.status !== undefined || req.body?.shift_type !== undefined) && {
        status: normaliseShiftStatus(req.body?.status || req.body?.shift_type),
      }),
      ...(req.body?.workstreams_notes !== undefined && { workstreams_notes: req.body?.workstreams_notes }),
      ...(req.body?.hourly_rate !== undefined && { 
        hourly_rate: req.body?.hourly_rate != null && req.body?.hourly_rate !== "" ? Number(req.body?.hourly_rate) : null 
      }),
      ...(req.body?.start_time !== undefined && { start_time: req.body?.start_time }),
      ...(req.body?.end_time !== undefined && { end_time: req.body?.end_time }),
      ...(req.body?.clinical_system !== undefined && { clinical_system: req.body?.clinical_system }),
      ...(req.body?.service_code !== undefined && { service_code: req.body?.service_code }),
      ...(req.body?.project_code !== undefined && { project_code: req.body?.project_code }),
      ...(req.body?.booking_status !== undefined && { booking_status: req.body?.booking_status }),
    };

    for (const practiceId of new Set([before.practice_id, patch.practice_id || before.practice_id])) {
      if (await refusePractice(req, res, practiceId)) return;
    }

    if (patch.date && patch.date !== before.date &&
        (await refusePastChange(req, res, before, "Only a super admin can move a past shift to another day"))) return;

    // Nobody works a gap: booking someone on it means giving it another status, so that the checks are done.
    if ((patch.status || before.status) === "gap") {
      if (before.status === "gap" && patch.clinician_id) {
        return fail(res, 400, "A gap has no clinician. Change the status to book one, or assign cover");
      }
      patch.clinician_id = null;
    }

    const now = {
      clinician_id: before.clinician_id, practice_id: before.practice_id, status: before.status, date: before.date,
      start_time: before.start_time, end_time: before.end_time, ...patch,
    };
    const statusChanged = now.status !== before.status;
    if (!now.clinician_id && needsClinician(now.status) && (statusChanged || patch.clinician_id !== undefined)) {
      return fail(res, 400, NO_CLINICIAN);
    }
    const moved = now.date !== before.date || now.practice_id !== before.practice_id;
    const books = Boolean(now.clinician_id) && isBooking(now.status);
    const wasConfirmed = isBooking(before.status) && before.booking_status === "confirmed";
    if (patch.booking_status === "confirmed" && !books) return fail(res, 400, NOT_A_BOOKING);
    // Another clinician, day or practice, or a shift that was no booking: somebody is booked anew.
    const newBooking = moved || now.clinician_id !== before.clinician_id || !isBooking(before.status);
    const slot = { clinician_id: now.clinician_id, practice_id: now.practice_id, date: now.date, start_time: now.start_time, end_time: now.end_time,
      shift_id: shiftId, gap_id: before.gap_id };
    if (books) {
      // Any edit that leaves a restricted clinician booked is refused; a past shift that was worked can still be corrected.
      const refused = newBooking || now.date >= londonToday() ? await refuseRestricted(req, slot) : null;
      if (refused) return fail(res, refused.status, refused.message, refused.data);
      // A confirmed booking stays confirmed, also when a document has expired since. A new one is checked: it is
      // refused when it was asked to be confirmed, and goes back to provisional when it only was before.
      const confirming = patch.booking_status === "confirmed" && (newBooking || !wasConfirmed);
      if (confirming) {
        const incomplete = await refuseConfirming(req, slot);
        if (incomplete) return fail(res, incomplete.status, incomplete.message, incomplete.data);
        patch.compliance_checked = true;
      } else if (newBooking) {
        const keeps = wasConfirmed && patch.booking_status === undefined && (await preStartComplete(now.clinician_id)).complete;
        patch.booking_status = keeps ? "confirmed" : "provisional";
        patch.compliance_checked = keeps;
      } else if (patch.booking_status === "provisional") patch.compliance_checked = false;
    } else if (before.booking_status === "confirmed") {
      Object.assign(patch, { booking_status: "provisional", compliance_checked: false }); // only a booking is confirmed
    }

    // Cover has the project code COVER and the practice's service code (ROT 04), and a shift that is no cover any more
    // loses the project code. A cancelled one keeps what it was.
    if (now.status === "cover") {
      const recode = statusChanged || now.practice_id !== before.practice_id || patch.service_code !== undefined || patch.project_code !== undefined;
      if (recode) {
        const { is_cover, project_code, service_code } =
          await coverCoding(now.practice_id, patch, now.practice_id === before.practice_id ? before.service_code : null);
        Object.assign(patch, { is_cover, project_code, service_code });
      }
    } else if (now.status !== "cancelled") {
      if (statusChanged) {
        patch.is_cover = false;
        if (before.is_cover || before.status === "cover") patch.project_code ??= null;
      }
      if (patch.project_code !== undefined) patch.project_code = ownProjectCode(patch.project_code);
    } else if (patch.project_code !== undefined) {
      patch.project_code = before.is_cover ? before.project_code : ownProjectCode(patch.project_code);
    }

    const ownGap: any = await Gap.findByIdOrShiftId(shiftId);
    if (moved && ownGap && (await Gap.hasCover(ownGap.id))) {
      return fail(res, 409, COVERED_SHIFT);
    }
    // Cover that is moved to another day or practice, or a cancelled one that becomes leave, does not fill its gap any more.
    const leavesGap = Boolean(before.gap_id) && (moved || (before.status === "cancelled" && (LEAVE_STATUSES as readonly string[]).includes(now.status)));
    if (leavesGap) patch.gap_id = null;
    // Cover that was moved by mistake and is put back fills its gap again, when that is still open.
    let backTo: any = null;
    if (moved && !before.gap_id && before.original_gap_id && now.status === "cover") {
      const gap: any = await Gap.findByIdOrShiftId(before.original_gap_id);
      const sameSlot = gap && gap.date === now.date && gap.practice_id === now.practice_id;
      if (sameSlot && UNFILLED_STATUSES.includes(gap.shift_status) && !(await Gap.hasCover(gap.id))) backTo = gap;
      if (backTo) patch.gap_id = backTo.id;
    }

    // A cancelled cover shift that is taken up again fills its gap again, if nobody else does by now.
    const coversAgain = Boolean(before.gap_id) && !leavesGap && before.status === "cancelled" && ["cover", "working"].includes(patch.status);
    if (coversAgain) {
      const gap: any = await Gap.findById(before.gap_id);
      if ((await Gap.hasCover(before.gap_id)) || ["working", "cover"].includes(gap?.shift_status)) {
        await logBlockedBooking(req, "GAP_COVERED", "This gap already has cover", { ...now, shift_id: shiftId, gap_id: before.gap_id });
        return fail(res, 409, "This gap already has cover");
      }
    }

    const fills = backTo?.id ?? (coversAgain ? before.gap_id : null);
    const save = async () => {
      if (fills) {
        await lockBookings([fills]);
        const gap: any = await Gap.findById(fills);
        if ((await Gap.hasCover(fills)) || ["working", "cover"].includes(gap?.shift_status)) throw conflict("This gap already has cover");
      }
      await lockUnchanged(before);
      if (moved && ownGap && (await Gap.hasCover(ownGap.id))) throw conflict(COVERED_SHIFT);
      const shift: any = await Shift.findByIdAndUpdate(shiftId, patch);
      if (coversAgain) await closeGap(before.gap_id, shift.clinician_id);
      if (backTo) await closeGap(backTo.id, shift.clinician_id);
      // The gap this shift is, or was, has the same date, times and practice, and its cover request follows.
      const wasUnfilled = UNFILLED_STATUSES.includes(before.status);
      const isUnfilled = UNFILLED_STATUSES.includes(shift.status);
      const gap: any = shift.status === "gap" || (ownGap && isUnfilled) ? await recordGap(shift) : ownGap;
      if (gap && isUnfilled && !wasUnfilled) await CoverRequest.reopenForGap(gap.id);
      if (gap && wasUnfilled && !isUnfilled && !(await Gap.hasCover(gap.id))) {
        if (isBooking(shift.status)) await CoverRequest.markGapFilled(gap.id, shift.clinician_id);
        else await CoverRequest.cancelForGap(gap.id);
      }
      if (before.gap_id && before.status !== "cancelled" && (leavesGap || shift.status === "cancelled")) {
        await handOverCover(shiftId, before.gap_id);
        await reopenGap(before.gap_id);
      }
      return shift;
    };
    const clock = (t: any) => String(t || "").slice(0, 5);
    const newTimes = clock(now.start_time) !== clock(before.start_time) || clock(now.end_time) !== clock(before.end_time);
    const updated: any = await auditGapChange(req, [before.gap_id, ownGap?.id, backTo?.id], shiftId, () =>
      books && (newBooking || newTimes) ? saveWhenFree(req, [slot], save) : inTransaction(save));

    await logAudit(req, "UPDATE_SHIFT", "Shift", {
      resourceId: shiftId,
      detail:     `Updated shift ${shiftId}`,
      // Under a name of its own: the audit entry has a "status" too, which would take the shift's place.
      before:     { shift: safeJson(before) },
      after:      { shift: safeJson(updated) },
    });

    return ok(res, updated, updated.booking_status === before.booking_status && !newBooking ? "Shift updated" : await savedMessage("Shift updated", updated));
  } catch (err: any) {
    // One shift per base pattern and day: the unique index of the generated shifts.
    if (err.code === "23505") return fail(res, 409, "This clinician's pattern already has a shift on that day");
    if (err.statusCode) return fail(res, err.statusCode, err.message);
    next(err);
  }
};

/* ─── DELETE /api/v1/rota/shift/:id ────────────────────────────────────────── */
export const deleteShift = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const shiftId = toUUID(req.params.id);
    if (!shiftId) return fail(res, 400, "Invalid shift id");

    const before = await Shift.findById(shiftId);
    if (!before) return fail(res, 404, "Shift not found");

    if (await refusePractice(req, res, before.practice_id)) return;
    if (await refusePastChange(req, res, before, "Only a super admin can delete a past shift")) return;

    const ownGap: any = await Gap.findByIdOrShiftId(shiftId);
    await auditGapChange(req, [before.gap_id, ownGap?.id], shiftId, () => inTransaction(async () => {
      await lockUnchanged(before);
      if (before.gap_id) await handOverCover(shiftId, before.gap_id);
      await Shift.findByIdAndDelete(shiftId);
      if (before.gap_id && before.status !== "cancelled") await reopenGap(before.gap_id);
    }));

    await logAudit(req, "DELETE_SHIFT", "Shift", {
      resourceId: shiftId,
      detail:     `Deleted shift ${shiftId}`,
      before:     { shift: safeJson(before) },
      after:      null,
    });

    return ok(res, { id: shiftId }, "Shift deleted");
  } catch (err: any) {
    if (err.statusCode) return fail(res, err.statusCode, err.message);
    next(err);
  }
};

/** Open gaps from today, as shift rows: `id` is the shift's id, which is what the screens send back. */
const openGaps = async (days: number) => {
  const today = londonToday();
  const gaps = await Gap.findOpen({ from: today, to: addDays(today, days) });
  return gaps.map((g: any) => ({
    ...mapShiftTableRow({ ...g, id: g.shift_id || g.id, status: "gap" }),
    gap_id: g.id,
    reason: g.reason,
    urgency_band: g.urgency_band,
    responsible_ops_manager: g.responsible_ops_manager,
    responsible_ops_manager_name: g.responsible_ops_manager_name,
  }));
};

/* ─── POST /api/v1/rota/cover ───────────────────────────────────────────── */
export const assignCover = async (req: Request, res: Response, next: NextFunction) => {
  try {
    await bookCover(req, res, req.body);
  } catch (err: any) {
    if (err.statusCode) return fail(res, err.statusCode, err.message);
    next(err);
  }
};

/** Book a clinician for a gap: a cover shift is created, and the gap and its cover request are closed. Sends the reply. */
export async function bookCover(
  req: Request,
  res: Response,
  input: { gap_id: string; clinician_id: string; start_time?: string | null; end_time?: string | null; service_code?: string | null; project_code?: string | null;
    booking_status?: string | null; cover_reason?: string | null; workstreams_notes?: string | null; access_request_needed?: boolean }
) {
  const { gap_id: gapId, clinician_id: clinicianId } = input;

  // The screens send the id of the gap's shift; a gap without a shift is sent by its own id.
  let gap: any = await Gap.findByIdOrShiftId(gapId);
  const shift: any = gap ? null : await Shift.findById(gapId);
  if (!gap && !shift) return fail(res, 404, "Gap shift not found");
  if (await refusePractice(req, res, (gap || shift).practice_id)) return;
  const refuseStaffed = async (blocked: any) => {
    await logBlockedBooking(req, "GAP_COVERED", "Shift is not a gap", { ...blocked, clinician_id: clinicianId });
    return fail(res, 409, "Shift is not a gap");
  };
  if (!gap) {
    if (!UNFILLED_STATUSES.includes(shift.status)) {
      return refuseStaffed({ practice_id: shift.practice_id, date: shift.date, shift_id: shift.id });
    }
    gap = await recordGap(shift);
  }
  const start_time = input.start_time || gap.start_time, end_time = input.end_time || gap.end_time;
  const slot = { clinician_id: clinicianId, practice_id: gap.practice_id, date: gap.date, start_time, end_time, shift_id: gap.shift_id, gap_id: gap.id };
  if (await Gap.hasCover(gap.id)) {
    await logBlockedBooking(req, "GAP_COVERED", "This gap already has cover", slot);
    return fail(res, 409, "This gap already has cover");
  }
  // Approved leave and sickness are gaps too (§10 pt4).
  if (gap.shift_status && !UNFILLED_STATUSES.includes(gap.shift_status)) return refuseStaffed(slot);

  const coding = await coverCoding(gap.practice_id, input, gap.service_code);
  const confirmed = input.booking_status === "confirmed";
  const refused = (await refuseRestricted(req, slot)) || (confirmed && (await refuseConfirming(req, slot)));
  if (refused) return fail(res, refused.status, refused.message, refused.data);

  // A cover shift whose clinician dropped out is a gap too. New cover then fills the slot it was for.
  const ownShift: any = gap.shift_status === "gap" ? await Shift.findById(gap.shift_id) : null;
  const slotGapId = ownShift?.gap_id || gap.id;

  const coverShift: any = await auditGapChange(req, [gap.id, slotGapId], null, () => saveWhenFree(req, [{ ...slot, shift_id: null }], async () => {
    await lockBookings([gap.id]);
    // Covered, or staffed, a moment ago.
    if (await Gap.hasCover(gap.id)) throw conflict("This gap already has cover");
    await query(`SELECT 1 FROM shifts WHERE id = $1 FOR UPDATE`, [gap.shift_id]);
    const latest: any = await Gap.findById(gap.id);
    if (latest?.shift_status && !UNFILLED_STATUSES.includes(latest.shift_status)) throw conflict("Shift is not a gap");
    if (["shift_id", "shift_status", "date", "practice_id", "start_time", "end_time"].some((k) => latest?.[k] !== gap[k])) {
      throw conflict("This gap was changed a moment ago. Open it again");
    }
    const created = await Shift.create({
      clinician_id:  clinicianId,
      practice_id:   gap.practice_id,
      client_id:     gap.client_id || null,
      client_type:   gap.client_type || null,
      date:          gap.date,
      day_of_week:   gap.day_of_week,
      start_time,
      end_time,
      hours:         gap.hours,
      status:        "cover",
      booking_status: confirmed ? "confirmed" : "provisional",
      is_cover:      coding.is_cover,
      project_code:  coding.project_code,
      service_code:  coding.service_code,
      cover_reason:  input.cover_reason || null,
      workstreams_notes:     input.workstreams_notes || null,
      access_request_needed: Boolean(input.access_request_needed),
      original_gap_id:    gap.shift_id || null,
      gap_id:             slotGapId,
      compliance_checked: confirmed,
      source:     "manual",
      created_by: toUUID(userIdOf(req)),
    });
    await closeGap(gap.id, clinicianId);
    if (slotGapId !== gap.id) await closeGap(slotGapId, clinicianId);
    return created;
  }));

  await logAudit(req, "ASSIGN_COVER", "Shift", {
    resourceId:   coverShift.id,
    clinician_id: clinicianId,
    detail:       `Assigned cover for gap ${gap.id}`,
    before:       { gap: safeJson(gap) },
    after:        { shift: safeJson(coverShift) },
  });
  return ok(res, { gapId, coverShift }, await savedMessage("Cover assigned", coverShift), 201);
}

/* ─── GET /api/v1/rota/cover-requests ──────────────────────────────────────── */
export const getCoverRequests = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const finalStatus = String(req.query.status || "open");

    const requests = await CoverRequest.find({ status: finalStatus });

    return ok(res, {
      status:   finalStatus,
      requests,
      total:    requests.length,
    });
  } catch (err: any) {
    next(err);
  }
};

/* ─── POST /api/v1/rota/send/:clientId ──────────────────────────────────── */
export const sendRotaToClient = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { month, year, recipients } = req.body;
    const client = await findRotaClient(String(req.params.clientId));
    if (!client) return fail(res, 404, "Client not found");
    if (await refuseClient(req, res, client)) return;
    const clientId = client.id;

    // §10 pt13 — a rota that both people have not confirmed is not sent; pt14 — it goes to the client's contacts.
    const confirmation: any = await RotaConfirmation.findOne(clientId, month, year);
    if (!confirmation?.is_confirmed) {
      return fail(res, 409, "The rota is not confirmed yet by both the Workforce VA and the ops manager");
    }
    const unknown = recipients.filter((r: string) => !client.contactEmails.includes(r));
    if (unknown.length) return fail(res, 400, `Not a contact of this client: ${unknown.join(", ")}`);

    const range = monthRange(month, year)!;
    const shifts = (await fetchShiftRows({ start: range.startDate, end: range.endDate, clientId }))
      .filter((s: any) => isBooking(s.status));
    if (shifts.length === 0) return fail(res, 409, "There are no shifts to send for this month");

    await transporter.sendMail({
      from:    process.env.EMAIL_FROM || process.env.EMAIL_USER,
      to:      recipients.join(","),
      subject: `CPS Rota ${String(month).padStart(2, "0")}/${year}`,
      html:    buildRotaEmailHTML(shifts, month, year),
    });

    const distribution = await RotaSend.record({
      client_id:        clientId,
      client_type:      client.type,
      client_name:      client.name,
      month,
      year,
      sent_by:          toUUID((req as any).user?._id || (req as any).user?.id) || null,
      recipient_emails: recipients,
    });

    await logAudit(req, "SEND_ROTA_TO_CLIENT", "RotaSend", {
      // @ts-ignore
      resourceId: distribution.id,
      detail:     `Sent rota to client ${clientId} for ${String(month).padStart(2, "0")}/${year}`,
      before:     null,
      // The addresses themselves are in rota_sends and the contact history.
      after:      { ...safeJson(distribution), recipient_emails: recipients.map(maskEmail) },
    });

    await ContactHistory.create({
      entityType: client.type,
      entityId:   clientId,
      type:       "email",
      subject:    `Rota sent ${String(month).padStart(2, "0")}/${year}`,
      notes:      `Rota distribution sent to ${recipients.join(", ")}`,
      date:       new Date().toISOString(),
      createdBy:  toUUID((req as any).user?._id || (req as any).user?.id) || null,
      metadata: {
        timestamp:       new Date().toISOString(),
        sent_by:         (req as any).user?._id || (req as any).user?.id,
        recipient_emails: recipients,
      },
    });

    return ok(res, distribution, "Rota sent");
  } catch (err: any) {
    if (err.statusCode) return fail(res, err.statusCode, err.message);
    next(err);
  }
};

/* ─── POST /api/v1/rota/seed-shifts ───────────────────────────────────────── */
export const seedShiftsFromJson = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const seedDataPath = join(__dirname, "../seed-data/shifts.json");
    const rawText      = await readFile(seedDataPath, "utf8");
    const rows         = JSON.parse(rawText);

    const clinicians  = await Clinician.find({}).lean();
    const emailToId   = new Map(
      clinicians
        .filter((c: any) => c?.email)
        .map((c: any) => [String(c.email).toLowerCase(), String(c._id || c.id)])
    );

    const practices = await query(
      `SELECT id, data->>'odsCode' AS ods FROM app_records WHERE model IN ('practice', 'Practice') AND data->>'odsCode' <> ''`
    );
    const odsToId = new Map(practices.rows.map((p: any) => [String(p.ods).toUpperCase(), p.id]));

    let inserted = 0, skipped = 0, failed = 0;

    for (const raw of rows) {
      const realKeys = Object.keys(raw || {}).filter((k) => k !== "_comment");
      if (!realKeys.length) continue;

      const practice_id = odsToId.get(String(raw._practiceOdsCode || "").trim().toUpperCase()) || null;
      if (!practice_id || !raw.date) { skipped++; continue; }

      const clinician_id = raw._clinicianEmail
        ? (emailToId.get(String(raw._clinicianEmail).toLowerCase()) ?? null)
        : null;

      const status     = normaliseShiftStatus(raw.status);
      const start_time = normalizeTime(raw.start_time);

      const existing = await query(
        `SELECT id FROM shifts
         WHERE date = $1 AND practice_id = $2 AND status = $3
           AND COALESCE(start_time::text, '') = COALESCE($4::text, '')
         LIMIT 1`,
        [raw.date, practice_id, status, start_time]
      );

      if (existing.rows?.[0]?.id) { skipped++; continue; }

      const payload = {
        clinician_id:          status === "gap" ? null : clinician_id,
        practice_id,
        date:                  raw.date,
        day_of_week:           raw.day_of_week || null,
        start_time,
        end_time:              normalizeTime(raw.end_time),
        hours:                 raw.hours != null && raw.hours !== "" ? Number(raw.hours) : null,
        clinical_system:       raw.clinical_system || null,
        status,
        is_cover:              raw.is_cover === true || raw.is_cover === "true",
        project_code:          raw.project_code || null,
        service_code:          raw.service_code ? String(raw.service_code).toUpperCase() : null,
        cover_reason:          raw.cover_reason || null,
        confirmation_received: raw.confirmation_received === true || raw.confirmation_received === "true",
        access_request_needed: raw.access_request_needed === true || raw.access_request_needed === "true",
        client_informed:       raw.client_informed === true || raw.client_informed === "true",
        workstreams_notes:     raw.workstreams_notes || null,
        clinician_notified:    raw.clinician_notified === true || raw.clinician_notified === "true",
        hours_to_cover:        raw.hours_to_cover != null && raw.hours_to_cover !== "" ? Number(raw.hours_to_cover) : null,
        hours_covered:         raw.hours_covered  != null && raw.hours_covered  !== "" ? Number(raw.hours_covered)  : null,
        compliance_checked:    raw.compliance_checked === true || raw.compliance_checked === "true",
        source:                raw.source || "manual",
        created_by:            toUUID((req as any).user?._id || (req as any).user?.id) || null,
      };

      try {
        validateCoverEntry(payload);
        const shift: any = await Shift.create(payload);
        if (shift.status === "gap") await recordGap(shift);
        inserted++;
      } catch (e) {
        failed++;
      }
    }

    await logAudit(req, "ROTA_SEED_SHIFTS", "Shift", {
      detail: `Seeded shifts from JSON: ${inserted} inserted, ${skipped} skipped, ${failed} failed`,
      after:  { inserted, skipped, failed },
    });

    return ok(res, { inserted, skipped, failed }, "Shifts seeded");
  } catch (err: any) {
    next(err);
  }
};

/* ─── GET /api/v1/rota/shift/:id ───────────────────────────────────────────── */
export const getRotaById = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const shiftId = toUUID(req.params.id);
    if (!shiftId) return fail(res, 400, "Invalid id");
    const shift: any = await Shift.findById(shiftId);
    if (!shift) return fail(res, 404, "Not found");
    return ok(res, shift, "Shift details");
  } catch (err: any) {
    next(err);
  }
};

/* ─── Aliases ────────────────────────────────────────────────────────────── */
const currentClinicianId = (req: any) =>
  normalizeClinicianId((req as any).user?.clinicianId) ||
  normalizeClinicianId((req as any).user?.clinician_id);

async function resolveRequestClinicianId(req: any) {
  let id = currentClinicianId(req);
  if (!id && (req as any).user?.role === "clinician") {
    id = await resolveClinicianIdForUser((req as any).user);
    if (id) (req as any).user.clinicianId = id;
  }
  return id;
}

const sqlMonthRange = (month: any, year: any) => {
  const range = monthRange(month, year);
  if (!range) return null;
  const endInclusive = new Date(`${range.endDate}T00:00:00Z`);
  endInclusive.setUTCDate(endInclusive.getUTCDate() - 1);
  return { ...range, endInclusive: endInclusive.toISOString().slice(0, 10) };
};

export { toDateOnly };

/** The notes on a shift are for staff; a clinician does not get them. */
const forCaller = (req: any, shifts: any[]) =>
  req.user?.role === "clinician" ? shifts.map(({ workstreams_notes, ...shift }: any) => shift) : shifts;

export const mapRotaShiftRow = (row: any = {}) => ({
  ...row,
  date: toDateOnly(row.shift_date),
  shift_date: toDateOnly(row.shift_date),
  status: row.shift_type || row.status,
  shift_type: row.shift_type || row.status,
  practice_id: row.surgery_id || row.practice_id,
  practice_name: row.surgery_name || row.practice_name,
  clinical_system: row.clinical_system || null,
  hourly_rate:
    row.hourly_rate != null && row.hourly_rate !== ""
      ? Number(row.hourly_rate)
      : null,
  rate:
    row.hourly_rate != null && row.hourly_rate !== ""
      ? Number(row.hourly_rate)
      : row.rate != null
      ? Number(row.rate)
      : null,
  total_hours: row.expected_hours != null ? Number(row.expected_hours) : row.hours != null ? Number(row.hours) : null,
  hours: row.expected_hours != null ? Number(row.expected_hours) : row.hours != null ? Number(row.hours) : null,
});

const mapShiftTableRow = (row: any = {}) => {
  const status = normaliseShiftStatus(row.status);
  const hours = row.hours != null ? Number(row.hours) : null;
  return mapRotaShiftRow({
    id: row.id,
    clinician_id: row.clinician_id,
    surgery_id: row.practice_id,
    client_id: row.client_id,
    client_type: row.client_type,
    shift_date: row.date,
    shift_type: status,
    status,
    booking_status: row.booking_status,
    start_time: row.start_time,
    end_time: row.end_time,
    expected_hours: hours,
    hours,
    is_cover: row.is_cover,
    project_code: row.project_code,
    service_code: row.service_code,
    hourly_rate: row.hourly_rate,
    clinical_system: row.clinical_system,
    workstreams_notes: row.workstreams_notes,
    is_filled: status === "working" && !!row.clinician_id,
    clinician_name: row.clinician_name,
    surgery_name: row.practice_name,
    practice_name: row.practice_name,
    pcn_name: row.pcn_name,
    source: "shifts",
  });
};

/** Assigned shifts with their names, for a date range, one clinician and/or one client. `end` is not included. */
export const fetchShiftRows = async ({ start = null, end = null, clinicianId = null, clientId = null }: any) => {
  const result = await query(
    `SELECT s.*,
            COALESCE(c.full_name, cr.data->>'fullName', cr.data->>'name', c.email) AS clinician_name,
            ${SQL_PRACTICE_NAME} AS practice_name,
            ${SQL_CLINICAL_SYSTEM("s")} AS clinical_system,
            pc.name AS pcn_name
       FROM shifts s
       LEFT JOIN clinicians c ON c.id::text = s.clinician_id
       LEFT JOIN app_records cr ON cr.model = 'Clinician' AND cr.id = s.clinician_id
       ${SQL_PRACTICE_JOINS("s.practice_id")}
       LEFT JOIN pcns pc ON pc.id = p.pcn_id
      WHERE ($1::date IS NULL OR s.date >= $1::date)
        AND ($2::date IS NULL OR s.date <  $2::date)
        AND COALESCE(TRIM(s.clinician_id), '') <> ''
        AND ($3::text IS NULL OR TRIM(s.clinician_id) = TRIM($3::text))
        AND ($4::text IS NULL OR s.client_id = $4)
      ORDER BY s.date ASC, clinician_name ASC, s.start_time ASC`,
    [start, end, clinicianId, clientId]
  );
  // A practice stored under two model names joins twice.
  return Array.from(new Map(result.rows.map((r: any) => [r.id, mapShiftTableRow(r)])).values()) as any[];
};

const fetchRotaShifts = async ({ month, year, clinicianId = null }: any) => {
  const range = monthRange(month, year);
  if (!range) return [];
  return fetchShiftRows({ start: range.startDate, end: range.endDate, clinicianId });
};

/** All assigned shifts for a clinician (no month/year cap). */
const fetchAllRotaShiftsForClinician = async (clinicianId: any) => {
  const id = normalizeClinicianId(clinicianId);
  return id ? fetchShiftRows({ clinicianId: id }) : [];
};

const getTimesheetEntries = async (timesheetId: any) => {
  const result = await query(
    `SELECT te.*,
            NULLIF(TRIM(COALESCE(p.name, pr.data->>'name', cl.data->>'name')), '') AS surgery_name,
            CASE WHEN te.actual_hours IS NULL OR te.expected_hours IS NULL
              THEN NULL ELSE ROUND((te.actual_hours - te.expected_hours)::numeric, 2)
            END AS difference
       FROM timesheet_entries te
       LEFT JOIN practices p ON p.id::text = te.surgery_id::text
       LEFT JOIN app_records pr ON pr.model IN ('practice', 'Practice') AND pr.id::text = te.surgery_id::text
       LEFT JOIN app_records cl ON cl.model IN ('Client', 'client') AND cl.id::text = te.surgery_id::text
      WHERE te.timesheet_id = $1
      ORDER BY te.shift_date ASC`,
    [timesheetId]
  );
  return result.rows;
};

const refreshTimesheetTotal = async (timesheetId: any) => {
  const result = await query(
    `UPDATE timesheets
        SET total_hours = COALESCE((
              SELECT ROUND(SUM(COALESCE(actual_hours, 0))::numeric, 2)
                FROM timesheet_entries
               WHERE timesheet_id = $1
            ), 0),
            updated_at = NOW()
      WHERE id = $1
      RETURNING *`,
    [timesheetId]
  );
  return result.rows[0];
};

const ensureTimesheetEntries = async (timesheet: any, month: any, year: any) => {
  const range = sqlMonthRange(month, year);
  if (!range) return;

  const clinicianId = normalizeClinicianId(timesheet.clinician_id) as string;
  const shifts = await fetchRotaShifts({ month, year, clinicianId });
  const working = shifts.filter((s: any) => {
    const st = String(s.shift_type || s.status || "").toLowerCase();
    return st === "working" || st === "cover";
  });

  for (const day of sumShiftsPerDay(working)) {
    await query(
      `INSERT INTO timesheet_entries (
         timesheet_id, clinician_id, surgery_id, shift_date, expected_hours,
         is_cover, project_code, service_code
       )
       SELECT $1::uuid, $2::uuid, $3::uuid, $4::date, $5::numeric, $6::boolean,
              CASE WHEN $6 THEN 'COVER' ELSE NULL END,
              NULL
       WHERE NOT EXISTS (
         SELECT 1 FROM timesheet_entries te
          WHERE te.timesheet_id = $1
            AND TRIM(te.clinician_id::text) = TRIM($2::text)
            AND te.shift_date = $4::date
            AND COALESCE(te.surgery_id::text, '') = COALESCE($3::text, '')
       )`,
      [
        timesheet.id,
        clinicianId,
        day.practice_id,
        day.date,
        day.hours,
        day.is_cover,
      ]
    );
  }
};

export const getMonthlyRota = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const month = parseIntStrict(req.query.month);
    const year = parseIntStrict(req.query.year);
    if (!monthRange(month, year)) return fail(res, 400, "month and year are required");
    const clinicianId =
      (req as any).user?.role === "clinician" ? await resolveRequestClinicianId(req) : null;
    const shifts = forCaller(req, await fetchRotaShifts({ month, year, clinicianId }));
    const clinicians = new Map();
    for (const shift of shifts) {
      const key = String(shift.clinician_id);
      if (!clinicians.has(key)) {
        clinicians.set(key, {
          clinician: { id: key, _id: key, fullName: shift.clinician_name || "Clinician", name: shift.clinician_name || "Clinician" },
          shifts: {},
        });
      }
      // The grid shows one shift per day: a cancelled one never hides another.
      const days = clinicians.get(key).shifts;
      const shown = days[shift.shift_date];
      if (!shown || shown.status === "cancelled" || shift.status !== "cancelled") days[shift.shift_date] = shift;
    }
    return ok(res, { month, year, shifts, clinicians: Array.from(clinicians.values()) });
  } catch (err: any) {
    next(err);
  }
};

/** POST /api/v1/rota/generate — ROT 01, see lib/rotaGeneration. */
export const generateMonthlyRotaFromPatterns = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { month, year } = req.body;
    const range = sqlMonthRange(month, year)!;
    const { shiftIds, onLeave, skipped } = await generateRota(req, year, range.startDate, range.endInclusive);
    const result = {
      created: shiftIds.length,
      on_leave: onLeave,
      skipped: Object.values(skipped).reduce((sum, n) => sum + n, 0),
      skipped_by_reason: skipped,
      bank_holidays: [...bankHolidaysOf(year)].map(([date, name]) => ({ date, name }))
        .filter((h) => h.date >= range.startDate && h.date <= range.endInclusive),
    };
    await logAudit(req, "GENERATE_ROTA", "Shift", {
      detail: `Generated the rota for ${month}/${year}: ${result.created} shifts created, ${result.skipped} skipped`,
      before: null,
      after:  { month, year, ...result, shift_ids: shiftIds },
    });
    return ok(res, result, "Monthly rota generated", 201);
  } catch (err: any) {
    if (err.statusCode) return fail(res, err.statusCode, err.message);
    next(err);
  }
};

export const getRotaGaps = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const days = Number(req.query.days) || 14;
    const gaps = (await openGaps(days)).map((shift: any) => {
      const startsAt = new Date(`${shift.shift_date}T${shift.start_time || "00:00:00"}Z`).getTime();
      const hoursUntil = (startsAt - Date.now()) / 3600000;
      return { ...shift, urgent: hoursUntil <= 48, urgency: hoursUntil <= 24 ? "critical" : hoursUntil <= 48 ? "urgent" : "normal", isCritical: hoursUntil <= 24, isUrgent: hoursUntil <= 48 };
    });
    return ok(res, { days, gaps, total: gaps.length, urgent: gaps.filter((g: any) => g.urgency === "urgent").length, critical: gaps.filter((g: any) => g.urgency === "critical").length });
  } catch (err: any) {
    next(err);
  }
};

/** POST /api/v1/rota/send-to-clients — marks the month's shifts of every confirmed client as sent. It sends no email. */
export const sendRotaToClients = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { month, year } = req.body;
    const range = monthRange(month, year)!;
    // Only what both people have confirmed (§10 pt13), and for an ops manager only their own clients (pt12).
    const confirmed = (await RotaConfirmation.find({ month, year })).filter((c: any) => c.is_confirmed);
    const { rows: marked } = await query(
      `SELECT id, client_id FROM shifts
        WHERE client_id = ANY($1) AND date >= $2::date AND date < $3::date AND sent_to_client IS NOT TRUE`,
      [[...(await editableClients(req, confirmed as any))], range.startDate, range.endDate]
    );
    await query(`UPDATE shifts SET sent_to_client = true, updated_at = NOW() WHERE id = ANY($1::uuid[])`, [marked.map((r: any) => r.id)]);

    const clients = new Set(marked.map((r: any) => r.client_id)).size;
    await logAudit(req, "MARK_ROTA_SENT", "Shift", {
      detail: `Marked ${marked.length} shifts of ${clients} clients as sent for ${month}/${year}`,
      before: { sent_to_client: false },
      after:  { sent_to_client: true, month, year, shift_ids: marked.map((r: any) => r.id) },
    });
    return ok(res, { month, year, clients, shifts: marked.length }, `Rota marked as sent for ${clients} confirmed clients`);
  } catch (err: any) {
    next(err);
  }
};

const isAllScope = (req: any) =>
  req.query.scope === "all" ||
  req.query.all === "true" ||
  req.query.all === "1";

export const getMyRota = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const clinicianId = await resolveRequestClinicianId(req);
    if (!clinicianId) return fail(res, 403, "Clinician profile is not linked to this user");

    if (isAllScope(req)) {
      const shifts = forCaller(req, await fetchAllRotaShiftsForClinician(clinicianId));
      return ok(res, { scope: "all", clinicianId, shifts, total: shifts.length });
    }

    const month = parseIntStrict(req.query.month);
    const year = parseIntStrict(req.query.year);
    if (!monthRange(month, year)) {
      const shifts = forCaller(req, await fetchAllRotaShiftsForClinician(clinicianId));
      return ok(res, { scope: "all", clinicianId, shifts, total: shifts.length });
    }

    const shifts = forCaller(req, await fetchRotaShifts({ month, year, clinicianId }));
    return ok(res, { scope: "month", month, year, clinicianId, shifts, total: shifts.length });
  } catch (err: any) {
    next(err);
  }
};

export const getTimesheetForMonth = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const clinicianId = await resolveRequestClinicianId(req);
    if (!clinicianId) return fail(res, 403, "Clinician profile is not linked to this user");

    if (isAllScope(req)) {
      const shifts = forCaller(req, await fetchAllRotaShiftsForClinician(clinicianId));
      const timesheetsResult = await query(
        `SELECT ts.*,
                COUNT(te.id)::int AS entry_count
           FROM timesheets ts
           LEFT JOIN timesheet_entries te ON te.timesheet_id = ts.id
          WHERE TRIM(ts.clinician_id::text) = TRIM($1::text)
          GROUP BY ts.id
          ORDER BY ts.year DESC, ts.month DESC`,
        [clinicianId]
      );
      const timeEntriesResult = await query(
        `SELECT te.*,
                COALESCE(p.name, pr.data->>'name', te.surgery_id::text) AS surgery_name
           FROM timesheet_entries te
           LEFT JOIN practices p ON p.id = te.surgery_id
           LEFT JOIN app_records pr ON pr.model = 'practice' AND pr.id = te.surgery_id::text
          WHERE TRIM(te.clinician_id::text) = TRIM($1::text)
          ORDER BY te.shift_date DESC`,
        [clinicianId]
      );
      return ok(res, {
        scope: "all",
        clinicianId,
        shifts,
        timesheets: timesheetsResult.rows,
        entries: timeEntriesResult.rows,
        totalShifts: shifts.length,
      });
    }

    const month = parseIntStrict(req.query.month);
    const year = parseIntStrict(req.query.year);
    if (!monthRange(month, year)) return fail(res, 400, "month and year are required (or use scope=all)");

    const result = await query(
      `INSERT INTO timesheets (clinician_id, month, year)
       VALUES ($1, $2, $3)
       ON CONFLICT (clinician_id, month, year) DO UPDATE SET updated_at = timesheets.updated_at
       RETURNING *`,
      [toUUID(clinicianId) || clinicianId, month, year]
    );
    await ensureTimesheetEntries(result.rows[0], month, year);
    const timesheet = await refreshTimesheetTotal(result.rows[0].id);
    const entries = await getTimesheetEntries(timesheet.id);
    const shifts = forCaller(req, await fetchRotaShifts({ month, year, clinicianId }));
    return ok(res, { scope: "month", month, year, timesheet, entries, shifts });
  } catch (err: any) {
    next(err);
  }
};

/** Clinician saves hours for a rota shift → ensure timesheet + entry, then update. */
export const upsertTimesheetEntryForShift = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const clinicianId = await resolveRequestClinicianId(req);
    if (!clinicianId) return fail(res, 403, "Clinician profile is not linked to this user");

    const shiftId = toUUID(req.params.shiftId);
    if (!shiftId) return fail(res, 400, "Invalid shift id");

    const s: any = await Shift.findById(shiftId);
    const shiftRow: any = s && {
      clinician_id: s.clinician_id,
      surgery_id: toUUID(s.practice_id),
      shift_date: s.date,
      start_time: s.start_time,
      end_time: s.end_time,
    };

    if (!shiftRow) return fail(res, 404, "Shift not found");
    if (String(shiftRow.clinician_id) !== String(clinicianId)) {
      return fail(res, 403, "Cannot update another clinician's shift");
    }

    const dateStr = String(shiftRow.shift_date).slice(0, 10);
    const [y, m] = dateStr.split("-").map(Number);
    const month = parseIntStrict(req.body?.month) || m;
    const year = parseIntStrict(req.body?.year) || y;
    if (!monthRange(month, year)) return fail(res, 400, "Invalid month/year");

    const tsResult = await query(
      `INSERT INTO timesheets (clinician_id, month, year)
       VALUES ($1, $2, $3)
       ON CONFLICT (clinician_id, month, year) DO UPDATE SET updated_at = timesheets.updated_at
       RETURNING *`,
      [toUUID(clinicianId) || clinicianId, month, year]
    );
    const timesheet = tsResult.rows[0];

    // Timesheet entries are per practice and day until Module 09, so two shifts there share one.
    const sameDay = (await Shift.find({ clinician_id: s.clinician_id, practice_id: s.practice_id, date: dateStr }))
      .filter((other: any) => ["working", "cover"].includes(other.status) || other.id === s.id);
    const [day] = sumShiftsPerDay(sameDay);

    const existingEntry = await query(
      `SELECT id, actual_hours FROM timesheet_entries
        WHERE timesheet_id = $1
          AND TRIM(clinician_id::text) = TRIM($2::text)
          AND shift_date = $3::date
          AND COALESCE(surgery_id::text, '') = COALESCE($4::text, '')
        LIMIT 1`,
      [timesheet.id, clinicianId, dateStr, shiftRow.surgery_id || null]
    );

    let entryId = existingEntry.rows[0]?.id;
    if (entryId && existingEntry.rows[0].actual_hours != null && sameDay.length > 1) {
      return fail(res, 409, "There is more than one shift at this practice on this day and its hours are already saved. Change the day's entry on the timesheet instead.");
    }
    if (!entryId) {
      const inserted = await query(
        `INSERT INTO timesheet_entries (
           timesheet_id, clinician_id, surgery_id, shift_date, expected_hours,
           is_cover, project_code, service_code, start_time, end_time
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id`,
        [
          timesheet.id,
          clinicianId,
          shiftRow.surgery_id || null,
          dateStr,
          day.hours,
          day.is_cover,
          day.is_cover ? "COVER" : null,
          null,
          shiftRow.start_time || null,
          shiftRow.end_time || null,
        ]
      );
      entryId = inserted.rows[0].id;
    }

    const start = normalizeTime(req.body?.start_time ?? shiftRow.start_time);
    const end = normalizeTime(req.body?.end_time ?? shiftRow.end_time);
    const updated = await query(
      `UPDATE timesheet_entries
          SET start_time = $1, end_time = $2, notes = $3,
              actual_hours = $4, updated_at = NOW()
        WHERE id = $5 RETURNING *`,
      [start, end, req.body?.notes || null, computeHours(start, end), entryId]
    );
    await refreshTimesheetTotal(timesheet.id);
    const refreshed = await query(`SELECT * FROM timesheets WHERE id = $1`, [timesheet.id]);

    return ok(res, {
      entry: updated.rows[0],
      timesheet: refreshed.rows[0],
    }, "Hours saved for shift");
  } catch (err: any) {
    next(err);
  }
};

export const updateTimesheetEntry = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const clinicianId = await resolveRequestClinicianId(req);
    const entryId = toUUID(req.params.id);
    if (!entryId) return fail(res, 400, "Invalid entry id");
    const existing = await query(`SELECT * FROM timesheet_entries WHERE id = $1 LIMIT 1`, [entryId]);
    const entry = existing.rows[0];
    if (!entry) return fail(res, 404, "Timesheet entry not found");
    if (String(entry.clinician_id) !== String(clinicianId)) return fail(res, 403, "Cannot update another clinician's timesheet entry");
    const start = normalizeTime(req.body?.start_time);
    const end = normalizeTime(req.body?.end_time);
    const result = await query(
      `UPDATE timesheet_entries
          SET start_time = $1, end_time = $2, notes = $3,
              actual_hours = $4, updated_at = NOW()
        WHERE id = $5 RETURNING *`,
      [start, end, req.body?.notes || null, computeHours(start, end), entryId]
    );
    await refreshTimesheetTotal(entry.timesheet_id);
    return ok(res, result.rows[0], "Timesheet entry updated");
  } catch (err: any) {
    next(err);
  }
};

export const submitTimesheet = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const clinicianId = await resolveRequestClinicianId(req);
    const timesheetId = toUUID(req.params.id);
    const timesheetResult = await query(`SELECT * FROM timesheets WHERE id = $1 LIMIT 1`, [timesheetId]);
    const timesheet = timesheetResult.rows[0];
    if (!timesheet) return fail(res, 404, "Timesheet not found");
    if (String(timesheet.clinician_id) !== String(clinicianId)) return fail(res, 403, "Cannot submit another clinician's timesheet");
    const entries = await getTimesheetEntries(timesheetId);
    const incomplete = entries.filter((entry: any) => !entry.start_time || !entry.end_time || (entry.is_cover && (entry.project_code !== "COVER" || !entry.service_code)));
    // @ts-ignore
    if (incomplete.length) return fail(res, 400, "Timesheet has incomplete entries", { incomplete_entries: incomplete });
    const updated = await query(`UPDATE timesheets SET status = 'submitted', submitted_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING *`, [timesheetId]);
    return ok(res, { ...updated.rows[0], entries }, "Timesheet submitted");
  } catch (err: any) {
    next(err);
  }
};

export const getPendingTimesheets = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await query(
      `SELECT ts.*,
              COALESCE(c.full_name, c.email, ts.clinician_id::text) AS clinician_name,
              COUNT(te.id)::int AS total_entries,
              COALESCE(ROUND(SUM(te.expected_hours)::numeric, 2), 0) AS expected_hours,
              COALESCE(ROUND(SUM(te.actual_hours)::numeric, 2), 0) AS actual_hours
         FROM timesheets ts
         LEFT JOIN clinicians c ON c.id = ts.clinician_id
         LEFT JOIN timesheet_entries te ON te.timesheet_id = ts.id
        WHERE ts.status = 'submitted'
        GROUP BY ts.id, c.full_name, c.email
        ORDER BY ts.submitted_at ASC`
    );
    return ok(res, result.rows);
  } catch (err: any) {
    next(err);
  }
};

export const getTimesheetDetail = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const timesheetId = toUUID(req.params.id);
    const result = await query(
      `SELECT ts.*, COALESCE(c.full_name, c.email, ts.clinician_id::text) AS clinician_name
         FROM timesheets ts
         LEFT JOIN clinicians c ON c.id = ts.clinician_id
        WHERE ts.id = $1 LIMIT 1`,
      [timesheetId]
    );
    if (!result.rows[0]) return fail(res, 404, "Timesheet not found");
    const entries = await getTimesheetEntries(timesheetId);
    return ok(res, { ...result.rows[0], entries });
  } catch (err: any) {
    next(err);
  }
};

export const getClinicianTimesheetForAdmin = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const clinicianId = toUUID(req.params.clinicianId);
    const month = parseIntStrict(req.query.month);
    const year = parseIntStrict(req.query.year);
    if (!clinicianId) return fail(res, 400, "Invalid clinician id");
    if (!monthRange(month, year)) return fail(res, 400, "month and year are required");

    const result = await query(
      `SELECT ts.*, COALESCE(c.full_name, c.email, ts.clinician_id::text) AS clinician_name
         FROM timesheets ts
         LEFT JOIN clinicians c ON c.id = ts.clinician_id
        WHERE ts.clinician_id = $1 AND ts.month = $2 AND ts.year = $3
        LIMIT 1`,
      [clinicianId, month, year]
    );

    if (!result.rows[0]) {
      return ok(res, {
        clinician_id: clinicianId,
        month,
        year,
        status: "draft",
        entries: [],
        history: [],
      }, "No timesheet created for this month yet");
    }

    const entries = await getTimesheetEntries(result.rows[0].id);
    const history = await query(
      `SELECT id, month, year, status, submitted_at, approved_at, rejected_at, rejection_reason, total_hours
         FROM timesheets
        WHERE clinician_id = $1
        ORDER BY year DESC, month DESC`,
      [clinicianId]
    );

    return ok(res, { ...result.rows[0], entries, history: history.rows });
  } catch (err: any) {
    next(err);
  }
};

export const approveTimesheet = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await query(
      `UPDATE timesheets
          SET status = 'approved', approved_by = $2, approved_at = NOW(),
              invoice_sent = false, updated_at = NOW()
        WHERE id = $1 RETURNING *`,
      [toUUID(req.params.id), toUUID((req as any).user?._id || (req as any).user?.id)]
    );
    if (!result.rows[0]) return fail(res, 404, "Timesheet not found");
    return ok(res, result.rows[0], "Timesheet approved");
  } catch (err: any) {
    next(err);
  }
};

export const rejectTimesheet = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const reason = String(req.body?.rejection_reason || "").trim();
    if (!reason) return fail(res, 400, "rejection_reason is required");
    const result = await query(
      `UPDATE timesheets
          SET status = 'rejected', rejected_by = $2, rejected_at = NOW(),
              rejection_reason = $3, updated_at = NOW()
        WHERE id = $1 RETURNING *`,
      [toUUID(req.params.id), toUUID((req as any).user?._id || (req as any).user?.id), reason]
    );
    if (!result.rows[0]) return fail(res, 404, "Timesheet not found");
    return ok(res, result.rows[0], "Timesheet rejected");
  } catch (err: any) {
    next(err);
  }
};
