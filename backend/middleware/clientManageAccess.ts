/**
 * middleware/clientManageAccess.ts — Module 02 / §10.3 client-management RBAC.
 *
 * MANAGE (create / update / delete) matrix:
 *   - super_admin, director → manage ALL clients.
 *   - ops_manager           → manage ONLY clients they own (createdBy === their id);
 *                             create is allowed (they become the owner); update/delete/
 *                             sub-resource writes on a client owned by someone else → 403.
 *   - finance, compliance_training, everyone else → 403 (no manage).
 *
 * Read (list/get) is handled by the route's allowRoles group; this middleware only
 * gates writes. Ownership is derived from the existing `createdBy` field — no new
 * model field is introduced.
 */

import { Request, Response, NextFunction } from "express";
import ICB from "../models/ICB.js";
import Federation from "../models/Federation.js";
import PCN from "../models/PCN.js";
import Practice from "../models/Practice.js";

const MODELS: Record<string, any> = { icb: ICB, federation: Federation, pcn: PCN, practice: Practice };
const FULL_MANAGE = new Set(["super_admin", "director"]);

const norm = (v?: string): string => String(v || "").toLowerCase().trim();

const forbid = (res: Response, message: string) => res.status(403).json({ message });

/**
 * Guard a typed client-record write. `type` ∈ {icb, federation, pcn, practice};
 * `idParam` is the route param holding the record id (omit for create routes).
 */
export const requireClientManage = (type: string, idParam?: string) => {
  return async (req: Request, res: Response, next: NextFunction) => {
    // @ts-ignore — req.user populated by verifyToken
    const role = norm(req.user?.role);
    if (FULL_MANAGE.has(role)) return next();
    if (role !== "ops_manager") {
      return forbid(res, "Forbidden: client management is restricted to admin roles");
    }
    // ops_manager
    if (!idParam) return next(); // create → becomes owner

    const Model = MODELS[norm(type)];
    const id = String((req.params as any)?.[idParam] || "");
    if (!Model || !id) return next();

    try {
      const entity = await Model.findById(id).lean();
      if (!entity) return next(); // let the controller return 404
      // @ts-ignore
      if (String(entity.createdBy || "") === String(req.user?._id || "")) return next();
      return forbid(res, "Forbidden: you can only manage clients you own");
    } catch {
      return forbid(res, "Forbidden: client management check failed");
    }
  };
};

/**
 * Guard a nested write addressed by :entityType/:entityId (ownership on the parent
 * client). Resolves the type from the request at call time, then delegates.
 */
export const requireClientManageByEntity = (typeParam = "entityType", idParam = "entityId") => {
  return (req: Request, res: Response, next: NextFunction) => {
    const type = norm((req.params as any)?.[typeParam]);
    return requireClientManage(type, idParam)(req, res, next);
  };
};
