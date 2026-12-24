import { Request, Response, NextFunction } from "express";
import { prisma } from "../lib/prisma.js";
import CoverRequest from "../models/CoverRequest.js";

export const checkRestricted = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const clinicianId = req.body?.clinician_id || req.body?.assigned_to || req.body?.clinicianId;
    let surgeryId = req.body?.surgery_id || req.body?.practice_id || req.body?.surgeryId;

    if (!surgeryId && req.params?.id) {
      const cover = (await CoverRequest.findById(String(req.params.id))) as any;
      surgeryId = cover?.surgery_id || cover?.practice_id;
    }

    if (!clinicianId || !surgeryId) {
      return res.status(400).json({
        success: false,
        message: "clinician_id and surgery_id are required for restriction checks",
      });
    }

    const data = await prisma.restricted_clinicians.findFirst({
      where: {
        clinician_id: String(clinicianId),
        entity_type: { in: ["surgery", "practice"] },
        entity_id: String(surgeryId),
        is_active: true,
      },
      select: {
        reason: true,
        notes: true,
      },
    });

    if (data) {
      return res.status(403).json({
        success: false,
        code: "RESTRICTED_CLINICIAN",
        message: "Clinician is restricted from this surgery",
        reason: data.reason || data.notes || "Clinician is restricted from this surgery",
      });
    }

    return next();
  } catch (err) {
    return next(err);
  }
};

export default checkRestricted;
