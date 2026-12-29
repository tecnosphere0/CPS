import { Request, Response, NextFunction } from "express";
import Clinician from "../models/Clinician.js";
import { defineAbilityFor, Actions, Subjects, AppAbility } from "../lib/permissions.js";
import { logAudit, getCleanPath } from "./auditLogger.js";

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
      const targetClinicianId = req.params?.id || req.params?.clinicianId || req.params?.clinician_id;
      const isClinicianIdor = req.user?.role === "clinician" && Boolean(targetClinicianId);
      const action = isClinicianIdor ? "CLINICIAN_IDOR_ATTEMPT" : "ACCESS_DENIED";
      logAudit(req, action, "RoleCheck", {
        resourceId: targetClinicianId ? String(targetClinicianId) : undefined,
        clinician_id: req.user?.id || req.user?._id,
        detail: `Access denied to ${req.method} ${getCleanPath(req)}: role '${req.user?.role}' not allowed`,
        status: "forbidden",
        before: { role: req.user?.role, allowedRoles: roles },
      }).catch(() => {});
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

/** The roles that may decide on leave: approve it, reject it or change its status. */
export const LEAVE_APPROVERS = ["super_admin", "director", "ops_manager"];

const LEAVE_DECISION_FIELDS = ["approved", "rejected", "status", "approvedBy", "approvedAt", "rejectionNote", "rejection_note"];

/**
 * Refuses (403) a leave request that carries a decision when the sender is not an approver. It runs before
 * validateBody, which drops the fields it does not know: an attempt must be refused and logged, not ignored.
 */
export const leaveDecisionByApproverOnly = (req: RoleRequest, res: Response, next: NextFunction) => {
  const sent = LEAVE_DECISION_FIELDS.filter((field) => req.body?.[field] !== undefined);
  if (!sent.length || LEAVE_APPROVERS.includes(String(req.user?.role))) return next();
  logAudit(req, "ACCESS_DENIED", "ClinicianLeaveEntry", {
    resourceId: req.params?.id ? String(req.params.id) : undefined,
    detail: `Leave decision refused for role '${req.user?.role}': ${sent.join(", ")}`,
    status: "forbidden",
    before: { role: req.user?.role, allowedRoles: LEAVE_APPROVERS },
  }).catch(() => {});
  return res.status(403).json({ code: "FORBIDDEN", message: "Only an approver can decide on a leave request" });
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
      logAudit(req, "ACCESS_DENIED", String(subject), {
        detail: `Forbidden: Cannot perform ${action} on ${subject} at ${req.method} ${getCleanPath(req)}`,
        status: "forbidden",
        before: { role: req.user?.role, action, subject },
      }).catch(() => {});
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
        logAudit(req, "ACCESS_DENIED", "ClinicianScope", {
          detail: `Access denied to ${req.method} ${getCleanPath(req)}: not a clinician`,
          status: "forbidden",
          before: { role: req.user?.role, allowedRoles: roles },
        }).catch(() => {});
        return res.status(403).json({ message: "Access denied: insufficient permissions" });
      }

      const clinicianId = req.params?.[paramName];
      if (!clinicianId) {
        return res.status(400).json({ message: `${paramName} is required` });
      }

      const clinician = await Clinician.findById(clinicianId).lean() as any;
      if (!clinician) return res.status(404).json({ message: "Clinician not found" });

      if (String(clinician.user || "") !== String(req.user?._id || req.user?.id || "")) {
        logAudit(req, "CLINICIAN_IDOR_ATTEMPT", "ClinicianScope", {
          resourceId: String(clinicianId),
          clinician_id: req.user?._id || req.user?.id,
          detail: `Access denied: attempt to access another clinician record`,
          status: "forbidden",
          before: { user: req.user?._id || req.user?.id, requestedClinician: clinicianId },
        }).catch(() => {});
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
    logAudit(req, "ACCESS_DENIED", "Rota", {
      detail: "Clinician role is blocked from /api/rota. Use clinician rota endpoint.",
      status: "forbidden",
      before: { role: req.user?.role },
    }).catch(() => {});
    return res.status(403).json({ message: "Clinician role is blocked from /api/rota. Use clinician rota endpoint." });
  }
  next();
};
