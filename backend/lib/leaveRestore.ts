/**
 * Module 05 §10 pt4 — approved leave that is withdrawn, rejected, deleted or moved to other days: the shifts it was
 * written on are what they were before, and their gap, cover request and cover email are closed. The counterpart of
 * syncLeaveToRota, and called before it when leave stays approved with other dates or another type.
 */
import { inTransaction, query } from "../config/db.js";
import { LEAVE_STATUSES } from "../config/rotaConfig.js";
import { logAudit } from "../middleware/auditLogger.js";
import CoverRequest from "../models/CoverRequest.js";
import Gap, { UNFILLED_STATUSES } from "../models/Gap.js";
import { raiseUrgentCover } from "../services/rotaGapService.js";
import { approvedLeave, Leave } from "./approvedLeave.js";
import { isBooking, lockBookings } from "./bookingRules.js";
import { idsOfClinician, restrictionAtPractice } from "./clinicianRestriction.js";
import { londonToday, toDateOnly } from "./dateOnly.js";
import { logRequestChanges } from "./gapAudit.js";
import { recordPatternGaps } from "./patternGaps.js";
import { raiseEvent } from "./rotaEvents.js";
import { closeGap, handOverCover, recordGap } from "./rotaGaps.js";
import { hoursBetween } from "./shiftHours.js";

/** SQL for syncLeaveToRota: what the shift is at this moment, or what it already was before other leave on it. */
export const SQL_BEFORE_LEAVE = `CASE WHEN status IN ('${LEAVE_STATUSES.join("', '")}') AND source LIKE '%\\_log' THEN before_leave
  ELSE jsonb_build_object('status', status, 'hours', hours, 'source', CASE WHEN source LIKE '%\\_log' THEN NULL ELSE source END, 'gap_id', gap_id) END`;

const WRITTEN_BY: Record<string, string> = { annual_leave: "annual_log", sick: "sick_log", cppe_training: "cppe_log" };

const readShifts = async (where: string, params: any[]): Promise<any[]> =>
  (await query(`SELECT * FROM shifts WHERE ${where} ORDER BY date, id FOR UPDATE`, params)).rows.map((r: any) => ({ ...r, date: toDateOnly(r.date) }));

const setShift = (id: string, patch: Record<string, any>) => {
  const keys = Object.keys(patch);
  return query(`UPDATE shifts SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")}, updated_at = NOW() WHERE id = $1`, [id, ...keys.map((k) => patch[k])]);
};

/** `leaveId` is the leave that was changed; what it is now is read from the leave entries. */
export async function releaseLeave({ leaveId, clinicianId, actorId }: { leaveId: string; clinicianId: string; actorId?: string | null }): Promise<void> {
  const ids = await idsOfClinician(String(clinicianId));
  /** Shifts that stay off the clinician, because somebody else works them by now. */
  const covered: any[] = [];

  const changed = await inTransaction(async () => {
    await lockBookings(ids);
    const written = (await readShifts(`source_leave_id::text = $1 AND status = ANY($2)`, [String(leaveId), [...LEAVE_STATUSES]]))
      .filter((s) => s.source === WRITTEN_BY[s.status]); // not one that somebody has given another status since
    if (!written.length) return null;
    const leave = (await approvedLeave(written[0].date, written[written.length - 1].date)).filter((l) => l.status && ids.includes(l.clinician_id));
    const on = (date: string) => leave.filter((l) => l.from <= date && date <= l.to);
    // Days that are still in this leave are left to syncLeaveToRota.
    const before = written.filter((s) => !on(s.date).some((l) => l.id === String(leaveId)));
    const shiftIds = before.map((s) => s.id);
    const ownGaps = new Map<string, any>((await query(`SELECT * FROM gaps WHERE shift_id = ANY($1::uuid[])`, [shiftIds])).rows.map((g: any) => [g.shift_id, g]));
    const gapIds = [...[...ownGaps.values()].map((g) => g.id), ...before.flatMap((s) => [s.gap_id, s.before_leave?.gap_id]).filter(Boolean)];
    await lockBookings(gapIds); // nobody books cover for them at this moment
    const requestsBefore = await CoverRequest.forGaps(gapIds);
    for (const shift of before) await release(shift, ownGaps.get(shift.id), on(shift.date)[0]);
    return { before, after: await readShifts(`id = ANY($1::uuid[])`, [shiftIds]), requestsBefore, requestsAfter: await CoverRequest.forGaps(gapIds) };
  });

  async function release(shift: any, gap: any, other: Leave | undefined): Promise<void> {
    if (other) {
      // Another approved leave covers this day too: the clinician stays off, for that one.
      await setShift(shift.id, { status: other.status, source: `${other.leave_type}_log`, source_leave_id: other.id });
      if (UNFILLED_STATUSES.includes(other.status!)) {
        const now: any = await recordGap({ ...shift, status: other.status!, source_leave_id: other.id });
        if (!UNFILLED_STATUSES.includes(shift.status)) await CoverRequest.reopenForGap(now.id);
      } else if (gap && !(await Gap.hasCover(gap.id))) await CoverRequest.cancelForGap(gap.id);
      return;
    }
    // Leave from before the former state was kept: a shift can only have been work then.
    const was = shift.before_leave ?? { status: shift.is_cover ? "cover" : "working" };
    const back = {
      status: was.status, source: was.source ?? (shift.base_pattern_id ? "base_pattern" : "manual"), source_leave_id: null, before_leave: null,
      hours: isBooking(was.status) ? hoursBetween(shift.start_time, shift.end_time) ?? was.hours ?? null : was.hours ?? 0,
    };
    if (!isBooking(was.status)) { // marked as off by hand, before the leave was approved
      await setShift(shift.id, back);
      if (UNFILLED_STATUSES.includes(was.status)) await recordGap({ ...shift, status: was.status });
      return;
    }

    // Cover that went on a training day had let go of its gap. It takes it again, unless somebody else works that by now.
    let gapTaken = false;
    if (was.gap_id && !shift.gap_id) {
      const first: any = await Gap.findById(was.gap_id);
      gapTaken = !first || (await Gap.hasCover(first.id)) || isBooking(first.shift_status);
      if (!gapTaken) {
        await setShift(shift.id, { gap_id: first.id });
        await closeGap(first.id, shift.clinician_id);
      }
    }
    if (gapTaken || (gap && (await Gap.hasCover(gap.id)))) {
      // Two people would work one slot. The booking of cover stands, and people are told. The slot is one without a
      // clinician from now on, so that it is a gap again when that cover drops out.
      if (gap && shift.gap_id) await handOverCover(shift.id, shift.gap_id);
      await setShift(shift.id, { ...back, status: "cancelled" });
      if (gap) await query(`UPDATE gaps SET clinician_id = NULL, reason = 'vacancy', source_leave_id = NULL, updated_at = NOW() WHERE id = $1`, [gap.id]);
      covered.push(shift);
      return;
    }
    if (shift.date >= londonToday() && (await restrictionAtPractice(shift.clinician_id, shift.practice_id)).blocked) {
      // Restricted here since (ROT 05): nobody works it, and the request for cover stays open.
      await setShift(shift.id, { ...back, status: "gap", clinician_id: null, booking_status: "provisional", compliance_checked: false });
      await recordGap({ ...shift, status: "gap", clinician_id: null, source_leave_id: null }, "vacancy");
      return;
    }
    await setShift(shift.id, back);
    if (gap) await CoverRequest.cancelForGap(gap.id);
  }

  // A day of a base pattern without a shift has a gap of its own, which follows the leave entries.
  const { rows } = await query(
    `SELECT MIN(date) AS "from", MAX(date) AS "to" FROM gaps WHERE shift_id IS NULL AND source_leave_id::text = $1 AND date >= $2::date`, [String(leaveId), londonToday()]
  );
  if (rows[0]?.from) await recordPatternGaps(toDateOnly(rows[0].from), toDateOnly(rows[0].to));
  if (!changed?.before.length) return;

  await restoreTimesheets(ids, changed.after);
  const actor = { user: { _id: actorId, role: "system" } } as any;
  await logAudit(actor, "RESTORE_SHIFTS_AFTER_LEAVE", "Shift", {
    resourceId: leaveId, clinician_id: String(clinicianId),
    detail: `${changed.after.length} shifts set back: the leave on them was withdrawn or changed`,
    before: { shifts: JSON.parse(JSON.stringify(changed.before)) }, after: { shifts: JSON.parse(JSON.stringify(changed.after)) },
  });
  await logRequestChanges(actor, changed.requestsBefore, changed.requestsAfter, "leave that was withdrawn or changed");
  for (const shift of covered) {
    const gap: any = await Gap.findByIdOrShiftId(shift.id);
    await raiseEvent("leave_cover_stands", { users: [gap?.responsible_ops_manager], roles: ["workforce", ...(gap?.responsible_ops_manager ? [] : ["super_admin"])] },
      `Leave on ${shift.date} was withdrawn, but somebody else is booked as cover${gap?.practice_name ? ` at ${gap.practice_name}` : ""}. That booking stands. To give the shift back, cancel the cover and book the clinician`,
      { shiftId: shift.id, clinicianId: String(clinicianId), date: shift.date });
  }
  await raiseUrgentCover(changed.after.map((s) => s.id));
}

const NOTE = `\\s*\\|?\\s*On (annual|sick|cppe) leave`;

/** The draft timesheets had their hours for these days set to 0 with the leave: what is expected is what the shifts say again. */
async function restoreTimesheets(ids: string[], shifts: any[]): Promise<void> {
  const worked = shifts.filter((s) => isBooking(s.status));
  if (!worked.length) return;
  const { rows } = await query(
    `UPDATE timesheet_entries te
        SET expected_hours = COALESCE((SELECT SUM(s.hours) FROM shifts s
              WHERE s.clinician_id = ANY($1) AND s.date = te.shift_date AND s.practice_id = te.surgery_id::text
                AND s.status IN ('working', 'cover') AND s.booking_status = 'confirmed'), 0),
            actual_hours = NULL, notes = NULLIF(TRIM(regexp_replace(te.notes, $4, '', 'g')), ''), updated_at = NOW()
       FROM timesheets ts
      WHERE te.timesheet_id = ts.id AND ts.status IN ('draft', 'rejected') AND TRIM(te.clinician_id::text) = ANY($1)
        AND te.shift_date = ANY($2::date[]) AND te.surgery_id::text = ANY($3) AND te.notes ~ $4
      RETURNING te.timesheet_id`,
    [ids, worked.map((s) => s.date), worked.map((s) => s.practice_id), NOTE]
  );
  await query(
    `UPDATE timesheets t SET updated_at = NOW(),
            total_hours = COALESCE((SELECT ROUND(SUM(COALESCE(actual_hours, 0))::numeric, 2) FROM timesheet_entries WHERE timesheet_id = t.id), 0)
      WHERE t.id = ANY($1::uuid[])`, [[...new Set(rows.map((r: any) => r.timesheet_id))]]
  );
}
