/**
 * Module 05 ROT 07 / ROT 09 — the job that looks for unfilled slots, raises one cover request for each, emails
 * the ones that start within 48 hours, and alerts when one is still open 24 hours before the shift.
 *
 * It can run as often as wanted: nothing is raised or sent twice, and what an earlier run missed is caught up by the
 * next one. It runs through the cron endpoint /api/v1/rota/cron/gaps, which the worker calls every hour (worker.ts,
 * jobs/rota.ts). The 48-hour and 24-hour marks are as exact as that schedule: on Vercel alone, with one run a day, an
 * email or alert can come up to a day late.
 */
import { addMonths, londonToday, startsIn, startsWithin } from "../lib/dateOnly.js";
import { mailHtml, mailIsConfigured, sendMail } from "../lib/mailer.js";
import { recordPatternGaps } from "../lib/patternGaps.js";
import { raiseEvent } from "../lib/rotaEvents.js";
import { logRequestChanges } from "../lib/gapAudit.js";
import { recordMissingGaps, refreshClients, refreshGapOpsManagers } from "../lib/rotaGaps.js";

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

/** The settings without which no cover email can be sent. */
const missingMailSettings = (): string[] => [...(mailIsConfigured() ? [] : ["EMAIL_HOST"]), ...(coverEmailAddress() ? [] : ["OPS_EMAIL"])];

/**
 * Sends the cover email of an open request, once. When the mail server refuses it, the request stays without one and
 * the next run tries again. No transaction is open while the mail server is asked.
 */
async function sendCoverEmail(gap: any, requestId: string): Promise<boolean> {
  try {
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
  } catch (err: any) {
    console.error(`[ROTA GAPS] Cover email for gap ${gap.id} was not sent: ${err.message}`);
    await CoverRequest.emailAnswered(requestId, false).catch(() => {}); // or the claim runs out by itself
    return false;
  }
  await CoverRequest.emailAnswered(requestId, true)
    .catch((err: any) => console.error(`[ROTA GAPS] The cover email for gap ${gap.id} was sent, but that could not be recorded: ${err.message}`));
  return true;
}

/** A cover email that cannot be sent is not passed over in silence: the super admins are told, once a day, which setting is missing. */
async function reportEmailsNotSetUp(count: number, now: number): Promise<void> {
  const settings = missingMailSettings().join(" and ");
  console.error(`[ROTA GAPS] ${count} cover email(s) were not sent: ${settings} not set`);
  await raiseEvent("cover_email_not_set_up", { roles: ["super_admin"] },
    `Cover emails are not being sent: the server setting ${settings} is missing. ${count} shift${count === 1 ? "" : "s"} within 48 hours ${count === 1 ? "has" : "have"} nobody to work ${count === 1 ? "it" : "them"}`,
    {}, londonToday(new Date(now)));
}

/** Raises the cover request of these open gaps, with the email and the alerts that are due. */
export async function raiseCover(gaps: any[], now = Date.now()) {
  const ids = gaps.map((g) => g.id);
  const created = await CoverRequest.createForGaps(ids);
  await logRequestChanges(null, new Map(), new Map(created.map((r) => [r.gap_id, r])), "the search for gaps");
  const result = { created: created.length, existing: gaps.length - created.length, emailed: 0, notSetUp: 0, alerted: 0 };
  const canEmail = missingMailSettings().length === 0;
  const requests = await CoverRequest.forGaps(ids);
  for (const gap of gaps) {
    const request = requests.get(gap.id);
    if (!request) continue; // the gap was removed a moment ago
    const { over } = startsIn(gap.date, gap.start_time, gap.end_time, now);
    if (request.status !== "open" || over || !startsWithin(EMAIL_WITHIN_HOURS, gap.date, gap.start_time, now)) continue;

    // Once for each time the request was raised: one that was opened again counts as new.
    const raisedAt = new Date(request.raised_at).toISOString();
    const audience = { users: [gap.responsible_ops_manager], roles: ["workforce", ...(gap.responsible_ops_manager ? [] : ["super_admin"])] };
    const where = `${gap.practice_name || "a practice"} on ${gap.date}${gap.start_time ? ` at ${clock(gap.start_time)}` : ""}`;
    const about = { gapId: gap.id, coverRequestId: request.id, practiceId: gap.practice_id, date: gap.date };
    await raiseEvent("rota_gap", audience, `Nobody works the shift at ${where}. Cover is needed within 48 hours`, about, `${request.id}|${raisedAt}`);
    if (!request.email_sent_at && !canEmail) result.notSetUp++;
    else if (!request.email_sent_at && (await sendCoverEmail(gap, request.id))) {
      result.emailed++;
      await logAudit(null, "SEND_COVER_EMAIL", "CoverRequest", { resourceId: request.id, detail: `Cover email sent for gap ${gap.id}`, after: about });
    }
    // Not tied to the time of a run: whichever run comes first within the 24 hours raises the alert, and only that one.
    if (!startsWithin(ALERT_WITHIN_HOURS, gap.date, gap.start_time, now)) continue;
    const alerted = await raiseEvent("cover_unfilled", audience, `Cover is still not filled: ${where}`, about, `${request.id}|${raisedAt}`);
    if (alerted) result.alerted++;
  }
  if (result.notSetUp) await reportEmailsNotSetUp(result.notSetUp, now);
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
      .filter((g) => (ids.has(g.id) || ids.has(g.shift_id)) && startsWithin(EMAIL_WITHIN_HOURS, g.date, g.start_time));
    await raiseCover(soon);
  } catch (err: any) {
    console.error(`[ROTA GAPS] Cover could not be raised right away: ${err.message}`);
  }
}

/** Looks 6 months ahead, as far as the Rota Gap Tracker shows (ROT 08). */
export async function runDailyGapDetection(now = Date.now()) {
  const from = londonToday(new Date(now));
  const to = addMonths(from, 6);
  await refreshClients(from);
  await recordMissingGaps(from, to);
  await recordPatternGaps(from, to);
  await refreshGapOpsManagers(from);
  const gaps = await Gap.findOpen({ from, to });
  const { created, existing, emailed, notSetUp, alerted } = await raiseCover(gaps, now);
  return {
    from, to,
    totalGaps: gaps.length,
    coverRequestsCreated: created,
    coverRequestsExisting: existing,
    coverRequestEmailsSent: emailed,
    coverRequestEmailsNotSetUp: notSetUp,
    unfilledAlertsRaised: alerted,
  };
}

