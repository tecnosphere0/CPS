-- Takes back 20261224000000_module05_rota_data_model, so that the code from before Module 05 works again: it reads
-- and writes rota_shifts, rota_distributions and the older cover_requests. Stop the API and the worker, make a backup,
-- run the down.sql of 20261230000000_module05_rota_follow_up first, and then:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 --single-transaction -f prisma/migrations/20261224000000_module05_rota_data_model/down.sql
--
-- Shifts, cover requests and sends that were made or changed since go along. What the older code has no place for
-- (gaps, confirmations, a second send of a month, the booking status) is not deleted: those tables move to the schema
-- m05_rolled_back. Move or drop that schema before the migration is applied and taken back a second time.
CREATE SCHEMA IF NOT EXISTS m05_rolled_back;
DO $$ BEGIN
  IF to_regclass('public.gaps') IS NULL THEN RAISE EXCEPTION 'The Module 05 data model is not applied to this database'; END IF;
  IF to_regclass('m05_rolled_back.gaps') IS NOT NULL THEN RAISE EXCEPTION 'm05_rolled_back holds an earlier rollback: move it away first'; END IF;
END $$;
CREATE TABLE m05_rolled_back.shifts_before AS SELECT * FROM public.shifts;

-- ── shifts on its older shape ───────────────────────────────────────────────────────────────────
ALTER TABLE public.shifts DROP CONSTRAINT IF EXISTS shifts_status_check, DROP CONSTRAINT IF EXISTS shifts_booking_status_check,
  DROP CONSTRAINT IF EXISTS shifts_gap_id_fkey, DROP CONSTRAINT IF EXISTS shifts_base_pattern_id_fkey;
UPDATE public.shifts SET status = 'cppe' WHERE status = 'cppe_training';
ALTER TABLE public.shifts ALTER COLUMN clinical_system TYPE VARCHAR(20) USING LEFT(clinical_system, 20);

-- ── rota_shifts: the rows from before, brought up to date, and the shifts made since ────────────
DO $$
DECLARE n_all INT; n_in INT;
BEGIN
  IF to_regclass('public.rota_shifts') IS NULL THEN
    IF to_regclass('public.rota_shifts_legacy') IS NOT NULL THEN
      COMMENT ON TABLE public.rota_shifts_legacy IS NULL;
      ALTER TABLE public.rota_shifts_legacy RENAME TO rota_shifts;
    ELSE
      CREATE TABLE public.rota_shifts (
        id UUID NOT NULL DEFAULT gen_random_uuid(), clinician_id UUID NOT NULL, surgery_id UUID, shift_date DATE NOT NULL,
        shift_type VARCHAR(20) NOT NULL DEFAULT 'working', start_time TIME(6), end_time TIME(6), expected_hours DECIMAL(4,2),
        is_filled BOOLEAN DEFAULT false, is_cover BOOLEAN DEFAULT false, cover_for UUID, rota_month INTEGER NOT NULL, rota_year INTEGER NOT NULL,
        sent_to_client BOOLEAN DEFAULT false, created_by UUID, created_at TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP, hourly_rate DECIMAL(10,2), clinical_system VARCHAR(100),
        CONSTRAINT rota_shifts_pkey PRIMARY KEY (id));
      CREATE INDEX idx_rota_shifts_gap ON public.rota_shifts (is_filled, shift_type, shift_date);
      CREATE INDEX idx_rota_shifts_month_year ON public.rota_shifts (rota_year, rota_month);
      CREATE UNIQUE INDEX idx_rota_shifts_unique_working ON public.rota_shifts (clinician_id, surgery_id, shift_date, shift_type);
    END IF;
  END IF;

  -- A shift that was edited is written again; one that was deleted or cancelled, or that nobody works, has no row there.
  CREATE TEMP TABLE _m05_back ON COMMIT DROP AS
    SELECT s.*, CASE s.status WHEN 'cppe' THEN 'cppe_training' ELSE s.status END AS shift_type
      FROM public.shifts s
     WHERE s.status NOT IN ('gap', 'cancelled')
       AND s.clinician_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' AND s.practice_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
  CREATE TEMP TABLE _m05_old ON COMMIT DROP AS SELECT * FROM public.rota_shifts;
  DELETE FROM public.rota_shifts r WHERE r.shift_type <> 'bank_holiday';
  INSERT INTO public.rota_shifts (id, clinician_id, surgery_id, shift_date, shift_type, start_time, end_time, expected_hours, is_filled, is_cover, cover_for,
                                  rota_month, rota_year, sent_to_client, created_by, created_at, updated_at, hourly_rate, clinical_system)
  SELECT b.id, b.clinician_id::uuid, b.practice_id::uuid, b.date, b.shift_type, b.start_time, b.end_time, b.hours, COALESCE(o.is_filled, false), COALESCE(b.is_cover, false), o.cover_for,
         EXTRACT(MONTH FROM b.date), EXTRACT(YEAR FROM b.date), b.sent_to_client,
         CASE WHEN b.created_by ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN b.created_by::uuid END, b.created_at, b.updated_at, b.hourly_rate, b.clinical_system
    FROM _m05_back b LEFT JOIN _m05_old o ON o.id = b.id
   ORDER BY b.updated_at DESC
  ON CONFLICT DO NOTHING;
  SELECT COUNT(*), (SELECT COUNT(*) FROM public.rota_shifts r WHERE r.id IN (SELECT id FROM _m05_back)) INTO n_all, n_in FROM _m05_back;
  RAISE NOTICE 'Module 05 taken back: % of % booked or leave shift(s) are in rota_shifts. It holds one per clinician, practice, day and type; all of them are in shifts.', n_in, n_all;
END $$;

-- ── cover_requests on its older shape ───────────────────────────────────────────────────────────
ALTER TABLE public.cover_requests SET SCHEMA m05_rolled_back;
DO $$ BEGIN
  IF to_regclass('public.cover_requests_legacy') IS NOT NULL THEN
    COMMENT ON TABLE public.cover_requests_legacy IS NULL;
    ALTER TABLE public.cover_requests_legacy RENAME TO cover_requests;
    ALTER INDEX IF EXISTS public.cover_requests_legacy_pkey RENAME TO cover_requests_pkey;
  ELSE
    CREATE TABLE public.cover_requests (
      id UUID NOT NULL DEFAULT gen_random_uuid(), shift_id UUID, practice_id TEXT NOT NULL, practice_name VARCHAR(255), date DATE NOT NULL,
      start_time TIME(6), end_time TIME(6), hours_needed DECIMAL(4,2), clinical_system VARCHAR(20), status VARCHAR(20) DEFAULT 'open', filled_by TEXT,
      email_sent_at TIMESTAMPTZ(6), created_at TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP, shift_date DATE, shift_start TIME(6), shift_end TIME(6), rota_shift_id UUID,
      CONSTRAINT cover_requests_pkey PRIMARY KEY (id));
  END IF;
END $$;
UPDATE public.cover_requests old SET status = r.status, filled_by = r.filled_by, email_sent_at = COALESCE(r.email_sent_at, old.email_sent_at)
  FROM m05_rolled_back.cover_requests r WHERE r.id = old.id;
INSERT INTO public.cover_requests (id, shift_id, practice_id, date, start_time, end_time, hours_needed, status, filled_by, email_sent_at, created_at)
SELECT r.id, g.shift_id, g.practice_id, g.date, g.start_time, g.end_time, g.hours, r.status, r.filled_by, r.email_sent_at, r.created_at
  FROM m05_rolled_back.cover_requests r JOIN public.gaps g ON g.id = r.gap_id
ON CONFLICT (id) DO NOTHING;
UPDATE public.cover_requests c SET shift_id = NULL WHERE shift_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.shifts s WHERE s.id = c.shift_id);
ALTER TABLE public.cover_requests ADD CONSTRAINT cover_requests_shift_id_fkey FOREIGN KEY (shift_id) REFERENCES public.shifts (id) ON DELETE CASCADE;
CREATE INDEX idx_cover_requests_status_date  ON public.cover_requests (status, shift_date);
CREATE INDEX idx_cover_requests_status_date2 ON public.cover_requests (status, date);

-- ── rota_distributions: the last send of each month ─────────────────────────────────────────────
ALTER TABLE public.rota_sends SET SCHEMA m05_rolled_back;
CREATE TABLE public.rota_distributions (
  id UUID NOT NULL DEFAULT gen_random_uuid(), client_id TEXT NOT NULL, client_name VARCHAR(255), month INTEGER NOT NULL, year INTEGER NOT NULL,
  sent_by TEXT, sent_at TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP, recipient_emails TEXT[], CONSTRAINT rota_distributions_pkey PRIMARY KEY (id));
INSERT INTO public.rota_distributions (id, client_id, client_name, month, year, sent_by, sent_at, recipient_emails)
SELECT DISTINCT ON (client_id, year, month) id, client_id, client_name, month, year, sent_by::text, sent_at, recipient_emails
  FROM m05_rolled_back.rota_sends ORDER BY client_id, year, month, sent_at DESC;
CREATE UNIQUE INDEX idx_rota_dist_unique ON public.rota_distributions (client_id, month, year);

-- ── What the older code does not know ───────────────────────────────────────────────────────────
ALTER TABLE public.rota_confirmations SET SCHEMA m05_rolled_back;
ALTER TABLE public.gaps SET SCHEMA m05_rolled_back;
-- These copies do not hold on to the live tables.
ALTER TABLE m05_rolled_back.gaps DROP CONSTRAINT gaps_shift_id_fkey, DROP CONSTRAINT gaps_base_pattern_id_fkey, DROP CONSTRAINT gaps_responsible_ops_manager_fkey;
ALTER TABLE m05_rolled_back.cover_requests     DROP CONSTRAINT cover_requests_raised_by_fkey;
ALTER TABLE m05_rolled_back.rota_sends         DROP CONSTRAINT rota_sends_sent_by_fkey;
ALTER TABLE m05_rolled_back.rota_confirmations DROP CONSTRAINT rota_confirmations_workforce_confirmed_by_fkey, DROP CONSTRAINT rota_confirmations_ops_confirmed_by_fkey;
DROP INDEX IF EXISTS public.idx_shifts_client_date, public.idx_shifts_base_pattern_date, public.idx_shifts_gap;
ALTER TABLE public.shifts DROP COLUMN client_type, DROP COLUMN booking_status, DROP COLUMN gap_id, DROP COLUMN base_pattern_id, DROP COLUMN sent_to_client;

DO $$ BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    DELETE FROM public._prisma_migrations WHERE migration_name = '20261224000000_module05_rota_data_model';
  END IF;
END $$;
