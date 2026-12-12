/**
 * scripts/ci-prepare-test-db.ts
 *
 * One-shot CI helper: prepare a fresh Postgres database so the Jest suite can run.
 * It performs exactly the server's boot DB path — connect, run Prisma migrations
 * (creates the "Role" enum + relational tables), then ensureSchema (creates the
 * JSONB app_records / clinicians / project_mappings tables). Idempotent:
 * everything is CREATE ... IF NOT EXISTS / migrate deploy, so it is safe to re-run.
 *
 * The per-file truncate+seed is still done by tests/jest.setup.ts → setupTestDb().
 * Run against the test DB with DATABASE_URL (or TEST_DATABASE_URL) pointing at it.
 */
import { initDB, disconnectDB } from "../config/db.js";

(async () => {
  try {
    await initDB();
    console.log("[CI] Test database schema ready.");
    await disconnectDB();
    process.exit(0);
  } catch (err: any) {
    console.error("[CI] Failed to prepare test database:", err?.message || err);
    process.exit(1);
  }
})();
