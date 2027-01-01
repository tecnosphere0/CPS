/**
 * controllers/leaveController.ts — Module 3
 *
 * Endpoints under /api/clinicians/:id/leave
 *   GET    /                → entries + balances per contract
 *   POST   /                → add entry  (auto-calc days when not supplied)
 *   PUT    /:entryId        → update / approve
 *   DELETE /:entryId        → delete
 */

import { Request, Response, NextFunction } from "express";
import ClinicianLeaveEntry from "../models/ClinicianLeaveEntry.js";
import Clinician           from "../models/Clinician.js";
import { logAudit }        from "../middleware/auditLogger.js";
import { normalizeId }     from "../lib/ids.js";
import { calcAllBalances, calcOtherLeave, dayCount } from "../lib/leaveCalc.js";
import { validateAnnualLeaveBalance } from "../lib/leaveValidation.js";
import { inTransaction, query } from "../config/db.js";
import { lockBookings } from "../lib/bookingRules.js";
import { toDateOnly } from "../lib/dateOnly.js";
import { handOverCover, recordGap, reopenGap } from "../lib/rotaGaps.js";
import { logRequestChanges } from "../lib/gapAudit.js";
import CoverRequest from "../models/CoverRequest.js";
import Gap, { UNFILLED_STATUSES } from "../models/Gap.js";
import { raiseUrgentCover } from "../services/rotaGapService.js";
import { idsOfClinician } from "../lib/clinicianRestriction.js";
import { releaseLeave, SQL_BEFORE_LEAVE } from "../lib/leaveRestore.js";
import ClinicianSupervisionLog from "../models/ClinicianSupervisionLog.js";
import { resolveClinicianIdForUser } from "../lib/clinicianLink.js";
import { assertClinicianAccess } from "../lib/clinicianAccess.js";
import User from "../models/User.js";
import { v4 as uuidv4 } from "uuid";
import { sanitizeLeavePayload } from "../lib/leaveSerializer.js";

const safeJson = (v: any) => JSON.parse(JSON.stringify(v ?? null));
const toId = (v: any) => normalizeId(v);

const eachDateISO = (startDate: any, endDate: any) => {
  const out = [];
  const d = new Date(`${String(startDate).slice(0, 10)}T00:00:00Z`);
  const end = new Date(`${String(endDate).slice(0, 10)}T00:00:00Z`);
  while (d <= end) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
};

const inDateRange = (iso: any, from: any, to: any) => {
  const d = String(iso || "").slice(0, 10);
  return d >= from && d <= to;
};

async function createNotificationAndActionItems({
  clinician,
  stakeholders,
  dates,
  meetings,
  leaveType,
  actorId,
  sourceLeaveId,
}: any) {
  if (!stakeholders.length) return;
  const clinicianName = clinician?.fullName || clinician?.email || "Clinician";
  const dateSummary = dates.join(", ");
  const actionText =
    leaveType === "sick"
      ? `Absence cover/reschedule needed for ${clinicianName} (${dateSummary}).`
      : `Leave impact review needed for ${clinicianName} (${dateSummary}).`;

  for (const user of stakeholders) {
    await query(
      `INSERT INTO app_records (model, id, data, created_at, updated_at)
       VALUES ($1, $2, $3::jsonb, NOW(), NOW())`,
      [
        "notification",
        uuidv4(),
        JSON.stringify({
          type: "absence_alert",
          userId: user._id,
          clinicianId: clinician?._id || null,
          clinicianName,
          leaveType,
          dates,
          meetingCount: meetings.length,
          message: `${clinicianName} marked ${leaveType} absent. Please review supervision/ops schedule.`,
          sourceLeaveId: sourceLeaveId || null,
          read: false,
          createdBy: actorId || null,
          createdAt: new Date().toISOString(),
        }),
      ]
    );

    await query(
      `INSERT INTO app_records (model, id, data, created_at, updated_at)
       VALUES ($1, $2, $3::jsonb, NOW(), NOW())`,
      [
        "action_item",
        uuidv4(),
        JSON.stringify({
          ownerId: user._id,
          ownerRole: user.role || "",
          clinicianId: clinician?._id || null,
          title: "Absence follow-up required",
          detail: actionText,
          dueDate: dates[0] || null,
          status: "open",
          source: "leave_absence_workflow",
          sourceLeaveId: sourceLeaveId || null,
          meetingCount: meetings.length,
          createdBy: actorId || null,
          createdAt: new Date().toISOString(),
        }),
      ]
    );
  }
}

export const syncLeaveToRota = async ({ clinicianId, leaveType, startDate, endDate, actorId, sourceLeaveId }: any) => {
  const rotaStatus =
    leaveType === "annual" ? "annual_leave"
    : leaveType === "sick" ? "sick"
    : leaveType === "cppe" ? "cppe_training"
    : null;
  if (!rotaStatus) return;
  const dates = eachDateISO(startDate, endDate);
  const cid = String(clinicianId);
  const ids = await idsOfClinician(cid);
  const readShifts = async (where: string, params: any[]) =>
    (await query(`SELECT * FROM shifts WHERE ${where} ORDER BY date, id FOR UPDATE`, params)).rows.map((r: any) => ({ ...r, date: toDateOnly(r.date) }));
  // After a rota that is being generated for this clinician: its shifts get the leave too.
  const changed = await inTransaction(async () => {
    await lockBookings(ids);
    // A cancelled shift stays cancelled.
    const before = await readShifts(`clinician_id = ANY($1) AND date = ANY($2::date[]) AND status NOT IN ('cancelled', 'gap')`, [ids, dates]);
    const shiftIds = before.map((s: any) => s.id);
    await query(
      `UPDATE shifts SET before_leave = ${SQL_BEFORE_LEAVE}, status = $1, hours = 0, source = $2, source_leave_id = $3, updated_at = NOW() WHERE id = ANY($4::uuid[])`,
      [rotaStatus, `${leaveType}_log`, sourceLeaveId || null, shiftIds]
    );
    const gapIds = [...before.map((s: any) => s.gap_id).filter(Boolean),
      ...(await query(`SELECT id FROM gaps WHERE shift_id = ANY($1::uuid[])`, [shiftIds])).rows.map((g: any) => g.id)];
    const requestsBefore = await CoverRequest.forGaps(gapIds);
    if (rotaStatus === "cppe_training") {
      // Cover that is on a training day fills its gap no more, and a training day is no gap that could stand for it.
      for (const shift of before.filter((s: any) => s.gap_id)) {
        await handOverCover(shift.id, shift.gap_id);
        await query(`UPDATE shifts SET gap_id = NULL WHERE id = $1`, [shift.id]);
        await reopenGap(shift.gap_id);
      }
    }
    const after = await readShifts(`id = ANY($1::uuid[])`, [shiftIds]);
    // Module 05 §10 pt4 — approved leave and sickness leave the slot unfilled; a CPPE training day is no gap.
    for (const [i, shift] of after.entries()) {
      if (UNFILLED_STATUSES.includes(rotaStatus)) {
        const gap: any = await recordGap(shift);
        if (!UNFILLED_STATUSES.includes(before[i].status)) await CoverRequest.reopenForGap(gap.id);
      } else {
        const gap: any = await Gap.findByIdOrShiftId(shift.id);
        if (gap && !(await Gap.hasCover(gap.id))) await CoverRequest.cancelForGap(gap.id);
      }
    }
    for (const date of dates) {
      await query(
        `UPDATE timesheet_entries te
            SET expected_hours = 0,
                actual_hours = 0,
                notes = COALESCE(NULLIF(TRIM(te.notes), ''), '') || CASE WHEN TRIM(COALESCE(te.notes, '')) = '' THEN $1 ELSE ' | ' || $1 END,
                updated_at = NOW()
          FROM timesheets ts
         WHERE te.timesheet_id = ts.id
           AND TRIM(te.clinician_id::text) = TRIM($2)
           AND te.shift_date = $3::date
           AND ts.status IN ('draft', 'rejected')`,
        [`On ${leaveType} leave`, cid, date]
      );
    }
    return { before, after, requestsBefore, requestsAfter: await CoverRequest.forGaps(gapIds) };
  });
  if (changed.after.length > 0) {
    await logAudit({ user: { _id: actorId, role: "system" } } as any, "UPDATE_SHIFTS_FOR_LEAVE", "Shift", {
      resourceId: sourceLeaveId || null, clinician_id: cid,
      detail: `${changed.after.length} shifts set to ${rotaStatus} for approved leave from ${dates[0]} to ${dates[dates.length - 1]}`,
      before: { shifts: safeJson(changed.before) }, after: { shifts: safeJson(changed.after) },
    });
    await logRequestChanges({ user: { _id: actorId, role: "system" } } as any, changed.requestsBefore, changed.requestsAfter, "approved leave");
    await raiseUrgentCover([...changed.after.map((s: any) => s.id), ...changed.before.map((s: any) => s.gap_id)]);
  }
  if (leaveType === "annual") {
    const supervision = await ClinicianSupervisionLog.find({ clinician: clinicianId }).lean();
    const supervisionDates = new Set((supervision || []).map((s: any) => String(s.sessionDate || "").slice(0, 10)));
    const clashes = dates.filter((d) => supervisionDates.has(d));
    if (clashes.length > 0) {
      // Trainer alert + audit log marker
      await logAudit({ user: { _id: actorId, role: "system" } } as any, "LEAVE_SUPERVISION_CLASH_ALERT", "ClinicianLeaveEntry", {
        detail: `Annual leave clashes with supervision on ${clashes.join(", ")}`,
        after: { clinicianId, clashes, notifyTo: ["Stacey", "Sonia"] },
      });
    }
  }

  // CPS rule: when clinician is absent (especially sickness), notify relevant SLT hosts
  if (leaveType === "sick") {
    const rangeDates = eachDateISO(startDate, endDate);
    const from = rangeDates[0];
    const to = rangeDates[rangeDates.length - 1];

    const clinician = await Clinician.findById(clinicianId).lean();
    const meetings = await ClinicianSupervisionLog.find({ clinician: clinicianId }).lean();
    const impactedMeetings = (meetings || []).filter((m: any) =>
      inDateRange(m.sessionDate, from, to)
    );

    const stakeholderIds = new Set<string>();
    impactedMeetings.forEach((m: any) => {
      if (m.supervisor) stakeholderIds.add(String(m.supervisor));
    });
    if (clinician?.supervisor) stakeholderIds.add(String(clinician.supervisor));
    if (clinician?.opsLead) stakeholderIds.add(String(clinician.opsLead));

    const roleStakeholders = await User.find({}).lean();
    roleStakeholders
      .filter((u: any) => ["ops_manager", "training", "super_admin"].includes(String(u.role || "")))
      .forEach((u: any) => stakeholderIds.add(String(u._id)));

    const stakeholders = roleStakeholders.filter((u: any) => stakeholderIds.has(String(u._id)));
    await createNotificationAndActionItems({
      clinician,
      stakeholders,
      dates: rangeDates,
      meetings: impactedMeetings,
      leaveType,
      actorId,
      sourceLeaveId,
    });

    await logAudit({ user: { _id: actorId, role: "system" } } as any, "ABSENCE_NOTIFICATION_TRIGGERED", "ClinicianLeaveEntry", {
      resourceId: sourceLeaveId || null,
      detail: `Absence workflow triggered for clinician ${clinicianId}`,
      after: {
        clinicianId,
        leaveType,
        startDate,
        endDate,
        notifiedUsers: stakeholders.map((u: any) => ({ id: u._id, role: u.role, email: u.email })),
        impactedMeetings: impactedMeetings.map((m: any) => ({
          id: m._id,
          sessionDate: m.sessionDate,
          supervisor: m.supervisor || null,
        })),
      },
    });
  }
};

const loadLeavePayload = async (id: any) => {
  const clinician = await Clinician.findById(id).lean();
  if (!clinician) return null;
  const entries = await ClinicianLeaveEntry.find({ clinician: id }).lean();
  entries.sort((a: any, b: any) => new Date(b.startDate || 0).getTime() - new Date(a.startDate || 0).getTime());
  return {
    entries,
    balances: calcAllBalances(entries),
    other: calcOtherLeave(entries),
  };
};

const rangesOverlap = (aStart: any, aEnd: any, bStart: any, bEnd: any) => {
  const a0 = String(aStart || "").slice(0, 10);
  const a1 = String(aEnd || aStart || "").slice(0, 10);
  const b0 = String(bStart || "").slice(0, 10);
  const b1 = String(bEnd || bStart || "").slice(0, 10);
  return a0 <= b1 && b0 <= a1;
};

const hasApprovedLeaveClash = async (clinicianId: any, startDate: any, endDate: any) => {
  const all = await ClinicianLeaveEntry.find({ approved: true, leaveType: "annual" }).lean();
  return all.some(
    (e: any) =>
      String(e.clinician) !== String(clinicianId) &&
      rangesOverlap(e.startDate, e.endDate, startDate, endDate)
  );
};

/* ─── SELF (clinician portal) ────────────────────────────── */
export const getMyLeave = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = await resolveClinicianIdForUser((req as any).user);
    if (!id) {
      return res.status(404).json({
        message: "No clinician profile linked to your account. Contact admin.",
      });
    }
    const payload = await loadLeavePayload(id);
    if (!payload) return res.status(404).json({ message: "Clinician not found" });
    // CPS Module 01 Requirement: Clinicians must NEVER see leave balances
    const { balances, other, ...clinicianData } = payload;
    res.json({ ...clinicianData, clinicianId: id });
  } catch (err) {
    next(err);
  }
};

/* ─── LIST ───────────────────────────────────────────────── */
export const getLeave = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // @ts-ignore
    const id = await assertClinicianAccess(req, req.params.id);
    const payload = await loadLeavePayload(id);
    if (!payload) return res.status(404).json({ message: "Clinician not found" });
    // CPS Module 01 Requirement: Redact leave balances if requester is a clinician
    if ((req as any).user?.role === "clinician") {
      const { balances, other, ...clinicianData } = payload;
      return res.json(clinicianData);
    }
    res.json(payload);
  } catch (err) {
    next(err);
  }
};

/* ─── ADD ────────────────────────────────────────────────── */
export const addLeave = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // @ts-ignore
    const id = await assertClinicianAccess(req, req.params.id);

    const clinician = await Clinician.findById(id).lean();
    if (!clinician) return res.status(404).json({ message: "Clinician not found" });

    const body = req.body || {};
    const startDate = body.startDate || null;
    const endDate   = body.endDate   || startDate;

    if (!startDate || !endDate)
      return res.status(400).json({ message: "startDate and endDate are required" });

    const days = body.days != null && body.days !== ""
      ? Number(body.days)
      : dayCount(startDate, endDate);

    const leaveTypeMap: Record<string, string> = {
      "Annual Leave": "annual",
      annual: "annual",
      Sick: "sick",
      sick: "sick",
      CPPE: "cppe",
      cppe: "cppe",
      "Training Leave": "other",
      other: "other",
    };
    const leaveType = leaveTypeMap[body.leaveType] || body.leaveType || "annual";
    const contract = body.contract || body.contractType || clinician.contractType || "ARRS";

    if (leaveType === "annual") {
      const existing = await ClinicianLeaveEntry.find({ clinician: id }).lean();
      const block = validateAnnualLeaveBalance(existing, {
        contract,
        startDate,
        endDate,
        days,
      });
      if (block.blocked) {
        return res.status(400).json({
          code: block.code,
          message: block.message,
          contractType: block.contractType,
          requestedDays: block.requestedDays,
          ...((req as any).user?.role === "clinician" ? {} : { remainingDays: block.remainingDays }),
        });
      }
    }

    const reqUser = (req as any).user;
    const adminApproved =
      body.approved === true ||
      body.approved === "true" ||
      ["super_admin", "director", "ops_manager"].includes(reqUser?.role);

    const twoWeeksDays = 10;
    const autoApprove =
      !adminApproved &&
      leaveType === "annual" &&
      days <= twoWeeksDays &&
      !(await hasApprovedLeaveClash(id, startDate, endDate));

    const approved = adminApproved || autoApprove;

    const entry = await ClinicianLeaveEntry.create({
      clinician:  id,
      leaveType,
      contract,
      startDate,
      endDate,
      days,
      approved,
      rejected: false,
      approvedBy: approved ? (reqUser?._id || null) : null,
      approvedAt: approved ? new Date().toISOString() : null,
      notes:      body.notes || "",
      createdBy:  reqUser?._id || null,
    });

    await logAudit(req, "ADD_CLINICIAN_LEAVE", "ClinicianLeaveEntry", {
      resourceId: entry._id,
      detail: `Added ${entry.leaveType} leave (${entry.days} days, ${entry.contract}) for clinician ${id}`,
      after:  safeJson(entry),
    });

    if (entry.approved) {
      await syncLeaveToRota({
        clinicianId: id,
        leaveType: entry.leaveType,
        startDate: entry.startDate,
        endDate: entry.endDate,
        actorId: reqUser?._id || null,
        sourceLeaveId: entry._id,
      });
    }

    const all = await ClinicianLeaveEntry.find({ clinician: id }).lean();

    if ((req as any).user?.role === "clinician") {
      return res.status(201).json({
        entry,
        autoApproved: autoApprove,
      });
    }

    res.status(201).json({
      entry,
      autoApproved: autoApprove,
      balances: calcAllBalances(all),
      other:    calcOtherLeave(all),
    });
  } catch (err) {
    next(err);
  }
};

/* ─── UPDATE ─────────────────────────────────────────────── */
export const updateLeave = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id      = toId(req.params.id);
    const entryId = toId(req.params.entryId);
    if (!id || !entryId) return res.status(400).json({ message: "Invalid id" });

    const before = await ClinicianLeaveEntry.findById(entryId).lean();
    if (!before) return res.status(404).json({ message: "Leave entry not found" });
    if (String(before.clinician) !== String(id))
      return res.status(403).json({ message: "Entry does not belong to this clinician" });

    const body = { ...req.body };
    delete body._id;

    if (body.startDate || body.endDate) {
      const s = body.startDate || before.startDate;
      const e = body.endDate   || before.endDate;
      if (body.days == null || body.days === "") body.days = dayCount(s, e);
    }

    const leaveType = body.leaveType || before.leaveType || "annual";
    const contract = body.contract || before.contract || "ARRS";
    if (leaveType === "annual" && (body.days != null || body.startDate || body.endDate)) {
      const all = await ClinicianLeaveEntry.find({ clinician: id }).lean();
      const others = all.filter((e: any) => String(e._id) !== String(entryId));
      const block = validateAnnualLeaveBalance(others, {
        contract,
        startDate: body.startDate || before.startDate,
        endDate: body.endDate || before.endDate,
        days: body.days != null ? body.days : before.days,
      });
      if (block.blocked) {
        return res.status(400).json({
          code: block.code,
          message: block.message,
          contractType: block.contractType,
          requestedDays: block.requestedDays,
          ...((req as any).user?.role === "clinician" ? {} : { remainingDays: block.remainingDays }),
        });
      }
    }

    const isApproving = (body.approved === true || body.approved === "true") && !before.approved;
    const reqUser = (req as any).user;
    if (isApproving) {
      body.approvedBy = reqUser?._id || null;
      body.approvedAt = new Date().toISOString();
    }

    const updated = await ClinicianLeaveEntry.findByIdAndUpdate(entryId, body, { new: true });

    await logAudit(req, "UPDATE_CLINICIAN_LEAVE", "ClinicianLeaveEntry", {
      resourceId: entryId,
      detail: `Updated leave entry for clinician ${id}${isApproving ? " (approved)" : ""}`,
      before: safeJson(before),
      after:  safeJson(updated),
    });

    if (before.approved === true || before.approved === "true") await releaseLeave({ leaveId: entryId, clinicianId: id, actorId: reqUser?._id });
    if ((updated?.approved === true || updated?.approved === "true") && ["annual", "sick", "cppe"].includes(String(updated?.leaveType || ""))) {
      await syncLeaveToRota({
        clinicianId: id,
        leaveType: updated.leaveType,
        startDate: updated.startDate,
        endDate: updated.endDate,
        actorId: reqUser?._id || null,
        sourceLeaveId: updated._id,
      });
    }

    const all = await ClinicianLeaveEntry.find({ clinician: id }).lean();
    if ((req as any).user?.role === "clinician") {
      return res.json({ entry: updated });
    }
    res.json({
      entry: updated,
      balances: calcAllBalances(all),
      other:    calcOtherLeave(all),
    });
  } catch (err) {
    next(err);
  }
};

/* ─── DELETE ─────────────────────────────────────────────── */
export const deleteLeave = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id      = toId(req.params.id);
    const entryId = toId(req.params.entryId);
    if (!id || !entryId) return res.status(400).json({ message: "Invalid id" });

    const before = await ClinicianLeaveEntry.findById(entryId).lean();
    if (!before) return res.status(404).json({ message: "Leave entry not found" });
    if (String(before.clinician) !== String(id))
      return res.status(403).json({ message: "Entry does not belong to this clinician" });

    await ClinicianLeaveEntry.findByIdAndDelete(entryId);
    await releaseLeave({ leaveId: entryId, clinicianId: id, actorId: (req as any).user?._id });

    await logAudit(req, "DELETE_CLINICIAN_LEAVE", "ClinicianLeaveEntry", {
      resourceId: entryId,
      detail: `Deleted leave entry (${before.leaveType}, ${before.days} days) for clinician ${id}`,
      before: safeJson(before),
    });

    const all = await ClinicianLeaveEntry.find({ clinician: id }).lean();
    if ((req as any).user?.role === "clinician") {
      return res.json({ ok: true });
    }
    res.json({
      ok: true,
      balances: calcAllBalances(all),
      other:    calcOtherLeave(all),
    });
  } catch (err) {
    next(err);
  }
};
