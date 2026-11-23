/**
 * controllers/notificationController.ts — Module 02 / CLI 13 (notification visibility)
 *
 * Read surface over the EXISTING in-app notification store (app_records model
 * "notification"). Records are written by other flows (the leave workflow →
 * userId-targeted; the HubSpot sync-failure emitter → audience:"admin" + roles[]).
 * This only READS and flips `read`; it never creates a parallel store or new table.
 *
 * Visibility for the current user =
 *   (record.userId === caller id)  OR  (record.audience === "admin" AND caller.role ∈ record.roles)
 * A userId-targeted record for another user is never returned.
 */

import { Request, Response } from "express";
import { query, findAppRecordById, mergeAppRecordData } from "../config/db.js";

const MODEL = "notification";

const callerIdentity = (req: Request) => ({
  // @ts-ignore — req.user populated by verifyToken
  userId: String(req.user?._id ?? ""),
  // @ts-ignore
  role: String(req.user?.role ?? ""),
});

const isVisibleTo = (data: any, userId: string, role: string): boolean => {
  if (!data) return false;
  if (data.userId !== undefined && data.userId !== null && String(data.userId) === userId) return true;
  if (data.audience === "admin" && Array.isArray(data.roles) && data.roles.includes(role)) return true;
  return false;
};

export const listNotifications = async (req: Request, res: Response) => {
  try {
    const { userId, role } = callerIdentity(req);
    const unreadOnly = req.query.unread === "true";
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));

    const result = await query(
      `SELECT id, data, created_at FROM app_records WHERE model = $1`,
      [MODEL]
    );

    let visible = (result.rows || [])
      .map((row: any) => ({
        id: row.id,
        ...(row.data || {}),
        createdAt: row.data?.createdAt || row.created_at?.toISOString?.() || row.created_at || null,
      }))
      .filter((n: any) => isVisibleTo(n, userId, role));

    const unreadCount = visible.filter((n: any) => n.read !== true).length;

    if (unreadOnly) visible = visible.filter((n: any) => n.read !== true);

    visible.sort((a: any, b: any) =>
      new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
    );

    return res.json({
      notifications: visible.slice(0, limit),
      total: visible.length,
      unreadCount,
    });
  } catch (err: any) {
    return res.status(err.statusCode || 500).json({
      message: err.statusCode ? err.message : "Failed to list notifications",
    });
  }
};

export const markNotificationRead = async (req: Request, res: Response) => {
  try {
    const { userId, role } = callerIdentity(req);
    const id = String(req.params.id);
    const existing = await findAppRecordById(MODEL, id);
    // Hide existence of records the caller can't see (no leak): 404 both when absent
    // and when not visible to the caller.
    if (!existing || !isVisibleTo(existing, userId, role)) {
      return res.status(404).json({ message: "Notification not found" });
    }
    const updated = await mergeAppRecordData(MODEL, id, { read: true });
    return res.json({ notification: updated, message: "Notification marked read" });
  } catch (err: any) {
    return res.status(err.statusCode || 500).json({
      message: err.statusCode ? err.message : "Failed to mark notification read",
    });
  }
};

export const markAllNotificationsRead = async (req: Request, res: Response) => {
  try {
    const { userId, role } = callerIdentity(req);
    const result = await query(`SELECT id, data FROM app_records WHERE model = $1`, [MODEL]);

    const toMark = (result.rows || []).filter(
      (row: any) => isVisibleTo(row.data, userId, role) && row.data?.read !== true
    );
    for (const row of toMark) {
      await mergeAppRecordData(MODEL, row.id, { read: true });
    }
    return res.json({ message: "All notifications marked read", count: toMark.length });
  } catch (err: any) {
    return res.status(err.statusCode || 500).json({
      message: err.statusCode ? err.message : "Failed to mark all notifications read",
    });
  }
};
