/**
 * backend/controllers/rolePermissionController.ts
 *
 * Super Admin endpoints for managing configurable CASL roles and permissions (AUTH 07).
 */

import { Request, Response } from "express";
import {
  getAllRolesWithPermissions,
  updateRolePermissions,
  createCustomRole,
  seedDefaultRolesAndPermissions,
} from "../services/rolePermissionService.js";
import { logger } from "../lib/logger.js";

/**
 * GET /api/auth/permissions
 * List all roles and their configured permissions (Super Admin only)
 */
export async function getPermissions(req: Request, res: Response) {
  try {
    const roles = await getAllRolesWithPermissions();
    return res.status(200).json({ success: true, roles });
  } catch (error: any) {
    logger.error({ err: error }, "[getPermissions ERROR]");
    return res.status(500).json({ success: false, message: error.message });
  }
}

/**
 * PUT /api/auth/permissions/:roleKey
 * Update permissions for a role with self-lockout guard (Super Admin only)
 */
export async function putRolePermissions(req: Request, res: Response) {
  try {
    const roleKey = String(req.params.roleKey);
    const { permissions } = req.body;

    const updatedRole = await updateRolePermissions(roleKey, permissions, req);
    return res.status(200).json({
      success: true,
      message: `Permissions for role '${roleKey}' updated successfully`,
      role: updatedRole,
    });
  } catch (error: any) {
    logger.error({ err: error }, "[putRolePermissions ERROR]");
    const status = error.statusCode || 500;
    return res.status(status).json({ success: false, message: error.message });
  }
}

/**
 * POST /api/auth/roles
 * Create a new custom role (Super Admin only - Module 14 provisional)
 */
export async function postRole(req: Request, res: Response) {
  try {
    const { key, name, description, permissions } = req.body;
    const newRole = await createCustomRole({ key, name, description, permissions }, req);
    return res.status(201).json({
      success: true,
      message: `Role '${key}' created successfully`,
      role: newRole,
    });
  } catch (error: any) {
    logger.error({ err: error }, "[postRole ERROR]");
    const status = error.statusCode || 500;
    return res.status(status).json({ success: false, message: error.message });
  }
}

/**
 * POST /api/auth/permissions/seed
 * Idempotently seed canonical permissions without overwriting customizations (Super Admin only).
 * Pass { "force": true } to reset to factory defaults.
 */
export async function seedPermissions(req: Request, res: Response) {
  try {
    const force = Boolean(req.body?.force);
    await seedDefaultRolesAndPermissions({ force });
    return res.status(200).json({
      success: true,
      message: force
        ? "Canonical roles and permissions reset to factory defaults"
        : "Canonical roles and permissions seeded successfully (customizations preserved)",
    });
  } catch (error: any) {
    logger.error({ err: error }, "[seedPermissions ERROR]");
    return res.status(500).json({ success: false, message: error.message });
  }
}
