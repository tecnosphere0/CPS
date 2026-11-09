-- AlterTable
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "password_reset_token_hash" VARCHAR(255);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "password_reset_token_expires_at" TIMESTAMPTZ(6);
