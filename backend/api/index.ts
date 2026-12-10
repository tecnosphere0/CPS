/**
 * backend/api/index.ts — Vercel serverless entry (@vercel/node).
 *
 * Imports the configured Express app (routes + middleware already mounted) and exports it
 * as the default handler. Importing server.ts does NOT call app.listen or the boot-time
 * schema ensure (those run only when server.ts is the main module and VERCEL is unset).
 * The Prisma client and the pg pool are global singletons, reused across invocations.
 *
 * Boot diagnostics: a missing REQUIRED env is the most common cause of an opaque
 * FUNCTION_INVOCATION_FAILED. We surface it as a CLEAR log line at load (without throwing),
 * so the Vercel runtime log names exactly what is missing instead of crashing silently.
 */
import app from "../server.js";

const REQUIRED_ENV = ["DATABASE_URL", "JWT_SECRET", "EMAIL_HASH_KEY", "EMAIL_ENC_KEY", "CRON_SECRET"];
const missing = REQUIRED_ENV.filter((k) => !process.env[k] || String(process.env[k]).trim() === "");
if (missing.length > 0) {
  console.error(
    `[BOOT][serverless] MISSING REQUIRED ENV: ${missing.join(", ")} — set these in the Vercel project settings. ` +
      `Requests that need them will fail until they are configured.`
  );
}
// Object storage needs its token when the blob driver is selected.
if ((process.env.STORAGE_DRIVER || "").toLowerCase() === "blob" && !process.env.BLOB_READ_WRITE_TOKEN) {
  console.error("[BOOT][serverless] STORAGE_DRIVER=blob but BLOB_READ_WRITE_TOKEN is not set — uploads will fail until it is configured.");
}

export default app;
