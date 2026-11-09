import { query } from "../config/db.js";

export async function initAuthRateLimitsTable(): Promise<void> {
  await query(`
    CREATE TABLE IF NOT EXISTS auth_rate_limits (
      key VARCHAR(255) PRIMARY KEY,
      target_type VARCHAR(20) NOT NULL,
      count INTEGER NOT NULL DEFAULT 1,
      first_attempt_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW(),
      blocked_until TIMESTAMPTZ(6) NULL,
      updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_blocked_until ON auth_rate_limits(blocked_until);
    CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_updated_at ON auth_rate_limits(updated_at);
  `);
  console.log("auth_rate_limits table verified/created.");
}

if (process.argv[1]?.includes("init_rate_limit_table")) {
  initAuthRateLimitsTable()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
