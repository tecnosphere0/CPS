/**
 * middleware/contractManageAccess.ts — Module 04 (Contract Management) RBAC write-guard.
 *
 * Roles (§10 pt13, CONFIRMED 16 Dec):
 *   - super_admin → everything.
 *   - ops_manager → creates, and edits ONLY the contracts they are RESPONSIBLE for
 *                   (responsibleOpsManager === their id); views all (read-scoping in the controller).
 *   - director    → views all and APPROVES RENEWALS only; NO create / edit / delete.
 *   - finance     → read-only access to contract records; never reaches a write guard.
 *   - compliance_training, workforce, clinician → no access.
 *
 * Ownership for "edit own" is the responsible ops manager (§10 pt14), NOT createdBy — a contract an
 * admin creates can be owned by an ops manager. The route's allowRoles group restricts WHICH roles
 * reach here (writes exclude director + finance); this guard enforces the ops ownership scope.
 */

import { Request, Response, NextFunction } from "express";
import Contract from "../models/Contract.js";
import { normalizeId } from "../lib/ids.js";

const norm = (v?: string): string => String(v || "").toLowerCase().trim();
const forbid = (res: Response, message: string) =>
  res.status(403).json({ code: "FORBIDDEN", message });

/**
 * Guard a contract write. `idParam` is the route param holding the contract id
 * (omit for the create route). super_admin manages anything; an ops_manager may only edit a
 * contract they are the responsible manager for; every other role is refused.
 */
export const requireContractManage = (idParam?: string) => {
  return async (req: Request, res: Response, next: NextFunction) => {
    // @ts-ignore — req.user populated by verifyToken
    const role = norm(req.user?.role);
    if (role === "super_admin") return next(); // manages everything
    if (role !== "ops_manager") {
      return forbid(res, "Forbidden: contract management is restricted to the responsible ops manager");
    }
    // ops_manager
    if (!idParam) return next(); // create → they become the responsible manager by default

    const id = normalizeId((req.params as any)?.[idParam]);
    if (!id) return next(); // let the controller return 400/404

    try {
      const contract = await Contract.findById(id).lean();
      if (!contract) return next(); // let the controller return 404
      // @ts-ignore
      if (String(contract.responsibleOpsManager || "") === String(req.user?._id || "")) return next();
      return forbid(res, "Forbidden: you can only edit contracts you are responsible for");
    } catch {
      return forbid(res, "Forbidden: contract management check failed");
    }
  };
};
