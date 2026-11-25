import dotenv from "dotenv";
import { Client } from "pg";

dotenv.config();

/**
 * Per-FILE auth_rate_limits isolation (test setup only — NOT a runtime change).
 *
 * The auth limiter keys failed-login counters by the shared loopback IP in a Postgres
 * table (auth_rate_limits). Test files that don't call setupTestDb used to inherit that
 * table's state from earlier files / earlier runs, so a login could hit the captcha
 * (400) or block (429) threshold and cascade — an order- and repetition-dependent flake.
 *
 * This runs once per test file (beforeAll, i.e. BETWEEN files — never between tests
 * within a file, so a suite that exercises the limiter keeps its 4→5→10 accumulation),
 * clearing ONLY auth_rate_limits in cps_test. It uses its own short-lived client against
 * the test database and is strictly guarded to cps_test, so it can never touch dev/prod
 * data. It does not alter the limiter's thresholds, window, keying, or any runtime path.
 *
 * RELIABILITY (added): the short-lived client below is best-effort — a transient
 * connect failure under load silently skips the truncate, leaving a later file with a
 * tripped shared counter (the real cause of the intermittent login flakes). So, FIRST,
 * reset via the limiter's own `resetAllFailedLogins()` using the app's already-connected
 * pool AND its in-memory mirror. It is dynamically imported here (after the env and the
 * app's modules are initialised) so this setup never forces an early/mis-ordered module
 * or DB-pool load. The original short-lived-client truncate is kept intact as a fallback.
 */
beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || "";
  if (!/\/cps_test(\?|$)/.test(url)) return; // safety: only ever act on cps_test

  // Reliable reset via the app's own pool + in-memory mirror (cps_test-guarded above).
  try {
    const { resetAllFailedLogins } = await import("../middleware/authRateLimiter.js");
    await resetAllFailedLogins();
  } catch {
    // fall through to the original best-effort truncate below
  }

  const client = new Client({ connectionString: url });
  try {
    await client.connect();
    const db = (await client.query("SELECT current_database() AS db")).rows[0]?.db;
    if (db === "cps_test") {
      await client.query("TRUNCATE TABLE auth_rate_limits");
    }
  } catch {
    // Best-effort: never fail a suite because this cleanup could not run.
  } finally {
    try { await client.end(); } catch { /* ignore */ }
  }
});
