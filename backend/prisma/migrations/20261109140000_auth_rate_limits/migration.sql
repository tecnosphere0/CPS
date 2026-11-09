-- CreateTable
CREATE TABLE IF NOT EXISTS "auth_rate_limits" (
    "key" VARCHAR(255) NOT NULL,
    "target_type" VARCHAR(20) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "first_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "blocked_until" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auth_rate_limits_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "idx_auth_rate_limits_blocked_until" ON "auth_rate_limits"("blocked_until");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "idx_auth_rate_limits_updated_at" ON "auth_rate_limits"("updated_at");
