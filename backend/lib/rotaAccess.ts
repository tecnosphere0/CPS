/**
 * Module 05 — whose rota a user may change (§10 pt12).
 *
 * The routes check the role. An ops manager may then only change the rota of the clients they are
 * responsible for: the ones whose contract in force names them (Module 04). ASSUMPTION: "their own staff"
 * follows from the client too, so an ops manager may book any clinician at their own clients. A client
 * without a responsible ops manager belongs to nobody, so only super_admin and workforce can change it.
 */
import { Request, Response } from "express";
import { query } from "../config/db.js";
import { getResponsibleOpsManagersForClients } from "../controllers/contractController.js";
import { logAudit } from "../middleware/auditLogger.js";
import PCN from "../models/PCN.js";
import Practice from "../models/Practice.js";
import { clientForPractice, opsManagersForPractices } from "./rotaGaps.js";

export const userIdOf = (req: Request): string => String((req as any).user?._id || (req as any).user?.id || "");

/** Full names by user id. */
export async function userNames(ids: string[]): Promise<Map<string, string>> {
  const { rows } = await query(`SELECT id, full_name FROM users WHERE id::text = ANY($1)`, [[...new Set(ids)]]);
  return new Map(rows.map((u: any) => [String(u.id), u.full_name]));
}

const isOpsManager = (req: Request): boolean => (req as any).user?.role === "ops_manager";

/** The practices out of `practiceIds` whose rota this user may change. */
export async function editablePractices(req: Request, practiceIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(practiceIds.map(String))];
  if (!isOpsManager(req)) return new Set(ids);
  const managers = await opsManagersForPractices(ids);
  return new Set(ids.filter((id) => managers.get(id) === userIdOf(req)));
}

/** Sends the refusal, with an audit entry, and returns true when the user may not change this practice's rota. */
export async function refusePractice(req: Request, res: Response, practiceId: string): Promise<boolean> {
  if ((await editablePractices(req, [practiceId])).has(String(practiceId))) return false;
  await sendRefusal(req, res, practiceId);
  return true;
}

/**
 * The clients out of these whose rota, as a whole, this user may confirm and send. ASSUMPTION: the rota of
 * a PCN belongs to the ops manager of the PCN, also when a practice in it has a contract of its own.
 */
export async function editableClients(req: Request, clients: { client_id: string; client_type: string }[]): Promise<Set<string>> {
  if (!isOpsManager(req)) return new Set(clients.map((c) => c.client_id));
  const own = new Set<string>();
  for (const type of ["PCN", "Practice"]) {
    const ids = clients.filter((c) => c.client_type === type).map((c) => c.client_id);
    for (const [id, manager] of await getResponsibleOpsManagersForClients(type, ids)) if (manager === userIdOf(req)) own.add(id);
  }
  return own;
}

export async function refuseClient(req: Request, res: Response, client: RotaClient): Promise<boolean> {
  if ((await editableClients(req, [{ client_id: client.id, client_type: client.type }])).has(client.id)) return false;
  await sendRefusal(req, res, client.id);
  return true;
}

async function sendRefusal(req: Request, res: Response, id: string) {
  await logAudit(req as any, "ACCESS_DENIED", "Rota", {
    resourceId: id,
    detail: "An ops manager can only change the rota of their own clients",
    status: "forbidden",
  });
  res.status(403).json({
    success: false, data: null, code: "NOT_OWN_CLIENT", message: "You can only change the rota of your own clients",
  });
}

export interface RotaClient {
  id: string;
  type: "PCN" | "Practice";
  name: string;
  /** Email addresses of the client's contacts (Module 02), in lower case. */
  contactEmails: string[];
}

/**
 * The client a rota is confirmed for and sent to: a PCN, or a practice without one. The shifts of a
 * practice in a PCN are worked for the PCN, so such a practice has no rota of its own.
 */
export async function findRotaClient(id: string): Promise<RotaClient | null> {
  const pcn: any = await (PCN as any).findById(id).lean();
  const record: any = pcn || (await (Practice as any).findById(id).lean());
  if (!record) return null;
  if (!pcn && (await clientForPractice(id)).client_type === "PCN") {
    throw Object.assign(new Error("This practice is in a PCN: use the PCN's rota"), { statusCode: 400 });
  }
  return { id, type: pcn ? "PCN" : "Practice", name: record.name || "", contactEmails: contactEmailsOf(record) };
}

/** Each address once: a person can be a contact and a decision maker. */
const contactEmailsOf = (record: any): string[] => {
  const contacts = ["contacts", "decisionMakers", "financeContacts"].flatMap((list) => (Array.isArray(record[list]) ? record[list] : []));
  return [...new Set(contacts.map((c: any) => String(c?.email || "").trim().toLowerCase()).filter(Boolean))];
};

/** The names and contacts of many clients at once, by id. */
export async function rotaClientsById(ids: string[]): Promise<Map<string, { name: string; contactEmails: string[] }>> {
  const { rows } = await query(
    `SELECT id, data FROM app_records WHERE id = ANY($1) AND model IN ('PCN', 'pcn', 'Practice', 'practice')`,
    [ids]
  );
  return new Map(rows.map((r: any) => [r.id, { name: r.data.name || "", contactEmails: contactEmailsOf(r.data) }]));
}
