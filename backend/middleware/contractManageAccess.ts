/**
 * middleware/contractManageAccess.ts — Module 04 (Contract Management) RBAC write-guard.
 *
 * MANAGE (create / update / delete / sub-resource writes) matrix — A-pt13 [§10 pt13]:
 *   - super_admin, director → manage ALL contracts.
 *   - ops_manager           → manage ONLY contracts they own (createdBy === their id);
 *                             create is allowed (they become the owner); update/delete and
 *                             document/adjustment/skill writes on a contract owned by someone
 *                             else → 403.
 *   - finance, clinician, everyone else → never reach here (the route's allowRoles group
 *     already excludes them with a 403; finance has NO contract-record access at all).
 *
 * Mirrors middleware/clientManageAccess.ts. Ownership is derived from the existing `createdBy`
 * field — no new model field is introduced. Read (list/get) ownership-scoping for ops_manager
 * is handled in the controller (reads have no manage middleware).
 *
 * ASSUMPTION — pending Sir/CPS confirmation (A-pt13 RBAC matrix).
 */

import { Request, Response, NextFunction } from "express";
import Contract from "../models/Contract.js";
import { normalizeId } from "../lib/ids.js";

const FULL_MANAGE = new Set(["super_admin", "director"]);
const norm = (v?: string): string => String(v || "").toLowerCase().trim();
const forbid = (res: Response, message: string) =>
  res.status(403).json({ code: "FORBIDDEN", message });

/**
 * Guard a contract write. `idParam` is the route param holding the contract id
 * (omit for the create route — an ops_manager becomes the owner).
 */
export const requireContractManage = (idParam?: string) => {
  return async (req: Request, res: Response, next: NextFunction) => {
    // @ts-ignore — req.user populated by verifyToken
    const role = norm(req.user?.role);
    if (FULL_MANAGE.has(role)) return next();
    if (role !== "ops_manager") {
      return forbid(res, "Forbidden: contract management is restricted to admin roles");
    }
    // ops_manager
    if (!idParam) return next(); // create → becomes owner

    const id = normalizeId((req.params as any)?.[idParam]);
    if (!id) return next(); // let the controller return 400/404

    try {
      const contract = await Contract.findById(id).lean();
      if (!contract) return next(); // let the controller return 404
      // @ts-ignore
      if (String(contract.createdBy || "") === String(req.user?._id || "")) return next();
      return forbid(res, "Forbidden: you can only manage contracts you own");
    } catch {
      return forbid(res, "Forbidden: contract management check failed");
    }
  };
};
