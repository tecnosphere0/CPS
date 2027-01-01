-- Module 07 (Training & Supervision): bookings that come from a calendar, records that cannot be deleted, emails that
-- were started but not sent, and the months that were checked (TRN 01, TRN 02, TRN 05, TRN 06, TRN 14, TRN 16).
--
-- As in the files before it: this file is the only definition, `prisma migrate deploy` runs it, config/db.ts runs the
-- same file on a local or test database that has not had it yet, and it is safe to run twice.

-- ── A booking that comes from a supervisor's calendar (TRN 02) ──────────────────────────────────────
-- 'calendar' = the sync made this booking and no person has changed it since. Such a booking follows its meeting, and it
-- never becomes attended by itself: a meeting is not proof of attendance. A person's change makes it 'person'.
ALTER TABLE "supervisions" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'person';
ALTER TABLE "supervisions" DROP CONSTRAINT IF EXISTS "supervisions_source_check";
-- The sync can book and cancel. It can never say that a session was attended or missed.
ALTER TABLE "supervisions" ADD CONSTRAINT "supervisions_source_check" CHECK ("source" = 'person'
  OR ("source" = 'calendar' AND "status" IS NOT NULL AND "status" IN ('booked','cancelled') AND NOT "rag_manual"));

-- The day the session had when it last agreed with this meeting. A session on another day than this one was moved by a
-- person, so the calendar does not move it.
ALTER TABLE "calendar_meetings" ADD COLUMN IF NOT EXISTS "session_day" DATE;
-- A person deleted the session of this meeting, so the next sync does not book it again.
ALTER TABLE "calendar_meetings" ADD COLUMN IF NOT EXISTS "dismissed_at" TIMESTAMPTZ(6);
UPDATE "calendar_meetings" m SET "session_day" = m."day" FROM "supervisions" s
 WHERE s."id" = m."supervision_id" AND s."scheduled_date" = m."day" AND m."session_day" IS NULL;

-- ── What nobody can delete, a super_admin included (TRN 05, TRN 06, TRN 16) ─────────────────────────
-- The foreign keys delete a reflection, a form and the acknowledgements with their session or alert. These stop that.
CREATE OR REPLACE FUNCTION "supervision_refuse_delete"() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."reflection_status" = 'completed' THEN
    RAISE EXCEPTION 'A submitted reflection is locked: % refused', TG_OP USING ERRCODE = 'restrict_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM "supervision_forms" f WHERE f."supervision_id" = OLD."id" AND (f."completed_at" IS NOT NULL OR f."clinical_cases" ~ '\S')) THEN
    RAISE EXCEPTION 'A supervision form is locked: % refused', TG_OP USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS "supervisions_no_delete" ON "supervisions";
CREATE TRIGGER "supervisions_no_delete" BEFORE DELETE ON "supervisions" FOR EACH ROW EXECUTE FUNCTION "supervision_refuse_delete"();
DROP TRIGGER IF EXISTS "mhra_acknowledgements_no_delete" ON "mhra_acknowledgements";
CREATE TRIGGER "mhra_acknowledgements_no_delete" BEFORE DELETE ON "mhra_acknowledgements" FOR EACH ROW
  WHEN (OLD."acknowledged_at" IS NOT NULL) EXECUTE FUNCTION "training_refuse_locked"('The acknowledgement of an MHRA alert');

-- ── An email that was started and not finished (TRN 14) ─────────────────────────────────────────────
-- NULL = somebody is sending it, or was when the process stopped: after some minutes the next run sends it.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'training_notices_sent' AND column_name = 'done_at') THEN
    ALTER TABLE "training_notices_sent" ADD COLUMN "done_at" TIMESTAMPTZ(6);
    UPDATE "training_notices_sent" SET "done_at" = "sent_at";
  END IF;
END $$;

-- ── The months that were checked for clinicians without a session (TRN 01) ──────────────────────────
-- So a month is not passed over when the daily job did not run for a whole month.
CREATE TABLE IF NOT EXISTS "supervision_months_checked" (
  "month"      DATE NOT NULL,
  "checked_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "supervision_months_checked_pkey" PRIMARY KEY ("month"),
  CONSTRAINT "supervision_months_checked_month_check" CHECK (EXTRACT(DAY FROM "month") = 1)
);

-- ── No competency names that CPS has not given (TRN 04, section 10 pt5) ─────────────────────────────
-- The migration before this one filled an empty list with nine provisional names. They go, unless somebody has changed
-- one or a clinician has a status for it. seed.ts puts them in a development database.
DELETE FROM "competencies" c
 WHERE c."group_name" = 'Provisional, to be confirmed by CPS' AND c."updated_at" = c."created_at"
   AND NOT EXISTS (SELECT 1 FROM "clinician_competencies" s WHERE s."competency_id" = c."id");
