import dotenv from "dotenv";
dotenv.config();
// Importing the app boots the pg pool (globalThis.__cpsPgPool) the limiter writes to.
import "../server.js";
import {
  recordFailedLogin,
  getLockStatus,
  resetAllFailedLogins,
} from "../middleware/authRateLimiter.js";
import { hashEmail } from "../lib/crypto.js";
import authConfig from "../config/authConfig.js";

/**
 * Review F3 — the per-IP and per-account lockout counters are decoupled. 5 wrong attempts
 * on one account must NOT block a different account behind the same (shared office) IP; the
 * account block still triggers at maxFailedAttempts (5, spec B1), and the IP keeps a separate,
 * higher brute-force backstop. cps_test only.
 */
describe("Review F3: IP and account lockout thresholds are decoupled", () => {
  const ip = "203.0.113.77";
  const hashA = hashEmail("f3-account-a@coreprescribing.co.uk");
  const hashB = hashEmail("f3-account-b@coreprescribing.co.uk");

  beforeEach(async () => { await resetAllFailedLogins(); });
  afterEach(async () => { await resetAllFailedLogins(); });

  it("the IP backstop threshold is higher than the account threshold (shared-IP safe)", () => {
    expect(authConfig.rateLimiting.maxFailedAttempts).toBe(5);
    expect(authConfig.rateLimiting.ipMaxFailedAttempts).toBeGreaterThan(
      authConfig.rateLimiting.maxFailedAttempts
    );
  });

  it("5 wrong attempts on account A from an IP block account A but NOT account B on the same IP", async () => {
    // 4 failures: account A not yet blocked.
    for (let i = 0; i < 4; i++) await recordFailedLogin(ip, hashA);
    expect((await getLockStatus(`account:${hashA}`)).locked).toBe(false);

    // 5th failure: account A blocks (spec B1), but the IP (count 5 < 20) does NOT.
    await recordFailedLogin(ip, hashA);
    expect((await getLockStatus(`account:${hashA}`)).locked).toBe(true);
    expect((await getLockStatus(`ip:${ip}`)).locked).toBe(false);

    // A different account on the SAME IP is unaffected — the whole point of F3.
    expect((await getLockStatus(`account:${hashB}`)).locked).toBe(false);
  });

  it("the IP backstop still blocks once ipMaxFailedAttempts distinct-account failures accrue on one IP", async () => {
    const ipMax = authConfig.rateLimiting.ipMaxFailedAttempts;
    // Spread failures across distinct accounts so no single account block is what trips the IP.
    for (let i = 0; i < ipMax; i++) {
      await recordFailedLogin(ip, hashEmail(`f3-ipfill-${i}@coreprescribing.co.uk`));
    }
    expect((await getLockStatus(`ip:${ip}`)).locked).toBe(true);
  });
});
