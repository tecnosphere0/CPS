/**
 * Module 05 ROT 14 — access for another system, with a key that carries scopes.
 *
 * STUB: the service accounts of the intranet do not exist yet. Until they do, the keys are in the environment
 * variable EXTERNAL_API_KEYS, as JSON: [{ "name": "...", "key_sha256": "<hex>", "scopes": ["read:rota"] }]. Only the
 * SHA-256 of a key is stored. Without that variable every request is refused.
 */
import { createHash } from "crypto";
import { NextFunction, Request, Response } from "express";
import { fail } from "../lib/apiReply.js";
import { safeEqualSecret } from "../lib/safeEqualSecret.js";
import { logAudit } from "./auditLogger.js";

interface ServiceAccount { name: string; key_sha256: string; scopes: string[] }

function serviceAccounts(): ServiceAccount[] {
  try {
    const list = JSON.parse(process.env.EXTERNAL_API_KEYS || "[]");
    return Array.isArray(list) ? list.filter((a) => a?.name && a?.key_sha256 && Array.isArray(a?.scopes)) : [];
  } catch {
    console.error("[EXTERNAL API] EXTERNAL_API_KEYS is not valid JSON, so every request is refused");
    return [];
  }
}

/** Lets the request through when its bearer key belongs to a service account that has this scope. A login of a user does not count. */
export const requireScope = (scope: string) => {
  const middleware = async (req: Request, res: Response, next: NextFunction) => {
    const [, key] = /^Bearer (\S+)$/.exec(req.headers.authorization || "") || [];
    const digest = key ? createHash("sha256").update(key).digest("hex") : null;
    const account = serviceAccounts().find((a) => safeEqualSecret(digest, a.key_sha256.toLowerCase()));
    if (!account) return fail(res, 401, "A valid API key is required");
    if (!account.scopes.includes(scope)) {
      await logAudit(req as any, "ACCESS_DENIED", "ExternalApi", { detail: `${account.name} does not have the scope ${scope}`, status: "forbidden" });
      return fail(res, 403, `This key does not have the scope ${scope}`);
    }
    (req as any).serviceAccount = account.name;
    return next();
  };
  return Object.assign(middleware, { permission: { action: "read", subject: scope.split(":")[1] } });
};
