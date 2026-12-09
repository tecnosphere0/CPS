import { Request, Response, NextFunction } from "express";
import Clinician from "../models/Clinician.js";

/**
 * middleware/clinicianSelfAccess.ts — AUTH 06 clinician own-record-only enforcement.
 *
 * A clinician may read/act on their OWN clinician record only. Management roles pass
 * through (already gated by allowRoles upstream). For a clinician the :id route param
 * must resolve to the record linked to their user account, otherwise 403.
 */

/** The clinician record id linked to a given user, or null. */
export async function resolveOwnClinicianId(userId: string): Promise<string | null> {
  if (!userId) return null;
  const rows: any[] = await (Clinician as any).find({ user: userId }).lean();
  const own = rows && rows[0];
  return own ? String(own._id ?? own.id) : null;
}

export function requireClinicianSelf(idParam = "id") {
  return async (req: Request, res: Response, next: NextFunction) => {
    const user: any = (req as any).user;
    if (!user || user.role !== "clinician") return next(); // management handled by allowRoles
    const ownId = await resolveOwnClinicianId(String(user._id || user.id || ""));
    const target = String((req.params as any)?.[idParam] ?? "");
    if (!ownId || ownId !== target) {
      return res.status(403).json({ message: "Clinicians may only access their own record" });
    }
    return next();
  };
}

export default requireClinicianSelf;
