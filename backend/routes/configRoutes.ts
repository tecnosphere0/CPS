import { Router, Request, Response } from "express";

const router = Router();

/**
 * GET /api/config/terminology
 *
 * Public, no secrets. Single source of truth for configurable DISPLAY labels.
 * `pcnLabel` lets CPS rename the PCN-level entity in the UI (e.g. "INT") without a code
 * change (CLI 01). This affects DISPLAY TEXT ONLY — internal keys, entity types, route
 * paths, API field names and enum/Xero values (all "PCN") are unaffected.
 */
router.get("/terminology", (_req: Request, res: Response) => {
  res.json({
    pcnLabel: process.env.PCN_LABEL || "PCN",
  });
});

export default router;
