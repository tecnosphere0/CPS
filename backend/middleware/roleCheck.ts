import { Request, Response, NextFunction } from "express";
import Clinician from "../models/Clinician.js";
import { defineAbilityFor, Actions, Subjects, AppAbility } from "../lib/permissions.js";

export interface RoleRequest extends Request {
  user?: {
    role?: string;
    id?: string;
    _id?: string;
    [key: string]: any;
  };
  ability?: AppAbility;
}

export const normalizeRole = (role?: string): string[] => {
  if (!role) return [];
  const r = role.toLowerCase().trim();
  if (r === "training" || r === "training_manager" || r === "compliance_training") {
    return ["compliance_training", "training", "training_manager"];
  }
  if (r === "workforce" || r === "workforce_manager") {
    return ["workforce", "workforce_manager"];
  }
  return [r];
};

export const allowRoles = (...roles: string[]) =>
  (req: RoleRequest, res: Response, next: NextFunction) => {
    const userRoles = normalizeRole(req.user?.role);
    const normalizedTargetRoles = roles.flatMap(normalizeRole);
    const hasRole = userRoles.some((r) => normalizedTargetRoles.includes(r));
    if (!hasRole) {
      return res.status(403).json({
        code: "FORBIDDEN",
        message: "Access denied: insufficient permissions",
      });
    }
    next();
  };

/**
 * CASL Permission Middleware
 * Checks whether the current user has the ability to perform `action` on `subject`
 */
export const checkPermission = (action: Actions, subject: Subjects) =>
  (req: RoleRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ code: "UNAUTHORIZED", message: "Not authenticated" });
    }
    const ability = req.ability || defineAbilityFor(req.user);
    if (!ability.can(action, subject)) {
      return res.status(403).json({
        code: "FORBIDDEN",
        message: `Forbidden: You do not have permission to ${action} ${subject}`,
      });
    }
    next();
  };

export const allowClinicianSelfOrRoles = (paramName: string, ...roles: string[]) =>
  async (req: RoleRequest, res: Response, next: NextFunction) => {
    try {
      const userRoles = normalizeRole(req.user?.role);
      const normalizedTargetRoles = roles.flatMap(normalizeRole);
      if (userRoles.some((r) => normalizedTargetRoles.includes(r))) return next();

      if (req.user?.role !== "clinician") {
        return res.status(403).json({ message: "Access denied: insufficient permissions" });
      }

      const clinicianId = req.params?.[paramName];
      if (!clinicianId) {
        return res.status(400).json({ message: `${paramName} is required` });
      }

      const clinician = await Clinician.findById(clinicianId).lean() as any;
      if (!clinician) return res.status(404).json({ message: "Clinician not found" });

      if (String(clinician.user || "") !== String(req.user?._id || req.user?.id || "")) {
        return res.status(403).json({ message: "Access denied: cannot access another clinician rota" });
      }

      return next();
    } catch (err) {
      return next(err);
    }
  };

export const blockClinicianOnRota = (req: RoleRequest, res: Response, next: NextFunction) => {
  if (req.user?.role === "clinician") {
    return res.status(403).json({ message: "Clinician role is blocked from /api/rota. Use clinician rota endpoint." });
  }
  next();
};
