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

export const allowRoles = (...roles: string[]) => {
  const middleware = (req: RoleRequest, res: Response, next: NextFunction) => {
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
  (middleware as any).allowedRoles = roles;
  return middleware;
};

/**
 * CASL Permission Middleware
 * Checks whether the current user has the ability to perform `action` on `subject`
 */
export const checkPermission = (action: Actions, subject: Subjects) => {
  const middleware = (req: RoleRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ code: "UNAUTHORIZED", message: "Not authenticated" });
    }
    const ability = req.ability || defineAbilityFor(req.user);
    if (!ability.can(action, subject)) {
      return res.status(403).json({
        code: "FORBIDDEN",
        message: `Forbidden: Cannot perform ${action} on ${subject}`,
      });
    }
    next();
  };
  (middleware as any).permission = { action, subject };
  return middleware;
};

export const allowClinicianSelfOrRoles = (paramName: string, ...roles: string[]) => {
  const middleware = async (req: RoleRequest, res: Response, next: NextFunction) => {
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
  (middleware as any).allowedRoles = roles;
  (middleware as any).clinicianScoped = true;
  return middleware;
};

export const blockClinicianOnRota = (req: RoleRequest, res: Response, next: NextFunction) => {
  if (req.user?.role === "clinician") {
    return res.status(403).json({ message: "Clinician role is blocked from /api/rota. Use clinician rota endpoint." });
  }
  next();
};
