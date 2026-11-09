import { Router, Request, Response } from "express";
import { verifyToken } from "../middleware/auth.js";
import { allowRoles } from "../middleware/roleCheck.js";
import { upload, uploadRateLimiter, handleMulterError, FileValidationError } from "../middleware/upload.js";
import { storageService } from "../services/storageService.js";
import { asyncHandler } from "../lib/asyncHandler.js";
import authConfig from "../config/authConfig.js";

const router = Router();

/**
 * POST /api/upload
 * Upload a single file to local storage via storageService (Authenticated & Role-Authorized & Rate-Limited)
 */
router.post(
  "/",
  verifyToken,
  allowRoles(...authConfig.uploads.allowedRoles),
  uploadRateLimiter,
  upload.single("file"),
  handleMulterError,
  asyncHandler(async (req: Request, res: Response) => {
    if (!req.file) {
      return res.status(400).json({ success: false, message: "No file provided" });
    }
    try {
      const result = await storageService.uploadBuffer(
        req.file.buffer,
        req.file.originalname,
        req.file.mimetype
      );
      return res.status(200).json({
        success: true,
        data: {
          publicUrl: result.fileUrl,
          path: result.storedPath,
          fileName: result.fileName,
          mimeType: result.mimeType,
          fileSize: result.fileSize,
        },
      });
    } catch (err: any) {
      if (err instanceof FileValidationError || err?.name === "FileValidationError") {
        return res.status(400).json({ success: false, message: err.message });
      }
      throw err;
    }
  })
);

/**
 * POST /api/upload/multiple
 * Upload multiple files to local storage via storageService (Authenticated & Role-Authorized & Rate-Limited)
 */
router.post(
  "/multiple",
  verifyToken,
  allowRoles(...authConfig.uploads.allowedRoles),
  uploadRateLimiter,
  upload.array("files", authConfig.uploads.maxFilesPerRequest),
  handleMulterError,
  asyncHandler(async (req: Request, res: Response) => {
    const files = (req.files as Express.Multer.File[]) || [];
    if (files.length === 0) {
      return res.status(400).json({ success: false, message: "No files provided" });
    }
    try {
      const uploads = await Promise.all(
        files.map(async (file) => {
          const result = await storageService.uploadBuffer(
            file.buffer,
            file.originalname,
            file.mimetype
          );
          return {
            publicUrl: result.fileUrl,
            path: result.storedPath,
            fileName: result.fileName,
            mimeType: result.mimeType,
            fileSize: result.fileSize,
          };
        })
      );
      return res.status(200).json({
        success: true,
        data: uploads,
      });
    } catch (err: any) {
      if (err instanceof FileValidationError || err?.name === "FileValidationError") {
        return res.status(400).json({ success: false, message: err.message });
      }
      throw err;
    }
  })
);

export default router;
