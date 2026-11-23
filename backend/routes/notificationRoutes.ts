/**
 * routes/notificationRoutes.ts — Module 02 / CLI 13 (notification visibility)
 *
 * Any authenticated user sees their own (userId-targeted) notifications; admin-audience
 * alerts (e.g. hubspot_sync_failure) surface only to users whose role is listed on the
 * record (the existing admin group) — enforced in the controller's visibility rule.
 * No RBAC group is defined or changed here: a plain verifyToken guard plus per-record
 * visibility filtering.
 */

import { Router } from "express";
import { z } from "zod";
import { verifyToken } from "../middleware/auth.js";
import { validateParams, validateQuery, idParamSchema } from "../lib/validation.js";
import {
  listNotifications,
  markNotificationRead,
  markAllNotificationsRead,
} from "../controllers/notificationController.js";

const router = Router();

router.get(
  "/",
  verifyToken,
  validateQuery(z.object({
    unread: z.string().trim().max(10).optional(),
    limit: z.string().trim().max(10).optional(),
  })),
  listNotifications
);

// Declared before "/:id/read" — distinct path shape, no param clash.
router.patch("/read-all", verifyToken, markAllNotificationsRead);
router.patch("/:id/read", verifyToken, validateParams(idParamSchema), markNotificationRead);

export default router;
