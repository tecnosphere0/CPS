import { Request, Response, NextFunction } from "express";
import multer from "multer";
import path from "path";
import rateLimit from "express-rate-limit";
import authConfig from "../config/authConfig.js";
import { getClientIp } from "../lib/getClientIp.js";

const storage = multer.memoryStorage();

/**
 * MIME type and extension allowlist (AUTH 14)
 * Only allowed: pdf, png, jpg/jpeg, docx, xlsx, csv, txt.
 * Prohibited: html, svg, js, exe, and executable/script formats.
 */
export const ALLOWED_MIME_TO_EXT: Record<string, string[]> = {
  "application/pdf": [".pdf"],
  "image/png": [".png"],
  "image/jpeg": [".jpg", ".jpeg"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
  "text/csv": [".csv"],
  "text/plain": [".txt", ".csv"],
  "application/vnd.ms-excel": [".csv"],
};

export const ALLOWED_EXT_TO_MIME: Record<string, string[]> = {
  ".pdf": ["application/pdf"],
  ".png": ["image/png"],
  ".jpg": ["image/jpeg"],
  ".jpeg": ["image/jpeg"],
  ".docx": ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ".xlsx": ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ".csv": ["text/csv", "text/plain", "application/vnd.ms-excel"],
  ".txt": ["text/plain"],
};

export const DISALLOWED_EXTENSIONS = new Set([
  ".html", ".htm", ".svg", ".js", ".mjs", ".cjs", ".ts",
  ".exe", ".bat", ".cmd", ".sh", ".php", ".py", ".rb", ".vbs",
  ".jar", ".war", ".ear", ".msi", ".dll", ".com", ".scr"
]);

export class FileValidationError extends Error {
  statusCode: number;
  constructor(message: string) {
    super(message);
    this.name = "FileValidationError";
    this.statusCode = 400;
  }
}

export const upload = multer({
  storage,
  preservePath: true,
  limits: {
    get fileSize() {
      return authConfig.uploads.maxFileSize;
    },
    get files() {
      return authConfig.uploads.maxFilesPerRequest;
    },
  },
  fileFilter: (req: Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
    const rawName = file.originalname || "";

    // 1. Path traversal check: reject '../', '..\', or directory components
    if (rawName.includes("..") || rawName.includes("/") || rawName.includes("\\")) {
      return cb(new FileValidationError("Invalid file name: path traversal characters are not permitted."));
    }

    const ext = path.extname(rawName).toLowerCase();
    const mime = (file.mimetype || "").toLowerCase().trim();

    // 2. Prohibited extension check
    if (!ext || DISALLOWED_EXTENSIONS.has(ext)) {
      return cb(new FileValidationError(`File type '${ext || "none"}' is not allowed.`));
    }

    // 3. Extension allowlist check
    const validMimesForExt = ALLOWED_EXT_TO_MIME[ext];
    if (!validMimesForExt) {
      return cb(new FileValidationError(`File extension '${ext}' is not supported.`));
    }

    // 4. MIME allowlist check
    const validExtsForMime = ALLOWED_MIME_TO_EXT[mime];
    if (!validExtsForMime) {
      return cb(new FileValidationError(`MIME type '${mime}' is not supported.`));
    }

    // 5. Extension and MIME agreement check
    if (!validMimesForExt.includes(mime) || !validExtsForMime.includes(ext)) {
      return cb(new FileValidationError(`File extension '${ext}' does not match MIME type '${mime}'.`));
    }

    cb(null, true);
  },
});

/**
 * Per-user upload rate limiter (AUTH 14)
 * Default: 30 uploads per hour per user (provisional, CPS to confirm).
 */
export const uploadRateLimiter = rateLimit({
  windowMs: authConfig.uploads.rateLimitWindowMs,
  max: authConfig.uploads.maxUploadsPerHour,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request) => {
    const user = (req as any).user;
    return String(user?.id || user?._id || getClientIp(req));
  },
  handler: (req: Request, res: Response) => {
    return res.status(429).json({
      success: false,
      message: "Upload rate limit exceeded. Please wait before uploading more files.",
    });
  },
});

/**
 * Middleware to handle multer and file validation errors gracefully (AUTH 14)
 */
export function handleMulterError(err: any, req: Request, res: Response, next: NextFunction) {
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({
        success: false,
        message: `File too large. Maximum size is ${authConfig.uploads.maxFileSize / (1024 * 1024)}MB.`,
      });
    }
    if (err.code === "LIMIT_FILE_COUNT") {
      return res.status(400).json({
        success: false,
        message: `Too many files uploaded at once. Maximum is ${authConfig.uploads.maxFilesPerRequest}.`,
      });
    }
    if (err.code === "LIMIT_UNEXPECTED_FILE") {
      return res.status(400).json({
        success: false,
        message: `Unexpected field name: ${err.field}. Expected 'file' or 'files'.`,
      });
    }
    return res.status(400).json({ success: false, message: `Upload error: ${err.message}` });
  }

  if (err instanceof FileValidationError || err?.name === "FileValidationError") {
    return res.status(400).json({ success: false, message: err.message });
  }

  next(err);
}
