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

/**
 * Detect file signature (magic bytes) and validate against allowed types (AUTH 14 / Review N2)
 * PDF: %PDF- (\x25\x50\x44\x46\x2D)
 * PNG: \x89PNG\r\n\x1a\n (\x89\x50\x4E\x47\x0D\x0A\x1A\x0A)
 * JPEG: \xFF\xD8\xFF
 * DOCX: PK\x03\x04 with 'word/'
 * XLSX: PK\x03\x04 with 'xl/'
 * TXT / CSV: plain text (no null bytes or binary chars, no HTML/SVG/script tags)
 */
export function detectFileSignature(
  buffer: Buffer,
  originalName?: string
): { ext: string; mime: string } | null {
  if (!buffer || buffer.length === 0) return null;

  // Reject explicit SVG or HTML tags across all payloads
  const sampleLength = Math.min(buffer.length, 64 * 1024);
  const sampleStr = buffer.subarray(0, sampleLength).toString("utf-8");
  if (/<(?:!doctype\s+html|html|svg|script)/i.test(sampleStr)) {
    return null;
  }

  // 1. PDF: %PDF-
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString("latin1") === "%PDF-") {
    return { ext: ".pdf", mime: "application/pdf" };
  }

  // 2. PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { ext: ".png", mime: "image/png" };
  }

  // 3. JPEG: FF D8 FF
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: ".jpg", mime: "image/jpeg" };
  }

  // 4. DOCX / XLSX: PK 03 04 (ZIP format)
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) {
    const origExt = (path.extname(originalName || "")).toLowerCase();
    const hasWord = buffer.includes(Buffer.from("word/"));
    const hasXl = buffer.includes(Buffer.from("xl/"));

    if (hasWord || origExt === ".docx") {
      return {
        ext: ".docx",
        mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      };
    }
    if (hasXl || origExt === ".xlsx") {
      return {
        ext: ".xlsx",
        mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      };
    }
    return null;
  }

  // 5. Plain text / CSV
  // Check for binary characters / null bytes
  if (buffer.includes(0x00)) {
    return null;
  }
  for (let i = 0; i < Math.min(buffer.length, 4096); i++) {
    const b = buffer[i];
    // Disallow control characters except \t (9), \n (10), \r (13)
    if (b < 32 && b !== 9 && b !== 10 && b !== 13) {
      return null;
    }
  }

  const origExt = (path.extname(originalName || "")).toLowerCase();
  if (origExt === ".csv") {
    return { ext: ".csv", mime: "text/csv" };
  }
  if (origExt === ".txt") {
    return { ext: ".txt", mime: "text/plain" };
  }

  return { ext: ".txt", mime: "text/plain" };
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
