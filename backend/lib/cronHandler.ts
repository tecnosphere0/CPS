import { Request, Response } from "express";
import { safeEqualSecret } from "./safeEqualSecret.js";

/** An endpoint for the scheduler: it needs `Authorization: Bearer <CRON_SECRET>` and refuses everybody when that is not set. */
export const cronHandler = (job: () => Promise<Record<string, any>>) => async (req: Request, res: Response) => {
  const expected = process.env.CRON_SECRET ? `Bearer ${process.env.CRON_SECRET}` : undefined;
  if (!safeEqualSecret(req.headers.authorization, expected)) return res.status(401).json({ success: false, error: "Unauthorized" });
  try {
    return res.json({ success: true, ...(await job()) });
  } catch (err: any) {
    console.error(`[CRON] ${req.path} failed: ${err.message}`);
    return res.status(500).json({ success: false, error: "The job failed" });
  }
};
