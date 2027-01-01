-- Module 05 (Rota & Bookings) data model: ROT 01, ROT 03, ROT 09, ROT 10, ROT 15 (spec section 6.2).
--
-- Section 10 pt2 (Decided): real relational tables and ONE shift table. `shifts` is kept and
-- extended; the rows of `rota_shifts` are merged into it. Section 10 pt9: no leave data is copied.
--
-- This file is the ONLY definition of these tables. `prisma migrate deploy` runs it, and
-- config/db.ts (ensureSchema) runs the same file on a database that has not had it yet, so it is
-- written to be safe to run twice. It runs as one implicit transaction: it applies fully or not at all.
--
-- Data safety: a replaced table that holds rows is renamed to *_legacy, not dropped. No code reads
-- the *_legacy tables; they are there for checking and rollback, and can be dropped after sign-off.

CREATE TEMP TABLE _m05_rota_map (
  rota_id UUID PRIMARY KEY, shift_id UUID NOT NULL, new_status TEXT NOT NULL, kind TEXT NOT NULL
) ON COMMIT DROP;
CREATE TEMP TABLE _m05_cover_src (
  id UUID PRIMARY KEY, j JSONB NOT NULL, shift_id UUID, gap_id UUID
) ON COMMIT DROP;

-- ── 1. shifts: the one shift table (ROT 01, ROT 15) ─────────────────────────────────────────────
ALTER TABLE "shifts" ADD COLUMN IF NOT EXISTS "client_type"     VARCHAR(20);
ALTER TABLE "shifts" ADD COLUMN IF NOT EXISTS "booking_status"  VARCHAR(20) NOT NULL DEFAULT 'provisional';
ALTER TABLE "shifts" ADD COLUMN IF NOT EXISTS "gap_id"          UUID;
ALTER TABLE "shifts" ADD COLUMN IF NOT EXISTS "base_pattern_id" UUID;
ALTER TABLE "shifts" ADD COLUMN IF NOT EXISTS "sent_to_client"  BOOLEAN NOT NULL DEFAULT false;
-- Same widths as the rota_shifts columns that are merged in.
ALTER TABLE "shifts" ALTER COLUMN "clinical_system" TYPE VARCHAR(100);
ALTER TABLE "shifts" ALTER COLUMN "hourly_rate"     TYPE DECIMAL(10,2);

-- Any older CHECK on the status column (its name differs between databases) goes before the rename
-- cppe -> cppe_training, which it would refuse.
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'public.shifts'::regclass AND contype = 'c'
              AND pg_get_constraintdef(oid) ~ '\mstatus\M'
  LOOP
    EXECUTE format('ALTER TABLE public.shifts DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
UPDATE "shifts" SET "status" = 'cppe_training' WHERE "status" = 'cppe';

-- ── 2. Merge rota_shifts into shifts ────────────────────────────────────────────────────────────
--   same_id   : the row was mirrored. The later update wins (edits went to rota_shifts only).
--   duplicate : another id, but the same clinician, practice, date, status and times. One row stays.
--   new       : only in rota_shifts. Copied with its own id and source = 'rota_shifts'.
-- bank_holiday becomes cancelled: section 10 pt3 has no bank-holiday shifts.
DO $$
DECLARE n_total INT; n_same INT; n_dup INT; n_new INT; n_bad INT; legacy TEXT;
BEGIN
  IF to_regclass('public.rota_shifts') IS NULL THEN RETURN; END IF;

  INSERT INTO _m05_rota_map (rota_id, shift_id, new_status, kind)
  SELECT r.id,
         COALESCE(same.id, dup.id, r.id),
         r.new_status,
         CASE WHEN same.id IS NOT NULL THEN 'same_id' WHEN dup.id IS NOT NULL THEN 'duplicate' ELSE 'new' END
    FROM (SELECT rs.*,
                 CASE rs.shift_type WHEN 'cppe' THEN 'cppe_training'
                                    WHEN 'bank_holiday' THEN 'cancelled'
                                    ELSE rs.shift_type END AS new_status
            FROM public.rota_shifts rs) r
    LEFT JOIN public.shifts same ON same.id = r.id
    LEFT JOIN LATERAL (
      SELECT s.id FROM public.shifts s
       WHERE same.id IS NULL
         AND r.shift_type <> 'bank_holiday'
         AND s.date = r.shift_date
         AND TRIM(s.clinician_id) = r.clinician_id::text
         AND TRIM(s.practice_id)  = r.surgery_id::text
         AND s.status = r.new_status
         AND (s.start_time IS NULL OR r.start_time IS NULL OR s.start_time = r.start_time)
         AND (s.end_time   IS NULL OR r.end_time   IS NULL OR s.end_time   = r.end_time)
         AND NOT EXISTS (SELECT 1 FROM public.rota_shifts own WHERE own.id = s.id)
       ORDER BY (s.start_time IS NOT DISTINCT FROM r.start_time) DESC, s.updated_at DESC NULLS LAST, s.id
       LIMIT 1
    ) dup ON true;

  SELECT COUNT(*) INTO n_bad
    FROM _m05_rota_map m JOIN public.rota_shifts r ON r.id = m.rota_id
   WHERE m.kind = 'new' AND r.surgery_id IS NULL;
  IF n_bad > 0 THEN
    RAISE EXCEPTION 'Module 05 migration stopped: % rota_shifts row(s) have no practice (surgery_id). Set the practice or remove the rows, then run it again.', n_bad;
  END IF;

  UPDATE public.shifts s
     SET clinician_id = r.clinician_id::text,
         practice_id  = COALESCE(r.surgery_id::text, s.practice_id),
         date         = r.shift_date,
         status       = m.new_status,
         start_time   = COALESCE(r.start_time, s.start_time),
         end_time     = COALESCE(r.end_time, s.end_time),
         -- 0 on a working shift is left over from a leave that was taken back: use the times.
         hours        = CASE WHEN r.expected_hours = 0 AND m.new_status IN ('working', 'cover') AND r.end_time > r.start_time
                             THEN ROUND((EXTRACT(EPOCH FROM r.end_time - r.start_time) / 3600)::numeric, 2)
                             ELSE COALESCE(r.expected_hours, s.hours) END,
         is_cover     = COALESCE(r.is_cover, s.is_cover),
         -- Empty in a mirrored row that was edited: it was cleared there, so it stays empty. "Mark as
         -- sent" and the leave sync move updated_at too; such a row keeps the value that shifts has.
         hourly_rate  = CASE WHEN m.kind = 'same_id' AND r.updated_at > r.created_at AND NOT COALESCE(r.sent_to_client, false)
                              AND m.new_status NOT IN ('annual_leave', 'sick', 'cppe_training')
                             THEN r.hourly_rate ELSE COALESCE(r.hourly_rate, s.hourly_rate) END,
         clinical_system = CASE WHEN m.kind = 'same_id' AND r.updated_at > r.created_at AND NOT COALESCE(r.sent_to_client, false)
                                 AND m.new_status NOT IN ('annual_leave', 'sick', 'cppe_training')
                                THEN r.clinical_system ELSE COALESCE(r.clinical_system, s.clinical_system) END,
         updated_at   = r.updated_at
    FROM _m05_rota_map m JOIN public.rota_shifts r ON r.id = m.rota_id
   WHERE s.id = m.shift_id AND m.kind IN ('same_id', 'duplicate')
     AND COALESCE(r.updated_at, r.created_at, '-infinity') >= COALESCE(s.updated_at, s.created_at, '-infinity')
     -- "Mark as sent" also moved updated_at on rota_shifts. That is not an edit that takes back a leave
     -- which never reached that row. (The leave sync sets expected_hours to 0 there and no edit changes
     -- it, so 0 means the leave did arrive and "working" is a later decision.)
     AND NOT (COALESCE(r.sent_to_client, false) AND COALESCE(s.source, '') IN ('annual_log', 'sick_log', 'cppe_log')
              AND s.status IN ('annual_leave', 'sick', 'cppe_training') AND m.new_status IN ('working', 'cover')
              AND r.expected_hours IS DISTINCT FROM 0 AND TRIM(s.clinician_id) = r.clinician_id::text AND s.date = r.shift_date);

  UPDATE public.shifts s SET sent_to_client = true
    FROM _m05_rota_map m JOIN public.rota_shifts r ON r.id = m.rota_id
   WHERE s.id = m.shift_id AND r.sent_to_client;

  INSERT INTO public.shifts (id, clinician_id, practice_id, date, day_of_week, start_time, end_time, hours,
                             status, is_cover, hourly_rate, clinical_system, sent_to_client, source,
                             created_by, created_at, updated_at)
  SELECT r.id, r.clinician_id::text, r.surgery_id::text, r.shift_date, to_char(r.shift_date, 'Dy'),
         r.start_time, r.end_time, r.expected_hours, m.new_status, COALESCE(r.is_cover, false),
         r.hourly_rate, r.clinical_system, COALESCE(r.sent_to_client, false), 'rota_shifts',
         r.created_by::text, r.created_at, r.updated_at
    FROM _m05_rota_map m JOIN public.rota_shifts r ON r.id = m.rota_id
   WHERE m.kind = 'new';

  -- A clock-in could point at the rota_shifts id of a duplicate.
  UPDATE public.time_entries t SET shift_id = m.shift_id
    FROM _m05_rota_map m WHERE t.shift_id = m.rota_id AND m.kind = 'duplicate';

  -- Every rota_shifts row must now have its shift, or nothing is applied.
  SELECT COUNT(*), COUNT(*) FILTER (WHERE m.kind = 'same_id'), COUNT(*) FILTER (WHERE m.kind = 'duplicate'),
         COUNT(*) FILTER (WHERE m.kind = 'new'), COUNT(*) FILTER (WHERE s.id IS NULL)
    INTO n_total, n_same, n_dup, n_new, n_bad
    FROM public.rota_shifts r
    LEFT JOIN _m05_rota_map m ON m.rota_id = r.id
    LEFT JOIN public.shifts s ON s.id = m.shift_id;
  IF n_bad > 0 THEN
    RAISE EXCEPTION 'Module 05 migration stopped: % of % rota_shifts row(s) were not carried over.', n_bad, n_total;
  END IF;
  RAISE NOTICE 'Module 05: % rota_shifts row(s): % same id, % duplicate, % new', n_total, n_same, n_dup, n_new;

  IF n_total = 0 THEN
    DROP TABLE public.rota_shifts;
  ELSE
    -- A second name when older code was started again after the first run and has written new rows.
    legacy := CASE WHEN to_regclass('public.rota_shifts_legacy') IS NULL THEN 'rota_shifts_legacy'
                   ELSE 'rota_shifts_legacy_' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS') END;
    EXECUTE format('ALTER TABLE public.rota_shifts RENAME TO %I', legacy);
    EXECUTE format('COMMENT ON TABLE public.%I IS %L', legacy,
                   'Module 05: copy from before the merge into shifts. Not read by the application.');
  END IF;
END $$;

-- The client a shift is worked for: the practice's PCN, or the practice itself when it has none.
-- (A practice can be stored under both model names; MAX takes the PCN from whichever has it.)
UPDATE "shifts" s
   SET "client_id"   = COALESCE(p.pcn, p.id),
       "client_type" = CASE WHEN p.pcn IS NULL THEN 'Practice' ELSE 'PCN' END
  FROM (SELECT id, MAX(CASE WHEN jsonb_typeof(data->'pcn') = 'string' THEN NULLIF(TRIM(data->>'pcn'), '') END) AS pcn
          FROM "app_records" WHERE model IN ('practice', 'Practice') GROUP BY id) p
 WHERE p.id = TRIM(s.practice_id) AND s.client_id IS NULL;

ALTER TABLE "shifts" DROP CONSTRAINT IF EXISTS "shifts_status_check";
ALTER TABLE "shifts" ADD  CONSTRAINT "shifts_status_check"
  CHECK ("status" IN ('working', 'annual_leave', 'sick', 'cppe_training', 'gap', 'cover', 'cancelled'));
ALTER TABLE "shifts" DROP CONSTRAINT IF EXISTS "shifts_booking_status_check";
ALTER TABLE "shifts" ADD  CONSTRAINT "shifts_booking_status_check"
  CHECK ("booking_status" IN ('provisional', 'confirmed'));

CREATE INDEX IF NOT EXISTS "idx_shifts_client_date" ON "shifts" ("client_id", "date");
-- One shift per base-pattern slot per day, so a second generation only fills what is missing (pt3).
CREATE UNIQUE INDEX IF NOT EXISTS "idx_shifts_base_pattern_date"
  ON "shifts" ("base_pattern_id", "date") WHERE "base_pattern_id" IS NOT NULL;

-- ── 3. gaps (ROT 08, ROT 10) ────────────────────────────────────────────────────────────────────
-- responsible_ops_manager NULL is shown as "Unassigned" (pt10). A gap is filled when a cover shift
-- that is not cancelled points to it (shifts.gap_id); that is not stored a second time here.
CREATE TABLE IF NOT EXISTS "gaps" (
  "id"                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "shift_id"                UUID,
  "base_pattern_id"         UUID,
  "clinician_id"            TEXT,
  "practice_id"             TEXT NOT NULL,
  "client_id"               TEXT,
  "client_type"             VARCHAR(20),
  "date"                    DATE NOT NULL,
  "start_time"              TIME(6),
  "end_time"                TIME(6),
  "hours"                   DECIMAL(4,2),
  "reason"                  VARCHAR(20) NOT NULL DEFAULT 'vacancy',
  "responsible_ops_manager" UUID,
  "urgency_band"            VARCHAR(10) NOT NULL,
  "source_leave_id"         UUID,
  "created_at"              TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"              TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "gaps_reason_check"       CHECK ("reason" IN ('approved_leave', 'sick', 'vacancy')),
  CONSTRAINT "gaps_urgency_band_check" CHECK ("urgency_band" IN ('red', 'amber', 'yellow', 'grey')),
  CONSTRAINT "gaps_shift_id_fkey"        FOREIGN KEY ("shift_id")        REFERENCES "shifts"("id")        ON DELETE CASCADE,
  CONSTRAINT "gaps_base_pattern_id_fkey" FOREIGN KEY ("base_pattern_id") REFERENCES "base_patterns"("id") ON DELETE SET NULL,
  CONSTRAINT "gaps_responsible_ops_manager_fkey"
    FOREIGN KEY ("responsible_ops_manager") REFERENCES "users"("id") ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "idx_gaps_shift" ON "gaps" ("shift_id");
CREATE UNIQUE INDEX IF NOT EXISTS "idx_gaps_base_pattern_date"
  ON "gaps" ("base_pattern_id", "date") WHERE "base_pattern_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "idx_gaps_date"     ON "gaps" ("date");
CREATE INDEX IF NOT EXISTS "idx_gaps_ops_date" ON "gaps" ("responsible_ops_manager", "date");

-- ── 4. cover_requests on the new shape (ROT 09): one request per gap ────────────────────────────
DO $$
DECLARE n INT;
BEGIN
  IF to_regclass('public.cover_requests') IS NULL
     OR EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'cover_requests' AND column_name = 'gap_id')
  THEN RETURN; END IF;

  -- to_jsonb: the older databases do not all have the same columns. Either id can be the
  -- rota_shifts id of a duplicate, which is looked up in the map.
  INSERT INTO _m05_cover_src (id, j) SELECT c.id, to_jsonb(c) FROM public.cover_requests c;
  UPDATE _m05_cover_src src SET shift_id = s.id
    FROM public.shifts s
   WHERE s.id = COALESCE((SELECT m.shift_id FROM _m05_rota_map m
                           WHERE m.rota_id = COALESCE((src.j->>'shift_id')::uuid, (src.j->>'rota_shift_id')::uuid)),
                         (src.j->>'shift_id')::uuid, (src.j->>'rota_shift_id')::uuid);
  SELECT COUNT(*) INTO n FROM _m05_cover_src;

  IF n = 0 THEN
    DROP TABLE public.cover_requests;
  ELSE
    ALTER TABLE public.cover_requests RENAME TO cover_requests_legacy;
    ALTER TABLE public.cover_requests_legacy DROP CONSTRAINT IF EXISTS cover_requests_shift_id_fkey;
    ALTER INDEX IF EXISTS public.cover_requests_pkey RENAME TO cover_requests_legacy_pkey;
    DROP INDEX IF EXISTS public.idx_cover_requests_status_date;
    DROP INDEX IF EXISTS public.idx_cover_requests_status_date2;
    COMMENT ON TABLE public.cover_requests_legacy IS 'Module 05: copy from before the move to one request per gap. Not read by the application.';
  END IF;
END $$;

-- experience_options and status have no CHECK: their lists are still open (section 10 pt6). The
-- application checks status against its own provisional list.
CREATE TABLE IF NOT EXISTS "cover_requests" (
  "id"                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "gap_id"             UUID NOT NULL,
  "experience_options" TEXT[] NOT NULL DEFAULT '{}',
  "raised_at"          TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "raised_by"          UUID,
  "email_sent_at"      TIMESTAMPTZ(6),
  "status"             VARCHAR(20) NOT NULL DEFAULT 'open',
  "filled_by"          TEXT,
  "filled_at"          TIMESTAMPTZ(6),
  "created_at"         TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"         TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "cover_requests_gap_id_fkey"    FOREIGN KEY ("gap_id")    REFERENCES "gaps"("id")  ON DELETE CASCADE,
  CONSTRAINT "cover_requests_raised_by_fkey" FOREIGN KEY ("raised_by") REFERENCES "users"("id") ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "idx_cover_requests_gap"    ON "cover_requests" ("gap_id");
CREATE INDEX        IF NOT EXISTS "idx_cover_requests_status" ON "cover_requests" ("status");

-- ── 5. Existing gap shifts and cover requests → gaps and cover_requests ─────────────────────────
-- The old rows carry no reason. It is read from the shift's status, then from cover_reason where that
-- says sick or leave; anything else is a vacancy. Hours come from the times: a leave shift has 0.
-- The ops manager is filled in by the daily gap job, which reads the contracts.
INSERT INTO "gaps" ("shift_id", "base_pattern_id", "clinician_id", "practice_id", "client_id", "client_type",
                    "date", "start_time", "end_time", "hours", "reason", "urgency_band", "source_leave_id",
                    "created_at")
SELECT s.id, s.base_pattern_id,
       CASE WHEN s.status IN ('annual_leave', 'sick') THEN s.clinician_id END, -- who is off
       s.practice_id, s.client_id, s.client_type,
       s.date, s.start_time, s.end_time,
       COALESCE(CASE WHEN s.end_time > s.start_time
                     THEN ROUND((EXTRACT(EPOCH FROM s.end_time - s.start_time) / 3600)::numeric, 2) END,
                NULLIF(s.hours, 0), s.hours_to_cover,
                (SELECT MAX((c.j->>'hours_needed')::numeric) FROM _m05_cover_src c WHERE c.shift_id = s.id)),
       CASE WHEN s.status = 'sick'              THEN 'sick'
            WHEN s.status = 'annual_leave'      THEN 'approved_leave'
            WHEN s.cover_reason ILIKE '%sick%'  THEN 'sick'
            WHEN s.cover_reason ILIKE '%leave%' THEN 'approved_leave'
            ELSE 'vacancy' END,
       CASE WHEN s.date - (now() AT TIME ZONE 'Europe/London')::date <= 14 THEN 'red'
            WHEN s.date - (now() AT TIME ZONE 'Europe/London')::date <= 28 THEN 'amber'
            WHEN s.date - (now() AT TIME ZONE 'Europe/London')::date <= 60 THEN 'yellow'
            ELSE 'grey' END,
       s.source_leave_id, COALESCE(s.created_at, now())
  FROM "shifts" s
 WHERE s.status = 'gap'
    OR s.id IN (SELECT original_gap_id FROM "shifts" WHERE original_gap_id IS NOT NULL)
    OR s.id IN (SELECT shift_id FROM _m05_cover_src WHERE shift_id IS NOT NULL)
ON CONFLICT DO NOTHING;

UPDATE "shifts" c SET "gap_id" = g.id
  FROM "gaps" g WHERE c.gap_id IS NULL AND c.original_gap_id = g.shift_id;

DO $$
DECLARE r RECORD; new_gap UUID; n_skipped INT;
BEGIN
  UPDATE _m05_cover_src src SET gap_id = g.id FROM public.gaps g WHERE g.shift_id = src.shift_id;

  -- A request whose shift no longer exists still describes a slot: give it a gap of its own. Without a
  -- practice or a date it describes nothing, so it stays in cover_requests_legacy only.
  FOR r IN
    SELECT COALESCE(j->>'practice_id', j->>'surgery_id') AS practice_id,
           COALESCE(j->>'date', j->>'shift_date')::date  AS date,
           COALESCE(j->>'start_time', j->>'shift_start')::time AS start_time,
           COALESCE(j->>'end_time', j->>'shift_end')::time     AS end_time,
           MAX((j->>'hours_needed')::numeric) AS hours, array_agg(id) AS ids
      FROM _m05_cover_src
     WHERE gap_id IS NULL
       AND COALESCE(j->>'practice_id', j->>'surgery_id') IS NOT NULL
       AND COALESCE(j->>'date', j->>'shift_date') IS NOT NULL
     GROUP BY 1, 2, 3, 4
  LOOP
    INSERT INTO public.gaps (practice_id, date, start_time, end_time, hours, reason, urgency_band)
    VALUES (r.practice_id, r.date, r.start_time, r.end_time, r.hours, 'vacancy',
            CASE WHEN r.date - (now() AT TIME ZONE 'Europe/London')::date <= 14 THEN 'red'
                 WHEN r.date - (now() AT TIME ZONE 'Europe/London')::date <= 28 THEN 'amber'
                 WHEN r.date - (now() AT TIME ZONE 'Europe/London')::date <= 60 THEN 'yellow'
                 ELSE 'grey' END)
    RETURNING id INTO new_gap;
    UPDATE _m05_cover_src SET gap_id = new_gap WHERE id = ANY (r.ids);
  END LOOP;
  SELECT COUNT(*) INTO n_skipped FROM _m05_cover_src WHERE gap_id IS NULL;
  IF n_skipped > 0 THEN
    RAISE NOTICE 'Module 05: % cover request(s) without a practice or date stay in cover_requests_legacy only', n_skipped;
  END IF;

  -- The old job raised the same gap more than once. One request stays per gap: a filled one first,
  -- then the earliest; it keeps the first raise date and the last email date of the group.
  INSERT INTO public.cover_requests (id, gap_id, experience_options, raised_at, raised_by, email_sent_at,
                                     status, filled_by, created_at)
  SELECT DISTINCT ON (src.gap_id)
         src.id, src.gap_id,
         COALESCE((SELECT array_agg(x) FROM jsonb_array_elements_text(
                     CASE WHEN jsonb_typeof(src.j->'required_skills') = 'array' THEN src.j->'required_skills' ELSE '[]'::jsonb END) x), '{}'),
         COALESCE(MIN((src.j->>'created_at')::timestamptz) OVER w, now()),
         (SELECT u.id FROM public.users u WHERE u.id::text = src.j->>'created_by'),
         MAX((src.j->>'email_sent_at')::timestamptz) OVER w,
         COALESCE(src.j->>'status', 'open'),
         COALESCE(src.j->>'filled_by', src.j->>'assigned_to'),
         COALESCE((src.j->>'created_at')::timestamptz, now())
    FROM _m05_cover_src src
   WHERE src.gap_id IS NOT NULL
  WINDOW w AS (PARTITION BY src.gap_id)
   ORDER BY src.gap_id,
            CASE src.j->>'status' WHEN 'filled' THEN 0 WHEN 'assigned' THEN 1 WHEN 'open' THEN 2 ELSE 3 END,
            (src.j->>'created_at')::timestamptz, src.id;

  -- Nothing used to close a request. Close those whose gap has a cover shift, or whose own shift has
  -- been given a clinician since.
  UPDATE public.cover_requests cr
     SET status = 'filled', filled_by = c.clinician_id, filled_at = c.created_at
    FROM public.shifts c, _m05_cover_src src
   WHERE src.id = cr.id AND cr.status IN ('open', 'assigned') AND c.clinician_id IS NOT NULL
     AND ((c.gap_id = cr.gap_id AND c.status <> 'cancelled')
          OR (c.id = src.shift_id AND c.status IN ('working', 'cover')));
END $$;

ALTER TABLE "shifts" DROP CONSTRAINT IF EXISTS "shifts_gap_id_fkey";
ALTER TABLE "shifts" ADD  CONSTRAINT "shifts_gap_id_fkey"
  FOREIGN KEY ("gap_id") REFERENCES "gaps"("id") ON DELETE SET NULL;
ALTER TABLE "shifts" DROP CONSTRAINT IF EXISTS "shifts_base_pattern_id_fkey";
ALTER TABLE "shifts" ADD  CONSTRAINT "shifts_base_pattern_id_fkey"
  FOREIGN KEY ("base_pattern_id") REFERENCES "base_patterns"("id") ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "idx_shifts_gap" ON "shifts" ("gap_id") WHERE "gap_id" IS NOT NULL;

-- ── 6. rota_confirmations (ROT 03, pt13): both people confirm each client's rota each month ─────
CREATE TABLE IF NOT EXISTS "rota_confirmations" (
  "id"                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "client_id"              TEXT NOT NULL,
  "client_type"            VARCHAR(20) NOT NULL,
  "month"                  INTEGER NOT NULL,
  "year"                   INTEGER NOT NULL,
  "workforce_confirmed_by" UUID,
  "workforce_confirmed_at" TIMESTAMPTZ(6),
  "ops_confirmed_by"       UUID,
  "ops_confirmed_at"       TIMESTAMPTZ(6),
  "created_at"             TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"             TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "rota_confirmations_client_type_check" CHECK ("client_type" IN ('PCN', 'Practice')),
  CONSTRAINT "rota_confirmations_month_check"       CHECK ("month" BETWEEN 1 AND 12),
  CONSTRAINT "rota_confirmations_workforce_confirmed_by_fkey"
    FOREIGN KEY ("workforce_confirmed_by") REFERENCES "users"("id") ON DELETE SET NULL,
  CONSTRAINT "rota_confirmations_ops_confirmed_by_fkey"
    FOREIGN KEY ("ops_confirmed_by") REFERENCES "users"("id") ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "idx_rota_confirmations_client_month"
  ON "rota_confirmations" ("client_id", "year", "month");

-- ── 7. rota_sends (ROT 03, pt14): every send is its own row; a resend is marked "updated" ───────
-- rota_distributions held one row per client and month and overwrote it on a resend.
DO $$
BEGIN
  IF to_regclass('public.rota_distributions') IS NOT NULL AND to_regclass('public.rota_sends') IS NULL THEN
    ALTER TABLE public.rota_distributions RENAME TO rota_sends;
    ALTER INDEX IF EXISTS public.rota_distributions_pkey RENAME TO rota_sends_pkey;
    DROP INDEX IF EXISTS public.idx_rota_dist_unique;
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS "rota_sends" (
  "id"               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "client_id"        TEXT NOT NULL,
  "client_name"      VARCHAR(255),
  "month"            INTEGER NOT NULL,
  "year"             INTEGER NOT NULL,
  "sent_by"          UUID,
  "sent_at"          TIMESTAMPTZ(6) DEFAULT now(),
  "recipient_emails" TEXT[]
);
ALTER TABLE "rota_sends" ADD COLUMN IF NOT EXISTS "client_type"  VARCHAR(20);
ALTER TABLE "rota_sends" ADD COLUMN IF NOT EXISTS "sent_by_type" VARCHAR(10) NOT NULL DEFAULT 'user';
ALTER TABLE "rota_sends" ADD COLUMN IF NOT EXISTS "is_update"    BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "rota_sends" DROP CONSTRAINT IF EXISTS "rota_sends_sent_by_fkey";
ALTER TABLE "rota_sends" ALTER COLUMN "sent_by" TYPE UUID
  USING CASE WHEN "sent_by"::text ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN "sent_by"::text::uuid END;
UPDATE "rota_sends" SET "sent_by" = NULL
 WHERE "sent_by" IS NOT NULL AND "sent_by" NOT IN (SELECT "id" FROM "users");
UPDATE "rota_sends" SET "recipient_emails" = '{}' WHERE "recipient_emails" IS NULL;
UPDATE "rota_sends" SET "sent_at" = now() WHERE "sent_at" IS NULL;
ALTER TABLE "rota_sends" ALTER COLUMN "recipient_emails" SET DEFAULT '{}';
ALTER TABLE "rota_sends" ALTER COLUMN "recipient_emails" SET NOT NULL;
ALTER TABLE "rota_sends" ALTER COLUMN "sent_at" SET DEFAULT now();
ALTER TABLE "rota_sends" ALTER COLUMN "sent_at" SET NOT NULL;
ALTER TABLE "rota_sends" ADD CONSTRAINT "rota_sends_sent_by_fkey"
  FOREIGN KEY ("sent_by") REFERENCES "users"("id") ON DELETE SET NULL;
ALTER TABLE "rota_sends" DROP CONSTRAINT IF EXISTS "rota_sends_sent_by_type_check";
ALTER TABLE "rota_sends" ADD  CONSTRAINT "rota_sends_sent_by_type_check" CHECK ("sent_by_type" IN ('user', 'job'));
ALTER TABLE "rota_sends" DROP CONSTRAINT IF EXISTS "rota_sends_month_check";
ALTER TABLE "rota_sends" ADD  CONSTRAINT "rota_sends_month_check" CHECK ("month" BETWEEN 1 AND 12);
-- The first send of a client's month happens once; only resends (is_update) can repeat.
CREATE UNIQUE INDEX IF NOT EXISTS "idx_rota_sends_original"
  ON "rota_sends" ("client_id", "year", "month") WHERE NOT "is_update";
CREATE INDEX IF NOT EXISTS "idx_rota_sends_client_month" ON "rota_sends" ("client_id", "year", "month");
