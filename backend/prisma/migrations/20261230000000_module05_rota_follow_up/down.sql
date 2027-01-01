-- Takes back 20261230000000_module05_rota_follow_up. Stop the API and the worker first, then:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 --single-transaction -f prisma/migrations/20261230000000_module05_rota_follow_up/down.sql
-- To go back to before Module 05, run the down.sql of 20261224000000_module05_rota_data_model after this one.
-- Prisma does not run this file. A copy of each deleted rota record stays in the schema m05_rolled_back.
-- Past shifts stay confirmed.
CREATE SCHEMA IF NOT EXISTS m05_rolled_back;

DROP TRIGGER IF EXISTS "shifts_keep_deleted"         ON public."shifts";
DROP TRIGGER IF EXISTS "gaps_keep_deleted"           ON public."gaps";
DROP TRIGGER IF EXISTS "cover_requests_keep_deleted" ON public."cover_requests";
DROP FUNCTION IF EXISTS public.rota_keep_deleted();
ALTER TABLE public."rota_deleted_records" SET SCHEMA m05_rolled_back; -- stops when there is one from an earlier rollback

DROP TABLE IF EXISTS public."external_rate_limits";
ALTER TABLE public."cover_requests" DROP COLUMN IF EXISTS "email_claimed_at";
ALTER TABLE public."rota_sends"     DROP COLUMN IF EXISTS "delivery_status";
ALTER TABLE public."shifts"
  DROP COLUMN IF EXISTS "before_leave", DROP COLUMN IF EXISTS "cover_for", DROP COLUMN IF EXISTS "is_filled",
  DROP COLUMN IF EXISTS "rota_month",   DROP COLUMN IF EXISTS "rota_year";

DO $$ BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    DELETE FROM public._prisma_migrations WHERE migration_name = '20261230000000_module05_rota_follow_up';
  END IF;
END $$;
