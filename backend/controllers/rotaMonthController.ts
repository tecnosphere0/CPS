/**
 * controllers/rotaMonthController.ts — Module 05 ROT 02 / ROT 03
 *
 * Confirming a client's rota for a month and sending it, the daily breakdown, the shifts a timesheet is filled in
 * from, and the practices and clinicians to pick from.
 * The roles are checked by the routes (config/rotaConfig ROTA_ROLES); every input is validated there.
 */
import { Request, Response } from "express";
import { ROTA_ROLES } from "../config/rotaConfig.js";
import { getResponsibleOpsManagersForClients } from "./contractController.js";
import { fetchShiftRows } from "./rotaController.js";
import { fail, ok, replyHandler } from "../lib/apiReply.js";
import { isBooking } from "../lib/bookingRules.js";
import { resolveClinicianIdForUser } from "../lib/clinicianLink.js";
import { cronHandler } from "../lib/cronHandler.js";
import { addMonths, londonToday } from "../lib/dateOnly.js";
import { dailyBreakdown } from "../lib/dailyBreakdown.js";
import { editableClients, editablePractices, findRotaClient, refuseClient, rotaClientsById, userIdOf, userNames } from "../lib/rotaAccess.js";
import { confirmBookings } from "../lib/confirmBookings.js";
import { bookingsOf, confirmationState, confirmedOnly, contentOf, rotaClientsOfMonth, sendClientRota, sendDateOf, sendDueRotas, sendMonth } from "../lib/rotaSending.js";
import { logAudit } from "../middleware/auditLogger.js";
import Clinician from "../models/Clinician.js";
import Practice from "../models/Practice.js";
import RotaConfirmation, { RotaConfirmer } from "../models/RotaConfirmation.js";
import RotaSend from "../models/RotaSend.js";
import RotaSettings from "../models/RotaSettings.js";

/**
 * POST /api/v1/rota/confirmations — §10 pt13. An ops manager confirms as "ops" and the Workforce VA as
 * "workforce". A super_admin can do everything (pt12), so they say which of the two they confirm for; the other one
 * has to come from somebody else. What is confirmed is what the client is sent: the confirmed bookings.
 */
export const confirmRota = replyHandler(async (req: Request, res: Response) => {
  const { client_id, month, year, by } = req.body;
  const role = (req as any).user?.role;
  const side: RotaConfirmer | undefined = role === "super_admin" ? by : role === "ops_manager" ? "ops" : "workforce";
  if (!side) return fail(res, 400, "by is required: ops or workforce");
  if (by && by !== side) return fail(res, 403, `Your role confirms as "${side}"`);

  const client = await findRotaClient(client_id);
  if (!client) return fail(res, 404, "Client not found");
  if (await refuseClient(req, res, client)) return;

  const bookings = await bookingsOf(client.id, month, year), shifts = confirmedOnly(bookings);
  if (bookings.length === 0) return fail(res, 409, "There are no shifts in this month to confirm");
  if (shifts.length === 0) return fail(res, 409, "All shifts of this month are still provisional. Confirm the shifts first: the client is only sent confirmed ones");
  const content = contentOf(shifts);
  const before = await RotaConfirmation.findOne(client.id, month, year);
  const saved: any = await RotaConfirmation.confirm({
    client_id: client.id, client_type: client.type, month, year, by: side, user_id: userIdOf(req), content,
  });
  const after = { ...saved, ...confirmationState(saved, content) };
  await logAudit(req as any, "CONFIRM_ROTA", "RotaConfirmation", {
    resourceId: after.id,
    detail: `Rota of ${client.name} for ${month}/${year} confirmed (${side})`,
    before, after,
  });
  const left = bookings.length - shifts.length;
  return ok(res, { ...after, provisional_shifts: left }, (after.is_confirmed ? "Rota confirmed" : "Confirmation saved: the other confirmation is still needed")
    + (left ? `. ${left} provisional shift${left === 1 ? " is" : "s are"} not part of it` : ""));
});

/**
 * POST /api/v1/rota/confirm-shifts — ROT 03 / ROT 06: confirms every provisional booking of a client's month that
 * passes the checks of a single one, and says which did not and why.
 */
export const confirmClientShifts = replyHandler(async (req: Request, res: Response) => {
  const { client_id, month, year } = req.body;
  const client = await findRotaClient(client_id);
  if (!client) return fail(res, 404, "Client not found");
  if (await refuseClient(req, res, client)) return;
  const result = await confirmBookings(req, client, month, year);
  const left = result.not_confirmed.length;
  return ok(res, result, `${result.confirmed} shift${result.confirmed === 1 ? "" : "s"} confirmed${left ? `, ${left} could not be confirmed` : ""}`);
});

/**
 * GET /api/v1/rota/month-status?month=&year= — every client with shifts in the month: who confirmed, what was sent,
 * and whether the rota is still what they confirmed and what the client has. The addresses are only for who may send this client's rota.
 */
export const getMonthStatus = replyHandler(async (req: Request, res: Response) => {
  const { month, year } = req.query as any;
  const start = `${year}-${String(month).padStart(2, "0")}-01`;
  const booked = new Map<string, any[]>();
  const types = new Map<string, string>();
  for (const s of await fetchShiftRows({ start, end: addMonths(start, 1) })) {
    if (!s.client_id || !isBooking(s.status)) continue;
    booked.set(s.client_id, [...(booked.get(s.client_id) || []), s]);
    types.set(s.client_id, s.client_type);
  }
  const confirmations = new Map<string, any>((await RotaConfirmation.find({ month, year })).map((c: any) => [c.client_id, c]));
  const sends = new Map<string, any[]>();
  for (const s of await RotaSend.find({ month, year })) sends.set(s.client_id, [...(sends.get(s.client_id) || []), s]);
  for (const known of [...confirmations.values(), ...[...sends.values()].flat()]) if (!types.has(known.client_id)) types.set(known.client_id, known.client_type);

  const ids = [...types.keys()];
  const records = await rotaClientsById(ids);
  const own = await editableClients(req, ids.map((id) => ({ client_id: id, client_type: types.get(id)! })));
  const managers = new Map<string, string>();
  for (const type of ["PCN", "Practice"]) {
    for (const [id, manager] of await getResponsibleOpsManagersForClients(type, ids.filter((id) => types.get(id) === type))) managers.set(id, manager);
  }
  const names = await userNames([...managers.values()]);
  const contentBySend = await RotaSend.contentOf([...sends.values()].map((list) => list[0].id));

  const maySend = ROTA_ROLES.send.includes((req as any).user?.role);
  const clients = ids.map((id) => {
    const shifts = booked.get(id) || [], c = confirmations.get(id), record = records.get(id), sent = sends.get(id) || [];
    const showsAddresses = maySend && own.has(id);
    const was = sent[0] && contentBySend.get(sent[0].id), is = contentOf(confirmedOnly(shifts));
    return {
      client_id: id, client_type: types.get(id), client_name: record?.name || c?.client_name || sent[0]?.client_name || "Client",
      shifts: shifts.length, provisional_shifts: shifts.filter((s) => s.booking_status !== "confirmed").length,
      workforce_confirmed_at: c?.workforce_confirmed_at ?? null, workforce_confirmed_by_name: c?.workforce_confirmed_by_name ?? null,
      ops_confirmed_at: c?.ops_confirmed_at ?? null, ops_confirmed_by_name: c?.ops_confirmed_by_name ?? null,
      ...confirmationState(c, is),
      responsible_ops_manager_name: names.get(managers.get(id) || "") || "Unassigned",
      has_contacts: Boolean(record?.contactEmails.length),
      ...(showsAddresses && { contact_emails: record?.contactEmails || [] }),
      sends: sent.map((s) => ({
        id: s.id, sent_at: s.sent_at, sent_by_name: s.sent_by_name ?? null, sent_by_type: s.sent_by_type, is_update: s.is_update, delivery_status: s.delivery_status,
        ...(showsAddresses && { recipient_emails: s.recipient_emails }),
      })),
      changed_since_send: sent.length > 0 && !was ? null : Boolean(was) && was !== is, // null: not known
      can_edit: own.has(id),
    };
  }).sort((a, b) => a.client_name.localeCompare(b.client_name));
  const settings = await RotaSettings.get();
  return ok(res, { month, year, send_day: settings.send_day, send_date: sendDateOf(month, year, settings), clients });
});

/** GET /api/v1/rota/settings */
export const getRotaSettings = replyHandler(async (_req: Request, res: Response) => ok(res, await RotaSettings.get()));

/** PUT /api/v1/rota/settings — the day of the month on which the rota of the next month is sent (§10 pt13). */
export const saveRotaSettings = replyHandler(async (req: Request, res: Response) => {
  const before = await RotaSettings.get();
  const { send_day } = req.body;
  const today = londonToday();
  const [year, month] = addMonths(`${today.slice(0, 7)}-01`, 1).split("-").map(Number);
  // The day on which next month's rota would have gone out: it still does when the new day has already passed.
  const previous_send_day = Number(sendDateOf(month, year, before)?.slice(8)) || before.send_day;
  const after = before.send_day === send_day ? before : await RotaSettings.save({ send_day, changed_on: today, previous_send_day });
  await logAudit(req as any, "UPDATE_ROTA_SETTINGS", "RotaSettings", {
    resourceId: "rota", detail: send_day ? `Rotas are sent on day ${send_day} of the month before` : "Rotas are not sent automatically",
    before: { settings: before }, after: { settings: after },
  });
  return ok(res, after, "Send date saved");
});

/** POST /api/v1/rota/send-to-clients — sends the month to every confirmed client that does not have it yet; for an ops manager, their own clients. */
export const sendRotaToClients = replyHandler(async (req: Request, res: Response) => {
  const { month, year } = req.body;
  const clients = await rotaClientsOfMonth(month, year);
  const own = await editableClients(req, clients);
  const result = await sendMonth(req, clients.map((c) => c.client_id).filter((id) => own.has(id)), month, year);
  return ok(res, { month, year, ...result }, `Rota sent to ${result.sent.length} client${result.sent.length === 1 ? "" : "s"}`);
});

/**
 * POST /api/v1/rota/send/:clientId — one client. `resend` says that the client already has the month and is sent it
 * again, marked "updated"; without it, a month that somebody else, or the job, has just sent is not sent twice.
 */
export const sendRotaToClient = replyHandler(async (req: Request, res: Response) => {
  const { month, year, resend } = req.body;
  const client = await findRotaClient(String(req.params.clientId));
  if (!client) return fail(res, 404, "Client not found");
  if (await refuseClient(req, res, client)) return;

  // §10 pt13 — a rota that both people have not confirmed is not sent; pt14 — it goes to the client's contacts.
  const again = Boolean(resend) && (await RotaSend.find({ client_id: client.id, month, year })).length > 0;
  if (client.contactEmails.length === 0) return fail(res, 409, "This client has no contact with an email address");
  const recipients: string[] = [...new Set<string>(req.body.recipients ?? client.contactEmails)];
  const unknown = recipients.filter((r) => !client.contactEmails.includes(r));
  if (unknown.length) return fail(res, 400, `Not a contact of this client: ${unknown.join(", ")}`);

  const send = await sendClientRota(req, client, month, year, recipients, { again });
  if (!send) return fail(res, 409, "This rota was already sent. To send it once more, send it again as updated");
  const what = send.is_update ? "Updated rota sent" : "Rota sent";
  return ok(res, send, send.unconfirmed ? `${what}, but the mail server did not confirm it. Ask the client whether they received it`
    : send.rejected_emails.length ? `${what}, but not to ${send.rejected_emails.join(", ")}: the mail server refused the address` : what);
});

/** GET or POST /api/v1/rota/cron/send — the job of the send day, called by the scheduler with CRON_SECRET. */
export const monthlySendCron = cronHandler(() => sendDueRotas());

/**
 * GET /api/v1/rota/confirmed-shifts?month=&year=&clinician_id= — ROT 16: what a timesheet is filled in from (Module 09).
 * Only confirmed bookings, and it reads only: Module 05 never changes a timesheet. A clinician gets their own.
 */
export const getConfirmedShifts = replyHandler(async (req: Request, res: Response) => {
  const { month, year, clinician_id } = req.query as any;
  const user = (req as any).user;
  const clinicianId = user?.role === "clinician" ? user.clinicianId || (await resolveClinicianIdForUser(user)) : clinician_id || null;
  if (user?.role === "clinician" && !clinicianId) return fail(res, 403, "Clinician profile is not linked to this user");
  const start = `${year}-${String(month).padStart(2, "0")}-01`;
  const shifts = (await fetchShiftRows({ start, end: addMonths(start, 1), clinicianId }))
    .filter((s: any) => isBooking(s.status) && s.booking_status === "confirmed")
    .map((s: any) => ({
      shift_id: s.id, clinician_id: s.clinician_id, clinician_name: s.clinician_name, date: s.date, practice_id: s.practice_id, practice_name: s.practice_name,
      start_time: s.start_time, end_time: s.end_time, hours: s.hours, is_cover: s.is_cover, project_code: s.project_code, service_code: s.service_code,
    }));
  return ok(res, { month, year, total: shifts.length, shifts });
});

/** GET /api/v1/rota/confirmations?month=&year=&client_id= */
export const getRotaConfirmations = replyHandler(async (req: Request, res: Response) =>
  ok(res, await RotaConfirmation.find(req.query as any)));

/** GET /api/v1/rota/sends?month=&year=&client_id= — what was sent, by whom and when; to whom, for who may send this client's rota. */
export const getRotaSends = replyHandler(async (req: Request, res: Response) => {
  const sends = await RotaSend.find(req.query as any);
  const own = ROTA_ROLES.send.includes((req as any).user?.role) ? await editableClients(req, sends) : new Set<string>();
  return ok(res, sends.map(({ recipient_emails, ...s }: any) => ({ ...s, ...(own.has(s.client_id) && { recipient_emails }) })));
});

/** GET /api/v1/rota/daily-breakdown?date= — §10 pt14: names, for today and any day up to 3 months ahead. */
export const getDailyBreakdown = replyHandler(async (req: Request, res: Response) => {
  const today = londonToday();
  const date = String(req.query.date || today);
  if (date < today || date > addMonths(today, 3)) {
    return fail(res, 400, "date must be from today up to 3 months ahead");
  }
  const own = (req as any).user?.role === "ops_manager" ? (ids: string[]) => editablePractices(req, ids) : undefined;
  return ok(res, await dailyBreakdown(date, own));
});

/**
 * GET /api/v1/rota/practices — the names to pick from when a shift is added. The client list of Module 02
 * holds contacts, contracts and rates and is not open to the Workforce VA, who does add shifts (pt12).
 */
export const getRotaPractices = replyHandler(async (_req: Request, res: Response) => {
  const practices = await (Practice as any).find({ isActive: true }).sort({ name: 1 }).lean();
  return ok(res, practices.map((p: any) => ({
    _id: String(p._id), name: p.name || "", odsCode: p.odsCode || "", clinicalSystem: p.clinicalSystem || "", practiceType: p.practiceType || null, pcn: p.pcn?._id || p.pcn || null,
  })));
});

/**
 * GET /api/v1/rota/clinicians — the names to pick from in the shift form and the diary. The profile list of
 * Module 03 is not open to finance, and shows an ops manager only their own staff, while pt12 lets them view
 * every rota and book for their own clients. The email address, which tells two people with one name apart,
 * is only for the roles that see it in the profile list for everyone.
 */
export const getRotaClinicians = replyHandler(async (req: Request, res: Response) => {
  const withEmail = !["ops_manager", "finance"].includes((req as any).user?.role);
  const clinicians = await (Clinician as any).find({ isActive: true }).sort({ fullName: 1 }).lean();
  return ok(res, clinicians.map((c: any) => ({
    _id: String(c._id), fullName: c.fullName || c.name || "", clinicianType: c.clinicianType || "", contractType: c.contractType || "",
    ...(withEmail && { email: c.email || "" }),
  })));
});
