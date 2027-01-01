/**
 * Module 05 ROT 03 — sending the confirmed rota of a month to a client: an email with a PDF to the client's
 * contacts (§10 pt13, pt14). By hand, or by the job on the send day.
 */
import { createHash } from "crypto";
import { Request } from "express";
import { inTransaction, query } from "../config/db.js";
import { fetchShiftRows } from "../controllers/rotaController.js";
import { logAudit, maskEmail } from "../middleware/auditLogger.js";
import ContactHistory from "../models/ContactHistory.js";
import RotaConfirmation from "../models/RotaConfirmation.js";
import RotaSend from "../models/RotaSend.js";
import RotaSettings, { RotaSettingsValue } from "../models/RotaSettings.js";
import { isBooking } from "./bookingRules.js";
import { addDays, addMonths, londonInstant, londonToday } from "./dateOnly.js";
import { Delivery, mailHtml, mailIsConfigured, sendMail } from "./mailer.js";
import { getResponsibleOpsManagersForClients } from "../controllers/contractController.js";
import { findRotaClient, RotaClient, userIdOf } from "./rotaAccess.js";
import { raiseEvent } from "./rotaEvents.js";
import { refreshClients } from "./rotaGaps.js";
import { monthName, rotaPdf } from "./rotaPdf.js";

const monthStart = (month: number, year: number) => `${year}-${String(month).padStart(2, "0")}-01`;
/** What a client is sent, as one value: another one means that the rota is not what they have any more. */
export const contentOf = (shifts: any[]): string =>
  createHash("sha256").update(JSON.stringify(shifts.map((s) => [s.date, s.start_time, s.end_time, s.clinician_name]).sort())).digest("hex");

const dayOf = (moment: any): string => londonToday(new Date(moment));

export type NotSent = "not_confirmed" | "no_contacts" | "no_shifts" | "failed";

const refuse = (status: number, message: string, reason: NotSent = "failed") => Object.assign(new Error(message), { statusCode: status, reason });

/** The bookings of a client's month, confirmed and provisional. */
export async function bookingsOf(clientId: string, month: number, year: number): Promise<any[]> {
  const start = monthStart(month, year);
  return (await fetchShiftRows({ start, end: addMonths(start, 1), clientId })).filter((s: any) => isBooking(s.status));
}

/** What the client is sent, and what the two people confirm: a provisional booking is not in it. */
export const confirmedOnly = (bookings: any[]): any[] => bookings.filter((s) => s.booking_status === "confirmed");

/** Who confirmed another rota than the one with this content: it was changed since, so they have to confirm again. */
export function confirmationState(confirmation: any, content: string) {
  const workforce_changed_since = RotaConfirmation.changedSince(confirmation, "workforce", content);
  const ops_changed_since = RotaConfirmation.changedSince(confirmation, "ops", content);
  return { is_confirmed: Boolean(confirmation?.is_confirmed) && !workforce_changed_since && !ops_changed_since, workforce_changed_since, ops_changed_since };
}

/** Some mail servers check an attachment before they answer. */
const ANSWER_WITHIN_MS = 5 * 60_000;
/** A send that is still "pending" after this long was cut off: nobody knows whether the client has the email. */
const CUT_OFF_AFTER_MINUTES = 10;

/**
 * Sends the rota of one client's month and records it: in rota_sends, on the shifts and in the client's contact
 * history. The send is recorded as "pending" first, so that it cannot happen twice, and no transaction is open while
 * the mail server is asked. When the server refuses the email the record is taken away again. It stays when the server
 * never answered, or when this process stopped half-way, because the client may have the email: a person has to find
 * out, and it is not sent twice.
 *
 * A first send needs the rota as both people confirmed it (pt13); when the month was sent before, null is returned.
 * A resend (`again`) is marked "updated". ASSUMPTION: whoever sends it again by hand answers for the change, so it
 * does not wait for two new confirmations. `req` is null for the job.
 */
export async function sendClientRota(
  req: Request | null, client: RotaClient, month: number, year: number, recipients: string[], { again = false } = {}
): Promise<any | null> {
  const bookings = await bookingsOf(client.id, month, year), shifts = confirmedOnly(bookings);
  if (!again) {
    if (shifts.length === 0) {
      throw bookings.length ? refuse(409, "All shifts of this month are provisional. Confirm them, and then the rota, before it is sent", "not_confirmed")
        : refuse(409, "There are no shifts to send for this month", "no_shifts");
    }
    const state = confirmationState(await RotaConfirmation.findOne(client.id, month, year), contentOf(shifts));
    if (state.workforce_changed_since || state.ops_changed_since) {
      throw refuse(409, "The rota was changed after it was confirmed. It has to be confirmed again before it is sent", "not_confirmed");
    }
    if (!state.is_confirmed) throw refuse(409, "The rota is not confirmed yet by both the Workforce VA and the ops manager", "not_confirmed");
  }
  if (!mailIsConfigured()) throw refuse(503, "Email is not set up on this server, so the rota was not sent");
  if (again && (await RotaSend.isBeingSent(client.id, month, year, CUT_OFF_AFTER_MINUTES))) {
    throw refuse(409, "This rota is being sent at this moment. Try again in a few minutes");
  }

  const title = monthName(month, year);
  const pdf = await rotaPdf(client.name, month, year, shifts.map((s: any) => ({
    date: s.date, start_time: s.start_time, end_time: s.end_time, clinician_name: s.clinician_name || "To be confirmed",
  })));

  const recorded: any = await inTransaction(async () => {
    const pending: any = await RotaSend.record({
      client_id: client.id, client_type: client.type, client_name: client.name, month, year, delivery_status: "pending",
      sent_by: req ? userIdOf(req) || null : null, sent_by_type: req ? "user" : "job", recipient_emails: recipients,
    }, { firstOnly: !again });
    if (pending) await RotaSend.keepContent(pending.id, contentOf(shifts));
    return pending;
  });
  if (!recorded) return null;

  const what = `${recorded.is_update ? "Updated rota" : "Rota"} for ${title}`;
  let delivery: Delivery;
  try {
    delivery = await sendMail({
      to: recipients,
      subject: `CPS ${recorded.is_update ? "updated rota" : "rota"} for ${title}`,
      html: mailHtml(
        what,
        !recorded.is_update ? "Please find the rota attached."
          : shifts.length ? "The rota has changed. Please use the attached version instead of the one you have."
            : "No shifts are booked for this month any more. Please do not use the rota you have."
      ),
      attachments: [{ filename: `Rota ${title}.pdf`, content: pdf, contentType: "application/pdf" }],
    }, { answerWithinMs: ANSWER_WITHIN_MS });
  } catch (err: any) {
    console.error(`[ROTA] The rota of client ${client.id} for ${month}/${year} was not sent: ${err.message}`);
    await RotaSend.remove(recorded.id);
    throw refuse(502, "The email could not be sent. Nothing was recorded as sent: please try again");
  }

  const reached = recipients.filter((r) => !delivery.rejected.includes(r));
  const problem = delivery.unconfirmed ? ". The mail server did not say whether it was delivered"
    : delivery.rejected.length ? `. Not delivered to ${delivery.rejected.join(", ")}` : "";
  let send: any = recorded;
  try {
    send = await inTransaction(async () => {
      await query(`UPDATE shifts SET sent_to_client = true, updated_at = NOW() WHERE id = ANY($1::uuid[]) AND sent_to_client IS NOT TRUE`, [shifts.map((s: any) => s.id)]);
      await ContactHistory.create({
        entityType: client.type, entityId: client.id, type: "email",
        subject: `${recorded.is_update ? "Updated rota" : "Rota"} sent for ${title}`,
        notes: `${what} sent as a PDF to ${reached.join(", ")}${req ? "" : " (automatic)"}${problem}`,
        date: new Date().toISOString(),
        createdBy: recorded.sent_by || null,
        metadata: { rota_send_id: recorded.id, sent_by_type: recorded.sent_by_type, recipient_emails: reached },
      });
      return RotaSend.finish(recorded.id, delivery.unconfirmed ? "unconfirmed" : "sent", reached); // the record says who received it
    });
  } catch (err: any) {
    // The client has the email. The record stays "pending", so it is not sent again, and the next run of the job tells people.
    console.error(`[ROTA] The rota of client ${client.id} for ${month}/${year} was sent, but that could not be recorded: ${err.message}`);
  }

  await logAudit(req as any, "SEND_ROTA_TO_CLIENT", "RotaSend", {
    resourceId: send.id,
    detail: `Sent ${send.is_update ? "updated " : ""}rota to client ${client.id} for ${String(month).padStart(2, "0")}/${year}`,
    before: null,
    // The addresses themselves are in rota_sends and the contact history.
    after: { ...JSON.parse(JSON.stringify(send)), recipient_emails: send.recipient_emails.map(maskEmail) },
  });
  await raiseEvent("rota_sent", await peopleFor(client), `The ${send.is_update ? "updated " : ""}rota of ${client.name} for ${title} was sent`,
    { clientId: client.id, month, year, isUpdate: send.is_update });
  if (delivery.rejected.length || delivery.unconfirmed) {
    await raiseEvent("rota_not_sent", await peopleFor(client), delivery.unconfirmed
      ? `It is not known whether ${client.name} received the rota for ${title}: the mail server did not answer. Ask the client before it is sent again`
      : `The rota of ${client.name} for ${title} did not reach ${delivery.rejected.length} of ${recipients.length} contacts: the mail server refused their address`,
    { clientId: client.id, month, year });
  }
  return { ...send, rejected_emails: delivery.rejected, unconfirmed: delivery.unconfirmed };
}

/** Sends that were cut off half-way: people are told, once, that somebody has to ask the client. */
async function reportCutOffSends(): Promise<void> {
  for (const send of await RotaSend.takeCutOff(CUT_OFF_AFTER_MINUTES)) {
    const client = await findRotaClient(send.client_id).catch(() => null);
    await raiseEvent("rota_not_sent", await peopleFor(client),
      `It is not known whether ${client?.name || send.client_name} received the rota for ${monthName(send.month, send.year)}: sending it was cut off. Ask the client before it is sent again`,
      { clientId: send.client_id, month: send.month, year: send.year }, `${send.id}|cut off`);
  }
}

/** The two people who confirm (pt13): the client's ops manager and the Workforce VA. A client without an ops manager goes to the super admins. */
async function peopleFor(client: RotaClient | null) {
  if (!client) return { roles: ["super_admin", "workforce"] };
  const manager = (await getResponsibleOpsManagersForClients(client.type, [client.id])).get(client.id) || null;
  return { users: [manager], roles: ["workforce", ...(manager ? [] : ["super_admin"])] };
}

/** The clients with bookings in a month, and how each of them stands. */
export async function rotaClientsOfMonth(month: number, year: number): Promise<{ client_id: string; client_type: string }[]> {
  const start = monthStart(month, year);
  const { rows } = await query(
    `SELECT DISTINCT client_id, client_type FROM shifts
      WHERE client_id IS NOT NULL AND status IN ('working', 'cover') AND clinician_id IS NOT NULL AND date >= $1::date AND date < $2::date`,
    [start, addMonths(start, 1)]
  );
  return rows;
}

/** Sends the month of each of these clients that has not been sent yet. One that fails does not stop the others. */
export async function sendMonth(req: Request | null, clientIds: string[], month: number, year: number, confirmedBy = "9999-12-31") {
  const sent: { client_id: string; client_name: string; recipients: number }[] = [];
  const skipped: { client_id: string; client_name: string; reason: NotSent }[] = [];
  const confirmations = new Map((await RotaConfirmation.find({ month, year })).map((c: any) => [c.client_id, c]));
  const before = new Set((await RotaSend.find({ month, year })).map((s: any) => s.client_id));
  for (const id of clientIds) {
    if (before.has(id)) continue;
    let client: RotaClient | null = null;
    const skip = (reason: NotSent) => skipped.push({ client_id: id, client_name: client?.name || confirmations.get(id)?.client_name || id, reason });
    try {
      client = await findRotaClient(id);
      if (!client) continue;
      const c: any = confirmations.get(id);
      // Whether the rota is still the one they confirmed is checked when it is sent.
      const inTime = c?.is_confirmed && dayOf(c.workforce_confirmed_at) <= confirmedBy && dayOf(c.ops_confirmed_at) <= confirmedBy;
      if (!inTime) skip("not_confirmed");
      else if (client.contactEmails.length === 0) skip("no_contacts");
      else if (await sendClientRota(req, client, month, year, client.contactEmails)) {
        sent.push({ client_id: id, client_name: client.name, recipients: client.contactEmails.length });
      }
    } catch (err: any) {
      const reason: NotSent = err.reason || "failed";
      if (reason === "failed") console.error(`[ROTA] The rota of client ${id} for ${month}/${year} was not sent: ${err.message}`);
      skip(reason);
    }
  }
  return { sent, skipped };
}

/**
 * The day the job sends the rota of this month: the send day of the month before. A send day that had already passed
 * when it was set starts the month after; until then the day before it counts, when that was still to come. Null
 * when there is none.
 */
export function sendDateOf(month: number, year: number, { send_day, changed_on, previous_send_day }: RotaSettingsValue): string | null {
  if (!send_day) return null;
  const dateOf = (day: number) => addDays(addMonths(monthStart(month, year), -1), day - 1);
  if (!changed_on || changed_on <= dateOf(send_day)) return dateOf(send_day);
  return previous_send_day && changed_on <= dateOf(previous_send_day) ? dateOf(previous_send_day) : null;
}

/** Clients get their rota in the morning, not at midnight. */
const SEND_FROM = "08:00";

/** A rota the mail server did not take before the month began is still tried on its first days. */
const LATE_UNTIL_DAY = 7;

/**
 * The job of the send day (pt13). A rota both people confirmed by that day is sent, once; for the others both are
 * alerted, once. When it could not run or the mail server failed, people are told and a later run tries again. A
 * rota that is confirmed after the send day is not sent by itself any more: that is done by hand.
 */
export async function sendDueRotas(now = new Date()) {
  await reportCutOffSends();
  const settings = await RotaSettings.get();
  const today = londonToday(now);
  const thisMonth = `${today.slice(0, 7)}-01`;
  const [year, month] = addMonths(thisMonth, 1).split("-").map(Number);
  const next = await sendDueMonth(month, year, settings, now);
  if (Number(today.slice(8)) > LATE_UNTIL_DAY) return next;
  const [lateYear, lateMonth] = thisMonth.split("-").map(Number);
  const late = await sendDueMonth(lateMonth, lateYear, settings, now, true);
  return { ...next, sent: next.sent + late.sent, failed: next.failed + late.failed };
}

async function sendDueMonth(month: number, year: number, settings: RotaSettingsValue, now: Date, late = false) {
  const date = sendDateOf(month, year, settings);
  if (!date || now.getTime() < londonInstant(date, SEND_FROM)) return { month, year, send_date: date, due: false, sent: 0, not_confirmed: 0, failed: 0 };

  await refreshClients(londonToday(now));
  const clients = await rotaClientsOfMonth(month, year);
  const { sent, skipped } = await sendMonth(null, clients.map((c) => c.client_id), month, year, date);
  for (const { client_id, client_name, reason } of skipped) {
    if (reason === "no_shifts" || (late && reason !== "failed")) continue; // the others were told on the send day
    const client = await findRotaClient(client_id).catch(() => null);
    const about = { clientId: client_id, month, year };
    const key = `${client_id}|${year}-${month}`;
    const rota = `The rota of ${client_name} for ${monthName(month, year)}`;
    if (reason === "not_confirmed") {
      await raiseEvent("rota_not_confirmed", await peopleFor(client),
        `${rota} has not been sent: both people have to confirm it as it is now. After today it is only sent by hand`, about, key);
    } else if (reason === "no_contacts") {
      await raiseEvent("rota_not_sent", await peopleFor(client), `${rota} was not sent: the client has no contact with an email address`, about, key);
    } else {
      await raiseEvent("rota_not_sent", await peopleFor(client), `${rota} could not be sent. It is tried again; if it stays unsent, send it by hand`, about, `${key}|failed`);
    }
  }
  const count = (reason: NotSent) => skipped.filter((s) => s.reason === reason).length;
  return { month, year, send_date: date, due: true, sent: sent.length, not_confirmed: count("not_confirmed"), failed: count("failed") };
}
