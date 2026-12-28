-- Module 07 (Training & Supervision), step 5: sessions the system confirmed, and the supervisors' calendars (TRN 01, TRN 02).
--
-- As in the two files before it: this file is the only definition, `prisma migrate deploy` runs it, config/db.ts
-- runs the same file on a database that has not had it yet, and it is safe to run twice.

-- ── A booking that went by and was not cancelled (section 10 pt3) ───────────────────────────────────
-- It becomes attended and green by itself. The time says that the system did that and no person has confirmed it; it
-- goes away as soon as somebody marks the session. NULL = a person recorded the status.
ALTER TABLE "supervisions" ADD COLUMN IF NOT EXISTS "auto_confirmed_at" TIMESTAMPTZ(6);
ALTER TABLE "supervisions" DROP CONSTRAINT IF EXISTS "supervisions_auto_confirmed_check";
ALTER TABLE "supervisions" ADD CONSTRAINT "supervisions_auto_confirmed_check" CHECK ("auto_confirmed_at" IS NULL OR "status" = 'attended');

-- When the status or the colour last changed, for the tracker (section 7). NULL = not since this was added.
ALTER TABLE "supervisions" ADD COLUMN IF NOT EXISTS "status_changed_at" TIMESTAMPTZ(6);
CREATE OR REPLACE FUNCTION "supervision_status_changed"() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR ROW(OLD."status", OLD."rag_status") IS DISTINCT FROM ROW(NEW."status", NEW."rag_status") THEN
    NEW."status_changed_at" := now();
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS "supervisions_status_changed" ON "supervisions";
CREATE TRIGGER "supervisions_status_changed" BEFORE INSERT OR UPDATE ON "supervisions" FOR EACH ROW
  EXECUTE FUNCTION "supervision_status_changed"();

-- ── The meetings of supervisors with clinicians, as last read from Microsoft (TRN 02) ───────────────
-- One row for each occurrence and clinician. No subject, text or place is kept. These rows never set a status or a
-- colour: they confirm or contradict a session that was recorded here, and rule 20 reads them (TRN 11).
CREATE TABLE IF NOT EXISTS "calendar_meetings" (
  "supervisor_id"  UUID NOT NULL,
  -- Microsoft's id of this occurrence, and of its series when it is in one.
  "event_id"       TEXT NOT NULL,
  "clinician_id"   UUID NOT NULL,
  "series_id"      TEXT,
  "starts_at"      TIMESTAMPTZ(6) NOT NULL,
  "ends_at"        TIMESTAMPTZ(6) NOT NULL,
  -- The day in the United Kingdom.
  "day"            DATE NOT NULL,
  -- The session it was first seen with. It stays when the meeting is moved or cancelled, which is how that is noticed.
  "supervision_id" UUID,
  -- Cancelled, deleted, or no longer in the days that are read. NULL = it is in the calendar.
  "removed_at"     TIMESTAMPTZ(6),
  CONSTRAINT "calendar_meetings_pkey" PRIMARY KEY ("supervisor_id", "event_id", "clinician_id"),
  CONSTRAINT "calendar_meetings_supervisor_id_fkey" FOREIGN KEY ("supervisor_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "calendar_meetings_clinician_id_fkey" FOREIGN KEY ("clinician_id") REFERENCES "clinicians"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "calendar_meetings_supervision_id_fkey" FOREIGN KEY ("supervision_id") REFERENCES "supervisions"("id") ON DELETE SET NULL ON UPDATE NO ACTION
);
CREATE INDEX IF NOT EXISTS "idx_calendar_meetings_clinician_day" ON "calendar_meetings" ("clinician_id", "day");
CREATE INDEX IF NOT EXISTS "idx_calendar_meetings_supervision" ON "calendar_meetings" ("supervision_id");

-- Since when a calendar cannot be read. NULL = the last attempt worked.
ALTER TABLE "supervisor_calendar_sync" ADD COLUMN IF NOT EXISTS "failed_since" TIMESTAMPTZ(6);
