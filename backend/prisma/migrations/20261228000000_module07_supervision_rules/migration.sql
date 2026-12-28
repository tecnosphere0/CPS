-- Module 07 (Training & Supervision), step 3: what the rules of TRN 01, TRN 03, TRN 04 and TRN 08 need to store.
--
-- As in the data model before it: this file is the only definition, `prisma migrate deploy` runs it, config/db.ts
-- runs the same file on a database that has not had it yet, and it is safe to run twice.

-- ── A month that ended with no session (TRN 01, TRN 08) ─────────────────────────────────────────────
-- Section 10 pt3: such a month is red. It is a row of "supervisions", so the missed log, a manual colour with a
-- reason, the rebooking and the lists work for it as for any session. It was not a session, so it has no date, only
-- the month (its first day), and it can never be booked or attended.
-- It counts only while the month has no session and the clinician was in service for all of it: readers check that
-- (lib/supervisions.ts), so a session entered late or a corrected start date takes it away without a delete.
ALTER TABLE "supervisions" ADD COLUMN IF NOT EXISTS "empty_month" DATE;
ALTER TABLE "supervisions" DROP CONSTRAINT IF EXISTS "supervisions_complete_check";
ALTER TABLE "supervisions" ADD CONSTRAINT "supervisions_complete_check" CHECK ("status" IS NULL
  OR (("scheduled_date" IS NOT NULL OR "empty_month" IS NOT NULL) AND "type" IS NOT NULL AND ("rag_status" IS NOT NULL OR "status" = 'cancelled')));
ALTER TABLE "supervisions" DROP CONSTRAINT IF EXISTS "supervisions_empty_month_check";
ALTER TABLE "supervisions" ADD CONSTRAINT "supervisions_empty_month_check" CHECK ("empty_month" IS NULL
  OR ("scheduled_date" IS NULL AND "type" = 'monthly' AND "status" IS NOT NULL AND "status" IN ('missed','cancelled') AND EXTRACT(DAY FROM "empty_month") = 1));
-- One for each clinician and month, also when two servers run the job together.
CREATE UNIQUE INDEX IF NOT EXISTS "supervisions_empty_month_key" ON "supervisions" ("clinician_id", "empty_month");

-- ── The monthly form is completed (TRN 03) ──────────────────────────────────────────────────────────
ALTER TABLE "supervision_forms"
  ADD COLUMN IF NOT EXISTS "completed_by" UUID CONSTRAINT "supervision_forms_completed_by_fkey" REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
  ADD COLUMN IF NOT EXISTS "completed_at" TIMESTAMPTZ(6);
-- The one field of the form the documents name. The other required answers are in config/trainingConfig.ts.
ALTER TABLE "supervision_forms" DROP CONSTRAINT IF EXISTS "supervision_forms_completed_check";
ALTER TABLE "supervision_forms" ADD CONSTRAINT "supervision_forms_completed_check" CHECK ("completed_at" IS NULL OR "clinical_cases" ~ '\S');

-- ── Who assessed a competency, and when (TRN 04) ────────────────────────────────────────────────────
-- NULL = not assessed by a supervisor. "not_yet" with a time = assessed, and not shown yet.
ALTER TABLE "clinician_competencies"
  ADD COLUMN IF NOT EXISTS "assessed_by" UUID CONSTRAINT "clinician_competencies_assessed_by_fkey" REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
  ADD COLUMN IF NOT EXISTS "assessed_at" TIMESTAMPTZ(6);

-- PROVISIONAL. CPS has not given the competency list (section 10 pt5: Compliance and Training holds and edits it).
-- Until then it starts with the workstreams the Scope tab of a clinician already offers. The group says what they
-- are; compliance_training renames, regroups or switches them off. Only into an empty list, so nothing comes back.
INSERT INTO "competencies" ("name", "group_name")
SELECT v.name, 'Provisional, to be confirmed by CPS'
  FROM (VALUES ('Structured Medication Reviews'), ('EHCH'), ('Enhanced Access'), ('QOF Reviews'), ('Care Homes'),
               ('Long-Term Conditions'), ('Frailty'), ('Medicines Reconciliation'), ('Anticoagulation')) v(name)
 WHERE NOT EXISTS (SELECT 1 FROM "competencies");
