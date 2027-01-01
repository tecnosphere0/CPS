/**
 * lib/trainingStore.ts: how the training API (Module 07) reads and changes a row, shows it, audits it, and answers
 * a refusal. Rows are read as JSON, so a DATE is always "YYYY-MM-DD" and never moves with the server's time zone.
 */
import { NextFunction, Request, RequestHandler, Response } from "express";
import { query } from "../config/db.js";
import { asyncHandler } from "./asyncHandler.js";
import { logAudit } from "../middleware/auditLogger.js";
import { auditedContent } from "./auditedContent.js";

export const refusal = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** A lock (a submitted reflection, an original) is also kept by the database: "restrict_violation". */
const LOCKED = "23001";

/** A handler whose refusals are answered with their message. The server's own error handler hides messages in production. */
export const handle = (fn: (req: Request, res: Response, next: NextFunction) => any): RequestHandler =>
  asyncHandler(async (req, res, next) => {
    try {
      await fn(req, res, next);
    } catch (err: any) {
      if (err.code === LOCKED) err = refusal(409, "This record is locked and cannot be changed");
      if (!err.statusCode || err.statusCode >= 500) throw err;
      res.status(err.statusCode).json({ message: err.message });
    }
  });

/** Where a file is stored is never sent to anyone, nor written to the audit log. */
const NEVER_SENT = /(^|_)(file_url|doc_url|storage_path|bucket)$/;
const camel = (name: string) => (name === "id" ? "_id" : name.replace(/_(\w)/g, (_, letter) => letter.toUpperCase()));

/** A row as the API and the audit log show it. */
export const toApi = (row: any): any =>
  Object.fromEntries(Object.entries(row).filter(([name]) => !NEVER_SENT.test(name)).map(([name, value]) => [camel(name), value]));

export async function readOne(table: string, where: string, params: any[]): Promise<any | null> {
  const { rows } = await query(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE ${where}`, params);
  return rows[0]?.row ?? null;
}

export async function insertOne(table: string, values: Record<string, any>): Promise<any> {
  const names = Object.keys(values);
  const { rows } = await query(
    `INSERT INTO ${table} AS t (${names.join(", ")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING to_jsonb(t) AS row`,
    Object.values(values));
  return rows[0].row;
}

/**
 * Changes the one row that `where` finds; null when it finds none. `merge` changes keys inside a JSON column and
 * leaves its other keys. The row before and after come from the same statement, so an audit entry never shows what
 * someone else changed in between.
 */
export async function changeOne(
  { table, key = ["id"], where, params, set, merge = {} }:
    { table: string; key?: string[]; where: string; params: any[]; set: Record<string, any>; merge?: Record<string, object> },
): Promise<{ before: any; after: any } | null> {
  const values = [...params];
  const changes = [
    ...Object.entries(set).map(([name, value]) => `${name} = $${values.push(value)}`),
    ...Object.entries(merge).map(([name, keys]) => `${name} = t.${name} || $${values.push(JSON.stringify(keys))}::jsonb`),
  ];
  const { rows } = await query(
    `WITH earlier AS (SELECT * FROM ${table} t WHERE ${where} FOR UPDATE)
     UPDATE ${table} t SET ${changes.join(", ")} FROM earlier WHERE ${key.map((k) => `t.${k} = earlier.${k}`).join(" AND ")}
     RETURNING to_jsonb(earlier) AS before, to_jsonb(t) AS after`, values);
  return rows[0] ?? null;
}

/** Deletes the row with this id and returns it; null when there is none. */
export async function deleteOne(table: string, id: string): Promise<any | null> {
  const { rows } = await query(`DELETE FROM ${table} t WHERE id = $1 RETURNING to_jsonb(t) AS row`, [id]);
  return rows[0]?.row ?? null;
}

export const now = () => new Date().toISOString();

/** Runs `change`; a database refusal with this code (unique, foreign key) is answered with this message. */
export const unless = async <T>(code: string, statusCode: number, message: string, change: Promise<T>): Promise<T> => {
  try { return await change; } catch (err: any) { throw err.code === code ? refusal(statusCode, message) : err; }
};
export const DUPLICATE = "23505";
export const REFERRED_TO = "23503";

/** The audit entry of a change, with the values before and after (AUTH 09, TRN 16). Of a text with clinical or personal content it has the length and a hash: lib/auditedContent.ts. */
export const auditChange = (
  req: Request, action: string, entity: string,
  { id, clinicianId, detail, before, after }: { id: string; clinicianId?: string; detail: string; before?: any; after?: any },
): Promise<void> =>
  logAudit(req as any, action, entity, {
    resourceId: id, clinician_id: clinicianId, detail,
    before: before && auditedContent(toApi(before)), after: after && auditedContent(toApi(after)),
  });
