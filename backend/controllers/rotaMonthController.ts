/**
 * controllers/rotaMonthController.ts — Module 05 ROT 02 / ROT 03
 *
 * Confirming a client's rota for a month, what was confirmed and sent, the daily breakdown, and the
 * practices and clinicians to pick from.
 * The roles are checked by the routes (config/rotaConfig ROTA_ROLES); every input is validated there.
 */
import { Request, Response } from "express";
import { fail, ok, replyHandler } from "../lib/apiReply.js";
import { addMonths, londonToday } from "../lib/dateOnly.js";
import { dailyBreakdown } from "../lib/dailyBreakdown.js";
import { editablePractices, findRotaClient, refuseClient, userIdOf } from "../lib/rotaAccess.js";
import { logAudit } from "../middleware/auditLogger.js";
import Clinician from "../models/Clinician.js";
import Practice from "../models/Practice.js";
import RotaConfirmation, { RotaConfirmer } from "../models/RotaConfirmation.js";
import RotaSend from "../models/RotaSend.js";

/**
 * POST /api/v1/rota/confirmations — §10 pt13. An ops manager confirms as "ops" and the Workforce VA as
 * "workforce". A super_admin can do everything (pt12), so they say which of the two they confirm for.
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

  const before = await RotaConfirmation.findOne(client.id, month, year);
  const after: any = await RotaConfirmation.confirm({
    client_id: client.id, client_type: client.type, month, year, by: side, user_id: userIdOf(req),
  });
  await logAudit(req as any, "CONFIRM_ROTA", "RotaConfirmation", {
    resourceId: after.id,
    detail: `Rota of ${client.name} for ${month}/${year} confirmed (${side})`,
    before, after,
  });
  return ok(res, after, after.is_confirmed ? "Rota confirmed" : "Confirmation saved: the other confirmation is still needed");
});

/** GET /api/v1/rota/confirmations?month=&year=&client_id= */
export const getRotaConfirmations = replyHandler(async (req: Request, res: Response) =>
  ok(res, await RotaConfirmation.find(req.query as any)));

/** GET /api/v1/rota/sends?month=&year=&client_id= — what was sent, by whom, when and to whom. */
export const getRotaSends = replyHandler(async (req: Request, res: Response) =>
  ok(res, await RotaSend.find(req.query as any)));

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
