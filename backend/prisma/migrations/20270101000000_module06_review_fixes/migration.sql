-- Module 06 (Compliance Tracking): what the daily job remembers of each message, and the reminder schedule.
-- Runs after 20261226000000_module06_compliance_data_model, in one implicit transaction, and is safe to run twice.
SELECT pg_advisory_xact_lock(hashtext('cps-module06-migration'));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'compliance_reminders_sent' AND column_name = 'status') THEN
    RETURN;
  END IF;

  -- A message is 'pending' from just before it is sent until the mail server has it. One that stays pending
  -- was interrupted, and the next run sends it. Everything recorded so far was sent.
  ALTER TABLE "compliance_reminders_sent" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'sent';
  ALTER TABLE "compliance_reminders_sent" ADD COLUMN "claimed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP;
  ALTER TABLE "compliance_reminders_sent" ADD CONSTRAINT "compliance_reminders_sent_status_check" CHECK ("status" IN ('pending','sent'));

  -- The schedule of section 10 pt4 goes into the catalogue, where it can be changed. Until now the column
  -- had no effect, so whatever stands in it was never the schedule.
  UPDATE "compliance_catalogue"
     SET "reminder_days" = CASE WHEN "category" = 'training' THEN '{60,30,7,0}'::integer[] ELSE '{30,14,7,0}'::integer[] END;
END $$;
