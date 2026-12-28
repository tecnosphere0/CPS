/**
 * controllers/clinicianCoverController.ts — CLN 11/05/06 availability, cover search,
 * entity access + take-off list, and combined (management-only) leave balance.
 */
import { Request, Response } from "express";
import Clinician from "../models/Clinician.js";
import { logAudit } from "../middleware/auditLogger.js";
import { coverSearch, entityAccess, combinedLeaveBalance } from "../lib/clinicianCover.js";
import { withoutCppe } from "../lib/trainingAccess.js";
import { CLINICIAN_ROLE_VISIBILITY } from "../config/clinicianConfig.js";

const safe = (o: any) => { try { return JSON.parse(JSON.stringify(o ?? null)); } catch { return null; } };
const OPS_MANAGER_OWN_STAFF_ONLY = CLINICIAN_ROLE_VISIBILITY.opsManagerOwnStaffOnly;

/** CLN 11 — a clinician sets their own availability (own record only; enforced by route). */
export const setAvailability = async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id);
    const before: any = await (Clinician as any).findById(id).lean();
    if (!before) return res.status(404).json({ message: "Clinician not found" });

    const a = (req.body as any).availability || req.body;
    // §10 pt9 (review #8): per-day time ranges [{day,from,to}] — provisional shape, kept
    // alongside the legacy {days,hours} for backward-compat.
    const ranges = Array.isArray(a?.ranges)
      ? a.ranges
          .filter((r: any) => r && r.day)
          .map((r: any) => ({ day: String(r.day), from: String(r.from ?? ""), to: String(r.to ?? "") }))
      : (before.availability?.ranges ?? []);
    const availability = {
      shape: "weekly",
      days:  Array.isArray(a?.days) ? a.days : (before.availability?.days ?? []),
      hours: typeof a?.hours === "number" ? a.hours : (before.availability?.hours ?? 0),
      ranges,
      notes: typeof a?.notes === "string" ? a.notes : (before.availability?.notes ?? ""),
    };
    const updated = await (Clinician as any).findByIdAndUpdate(id, { availability }, { new: true });

    await logAudit(req, "UPDATE_CLINICIAN_AVAILABILITY", "Clinician", {
      resourceId: id,
      detail: `Updated availability for clinician ${id}`,
      before: safe(before.availability),
      after:  safe(availability),
    });
    return res.json({ clinician: withoutCppe(updated) });
  } catch (err: any) {
    return res.status(500).json({ message: "Failed to set availability", error: err?.message });
  }
};

/** CLN 11 — Ops cover search; a clinician matches only if ALL filters match. */
export const coverSearchHandler = async (req: Request, res: Response) => {
  try {
    const { system, day, type, cppe, workstream, from, to } = req.query as Record<string, string>;
    // Review #10 / §10 pt5 (provisional): an ops_manager only searches their OWN staff.
    const role = String((req as any).user?.role || "");
    const ownerId =
      OPS_MANAGER_OWN_STAFF_ONLY && role === "ops_manager"
        ? String((req as any).user?._id || (req as any).user?.id || "")
        : undefined;
    const results = await coverSearch({ system, day, type, cppe, workstream, from, to, ownerId });
    return res.json({ clinicians: results, total: results.length });
  } catch (err: any) {
    return res.status(500).json({ message: "Cover search failed", error: err?.message });
  }
};

/** CLN 05 — surgery/entity access view + demobilisation take-off list. */
export const getEntityAccess = async (req: Request, res: Response) => {
  try {
    const { entityType, entityId } = req.params as Record<string, string>;
    const result = await entityAccess(entityType, entityId);
    return res.json(result);
  } catch (err: any) {
    return res.status(500).json({ message: "Access view failed", error: err?.message });
  }
};

/** CLN 06 — combined leave balance (management only; clinician never reaches this route). */
export const getCombinedLeaveBalance = async (req: Request, res: Response) => {
  try {
    const { entityType, entityId } = req.params as Record<string, string>;
    const result = await combinedLeaveBalance(entityType, entityId);
    return res.json(result);
  } catch (err: any) {
    return res.status(500).json({ message: "Combined leave balance failed", error: err?.message });
  }
};
