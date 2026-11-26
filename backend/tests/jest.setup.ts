import dotenv from "dotenv";
import { Client } from "pg";

dotenv.config();

/**
 * Per-FILE auth_rate_limits isolation (test setup only — NOT a runtime change).
 *
 * The auth limiter keys failed-login counters by the client IP (and account) in a
 * Postgres table (auth_rate_limits). Test files that don't call setupTestDb used to
 * inherit that table's state from earlier files / earlier runs, so a login could hit
 * the captcha (400) or block (429) threshold and cascade — an order- and
 * repetition-dependent flake. With the per-IP temporary block now triggering at 5
 * failed attempts (AUTH 05), the shared loopback IP (::1) trips sooner, so this reset
 * is required for a deterministic suite.
 *
 * This runs once per test file (beforeAll, i.e. BETWEEN files — never between tests
 * within a file, so a suite that exercises the limiter keeps its own accumulation),
 * clearing ONLY auth_rate_limits in cps_test. It uses its own short-lived client against
 * the test database and is strictly guarded to cps_test, so it can never touch dev/prod
 * data. It does not alter the limiter's thresholds, window, keying, or any runtime path.
 *
 * RELIABILITY: the short-lived client below is best-effort — a transient connect failure
 * under load silently skips the truncate, leaving a later file with a tripped shared
 * counter. So, FIRST, reset via the limiter's own `resetAllFailedLogins()` using the
 * app's already-connected pool AND its in-memory mirror. It is dynamically imported here
 * (after the env and the app's modules are initialised) so this setup never forces an
 * early/mis-ordered module or DB-pool load. The short-lived-client truncate is kept as a
 * fallback.
 *
 * ACTIVE-USER PRECONDITION: several suites forge/obtain a token for "a" super_admin via
 * `findFirst({ role: "super_admin" })`, or log in as a shared seed account
 * (…@coreprescribing.co.uk). verifyToken returns 403 (AUTH_ACCOUNT_DEACTIVATED) whenever
 * the chosen user is isActive=false, and login fails similarly. A prior file that
 * deactivates a super_admin (or leaves a test-created super_admin inactive) then makes
 * `findFirst` non-deterministically return a DEACTIVATED super_admin in a later file,
 * cascading 403s in an order-dependent way. So, once per file, re-activate EVERY
 * super_admin and every seed-domain account. The seed creates all of these active, so
 * this only ever restores the seeded precondition for rows left behind by an earlier
 * file; a suite's own within-file deactivation happens later and is unaffected.
 *
 * CREDENTIAL PRECONDITION: the same `findFirst({ role: "super_admin" })` can also return
 * a super_admin whose password is NOT the test password — either a test-created
 * super_admin left behind by an earlier file, or a seed account whose password a prior
 * suite changed — and a login with TEST_PASSWORD then fails with 401. So also restore the
 * password of every super_admin and seed account to TEST_PASSWORD (hashed with the app's
 * bcryptjs). Done by direct SQL so it never bumps tokenVersion; a suite's own within-file
 * password change happens later and is unaffected.
 */
const SEED_EMAIL_DOMAIN = "@coreprescribing.co.uk";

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
      // Re-assert the active-user precondition: every super_admin (so findFirst always
      // returns an active one) and every shared seed account.
      await client.query(
        "UPDATE users SET is_active = true WHERE (role = 'super_admin' OR email LIKE $1) AND is_active = false",
        [`%${SEED_EMAIL_DOMAIN}`]
      );
      // Re-assert the credential precondition: restore the test password for every
      // super_admin and seed account (so a findFirst-super_admin or seed login always
      // authenticates with TEST_PASSWORD). Direct SQL → no tokenVersion bump.
      const testPassword = process.env.TEST_PASSWORD;
      if (testPassword) {
        const bcrypt = (await import("bcryptjs")).default;
        const hash = await bcrypt.hash(testPassword, 12);
        await client.query(
          "UPDATE users SET password_hash = $2 WHERE role = 'super_admin' OR email LIKE $1",
          [`%${SEED_EMAIL_DOMAIN}`, hash]
        );
      }
    }
  } catch {
    // Best-effort: never fail a suite because this cleanup could not run.
  } finally {
    try { await client.end(); } catch { /* ignore */ }
  }
});
