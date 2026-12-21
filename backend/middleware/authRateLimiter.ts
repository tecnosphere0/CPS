/**
 * middleware/authRateLimiter.ts
 *
 * Implements AUTH 05 & Review #8:
 * - Rate limits per-IP AND per-account (by emailHash) separately.
 * - IPv6 addresses normalised to their /64 subnet prefix.
 * - Counters stored in PostgreSQL table `auth_rate_limits` with atomic row-level locks (FOR UPDATE).
 * - Exact block duration window applied once on 5th failure without extending on subsequent attempts.
 */

import { Request, Response, NextFunction } from "express";
import net from "node:net";
import authConfig from "../config/authConfig.js";
import { getClientIp } from "../lib/getClientIp.js";
import { query } from "../config/db.js";
import { hashEmail } from "../lib/crypto.js";
export { getClientIp };

export interface AttemptRecord {
  count: number;
  firstAttemptAt: number;
  blockedUntil: number | null;
}

export interface LockStatus {
  locked: boolean;
  blockedUntil: string | null;
  retryAfterSeconds: number;
}

export interface RateLimitResult {
  blocked: boolean;
  attemptsLeft: number;
  blockedUntil: string | null;
  retryAfterSeconds: number;
}

// In-memory mirror for instantaneous lookups and synchronous fallback
const memFailedAttempts = new Map<string, AttemptRecord>();

/**
 * Normalises an IP address.
 * - Converts IPv4-mapped IPv6 (::ffff:x.x.x.x) to pure IPv4.
 * - Leaves standard IPv4 addresses untouched.
 * - Normalises IPv6 addresses to their /64 subnet using 8-hextet expansion (AUTH 05 / Review #8).
 */
export function normalizeIp(ip: string): string {
  if (!ip) return "unknown";
  let cleanIp = ip.trim();

  // Strip IPv4-mapped IPv6 prefix
  if (cleanIp.startsWith("::ffff:")) {
    cleanIp = cleanIp.slice(7);
  }

  if (net.isIPv4(cleanIp)) {
    return cleanIp;
  }

  if (net.isIPv6(cleanIp)) {
    // Expand shorthand '::' if present
    const parts = cleanIp.split("::");
    let fullSegments: string[] = [];
    if (parts.length === 2) {
      const left = parts[0] ? parts[0].split(":") : [];
      const right = parts[1] ? parts[1].split(":") : [];
      const missing = 8 - (left.length + right.length);
      fullSegments = [
        ...left,
        ...Array(Math.max(0, missing)).fill("0"),
        ...right,
      ];
    } else {
      fullSegments = cleanIp.split(":");
    }

    // Pad each hextet to 4 hex characters
    const padded = fullSegments.map((s) => s.padStart(4, "0").toLowerCase());
    // The first 4 hextets (64 bits) define the /64 prefix
    return `${padded.slice(0, 4).join(":")}::/64`;
  }

  return cleanIp;
}

/**
 * Atomic recording of a failed attempt in PostgreSQL shared table `auth_rate_limits`.
 * Uses SELECT ... FOR UPDATE within a transaction to guarantee atomic counter updates across distributed instances.
 */
export async function recordFailedAttempt(
  key: string,
  targetType: "ip" | "account"
): Promise<RateLimitResult> {
  const windowMs = authConfig.rateLimiting.windowMs;
  const blockDurationMs = authConfig.rateLimiting.blockDurationMs;
  // F3: per-IP and per-account lockout thresholds are decoupled — an IP uses the higher
  // brute-force backstop so one blocked account does not lock out a shared office IP.
  const maxAttempts =
    targetType === "ip"
      ? authConfig.rateLimiting.ipMaxFailedAttempts
      : authConfig.rateLimiting.maxFailedAttempts;

  try {
    const client = await (globalThis.__cpsPgPool as any)?.connect?.();
    if (!client) {
      // Fallback if pool is unavailable during isolated unit tests
      return recordFailedAttemptMem(key);
    }

    try {
      await client.query("BEGIN");

      const selectRes = await client.query(
        `SELECT count, first_attempt_at, blocked_until FROM auth_rate_limits WHERE key = $1 FOR UPDATE`,
        [key]
      );

      const now = new Date();
      const nowMs = now.getTime();

      if (selectRes.rows.length === 0) {
        // First failed attempt
        await client.query(
          `INSERT INTO auth_rate_limits (key, target_type, count, first_attempt_at, blocked_until, updated_at)
           VALUES ($1, $2, 1, $3, NULL, $3)`,
          [key, targetType, now]
        );
        await client.query("COMMIT");

        memFailedAttempts.set(key, { count: 1, firstAttemptAt: nowMs, blockedUntil: null });
        return {
          blocked: false,
          attemptsLeft: maxAttempts - 1,
          blockedUntil: null,
          retryAfterSeconds: 0,
        };
      }

      const row = selectRes.rows[0];
      const rowBlockedUntil = row.blocked_until ? new Date(row.blocked_until) : null;
      const rowFirstAttempt = new Date(row.first_attempt_at);

      // 1. Already blocked and block has NOT expired -> DO NOT EXTEND
      if (rowBlockedUntil && rowBlockedUntil.getTime() > nowMs) {
        await client.query("COMMIT");
        const remainingSecs = Math.max(1, Math.ceil((rowBlockedUntil.getTime() - nowMs) / 1000));
        memFailedAttempts.set(key, {
          count: row.count,
          firstAttemptAt: rowFirstAttempt.getTime(),
          blockedUntil: rowBlockedUntil.getTime(),
        });
        return {
          blocked: true,
          attemptsLeft: 0,
          blockedUntil: rowBlockedUntil.toISOString(),
          retryAfterSeconds: remainingSecs,
        };
      }

      // 2. Block expired or 15m window expired -> Reset counter to 1
      const isBlockExpired = rowBlockedUntil && rowBlockedUntil.getTime() <= nowMs;
      const isWindowExpired = !rowBlockedUntil && nowMs - rowFirstAttempt.getTime() > windowMs;

      if (isBlockExpired || isWindowExpired) {
        await client.query(
          `UPDATE auth_rate_limits
           SET count = 1, first_attempt_at = $2, blocked_until = NULL, updated_at = $2
           WHERE key = $1`,
          [key, now]
        );
        await client.query("COMMIT");
        memFailedAttempts.set(key, { count: 1, firstAttemptAt: nowMs, blockedUntil: null });
        return {
          blocked: false,
          attemptsLeft: maxAttempts - 1,
          blockedUntil: null,
          retryAfterSeconds: 0,
        };
      }

      // 3. Increment counter within active window
      const newCount = row.count + 1;
      if (newCount >= maxAttempts) {
        // 5th attempt: apply blockDurationMs ONCE
        const blockedUntilDate = new Date(nowMs + blockDurationMs);
        await client.query(
          `UPDATE auth_rate_limits
           SET count = $2, blocked_until = $3, updated_at = $4
           WHERE key = $1`,
          [key, newCount, blockedUntilDate, now]
        );
        await client.query("COMMIT");

        memFailedAttempts.set(key, {
          count: newCount,
          firstAttemptAt: rowFirstAttempt.getTime(),
          blockedUntil: blockedUntilDate.getTime(),
        });
        const retryAfterSecs = Math.ceil(blockDurationMs / 1000);
        return {
          blocked: true,
          attemptsLeft: 0,
          blockedUntil: blockedUntilDate.toISOString(),
          retryAfterSeconds: retryAfterSecs,
        };
      }

      await client.query(
        `UPDATE auth_rate_limits
         SET count = $2, updated_at = $3
         WHERE key = $1`,
        [key, newCount, now]
      );
      await client.query("COMMIT");

      memFailedAttempts.set(key, {
        count: newCount,
        firstAttemptAt: rowFirstAttempt.getTime(),
        blockedUntil: null,
      });
      return {
        blocked: false,
        attemptsLeft: Math.max(0, maxAttempts - newCount),
        blockedUntil: null,
        retryAfterSeconds: 0,
      };
    } catch (txErr) {
      await client.query("ROLLBACK").catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }
  } catch (err) {
    // If database unavailable, fall back to memory
    return recordFailedAttemptMem(key);
  }
}

function recordFailedAttemptMem(key: string): RateLimitResult {
  const now = Date.now();
  // F3: derive the threshold from the key namespace so IP and account counters stay decoupled
  // on the in-memory fallback path too (ip:… → IP backstop, account:… → account threshold).
  const maxAttempts = key.startsWith("ip:")
    ? authConfig.rateLimiting.ipMaxFailedAttempts
    : authConfig.rateLimiting.maxFailedAttempts;
  const blockDurationMs = authConfig.rateLimiting.blockDurationMs;
  const windowMs = authConfig.rateLimiting.windowMs;

  const record = memFailedAttempts.get(key) || { count: 0, firstAttemptAt: now, blockedUntil: null };

  if (record.blockedUntil && now < record.blockedUntil) {
    const remainingSecs = Math.max(1, Math.ceil((record.blockedUntil - now) / 1000));
    return {
      blocked: true,
      attemptsLeft: 0,
      blockedUntil: new Date(record.blockedUntil).toISOString(),
      retryAfterSeconds: remainingSecs,
    };
  }

  if (record.blockedUntil && now >= record.blockedUntil) {
    record.count = 0;
    record.firstAttemptAt = now;
    record.blockedUntil = null;
  } else if (!record.blockedUntil && now - record.firstAttemptAt > windowMs) {
    record.count = 0;
    record.firstAttemptAt = now;
  }

  record.count += 1;

  if (record.count >= maxAttempts) {
    record.blockedUntil = now + blockDurationMs;
    memFailedAttempts.set(key, record);
    return {
      blocked: true,
      attemptsLeft: 0,
      blockedUntil: new Date(record.blockedUntil).toISOString(),
      retryAfterSeconds: Math.ceil(blockDurationMs / 1000),
    };
  }

  memFailedAttempts.set(key, record);
  return {
    blocked: false,
    attemptsLeft: Math.max(0, maxAttempts - record.count),
    blockedUntil: null,
    retryAfterSeconds: 0,
  };
}

/**
 * Records a failed login attempt for an IP (and optionally emailHash).
 * Synchronous and Promise-compatible.
 */
export function recordFailedLogin(
  ip: string,
  emailHash?: string
): RateLimitResult & Promise<RateLimitResult> {
  const normalizedIp = normalizeIp(ip);
  const ipKey = `ip:${normalizedIp}`;

  // Execute in memory immediately for synchronous callers
  const memRes = recordFailedAttemptMem(ipKey);
  if (emailHash) {
    recordFailedAttemptMem(`account:${emailHash}`);
  }

  // Also execute async DB update
  const p = (async () => {
    const ipRes = await recordFailedAttempt(ipKey, "ip");
    if (emailHash) {
      await recordFailedAttempt(`account:${emailHash}`, "account");
    }
    return ipRes;
  })();

  // Return a hybrid object that has both properties synchronously and is a thenable Promise
  return Object.assign(p, memRes);
}

/**
 * Returns lockout status for a key (IP or account hash).
 */
export async function getLockStatus(rawKey: string): Promise<LockStatus> {
  const key = rawKey.startsWith("ip:") || rawKey.startsWith("account:")
    ? rawKey
    : `ip:${normalizeIp(rawKey)}`;

  try {
    const res = await query(
      `SELECT count, blocked_until FROM auth_rate_limits WHERE key = $1`,
      [key]
    );

    if (res.rows.length === 0 || !res.rows[0].blocked_until) {
      return { locked: false, blockedUntil: null, retryAfterSeconds: 0 };
    }

    const row = res.rows[0];
    const blockedUntilDate = new Date(row.blocked_until);
    const nowMs = Date.now();

    if (nowMs >= blockedUntilDate.getTime()) {
      return { locked: false, blockedUntil: null, retryAfterSeconds: 0 };
    }

    const retryAfterSeconds = Math.max(1, Math.ceil((blockedUntilDate.getTime() - nowMs) / 1000));
    return {
      locked: true,
      blockedUntil: blockedUntilDate.toISOString(),
      retryAfterSeconds,
    };
  } catch (_) {
    // Fall back to memory
    const record = memFailedAttempts.get(key);
    if (!record || !record.blockedUntil || Date.now() >= record.blockedUntil) {
      return { locked: false, blockedUntil: null, retryAfterSeconds: 0 };
    }
    const remaining = Math.max(1, Math.ceil((record.blockedUntil - Date.now()) / 1000));
    return {
      locked: true,
      blockedUntil: new Date(record.blockedUntil).toISOString(),
      retryAfterSeconds: remaining,
    };
  }
}

export function isIpBlocked(ip: string): boolean {
  const key = `ip:${normalizeIp(ip)}`;
  const record = memFailedAttempts.get(key);
  if (!record || !record.blockedUntil) return false;
  return Date.now() < record.blockedUntil;
}

export async function isCaptchaRequired(ip: string, emailHash?: string): Promise<boolean> {
  const threshold = authConfig.rateLimiting.captchaThreshold || 5;

  const getCount = async (rawKey: string): Promise<number> => {
    const key = rawKey.startsWith("ip:") || rawKey.startsWith("account:")
      ? rawKey
      : `ip:${normalizeIp(rawKey)}`;
    const mem = memFailedAttempts.get(key);
    if (mem) {
      if (mem.blockedUntil && Date.now() >= mem.blockedUntil) return 0;
      if (!mem.blockedUntil && Date.now() - mem.firstAttemptAt > authConfig.rateLimiting.windowMs) return 0;
      return mem.count;
    }
    try {
      const res = await query(
        `SELECT count, blocked_until, first_attempt_at FROM auth_rate_limits WHERE key = $1`,
        [key]
      );
      if (res.rows.length === 0) return 0;
      const row = res.rows[0];
      const now = Date.now();
      if (row.blocked_until && new Date(row.blocked_until).getTime() <= now) return 0;
      if (!row.blocked_until && now - new Date(row.first_attempt_at).getTime() > authConfig.rateLimiting.windowMs) return 0;
      return row.count;
    } catch (_) {
      return 0;
    }
  };

  const ipCount = await getCount(`ip:${normalizeIp(ip)}`);
  if (ipCount >= threshold) {
    return true;
  }

  if (emailHash) {
    const accCount = await getCount(`account:${emailHash}`);
    if (accCount >= threshold) {
      return true;
    }
  }

  return false;
}

export async function clearFailedLogin(keyOrIp: string): Promise<void> {
  const key = keyOrIp.startsWith("ip:") || keyOrIp.startsWith("account:")
    ? keyOrIp
    : `ip:${normalizeIp(keyOrIp)}`;

  memFailedAttempts.delete(key);
  try {
    await query(`DELETE FROM auth_rate_limits WHERE key = $1`, [key]);
  } catch (_) {}
}

export async function cleanExpiredAttempts(now: number = Date.now()): Promise<void> {
  for (const [key, record] of memFailedAttempts.entries()) {
    if (record.blockedUntil && record.blockedUntil <= now) {
      memFailedAttempts.delete(key);
    } else if (!record.blockedUntil && now - record.firstAttemptAt > authConfig.rateLimiting.windowMs) {
      memFailedAttempts.delete(key);
    }
  }

  try {
    const nowIso = new Date(now).toISOString();
    await query(
      `DELETE FROM auth_rate_limits
       WHERE (blocked_until IS NOT NULL AND blocked_until <= $1::timestamptz)
          OR (blocked_until IS NULL AND updated_at < ($1::timestamptz - INTERVAL '15 minutes'))`,
      [nowIso]
    );
  } catch (_) {}
}

export function getActiveLockedIps(): string[] {
  const now = Date.now();
  const locked: string[] = [];
  for (const [key, record] of memFailedAttempts.entries()) {
    if (key.startsWith("ip:") && record.blockedUntil && record.blockedUntil > now) {
      locked.push(key.replace(/^ip:/, ""));
    }
  }
  return locked;
}

export async function resetAllFailedLogins(): Promise<void> {
  memFailedAttempts.clear();
  try {
    await query(`TRUNCATE TABLE auth_rate_limits`);
  } catch (_) {}
}

// Background timer to clean expired attempts every 5 minutes.
// No-op on Vercel (serverless has no always-on process); the DB-backed auth_rate_limits
// table and its blocked_until timestamps keep correctness without this sweep.
// Also no-op under Jest (JEST_WORKER_ID): the per-file setupTestDb truncates
// auth_rate_limits, so the sweep is redundant there — and if it fires mid-suite it can
// race a pooled connection during teardown ("log after tests done"). Request-path
// limiter behaviour is unchanged; only this housekeeping sweep is skipped in tests.
if (!process.env.VERCEL && !process.env.JEST_WORKER_ID) {
  const cleanupTimer = setInterval(() => {
    cleanExpiredAttempts().catch(() => {});
  }, 5 * 60 * 1000);
  if (cleanupTimer.unref) {
    cleanupTimer.unref();
  }
}

/**
 * Express middleware to enforce rate limits on login (AUTH 05 / Review #8).
 * Checks both the client IP (normalized to IPv6 /64) and the targeted account (by emailHash).
 */
export const authRateLimiter = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const ip = getClientIp(req);
    const normalizedIp = normalizeIp(ip);
    const ipKey = `ip:${normalizedIp}`;

    const ipStatus = await getLockStatus(ipKey);
    if (ipStatus.locked) {
      res.set("Retry-After", String(ipStatus.retryAfterSeconds));
      return res.status(429).json({
        success: false,
        status: "error",
        code: "ACCOUNT_TEMPORARILY_BLOCKED",
        message: "Too many failed login attempts.",
        blockedUntil: ipStatus.blockedUntil,
        retryAfterSeconds: ipStatus.retryAfterSeconds,
        captchaRequired: true,
        requiresCaptcha: true,
      });
    }

    if (req.body?.email) {
      const emailHashVal = hashEmail(String(req.body.email).trim().toLowerCase());
      const accountKey = `account:${emailHashVal}`;
      const accountStatus = await getLockStatus(accountKey);
      if (accountStatus.locked) {
        res.set("Retry-After", String(accountStatus.retryAfterSeconds));
        return res.status(429).json({
          success: false,
          status: "error",
          code: "ACCOUNT_TEMPORARILY_BLOCKED",
          message: "Too many failed login attempts.",
          blockedUntil: accountStatus.blockedUntil,
          retryAfterSeconds: accountStatus.retryAfterSeconds,
          captchaRequired: true,
          requiresCaptcha: true,
        });
      }
    }

    next();
  } catch (err) {
    // If rate limiter fails unexpectedly, fail safe by proceeding
    next();
  }
};

export default authRateLimiter;
