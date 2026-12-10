/**
 * backend/api/index.ts — Vercel serverless entry (@vercel/node).
 *
 * Imports the configured Express app (routes + middleware already mounted) and exports it
 * as the default handler. Importing server.ts does NOT call app.listen or the boot-time
 * schema ensure (those run only when server.ts is the main module and VERCEL is unset).
 * The Prisma client and the pg pool are global singletons, reused across invocations.
 */
import app from "../server.js";

export default app;
