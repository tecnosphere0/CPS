/**
 * Module 05 ROT 14 — how many requests a service account may make. At most so many for each key in 15 minutes, wherever
 * they come from, next to the limit for each address that the whole API has. Counted in the database, so that it holds
 * for all servers together. Use it after requireScope, which has checked the key.
 */
import { createHash } from "crypto";
import { NextFunction, Request, Response } from "express";
import { query } from "../config/db.js";
import { fail } from "../lib/apiReply.js";
import { logAudit } from "./auditLogger.js";

const WINDOW_MINUTES = 15;
/** ASSUMPTION: the spec names no number. EXTERNAL_RATE_LIMIT sets another one. */
const DEFAULT_LIMIT = 100;
const requestLimit = (): number => {
  const set = Number(process.env.EXTERNAL_RATE_LIMIT);
  return Number.isInteger(set) && set > 0 ? set : DEFAULT_LIMIT;
};

export const limitPerKey = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const key = String(req.headers.authorization || "").replace(/^Bearer /, "");
    const { rows } = await query(
      `INSERT INTO external_rate_limits AS l (key_sha256, count, window_start) VALUES ($1, 1, NOW())
       ON CONFLICT (key_sha256) DO UPDATE SET
         count = CASE WHEN l.window_start <= NOW() - make_interval(mins => $2) THEN 1 ELSE l.count + 1 END,
         window_start = CASE WHEN l.window_start <= NOW() - make_interval(mins => $2) THEN NOW() ELSE l.window_start END
       RETURNING count, CEIL(EXTRACT(EPOCH FROM window_start + make_interval(mins => $2) - NOW()))::int AS resets_in`,
      [createHash("sha256").update(key).digest("hex"), WINDOW_MINUTES]
    );
    const { count, resets_in } = rows[0], limit = requestLimit();
    res.set({ "RateLimit-Limit": String(limit), "RateLimit-Remaining": String(Math.max(0, limit - count)), "RateLimit-Reset": String(Math.max(1, resets_in)) });
    if (count <= limit) return next();
    // Once for each window: a system that goes on asking does not fill the audit log.
    if (count === limit + 1) {
      await logAudit(req as any, "RATE_LIMIT_EXCEEDED", "ExternalApi", { detail: `${(req as any).serviceAccount} made more than ${limit} requests in ${WINDOW_MINUTES} minutes`, status: "forbidden" });
    }
    res.set("Retry-After", String(Math.max(1, resets_in)));
    return fail(res, 429, `This key may make ${limit} requests in ${WINDOW_MINUTES} minutes. Try again later`);
  } catch (err) {
    return next(err);
  }
};
