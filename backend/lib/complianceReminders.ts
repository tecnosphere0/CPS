/**
 * lib/complianceReminders.ts: the emails of the daily compliance job. Reminders to the clinician (CMP 07), alerts
 * to their ops manager and the weekly summary for Compliance and Training (CMP 08). The days of the reminders are in
 * the catalogue, those of the alerts in config/clinicianConfig.ts. Module 12 adds the in-app alerts.
 */
import { query } from "../config/db.js";
import Clinician from "../models/Clinician.js";
import User from "../models/User.js";
import { COMPLIANCE_MANAGEMENT_DAYS, COMPLIANCE_SUMMARY_WEEKDAY, CURRENT_CLINICIAN_STATUSES } from "../config/clinicianConfig.js";
import { sendComplianceAlertEmail, sendComplianceReminderEmail, sendComplianceSummaryEmail } from "../utils/sendEmail.js";
import {
  activeCatalogue, documentState, documentsByClinician, evaluateCompliance, isCurrentClinician, percentageOf, requiredDocuments, ukDay,
} from "./clinicianCompliance.js";
import { complianceRole } from "./complianceAccess.js";
import { clinicianEmail } from "./complianceReview.js";

const DAY_MS = 86_400_000;
/** After this many failures in a row the mail server is taken to be down; what is left goes with the next run. */
const MAX_FAILURES_IN_A_ROW = 5;
/** A message that is being sent for longer than this was interrupted: the next run sends it. */
const INTERRUPTED_AFTER = "15 minutes";

export type Audience = "clinician" | "management";

export interface DueReminder {
  documentId: string;
  clinicianId: string;
  document: string;
  /** Under Mandatory Training: the certificates that have this expiry date. */
  certificates: string[];
  requiredFor: string[];
  preStartRequired: boolean;
  /** The clinician may know of this document. */
  visibleToClinician: boolean;
  expiryDate: string;
  /** Negative once it has expired. */
  daysLeft: number;
  /** The reminder point: days before expiry, 0 on the date itself, then -1, -2 and so on, one for each day. */
  point: number;
  /** A later upload waits for review. */
  renewalWaiting: boolean;
}

/**
 * The documents for which a message is due on this day and was not sent yet; the database selects them. A document
 * counts until it is renewed: until there is an approved one for the same entry that lasts longer.
 *
 * The point is the last one that was reached, not only one that falls on this very day. So a point is not lost when
 * the job did not run or the mail server was down, and a document approved 20 days before its expiry date gets the
 * 30-day message once.
 *
 * Training expires with its certificates: one that waits for review or was rejected does not silence the messages
 * about another that was approved and runs out.
 */
export async function dueReminders(audience: Audience, now = Date.now()): Promise<DueReminder[]> {
  const { rows } = await query(
    `WITH held AS (
       SELECT d.id, d.clinician_id, d.expiry_date, d.expiry_date - $1::date AS days_left,
              c.name, c.required_for, c.pre_start_required, c.visible_to_clinician,
              CASE WHEN $2 = 'clinician' THEN c.reminder_days WHEN c.category = 'training' THEN $4::int[] ELSE $3::int[] END AS points,
              ARRAY(SELECT DISTINCT t.name FROM compliance_certificates t
                     WHERE t.document_id = d.id AND t.expiry_date = d.expiry_date AND t.status IN ('approved', 'expired') ORDER BY t.name) AS certificates,
              EXISTS (SELECT 1 FROM clinician_compliance_docs n
                       WHERE n.clinician_id = d.clinician_id AND n.catalogue_id = d.catalogue_id AND n.status = 'uploaded'
                         AND (n.expiry_date IS NULL OR n.expiry_date > d.expiry_date))
              OR EXISTS (SELECT 1 FROM compliance_certificates n JOIN compliance_certificates t ON t.document_id = n.document_id AND lower(t.name) = lower(n.name)
                          WHERE n.document_id = d.id AND n.status = 'uploaded' AND t.status IN ('approved', 'expired') AND t.expiry_date = d.expiry_date) AS renewal_waiting
         FROM clinician_compliance_docs d
         JOIN compliance_catalogue c ON c.id = d.catalogue_id AND c.active
         JOIN app_records a ON a.model = 'Clinician' AND a.id = d.clinician_id::text
        WHERE (d.status IN ('approved', 'expired')
               OR EXISTS (SELECT 1 FROM compliance_certificates t WHERE t.document_id = d.id AND t.status IN ('approved', 'expired') AND t.expiry_date = d.expiry_date))
          AND COALESCE(a.data->>'isActive', 'true') <> 'false'
          AND COALESCE(a.data->>'status', 'active') = ANY($5::text[])
          AND COALESCE(NULLIF(left(a.data->>'endDate', 10), ''), 'none') >= to_char($1::date, 'YYYY-MM-DD')
          AND NOT EXISTS (SELECT 1 FROM clinician_compliance_docs n
                           WHERE n.clinician_id = d.clinician_id AND n.catalogue_id = d.catalogue_id AND n.id <> d.id
                             AND CASE WHEN n.no_file_on_record = d.no_file_on_record THEN (n.status = 'approved' AND n.expiry_date IS NULL)
                                        OR (n.status IN ('approved', 'expired') AND (n.expiry_date, n.id) > (d.expiry_date, d.id))
                                      -- A file that was approved takes the place of an entry with no file on record, never the other way round.
                                      ELSE d.no_file_on_record AND n.status IN ('approved', 'expired') END)
     ), due AS (
       SELECT held.*, CASE WHEN days_left < 0 THEN days_left ELSE (SELECT min(p) FROM unnest(points) p WHERE p >= days_left) END AS point FROM held
     )
     SELECT id, clinician_id, name, certificates, required_for, pre_start_required, visible_to_clinician, to_char(expiry_date, 'YYYY-MM-DD') AS expiry_date, days_left, point, renewal_waiting
       FROM due
      WHERE point IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM compliance_reminders_sent s
                         WHERE s.document_id = due.id AND s.audience = $2 AND s.expiry_date = due.expiry_date AND s.reminder_point = due.point
                           AND (s.status = 'sent' OR s.claimed_at > now() - interval '${INTERRUPTED_AFTER}'))
      ORDER BY expiry_date, id`,
    [ukDay(now), audience, COMPLIANCE_MANAGEMENT_DAYS.document, COMPLIANCE_MANAGEMENT_DAYS.training, CURRENT_CLINICIAN_STATUSES]
  );
  return rows.map((r: any) => ({
    documentId: r.id, clinicianId: r.clinician_id, document: r.name, certificates: r.certificates, requiredFor: r.required_for,
    preStartRequired: r.pre_start_required, visibleToClinician: r.visible_to_clinician, expiryDate: r.expiry_date, daysLeft: r.days_left, point: r.point, renewalWaiting: r.renewal_waiting,
  }));
}

/**
 * What happened to the emails of one kind. `noRecipient`: there is nobody with an email address to send it to.
 * `postponed`: the run was out of time; the next one sends them.
 */
export interface SendCount { sent: number; failed: number; noRecipient: number; postponed: number }
export const newCount = (): SendCount => ({ sent: 0, failed: 0, noRecipient: 0, postponed: 0 });

/** How a message is remembered. `claim` is false when another run is sending it, or has sent it. */
interface SentRecord { claim: () => Promise<boolean>; sent: () => Promise<any>; undo: () => Promise<any> }

/**
 * Sends one email. It is recorded as pending before it is sent, so two runs at the same time do not both send it, and
 * as sent once the mail server has it. When sending fails the record goes, and when the run is cut off it stays
 * pending; in both cases a later run sends the message. `failures` can be shared by several kinds of email.
 */
export function sender(count: SendCount, stopAt = Infinity, failures = { inARow: 0 }) {
  return async (record: SentRecord, send: () => Promise<any>): Promise<void> => {
    if (Date.now() >= stopAt) { count.postponed++; return; }
    if (failures.inARow >= MAX_FAILURES_IN_A_ROW) { count.failed++; return; }
    if (!(await record.claim())) return;
    try {
      await send();
    } catch (err: any) {
      await record.undo();
      count.failed++;
      failures.inARow++;
      console.error("[notices] an email could not be sent:", err.message);
      return;
    }
    await record.sent();
    count.sent++;
    failures.inARow = 0;
  };
}

/** Reads each record once. */
function remember<T>(read: (id: string) => Promise<T>) {
  const found = new Map<string, Promise<T>>();
  return (id: string): Promise<T> => {
    if (!found.has(id)) found.set(id, read(id));
    return found.get(id)!;
  };
}
const clinicians = () => remember<any>((id) => (Clinician as any).findById(id).lean());

/** Sends each due message to the address that `prepare` gives; null when there is none, undefined when no message is needed. */
async function sendDue(
  audience: Audience, now: number, stopAt: number,
  prepare: (due: DueReminder) => Promise<{ send: () => Promise<any> } | null | undefined>,
): Promise<SendCount> {
  const count = newCount();
  const sendOnce = sender(count, stopAt);
  for (const due of await dueReminders(audience, now)) {
    const message = await prepare(due);
    if (message === undefined) continue;
    if (message === null) { count.noRecipient++; continue; }
    const key = [due.documentId, audience, due.expiryDate, due.point];
    const where = `WHERE document_id = $1 AND audience = $2 AND expiry_date = $3 AND reminder_point = $4`;
    await sendOnce({
      claim: async () => (await query(
        `INSERT INTO compliance_reminders_sent AS s (document_id, audience, expiry_date, reminder_point, sent_on, status) VALUES ($1, $2, $3, $4, $5, 'pending')
         ON CONFLICT (document_id, audience, expiry_date, reminder_point) DO UPDATE SET claimed_at = now(), sent_on = EXCLUDED.sent_on
           WHERE s.status = 'pending' AND s.claimed_at <= now() - interval '${INTERRUPTED_AFTER}'
         RETURNING id`,
        [...key, ukDay(now)])).rows.length > 0,
      sent: () => query(`UPDATE compliance_reminders_sent SET status = 'sent' ${where}`, key),
      undo: () => query(`DELETE FROM compliance_reminders_sent ${where}`, key),
    }, message.send);
  }
  return count;
}

/**
 * CMP 07: to the clinician. Not while their renewal waits for review: then it is not they who must act. `stopAt`: when
 * the run must be over, in milliseconds.
 */
export async function sendClinicianReminders(now = Date.now(), stopAt = Infinity): Promise<SendCount> {
  const clinicianOf = clinicians();
  return sendDue("clinician", now, stopAt, async (due) => {
    if (due.renewalWaiting || !due.visibleToClinician) return undefined;
    const clinician = await clinicianOf(due.clinicianId);
    const email = await clinicianEmail(clinician);
    return email ? { send: () => sendComplianceReminderEmail({ ...due, email, name: clinician.fullName }) } : null;
  });
}

/** CMP 08: about a required document, to the clinician's own ops manager and to nobody else (section 10 pt14). */
export async function sendManagementAlerts(now = Date.now(), stopAt = Infinity): Promise<SendCount> {
  const clinicianOf = clinicians();
  const userOf = remember<any>((id) => (User as any).findById(id).lean());
  return sendDue("management", now, stopAt, async (due) => {
    const clinician = await clinicianOf(due.clinicianId);
    if (!requiredDocuments([due], clinician.clinicianType).length) return undefined;
    const lead = clinician.opsLead ? await userOf(String(clinician.opsLead?._id ?? clinician.opsLead)) : null;
    if (!lead?.email || lead.isActive === false || complianceRole(lead) !== "ops_manager") return null;
    return { send: () => sendComplianceAlertEmail({ ...due, email: lead.email, name: lead.fullName, clinicianName: clinician.fullName }) };
  });
}

/* ── Weekly summary (CMP 08) ─────────────────────────────────────────────── */

export interface SummaryLine { clinician: string; document: string; expiryDate: string | null }
export interface ComplianceSummary {
  clinicians: number;
  fullyCompliant: number;
  overallPercentage: number;
  /** Required documents that are not there. */
  missing: number;
  waitingForReview: number;
  expired: SummaryLine[];
  expiring: SummaryLine[];
}

/** The same figures as the report (CMP 09), with the documents that have expired or are about to. */
export async function complianceSummary(now = Date.now()): Promise<ComplianceSummary> {
  const today = ukDay(now);
  const [everyone, docsOf, catalogue] = await Promise.all([(Clinician as any).find({}).lean(), documentsByClinician(), activeCatalogue()]);
  const summary: ComplianceSummary = { clinicians: 0, fullyCompliant: 0, overallPercentage: 0, missing: 0, waitingForReview: 0, expired: [], expiring: [] };
  let [valid, required] = [0, 0];
  for (const clinician of everyone.filter((c: any) => isCurrentClinician(c, today))) {
    const docs = docsOf.get(String(clinician._id)) ?? [];
    const result = evaluateCompliance(clinician.clinicianType, docs, catalogue, now);
    summary.clinicians++;
    if (result.complete) summary.fullyCompliant++;
    valid += result.valid;
    required += result.required;
    summary.missing += result.shortfalls.filter((s) => s.status === "missing").length;
    for (const entry of catalogue) {
      const { current, status, expiring, renewal } = documentState(entry, docs, today);
      const line = { clinician: clinician.fullName, document: entry.name, expiryDate: current?.expiryDate ?? null };
      if (status === "uploaded" || renewal?.status === "uploaded") summary.waitingForReview++;
      if (status === "expired") summary.expired.push(line);
      if (expiring) summary.expiring.push(line);
    }
  }
  summary.overallPercentage = summary.clinicians ? percentageOf(valid, required) : 0;
  const byDate = (a: SummaryLine, b: SummaryLine) => String(a.expiryDate).localeCompare(String(b.expiryDate)) || a.clinician.localeCompare(b.clinician);
  summary.expired.sort(byDate);
  summary.expiring.sort(byDate);
  return summary;
}

/** The day this week's summary is due: the last COMPLIANCE_SUMMARY_WEEKDAY, today included. */
export function summaryDay(now = Date.now()): string {
  const today = Date.parse(ukDay(now));
  const daysSince = (new Date(today).getUTCDay() - COMPLIANCE_SUMMARY_WEEKDAY + 7) % 7;
  return new Date(today - daysSince * DAY_MS).toISOString().slice(0, 10);
}

/** To every active Compliance and Training user, once a week; a week whose day was missed is made up for by the next run. */
export async function sendWeeklySummaries(now = Date.now(), stopAt = Infinity): Promise<SendCount> {
  const count = newCount();
  const model = "compliance_summary_sent";
  const week = summaryDay(now);
  const recipients = (await (User as any).find({ isActive: true }).lean()).filter((u: any) => complianceRole(u) === "compliance_training" && u.email);
  if (!recipients.length) return { ...count, noRecipient: 1 };
  const { rows } = await query(`SELECT id FROM app_records WHERE model = $1 AND id LIKE $2 || '|%'
      AND (data->>'status' IS DISTINCT FROM 'pending' OR updated_at > now() - interval '${INTERRUPTED_AFTER}')`, [model, week]);
  const done = new Set(rows.map((r: any) => r.id));
  const waiting = recipients.filter((u: any) => !done.has(`${week}|${u._id}`));
  if (!waiting.length) return count;

  const summary = await complianceSummary(now);
  const sendOnce = sender(count, stopAt);
  for (const user of waiting) {
    const id = `${week}|${user._id}`;
    await sendOnce({
      claim: async () => (await query(
        `INSERT INTO app_records AS r (model, id, data, created_at, updated_at) VALUES ($1, $2, $3, NOW(), NOW())
         ON CONFLICT (model, id) DO UPDATE SET updated_at = NOW()
           WHERE r.data->>'status' = 'pending' AND r.updated_at <= now() - interval '${INTERRUPTED_AFTER}'
         RETURNING id`,
        [model, id, JSON.stringify({ week, userId: user._id, sentOn: ukDay(now), status: "pending" })])).rows.length > 0,
      sent: () => query(`UPDATE app_records SET data = data || '{"status":"sent"}', updated_at = NOW() WHERE model = $1 AND id = $2`, [model, id]),
      undo: () => query(`DELETE FROM app_records WHERE model = $1 AND id = $2`, [model, id]),
    }, () => sendComplianceSummaryEmail({ ...summary, email: user.email, name: user.fullName }));
  }
  return count;
}
