-- Module 05 (Rota & Bookings), second migration. It completes 20261224000000_module05_rota_data_model and is a file of
-- its own because that one may already have been applied to a database.
--
-- Like the first one, `prisma migrate deploy` runs it and config/db.ts (ensureSchema) runs the same file on a database
-- that has not had it. Both hold the same lock (see config/db.ts). It is safe to run twice, and it applies fully or not
-- at all. down.sql in this folder takes it back.

-- ── 1. What the merge of rota_shifts left behind, and the status of past shifts ─────────────────
-- Only the first time: later runs must not touch the booking status of shifts that were made since.
DO $$
DECLARE made_before TIMESTAMPTZ := now(); old_table TEXT; n INT; n_past INT; n_ahead INT;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'shifts' AND column_name = 'cover_for') THEN RETURN; END IF;
  ALTER TABLE public.shifts ADD COLUMN cover_for  UUID;
  ALTER TABLE public.shifts ADD COLUMN is_filled  BOOLEAN;
  ALTER TABLE public.shifts ADD COLUMN rota_month INTEGER;
  ALTER TABLE public.shifts ADD COLUMN rota_year  INTEGER;

  -- The rows of rota_shifts are still there in rota_shifts_legacy. A row went to the shift with its id or, when it was
  -- a second copy, to the one of the same clinician, practice and day.
  FOR old_table IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'rota\_shifts\_legacy%' ORDER BY tablename LOOP
    EXECUTE format($q$
      UPDATE public.shifts s
         SET cover_for = r.cover_for, is_filled = r.is_filled, rota_month = r.rota_month, rota_year = r.rota_year,
             -- bank_holiday is no status of a shift any more: it became cancelled, and the note says why.
             workstreams_notes = CASE WHEN r.shift_type = 'bank_holiday' THEN COALESCE(NULLIF(TRIM(s.workstreams_notes), ''), 'Bank holiday') ELSE s.workstreams_notes END
        FROM public.%I r
       WHERE s.id = COALESCE((SELECT own.id FROM public.shifts own WHERE own.id = r.id),
                             (SELECT c.id FROM public.shifts c
                               WHERE c.date = r.shift_date AND TRIM(c.clinician_id) = r.clinician_id::text AND TRIM(c.practice_id) = r.surgery_id::text
                                 AND (c.start_time IS NULL OR r.start_time IS NULL OR c.start_time = r.start_time)
                               ORDER BY (c.start_time IS NOT DISTINCT FROM r.start_time) DESC, c.id LIMIT 1))$q$, old_table);
    GET DIAGNOSTICS n = ROW_COUNT;
    RAISE NOTICE 'Module 05: cover_for, is_filled, rota_month and rota_year carried over to % shift(s) from %', n, old_table;
  END LOOP;

  -- booking_status is new, and the first migration made every existing shift provisional. RULE: a shift that somebody
  -- was booked to work on a day before today, and that was there before Module 05, is confirmed: it was worked, and
  -- without this the past would be missing from /rota/confirmed-shifts and the timesheets. compliance_checked stays as
  -- it was, so it shows that nobody checked the pre-start documents here. A shift from today on stays provisional,
  -- also when the client was sent it, because confirming one needs that check (ROT 06).
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    EXECUTE $q$SELECT COALESCE(MIN(started_at), now()) FROM public._prisma_migrations
                WHERE migration_name = '20261224000000_module05_rota_data_model' AND finished_at IS NOT NULL$q$ INTO made_before;
  END IF;
  UPDATE public.shifts SET booking_status = 'confirmed'
   WHERE booking_status = 'provisional' AND status IN ('working', 'cover') AND clinician_id IS NOT NULL
     AND date < (now() AT TIME ZONE 'Europe/London')::date AND COALESCE(created_at, '-infinity') < made_before;
  GET DIAGNOSTICS n_past = ROW_COUNT;
  SELECT COUNT(*) INTO n_ahead FROM public.shifts
   WHERE booking_status = 'provisional' AND status IN ('working', 'cover') AND clinician_id IS NOT NULL AND date >= (now() AT TIME ZONE 'Europe/London')::date;
  RAISE NOTICE 'Module 05: % past shift(s) set to confirmed; % shift(s) from today on are provisional and have to be confirmed', n_past, n_ahead;
END $$;

-- ── 2. What a shift was before approved leave was written on it (§10 pt4) ───────────────────────
-- Withdrawn leave gives the shift its status, hours and place in the rota back (lib/leaveRestore.ts).
ALTER TABLE "shifts" ADD COLUMN IF NOT EXISTS "before_leave" JSONB;

-- ── 3. Emails are sent outside a transaction: the record says how far a send got ────────────────
ALTER TABLE "rota_sends" ADD COLUMN IF NOT EXISTS "delivery_status" VARCHAR(12) NOT NULL DEFAULT 'sent';
ALTER TABLE "rota_sends" DROP CONSTRAINT IF EXISTS "rota_sends_delivery_status_check";
ALTER TABLE "rota_sends" ADD  CONSTRAINT "rota_sends_delivery_status_check" CHECK ("delivery_status" IN ('pending', 'sent', 'unconfirmed'));
ALTER TABLE "cover_requests" ADD COLUMN IF NOT EXISTS "email_claimed_at" TIMESTAMPTZ(6);

-- ── 4. Rota records are kept for 7 years ────────────────────────────────────────────────────────
-- Deleting a shift also deletes its gap and its cover request. A copy of every deleted row stays here, whoever deletes
-- it and however. It can not be changed, or removed until 7 years after the day it is about or the day it was deleted.
CREATE TABLE IF NOT EXISTS "rota_deleted_records" (
  "id"         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "kind"       VARCHAR(20) NOT NULL,
  "record_id"  UUID NOT NULL,
  "record"     JSONB NOT NULL,
  "deleted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "keep_until" DATE NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_rota_deleted_records_record"     ON "rota_deleted_records" ("record_id");
CREATE INDEX IF NOT EXISTS "idx_rota_deleted_records_keep_until" ON "rota_deleted_records" ("keep_until");

CREATE OR REPLACE FUNCTION public.rota_keep_deleted() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE old_row JSONB := to_jsonb(OLD); about DATE;
BEGIN
  -- The day of a cover request is the day it was raised on: its gap can already be gone here.
  about := COALESCE((old_row->>'date')::date, (old_row->>'raised_at')::timestamptz::date, now()::date);
  INSERT INTO public.rota_deleted_records (kind, record_id, record, keep_until)
  VALUES (TG_TABLE_NAME, OLD.id, old_row, (GREATEST(about, now()::date) + INTERVAL '7 years')::date);
  RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION public.rota_deleted_is_kept() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' OR OLD.keep_until > now()::date THEN
    RAISE EXCEPTION 'Rota records are kept for 7 years: this one until %', OLD.keep_until;
  END IF;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS "shifts_keep_deleted"         ON "shifts";
DROP TRIGGER IF EXISTS "gaps_keep_deleted"           ON "gaps";
DROP TRIGGER IF EXISTS "cover_requests_keep_deleted" ON "cover_requests";
DROP TRIGGER IF EXISTS "rota_deleted_records_kept"   ON "rota_deleted_records";
CREATE TRIGGER "shifts_keep_deleted"         AFTER DELETE ON "shifts"         FOR EACH ROW EXECUTE FUNCTION public.rota_keep_deleted();
CREATE TRIGGER "gaps_keep_deleted"           AFTER DELETE ON "gaps"           FOR EACH ROW EXECUTE FUNCTION public.rota_keep_deleted();
CREATE TRIGGER "cover_requests_keep_deleted" AFTER DELETE ON "cover_requests" FOR EACH ROW EXECUTE FUNCTION public.rota_keep_deleted();
CREATE TRIGGER "rota_deleted_records_kept"   BEFORE UPDATE OR DELETE ON "rota_deleted_records" FOR EACH ROW EXECUTE FUNCTION public.rota_deleted_is_kept();

-- ── 5. ROT 14: requests per API key in the current window, counted for all servers together ─────
CREATE TABLE IF NOT EXISTS "external_rate_limits" (
  "key_sha256"   VARCHAR(64) PRIMARY KEY,
  "count"        INTEGER NOT NULL,
  "window_start" TIMESTAMPTZ(6) NOT NULL
);
