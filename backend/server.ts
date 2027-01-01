import express, { Request, Response, NextFunction } from "express";
import fs from "fs";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import rateLimit from "express-rate-limit";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import swaggerUi from "swagger-ui-express";

import { initDB, query } from "./config/db.js";
import { asyncHandler } from "./lib/asyncHandler.js";
import { httpLogger } from "./lib/logger.js";
import swaggerSpec from "./swagger.js";

import authRoutes from "./routes/authRoutes.js";
import auditRoutes from "./routes/auditRoutes.js";
import clientRoutes from "./routes/clientRoutes.js";
import complianceDocRoutes from "./routes/complianceDocRoutes.js";
import complianceRoutes from "./routes/complianceRoutes.js";
import externalComplianceRoutes from "./routes/externalComplianceRoutes.js";
import trainingRoutes from "./routes/trainingRoutes.js";
import clinicianRoutes from "./routes/clinicianRoutes.js";
import leaveRoutes from "./routes/leaveRoutes.js";
import restrictedClinicianRoutes from "./routes/restrictedClinicianRoutes.js";    
import rotaRoutes from "./routes/rotaRoutes.js";
import timeEntryRoutes from "./routes/timeEntryRoutes.js";
import timesheetRoutes from "./routes/timesheetRoutes.js";
import basePatternRoutes from "./routes/basePatternRoutes.js";
import coverRoutes from "./routes/coverRoutes.js";
import xeroRoutes from "./routes/xeroRoutes.js";
import enterMyHoursRoutes from "./routes/enterMyHoursRoutes.js";
import hubspotRoutes from "./integrations/hubspot/hubspot.routes.js";
import uploadRoutes from "./routes/uploadRoutes.js";
import configRoutes from "./routes/configRoutes.js";
import emailTemplateRoutes from "./routes/emailTemplateRoutes.js";
import notificationRoutes from "./routes/notificationRoutes.js";
import { verifyToken } from "./middleware/auth.js";
import { checkPermission, allowRoles } from "./middleware/roleCheck.js";
import { csrfProtection } from "./middleware/csrf.js";
import { auditContextMiddleware } from "./middleware/auditContext.js";
import { auditWritePathsMiddleware, logAudit } from "./middleware/auditLogger.js";
import { startGapDetectionScheduler } from "./services/rotaGapService.js";

import authConfig from "./config/authConfig.js";
import { leaveBalanceRedactionMiddleware } from "./lib/leaveSerializer.js";
import { validateSecurityConfig } from "./lib/crypto.js";
import { verifyEmailHashBootGuard } from "./lib/bootGuard.js";
import { detectFileSignature } from "./middleware/upload.js";
import { isComplianceFile } from "./lib/complianceFiles.js";
import { isTrainingFile } from "./lib/trainingFiles.js";

dotenv.config();

const app = express();

/*   LOGGER   */
const log = {
  info: (msg: string, ...args: any[]) => console.log(`[INFO] ${msg}`, ...args),
  warn: (msg: string, ...args: any[]) => console.warn(`[WARN] ${msg}`, ...args),
  error: (msg: string, ...args: any[]) => console.error(`[ERROR] ${msg}`, ...args),
  ok: (msg: string, ...args: any[]) => console.log(`[OK] ${msg}`, ...args),
};

/*   CUSTOM ERROR   */
class AppError extends Error {
  statusCode: number;
  code: string;
  isOperational: boolean;

  constructor(message: string, statusCode = 500, code = "INTERNAL_ERROR") {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = true;
  }
}

/*   CONFIG   */
app.set("trust proxy", authConfig.trustProxy);
log.info("NODE_ENV:", process.env.NODE_ENV);

/*   SECURITY HEADERS (HELMET)   */
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    hsts: {
      maxAge: 31536000,
      includeSubDomains: true,
      preload: true,
    },
  })
);

/*   CORS (STRICT ALLOWLIST)   */
const exactOrigins = new Set(
  [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:8080",
    "http://127.0.0.1:8080",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    ...(process.env.CLIENT_URL ? process.env.CLIENT_URL.split(",") : []),
  ]
    .map((v) => String(v || "").trim().replace(/\/$/, ""))
    .filter(Boolean)
);

function isAllowedOrigin(origin: string | undefined): boolean {
  // Allow requests without Origin (e.g. server-to-server, curl, health checks)
  if (!origin) return true;
  const normalized = origin.trim().replace(/\/$/, "");
  return exactOrigins.has(normalized);
}

const corsOptionsDelegate = (req: any, callback: any) => {
  const requestOrigin = req.header("Origin");
  const allowed = isAllowedOrigin(requestOrigin);

  if (requestOrigin && !allowed) {
    log.warn("CORS blocked:", requestOrigin);
  }

  callback(null, {
    origin: allowed ? (requestOrigin ? requestOrigin : true) : false,
    credentials: allowed && Boolean(requestOrigin),
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-CSRF-Token", "x-csrf-token"],
    optionsSuccessStatus: 204,
  });
};

app.use(cors(corsOptionsDelegate));
app.options("*", cors(corsOptionsDelegate));

/*   BODY PARSER   */
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser(process.env.COOKIE_SECRET || process.env.JWT_SECRET));
app.use(auditContextMiddleware);
app.use(auditWritePathsMiddleware);
app.use(csrfProtection);
if (process.env.NODE_ENV !== "test") {
  app.use(httpLogger);
}

/*   AUTHENTICATED STORAGE (UPLOADS)   */
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const uploadsDir = path.resolve(__dirname, "uploads");

app.get("/uploads/:filename(*)", verifyToken, asyncHandler(async (req: Request, res: Response) => {
  const rawParam = Array.isArray(req.params.filename) ? req.params.filename.join("/") : String(req.params.filename || "");
  let decodedParam = rawParam;
  try {
    decodedParam = decodeURIComponent(rawParam);
  } catch {
    return res.status(400).json({ success: false, message: "Invalid file path" });
  }

  // Path traversal check
  if (
    rawParam.includes("..") ||
    rawParam.includes("\0") ||
    decodedParam.includes("..") ||
    decodedParam.includes("\0")
  ) {
    return res.status(400).json({ success: false, message: "Invalid file path" });
  }

  const safePath = path.normalize(decodedParam).replace(/^(\.\.[\/\\])+/, "");
  const fullPath = path.resolve(uploadsDir, safePath);
  const uploadsRoot = path.resolve(uploadsDir) + path.sep;

  // Strictly require fullPath to reside within uploadsDir (rejects sibling directories and escapes)
  if (!fullPath.startsWith(uploadsRoot) || !fs.existsSync(fullPath)) {
    return res.status(404).json({ success: false, message: "File not found" });
  }

  try {
    const stat = await fs.promises.stat(fullPath);
    if (!stat.isFile()) {
      return res.status(404).json({ success: false, message: "File not found" });
    }
  } catch {
    return res.status(404).json({ success: false, message: "File not found" });
  }

  // CMP 11, TRN 12: these files are only opened through their own checked and logged link.
  const owner = isTrainingFile(fullPath) ? "Training" : (await isComplianceFile(fullPath)) ? "Compliance" : null;
  if (owner) {
    await logAudit(req as any, "ACCESS_DENIED", owner, {
      detail: `${owner} file requested through /uploads`,
      status: "forbidden",
      before: { role: (req as any).user?.role, file: path.basename(fullPath) },
    });
    return res.status(403).json({ success: false, message: `${owner} files are opened from the ${owner.toLowerCase()} screens` });
  }

  // Asynchronously read only header bytes (up to 4096) for signature detection
  let headerBuffer: Buffer;
  let fileHandle: fs.promises.FileHandle | null = null;
  try {
    fileHandle = await fs.promises.open(fullPath, "r");
    const buf = Buffer.alloc(4096);
    const { bytesRead } = await fileHandle.read(buf, 0, 4096, 0);
    headerBuffer = buf.subarray(0, bytesRead);
  } catch {
    return res.status(500).json({ success: false, message: "Failed to read file" });
  } finally {
    if (fileHandle) {
      await fileHandle.close();
    }
  }

  const detected = detectFileSignature(headerBuffer, path.basename(fullPath));
  const mimeType = detected?.mime || "application/octet-stream";
  const basename = path.basename(fullPath).replace(/[^a-zA-Z0-9._-]/g, "_");

  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Type", mimeType);
  res.setHeader("Content-Disposition", `attachment; filename="${basename}"`);

  const stream = fs.createReadStream(fullPath);
  stream.on("error", () => {
    if (!res.headersSent) {
      res.status(500).json({ success: false, message: "Stream error" });
    }
  });
  return stream.pipe(res);
}));

/*   INVALID JSON HANDLER   */
app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  if (err.type === "entity.parse.failed") {
    return res.status(400).json({
      status: "error",
      code: "INVALID_JSON",
      message: "Invalid JSON format",
    });
  }
  next(err);
});

/*   RATE LIMIT   */
app.use(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 200,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req: Request, res: Response) => {
      log.warn("Rate limit hit:", req.ip || "unknown");
      res.status(429).json({
        status: "error",
        code: "RATE_LIMIT_EXCEEDED",
        message: "Too many requests",
      });
    },
  })
);

/*   SWAGGER DOCS   */
// In containerized/cloud environments, swagger-ui-express can't reliably serve
// its static JS/CSS assets from node_modules, which causes "Unexpected token '<'"
// errors in the browser (it gets back a 404 HTML page instead of JS).
// Loading the UI assets from a CDN instead avoids that filesystem dependency.
const swaggerUiOptions = {
  customCssUrl:
    "https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.11.0/swagger-ui.min.css",
  customJs: [
    "https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.11.0/swagger-ui-bundle.min.js",
    "https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.11.0/swagger-ui-standalone-preset.min.js",
  ],
  swaggerOptions: {
    // Hides the bottom "Schemas" list (Shift, ShiftInput, RotaGap, etc.)
    // without breaking any $ref references used inside route responses.
    defaultModelsExpandDepth: -1,
  },
};

app.use(
  "/api-docs",
  swaggerUi.serve,
  swaggerUi.setup(swaggerSpec, swaggerUiOptions)
);

/*   ROUTES   */
app.use("/api/auth", authRoutes);
app.use("/api/audit", auditRoutes);
app.use("/api/clients", clientRoutes);
app.use("/api/v1/compliance", complianceDocRoutes, complianceRoutes);
app.use("/api/v1/external/compliance", externalComplianceRoutes);
app.use("/api/v1/training", trainingRoutes);
app.use("/api/clinicians", clinicianRoutes);
app.use("/api/leaves", leaveBalanceRedactionMiddleware, leaveRoutes);
app.use("/api/restricted-clinicians", restrictedClinicianRoutes);
app.use("/api/rota", rotaRoutes);
app.use("/api/time-entries", timeEntryRoutes);
app.use("/api/timesheets", timesheetRoutes);
app.use("/api/enter-my-hours", enterMyHoursRoutes);
app.use("/api/base-patterns", basePatternRoutes);
app.use("/api/cover", coverRoutes);
app.use("/api/xero", xeroRoutes);
app.use("/api/hubspot", hubspotRoutes);
app.use("/api/upload", uploadRoutes);
app.use("/api/config", configRoutes);
app.use("/api/email-templates", emailTemplateRoutes);
app.use("/api/notifications", notificationRoutes);


/*   HEALTH CHECK   */
app.get("/health", (req: Request, res: Response) => {
  res.json({ status: "ok" });
});

app.get("/api/health", (req: Request, res: Response) => {
  res.json({ status: "ok" });
});

/*   FINANCE DASHBOARD & KPI (Director & Finance only - AUTH 08)   */
app.get(
  "/api/finance/dashboard",
  verifyToken as any,
  checkPermission("read", "FinanceDashboard"),
  (req: Request, res: Response) => {
    res.json({
      status: "ok",
      dashboard: "Finance & KPI Reporting",
      kpis: { monthlyRevenue: 125000, margin: 0.32 },
    });
  }
);

app.get(
  "/api/db-test",
  verifyToken as any,
  allowRoles("super_admin"),
  asyncHandler(async (req: Request, res: Response) => {
    if (process.env.NODE_ENV === "production") {
      return res.status(404).json({
        status: "error",
        code: "ROUTE_NOT_FOUND",
        message: "Cannot GET /api/db-test",
      });
    }
    const result = await query("SELECT NOW() as time");
    res.json({ status: "ok", db_time: result.rows[0].time });
  })
);

app.get("/", (req: Request, res: Response) => {
  res.json({ status: "ok", message: "CPS API is running 🚀" });
});

/*   404   */
app.use((req: Request, res: Response) => {
  const cleanPath = (req.originalUrl || req.url || "").split("?")[0].split("#")[0];
  log.warn("Route not found:", req.method, cleanPath);
  res.status(404).json({
    status: "error",
    code: "ROUTE_NOT_FOUND",
    message: `Cannot ${req.method} ${cleanPath}`,
  });
});

/*   GLOBAL ERROR HANDLER   */
app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  const statusCode = err.statusCode || 500;
  const isDev = process.env.NODE_ENV !== "production";

  const cleanPath = (req.originalUrl || req.url || "").split("?")[0].split("#")[0];
  log.error(err.message, {
    path: cleanPath,
    method: req.method,
    ...(isDev && { stack: err.stack }),
  });

  res.status(statusCode).json({
    status: "error",
    code: err.code || "INTERNAL_ERROR",
    message: isDev || err.expose ? err.message : "Something went wrong",
    ...(isDev && { stack: err.stack }),
  });
});

/*   SERVER START   */
const PORT = process.env.PORT || 5000;

async function startServer() {
  try {
    // AUTH 01: validate cryptographic keys before accepting any connections
    validateSecurityConfig();
    log.ok("Security config validated");
    await initDB();
    log.ok("DB connected");
    await verifyEmailHashBootGuard();
    log.ok("Email hash boot guard passed");

    if (process.env.NODE_ENV !== "test") {
      startGapDetectionScheduler();
      log.ok("Rota gap detection scheduler started");
    }

    app.listen(PORT, () => {
      log.ok(`Server running on http://localhost:${PORT}`);
      log.ok(`Swagger docs available at http://localhost:${PORT}/api-docs`);
    });
  } catch (err: any) {
    log.error("Startup failed:", err.message);
    process.exit(1);
  }
}

const isMain = fileURLToPath(import.meta.url) === process.argv[1];

// On Vercel (serverless) the app is imported by api/index.ts and must NOT call app.listen,
// run the boot-time schema ensure, or start the interval schedulers — the function handler
// serves requests and Vercel Cron drives the scheduled jobs. Locally/other envs: unchanged.
if (isMain && process.env.NODE_ENV !== "test" && !process.env.VERCEL) {
  startServer();
}

/*   EXPORTS   */
export { AppError };
export { asyncHandler };
export default app;

