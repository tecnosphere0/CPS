/**
 * Module 05 ROT 07 / ROT 09 — the job that looks for unfilled slots, raises one cover request for each, emails
 * the ones that start within 48 hours, and alerts when one is still open 24 hours before the shift.
 *
 * It can run as often as wanted: nothing is raised or sent twice. It runs through the cron endpoint
 * /api/v1/rota/cron/gaps and, on a server that stays up, every hour in the process itself. The spec names
 * node-cron in the background worker for this; that worker does not exist yet.
 */
import { inTransaction } from "../config/db.js";
import { addMonths, londonToday, startsIn } from "../lib/dateOnly.js";
import { mailHtml, mailIsConfigured, sendMail } from "../lib/mailer.js";
import { recordPatternGaps } from "../lib/patternGaps.js";
import { raiseEvent } from "../lib/rotaEvents.js";
import { logRequestChanges } from "../lib/gapAudit.js";
import { recordMissingGaps, refreshClients, refreshGapOpsManagers } from "../lib/rotaGaps.js";
import { sendDueRotas } from "../lib/rotaSending.js";
import { logAudit } from "../middleware/auditLogger.js";
import CoverRequest from "../models/CoverRequest.js";
import Gap from "../models/Gap.js";

/** §10 pt6 — a gap that starts within 48 hours is emailed; one that is unfilled 24 hours before the shift is alerted. */
const EMAIL_WITHIN_HOURS = 48;
const ALERT_WITHIN_HOURS = 24;

const REASONS: Record<string, string> = { approved_leave: "Approved leave", sick: "Sickness", vacancy: "Vacancy" };
const clock = (time: any) => String(time || "").slice(0, 5);

/** ASSUMPTION: who receives the cover email is still open (§10 pt6), so it goes to the address in OPS_EMAIL, as before. */
const coverEmailAddress = () => String(process.env.OPS_EMAIL || "").trim();

/** Sends the cover email of an open request, once. When the mail server refuses it, the request stays without one and the next run tries again. */
async function sendCoverEmail(gap: any, requestId: string): Promise<boolean> {
  if (!mailIsConfigured() || !coverEmailAddress()) return false;
  try {
    return await inTransaction(async () => {
      if (!(await CoverRequest.claimEmail(requestId))) return false;
      await sendMail({
        to: [coverEmailAddress()],
        subject: `Cover required: ${gap.date}${gap.practice_name ? `, ${gap.practice_name}` : ""}`,
        html: mailHtml("Cover required", "A shift that starts within 48 hours has nobody to work it.", [
          ["Practice", gap.practice_name], ["Date", gap.date], ["Time", gap.start_time ? `${clock(gap.start_time)} to ${clock(gap.end_time)}` : "All day"],
          ["Hours", gap.hours], ["Clinical system", gap.clinical_system], ["Reason", REASONS[gap.reason]],
          ["Ops manager", gap.responsible_ops_manager_name],
        ]),
      });
      return true;
    });
  } catch (err: any) {
    console.error(`[ROTA GAPS] Cover email for gap ${gap.id} was not sent: ${err.message}`);
    return false;
  }
}

/** Raises the cover request of these open gaps, with the email and the alerts that are due. */
export async function raiseCover(gaps: any[], now = Date.now()) {
  const ids = gaps.map((g) => g.id);
  const created = await CoverRequest.createForGaps(ids);
  await logRequestChanges(null, new Map(), new Map(created.map((r) => [r.gap_id, r])), "the search for gaps");
  const result = { created: created.length, existing: gaps.length - created.length, emailed: 0, alerted: 0 };
  const requests = await CoverRequest.forGaps(ids);
  for (const gap of gaps) {
    const request = requests.get(gap.id);
    if (!request) continue; // the gap was removed a moment ago
    const { hours, over } = startsIn(gap.date, gap.start_time, gap.end_time, now);
    if (request.status !== "open" || over || hours > EMAIL_WITHIN_HOURS) continue;

    // Once for each time the request was raised: one that was opened again counts as new.
    const raisedAt = new Date(request.raised_at).toISOString();
    const audience = { users: [gap.responsible_ops_manager], roles: ["workforce", ...(gap.responsible_ops_manager ? [] : ["super_admin"])] };
    const where = `${gap.practice_name || "a practice"} on ${gap.date}${gap.start_time ? ` at ${clock(gap.start_time)}` : ""}`;
    const about = { gapId: gap.id, coverRequestId: request.id, practiceId: gap.practice_id, date: gap.date };
    await raiseEvent("rota_gap", audience, `Nobody works the shift at ${where}. Cover is needed within 48 hours`, about, `${request.id}|${raisedAt}`);
    if (!request.email_sent_at && (await sendCoverEmail(gap, request.id))) {
      result.emailed++;
      await logAudit(null, "SEND_COVER_EMAIL", "CoverRequest", { resourceId: request.id, detail: `Cover email sent for gap ${gap.id}`, after: about });
    }
    if (hours > ALERT_WITHIN_HOURS) continue;
    const alerted = await raiseEvent("cover_unfilled", audience, `Cover is still not filled: ${where}`, about, `${request.id}|${raisedAt}`);
    if (alerted) result.alerted++;
  }
  return result;
}

/**
 * After a change to the rota: a gap that starts within 48 hours does not wait for the next run of the job. `ids` are
 * of gaps, or of the shifts they are about.
 * The change itself is saved, so an error here is only logged.
 */
export async function raiseUrgentCover(changed: (string | null | undefined)[]): Promise<void> {
  try {
    const ids = new Set(changed.filter(Boolean));
    if (ids.size === 0) return;
    const today = londonToday();
    const soon = (await Gap.findOpen({ from: today, to: addMonths(today, 1) }))
      .filter((g) => (ids.has(g.id) || ids.has(g.shift_id)) && startsIn(g.date, g.start_time).hours <= EMAIL_WITHIN_HOURS);
    await raiseCover(soon);
  } catch (err: any) {
    console.error(`[ROTA GAPS] Cover could not be raised right away: ${err.message}`);
  }
}

/** Looks 6 months ahead, as far as the Rota Gap Tracker shows (ROT 08). */
export async function runDailyGapDetection() {
  const from = londonToday();
  const to = addMonths(from, 6);
  await refreshClients(from);
  await recordMissingGaps(from, to);
  await recordPatternGaps(from, to);
  await refreshGapOpsManagers(from);
  const gaps = await Gap.findOpen({ from, to });
  const { created, existing, emailed, alerted } = await raiseCover(gaps);
  return {
    from, to,
    totalGaps: gaps.length,
    coverRequestsCreated: created,
    coverRequestsExisting: existing,
    coverRequestEmailsSent: emailed,
    unfilledAlertsRaised: alerted,
  };
}

/** Runs the jobs of the rota every hour in this process. Not on serverless, where the cron endpoints are called. */
export function startRotaScheduler({ intervalMs = 60 * 60 * 1000 } = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    for (const [name, job] of [["gap detection", runDailyGapDetection], ["monthly send", sendDueRotas]] as const) {
      try {
        await job();
      } catch (err: any) {
        console.error(`[ROTA] The ${name} job failed: ${err.message}`);
      }
    }
    running = false;
  };
  setTimeout(tick, 10_000);
  const timer = setInterval(tick, intervalMs);
  return () => clearInterval(timer);
}
