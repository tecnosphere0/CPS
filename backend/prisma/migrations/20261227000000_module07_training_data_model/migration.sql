-- Module 07 (Training & Supervision) data model: TRN 01 to TRN 12 and TRN 16 (spec sections 6.1, 6.2, 6.3).
--
-- Supervision sessions leave the JSON store (app_records) and CPPE leaves the clinician's JSON, so both
-- hang off clinicians by a foreign key (section 10 pt2).
--
-- This file is the ONLY definition of these tables. `prisma migrate deploy` runs it, and config/db.ts
-- (ensureSchema) runs the same file on a database that has not had it yet, so it is written to be safe
-- to run twice. Both send it as one query, so it applies fully or not at all. By hand, use
-- `prisma db execute --file` or `psql -1 -v ON_ERROR_STOP=1 -f`, never plain `psql -f`.
--
-- Data safety: everything that is moved is first copied, unchanged, to training_app_records_legacy. No
-- code reads that table. It holds clinical notes and personal data: drop it once the move is checked.
--
-- What CPS decided (section 10, points 1 to 18) is a constraint where a table can hold it; an exception
-- is explained at its table. What is open (20 to 24) is not a constraint.
--
-- Deleting: records are kept for 7 years (TRN 16), so nothing here goes with its clinician or with a
-- user (NO ACTION), except the calendar sync status of a supervisor. What belongs to one session goes
-- with that session (CASCADE), except a locked original, which stops the delete.

-- Nobody may change an old record between its copy and its removal, and two servers that start together
-- take turns. Reading goes on; writers wait until this file is done.
LOCK TABLE "app_records" IN SHARE ROW EXCLUSIVE MODE;

-- ── 1. Supervision sessions (TRN 01, TRN 05): Appendix A Section 08 "supervisions" ──────────────────
CREATE TABLE IF NOT EXISTS "supervisions" (
  "id"             UUID NOT NULL DEFAULT gen_random_uuid(),
  "clinician_id"   UUID NOT NULL,
  "supervisor_id"  UUID,
  "scheduled_date" DATE,
  "type"           TEXT,
  -- NULL = an entry of the Module 03 log. That log never recorded attendance, and its colours meant
  -- "no / minor / significant concerns", not attended / booked / missed. So nothing is worked out from
  -- them: an old red is not a missed session, and the automatic rules must skip these rows.
  "status"         TEXT,
  "status_reason"  TEXT,
  -- NULL = no colour: the documents give none for a cancelled session.
  "rag_status"     TEXT,
  -- Chosen by a person, or carried over: neither the calendar nor the "past means green" rule changes it
  -- (TRN 02). Who, when and why are in audit_logs (TRN 01), as for the old log.
  "rag_manual"     BOOLEAN NOT NULL DEFAULT false,
  "notes"          TEXT NOT NULL DEFAULT '',

  -- The clinician's reflection, a separate copy from the original (rule 09), which is in
  -- supervision_documents. NULL status = no reflection is asked for.
  "reflection_status"       TEXT,
  -- The day the original was shared: the 7 days start here. NULL = no deadline.
  "reflection_shared_on"    DATE,
  "reflection_text"         TEXT,
  -- Set while the status is not "completed" = it was submitted before Module 07, but request validation
  -- had removed the text, so CPS does not have it. Milliseconds, as the application reads and writes it:
  -- the lock below compares the value.
  "reflection_submitted_at" TIMESTAMPTZ(3),
  "reflection_doc_url"      TEXT,
  "reflection_doc_name"     TEXT,
  "reflection_storage_path" TEXT,
  "reflection_bucket"       TEXT,

  -- What the old log holds that has no column here (actionItems and any other key), and a value its
  -- column cannot hold, each under its old name and as it was sent. Keep or drop is for CPS to say.
  "legacy_fields"  JSONB NOT NULL DEFAULT '{}',
  "created_by"     UUID,
  "created_at"     TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"     TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "supervisions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "supervisions_type_check"   CHECK ("type" IN ('monthly','remote','reflection_incident')),
  CONSTRAINT "supervisions_status_check" CHECK ("status" IN ('booked','attended','missed','cancelled')),
  CONSTRAINT "supervisions_rag_check"    CHECK ("rag_status" IN ('red','amber','green')),
  -- Section 10 pt9: a missed or cancelled session needs a reason.
  CONSTRAINT "supervisions_reason_check" CHECK ("status" NOT IN ('missed','cancelled') OR COALESCE("status_reason", '') ~ '\S'),
  -- TRN 01: a session has a date, a type and a colour. Only an entry of the old log may lack them.
  CONSTRAINT "supervisions_complete_check" CHECK ("status" IS NULL
    OR ("scheduled_date" IS NOT NULL AND "type" IS NOT NULL AND ("rag_status" IS NOT NULL OR "status" = 'cancelled'))),
  CONSTRAINT "supervisions_reflection_status_check" CHECK ("reflection_status" IN ('pending','in_progress','completed','overdue')),
  -- "Completed" is never said of a reflection that is not there. The file is optional (section 10 pt6).
  CONSTRAINT "supervisions_reflection_text_check" CHECK ("reflection_status" <> 'completed' OR COALESCE("reflection_text", '') ~ '\S'),
  CONSTRAINT "supervisions_clinician_id_fkey"  FOREIGN KEY ("clinician_id")  REFERENCES "clinicians"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
  CONSTRAINT "supervisions_supervisor_id_fkey" FOREIGN KEY ("supervisor_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
  CONSTRAINT "supervisions_created_by_fkey"    FOREIGN KEY ("created_by")    REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
);
-- No unique key on clinician and month: old data has several sessions in one, and so does a rebooking.
CREATE INDEX IF NOT EXISTS "idx_supervisions_clinician_date"  ON "supervisions" ("clinician_id", "scheduled_date");
CREATE INDEX IF NOT EXISTS "idx_supervisions_supervisor_date" ON "supervisions" ("supervisor_id", "scheduled_date");
-- The missed log by period (TRN 08), and the daily deadline check (TRN 05).
CREATE INDEX IF NOT EXISTS "idx_supervisions_not_held" ON "supervisions" ("scheduled_date") WHERE "status" IN ('missed','cancelled');
CREATE INDEX IF NOT EXISTS "idx_supervisions_open_reflection" ON "supervisions" ("reflection_shared_on")
  WHERE "reflection_status" IN ('pending','in_progress','overdue');

-- ── 2. The original document and its versions (TRN 05, TRN 16, rule 09) ─────────────────────────────
-- LOCKED: a change is a new row with the next version, and a row can only be archived.
CREATE TABLE IF NOT EXISTS "supervision_documents" (
  "id"             UUID NOT NULL DEFAULT gen_random_uuid(),
  "supervision_id" UUID NOT NULL,
  "version"        INTEGER NOT NULL DEFAULT 1,
  "file_url"       TEXT NOT NULL,
  "file_name"      TEXT NOT NULL,
  "storage_path"   TEXT,
  "bucket"         TEXT,
  "uploaded_by"    UUID,
  "uploaded_at"    TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "archived_by"    UUID,
  "archived_at"    TIMESTAMPTZ(6),
  CONSTRAINT "supervision_documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "supervision_documents_version_check" CHECK ("version" > 0),
  CONSTRAINT "supervision_documents_supervision_id_fkey" FOREIGN KEY ("supervision_id") REFERENCES "supervisions"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
  CONSTRAINT "supervision_documents_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
  CONSTRAINT "supervision_documents_archived_by_fkey" FOREIGN KEY ("archived_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX IF NOT EXISTS "supervision_documents_version_key" ON "supervision_documents" ("supervision_id", "version");

-- The locks are in the database, so no UPDATE or DELETE gets round them, whoever sends it. TRUNCATE does
-- (test databases only), and a reflection goes with its session when that is deleted.
CREATE OR REPLACE FUNCTION "training_refuse_locked"() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is locked: % refused', TG_ARGV[0], TG_OP USING ERRCODE = 'restrict_violation';
END $$;
DROP TRIGGER IF EXISTS "supervision_documents_no_change" ON "supervision_documents";
CREATE TRIGGER "supervision_documents_no_change" BEFORE UPDATE ON "supervision_documents" FOR EACH ROW
  WHEN ((to_jsonb(OLD) - 'archived_by' - 'archived_at') IS DISTINCT FROM (to_jsonb(NEW) - 'archived_by' - 'archived_at'))
  EXECUTE FUNCTION "training_refuse_locked"('The original supervision document');
DROP TRIGGER IF EXISTS "supervision_documents_no_delete" ON "supervision_documents";
CREATE TRIGGER "supervision_documents_no_delete" BEFORE DELETE ON "supervision_documents" FOR EACH ROW
  EXECUTE FUNCTION "training_refuse_locked"('The original supervision document');
DROP TRIGGER IF EXISTS "supervisions_reflection_lock" ON "supervisions";
CREATE TRIGGER "supervisions_reflection_lock" BEFORE UPDATE ON "supervisions" FOR EACH ROW
  WHEN (OLD."reflection_status" = 'completed' AND
        ROW(OLD."reflection_status", OLD."reflection_text", OLD."reflection_submitted_at", OLD."reflection_doc_url", OLD."reflection_doc_name", OLD."reflection_storage_path", OLD."reflection_bucket")
        IS DISTINCT FROM
        ROW(NEW."reflection_status", NEW."reflection_text", NEW."reflection_submitted_at", NEW."reflection_doc_url", NEW."reflection_doc_name", NEW."reflection_storage_path", NEW."reflection_bucket"))
  EXECUTE FUNCTION "training_refuse_locked"('A submitted reflection');

-- ── 3. The monthly form (TRN 03) ────────────────────────────────────────────────────────────────────
-- A table of its own, so a list of sessions never loads the clinical cases (sensitive).
CREATE TABLE IF NOT EXISTS "supervision_forms" (
  "supervision_id" UUID NOT NULL,
  -- The pre-filled clinician details, as they were that day, and the answers. The documents do not list
  -- the fields of the form.
  "content"        JSONB NOT NULL DEFAULT '{}',
  -- Starts empty on every form: nothing is carried over.
  "clinical_cases" TEXT NOT NULL DEFAULT '',
  "created_by"     UUID,
  "created_at"     TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"     TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "supervision_forms_pkey" PRIMARY KEY ("supervision_id"),
  CONSTRAINT "supervision_forms_supervision_id_fkey" FOREIGN KEY ("supervision_id") REFERENCES "supervisions"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "supervision_forms_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
);

-- ── 4. Missed and cancelled log (TRN 08) ────────────────────────────────────────────────────────────
-- Date, clinician, supervisor and reason are the session's own, so they are read from it and not stored
-- twice. Rebooking status: no new session = needs rebooking; otherwise rebooked, to that session. An entry
-- counts only while its session is missed or cancelled (one marked by mistake can be corrected), so every
-- reader joins supervisions and filters on the status.
CREATE TABLE IF NOT EXISTS "supervision_missed_log" (
  "supervision_id"          UUID NOT NULL,
  "rebooked_supervision_id" UUID,
  "created_at"              TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "supervision_missed_log_pkey" PRIMARY KEY ("supervision_id"),
  CONSTRAINT "supervision_missed_log_rebooked_check" CHECK ("rebooked_supervision_id" <> "supervision_id"),
  CONSTRAINT "supervision_missed_log_supervision_id_fkey" FOREIGN KEY ("supervision_id") REFERENCES "supervisions"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "supervision_missed_log_rebooked_supervision_id_fkey" FOREIGN KEY ("rebooked_supervision_id") REFERENCES "supervisions"("id") ON DELETE SET NULL ON UPDATE NO ACTION
);
-- "Created automatically" (section 10 pt9), whichever route, job or import marks the session.
CREATE OR REPLACE FUNCTION "supervision_log_missed"() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "supervision_missed_log" ("supervision_id") VALUES (NEW."id") ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS "supervisions_missed_log" ON "supervisions";
CREATE TRIGGER "supervisions_missed_log" AFTER INSERT OR UPDATE ON "supervisions" FOR EACH ROW
  WHEN (NEW."status" IN ('missed','cancelled')) EXECUTE FUNCTION "supervision_log_missed"();

-- ── 5. Competency framework (TRN 04) ────────────────────────────────────────────────────────────────
-- The editable master list. It starts empty: CPS has not given the list. An entry that is no longer
-- used is made inactive, so old records keep its name.
CREATE TABLE IF NOT EXISTS "competencies" (
  "id"         UUID NOT NULL DEFAULT gen_random_uuid(),
  "name"       TEXT NOT NULL,
  "group_name" TEXT NOT NULL DEFAULT '',
  "active"     BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "competencies_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "competencies_name_key" ON "competencies" (lower("group_name"), lower("name"));

-- One status for each clinician and competency (section 6.1: the list on "supervisions" is a child table).
CREATE TABLE IF NOT EXISTS "clinician_competencies" (
  "clinician_id"      UUID NOT NULL,
  "competency_id"     UUID NOT NULL,
  "status"            TEXT NOT NULL DEFAULT 'not_yet',
  "date_demonstrated" DATE,
  -- The session it was achieved in, so that form still shows it after rule 10 has moved the status on.
  "supervision_id"    UUID,
  -- What a new starter answered. The documents do not say what the answers are, so it is any text.
  "self_assessment"   TEXT,
  "created_at"        TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"        TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "clinician_competencies_pkey" PRIMARY KEY ("clinician_id", "competency_id"),
  CONSTRAINT "clinician_competencies_status_check" CHECK ("status" IN ('not_yet','achieved_this_session','reviewed_previously')),
  CONSTRAINT "clinician_competencies_date_check" CHECK ("status" = 'not_yet' OR "date_demonstrated" IS NOT NULL),
  CONSTRAINT "clinician_competencies_clinician_id_fkey"   FOREIGN KEY ("clinician_id")   REFERENCES "clinicians"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
  CONSTRAINT "clinician_competencies_competency_id_fkey"  FOREIGN KEY ("competency_id")  REFERENCES "competencies"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
  CONSTRAINT "clinician_competencies_supervision_id_fkey" FOREIGN KEY ("supervision_id") REFERENCES "supervisions"("id") ON DELETE SET NULL ON UPDATE NO ACTION
);

-- The new starter's framework: asked for by Module 11, answered, reviewed, and chased after 14 days.
CREATE TABLE IF NOT EXISTS "competency_framework_requests" (
  "id"           UUID NOT NULL DEFAULT gen_random_uuid(),
  "clinician_id" UUID NOT NULL,
  "requested_on" DATE NOT NULL,
  "submitted_at" TIMESTAMPTZ(6),
  "reviewed_by"  UUID,
  "reviewed_at"  TIMESTAMPTZ(6),
  CONSTRAINT "competency_framework_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "competency_framework_requests_clinician_id_fkey" FOREIGN KEY ("clinician_id") REFERENCES "clinicians"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
  CONSTRAINT "competency_framework_requests_reviewed_by_fkey"  FOREIGN KEY ("reviewed_by")  REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
);
-- One open request at a time. Whether a new one may follow one that was submitted is for the caller.
CREATE UNIQUE INDEX IF NOT EXISTS "competency_framework_requests_open_key" ON "competency_framework_requests" ("clinician_id") WHERE "submitted_at" IS NULL;

-- ── 6. CPPE (TRN 09, TRN 10) ────────────────────────────────────────────────────────────────────────
-- The two limits, until Module 14 has a screen for them (section 10 pt10). One row. No reference to
-- users, so that clearing the users of a test database does not clear the settings.
CREATE TABLE IF NOT EXISTS "cppe_settings" (
  "id"            BOOLEAN NOT NULL DEFAULT true,
  "max_days"      INTEGER NOT NULL DEFAULT 28,
  "course_months" INTEGER NOT NULL DEFAULT 18,
  "updated_at"    TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cppe_settings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "cppe_settings_one_row_check" CHECK ("id"),
  CONSTRAINT "cppe_settings_limits_check" CHECK ("max_days" > 0 AND "course_months" > 0)
);
INSERT INTO "cppe_settings" DEFAULT VALUES ON CONFLICT DO NOTHING;

-- One record for each clinician about whom something was recorded. No row = nothing recorded.
CREATE TABLE IF NOT EXISTS "cppe_records" (
  "clinician_id"     UUID NOT NULL,
  -- Three separate facts, as the current screen saves them. Old records can contradict themselves (exempt
  -- and enrolled); the move keeps what was entered and counts them. CPS must settle those before one
  -- single status can be enforced.
  "enrolled"         BOOLEAN NOT NULL DEFAULT false,
  "exempt"           BOOLEAN NOT NULL DEFAULT false,
  "completed"        BOOLEAN NOT NULL DEFAULT false,
  -- Free text and not required: the list of reasons is open (section 10 pt23).
  "exempt_reason"    TEXT,
  -- Never filled from the old enrolledAt: that is another fact.
  "start_date"       DATE,
  -- NULL = the limit in cppe_settings. Whether CPS sets them for one clinician is open (pt23).
  "max_days"         INTEGER,
  "course_months"    INTEGER,
  -- Days used before Module 08 counts them, from the one-off import of current enrolments (section 10
  -- pt17). NULL = not known, which is not 0. Days used = this + the approved days of Module 08; that
  -- total is never stored, because Module 08 owns the approvals.
  "days_used_before" NUMERIC(5,2),
  -- modules, progressPct, enrolledAt, completedAt, notes and any other old key, as in "supervisions".
  "legacy_fields"    JSONB NOT NULL DEFAULT '{}',
  "created_at"       TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"       TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cppe_records_pkey" PRIMARY KEY ("clinician_id"),
  CONSTRAINT "cppe_records_days_check" CHECK ("max_days" > 0 AND "course_months" > 0 AND "days_used_before" >= 0),
  CONSTRAINT "cppe_records_clinician_id_fkey" FOREIGN KEY ("clinician_id") REFERENCES "clinicians"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
);

-- ── 7. MHRA alerts (TRN 06) ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "mhra_alerts" (
  "id"           UUID NOT NULL DEFAULT gen_random_uuid(),
  "title"        TEXT NOT NULL,
  "alert_date"   DATE NOT NULL,
  "file_url"     TEXT,
  "file_name"    TEXT,
  "storage_path" TEXT,
  "bucket"       TEXT,
  "created_by"   UUID,
  "created_at"   TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"   TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "mhra_alerts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "mhra_alerts_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
);
CREATE INDEX IF NOT EXISTS "idx_mhra_alerts_date" ON "mhra_alerts" ("alert_date");

-- One row for each clinician the alert was circulated to, written when it is sent. The 7 days run from
-- circulated_at, and the percentage is the acknowledged rows out of all rows. Whether someone who joins
-- later gets a row is open, and needs no change here.
CREATE TABLE IF NOT EXISTS "mhra_acknowledgements" (
  "alert_id"        UUID NOT NULL,
  "clinician_id"    UUID NOT NULL,
  "circulated_at"   TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "acknowledged_at" TIMESTAMPTZ(6),
  CONSTRAINT "mhra_acknowledgements_pkey" PRIMARY KEY ("alert_id", "clinician_id"),
  CONSTRAINT "mhra_acknowledgements_alert_id_fkey"     FOREIGN KEY ("alert_id")     REFERENCES "mhra_alerts"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "mhra_acknowledgements_clinician_id_fkey" FOREIGN KEY ("clinician_id") REFERENCES "clinicians"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
);
-- What a clinician still has to acknowledge, and the daily reminder.
CREATE INDEX IF NOT EXISTS "idx_mhra_acknowledgements_open" ON "mhra_acknowledgements" ("clinician_id") WHERE "acknowledged_at" IS NULL;

-- ── 8. Resources library (TRN 07) ───────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "resources" (
  "id"         UUID NOT NULL DEFAULT gen_random_uuid(),
  "title"      TEXT NOT NULL,
  -- Free text: the documents say "in categories" and give no closed list.
  "category"   TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "resources_pkey" PRIMARY KEY ("id")
);
-- The highest version is the current file. Replacing a file adds a row, so the earlier ones are kept.
CREATE TABLE IF NOT EXISTS "resource_versions" (
  "resource_id"  UUID NOT NULL,
  "version"      INTEGER NOT NULL DEFAULT 1,
  "file_url"     TEXT NOT NULL,
  "file_name"    TEXT NOT NULL,
  "storage_path" TEXT,
  "bucket"       TEXT,
  "uploaded_by"  UUID,
  "uploaded_at"  TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "resource_versions_pkey" PRIMARY KEY ("resource_id", "version"),
  CONSTRAINT "resource_versions_version_check" CHECK ("version" > 0),
  CONSTRAINT "resource_versions_resource_id_fkey" FOREIGN KEY ("resource_id") REFERENCES "resources"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "resource_versions_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
);

-- ── 9. Calendar sync status, for each supervisor (TRN 02) ───────────────────────────────────────────
-- The records to flag after a failure are the sessions of a supervisor whose status is "failed".
CREATE TABLE IF NOT EXISTS "supervisor_calendar_sync" (
  "supervisor_id"   UUID NOT NULL,
  "status"          TEXT NOT NULL,
  "last_attempt_at" TIMESTAMPTZ(6) NOT NULL,
  "last_success_at" TIMESTAMPTZ(6),
  "last_error"      TEXT,
  CONSTRAINT "supervisor_calendar_sync_pkey" PRIMARY KEY ("supervisor_id"),
  CONSTRAINT "supervisor_calendar_sync_status_check" CHECK ("status" IN ('ok','failed')),
  CONSTRAINT "supervisor_calendar_sync_supervisor_id_fkey" FOREIGN KEY ("supervisor_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);

-- ── 10. Who opened supervision notes and documents (TRN 12): the Module 06 pattern ──────────────────
-- The entry outlives the session: the clinician and the item still say what was opened.
CREATE TABLE IF NOT EXISTS "supervision_access_log" (
  "id"             UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id"        UUID NOT NULL,
  "clinician_id"   UUID NOT NULL,
  "supervision_id" UUID,
  "document_id"    UUID,   -- which version, when the item is the original
  "item"           TEXT NOT NULL,
  "action"         TEXT NOT NULL DEFAULT 'open',
  "accessed_at"    TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "supervision_access_log_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "supervision_access_log_item_check"   CHECK ("item" IN ('notes','form','original','reflection')),
  CONSTRAINT "supervision_access_log_action_check" CHECK ("action" IN ('open','download')),
  CONSTRAINT "supervision_access_log_user_id_fkey"        FOREIGN KEY ("user_id")        REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
  CONSTRAINT "supervision_access_log_clinician_id_fkey"   FOREIGN KEY ("clinician_id")   REFERENCES "clinicians"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
  CONSTRAINT "supervision_access_log_supervision_id_fkey" FOREIGN KEY ("supervision_id") REFERENCES "supervisions"("id") ON DELETE SET NULL ON UPDATE NO ACTION,
  CONSTRAINT "supervision_access_log_document_id_fkey"    FOREIGN KEY ("document_id")    REFERENCES "supervision_documents"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
);
CREATE INDEX IF NOT EXISTS "idx_supervision_access_supervision" ON "supervision_access_log" ("supervision_id");
CREATE INDEX IF NOT EXISTS "idx_supervision_access_user"        ON "supervision_access_log" ("user_id", "accessed_at");

-- ── 11. Reminders and alerts sent, so none is sent twice (section 6.2, TRN 14) ──────────────────────
CREATE TABLE IF NOT EXISTS "training_notices_sent" (
  -- What was sent, such as a reminder on day 3. The names are chosen in step 5, so there is no closed list.
  "event"        TEXT NOT NULL,
  -- The session, alert, resource, supervisor or clinician it is about, and the user, or the clinician
  -- without a login, it went to. No foreign keys: each can be one of several tables.
  "subject_id"   UUID NOT NULL,
  "recipient_id" UUID NOT NULL,
  -- The day the message was due, not the day it left: day 3 stays day 3 when the job runs late.
  "due_on"       DATE NOT NULL,
  "sent_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "training_notices_sent_pkey" PRIMARY KEY ("event", "subject_id", "recipient_id", "due_on")
);
-- ── 12. Move the data ───────────────────────────────────────────────────────────────────────────────
-- Text that is not a date, a time or an id gives NULL, and the value then goes to legacy_fields.
-- A date (alone, or with a complete time) keeps the calendar day it was written with. A time without a zone is UTC, as in JavaScript,
-- whatever the server's own zone is.
CREATE OR REPLACE FUNCTION pg_temp.m07_date(v TEXT) RETURNS DATE LANGUAGE plpgsql AS $$
BEGIN RETURN CASE WHEN v ~ '^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?\s?(Z|[+-]\d{2}(:?\d{2})?)?)?$' THEN left(v, 10)::date END;
EXCEPTION WHEN OTHERS THEN RETURN NULL; END $$;
CREATE OR REPLACE FUNCTION pg_temp.m07_time(v TEXT) RETURNS TIMESTAMPTZ LANGUAGE plpgsql SET TimeZone TO 'UTC' AS $$
BEGIN RETURN CASE WHEN v ~ '^\d{4}-\d{2}-\d{2}' THEN v::timestamptz END;
EXCEPTION WHEN OTHERS THEN RETURN NULL; END $$;
CREATE OR REPLACE FUNCTION pg_temp.m07_uuid(v TEXT) RETURNS UUID LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN RETURN NULLIF(v, '')::uuid;
EXCEPTION WHEN OTHERS THEN RETURN NULL; END $$;
-- A reference is an id or, when a populated record was saved, an object with an _id.
CREATE OR REPLACE FUNCTION pg_temp.m07_ref(d JSONB, k TEXT) RETURNS UUID LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN RETURN pg_temp.m07_uuid(COALESCE(d->k->>'_id', d->>k)); END $$;
-- { key: value } when the value has to be kept beside its column, otherwise nothing.
CREATE OR REPLACE FUNCTION pg_temp.m07_keep(d JSONB, k TEXT, fits BOOLEAN) RETURNS JSONB LANGUAGE plpgsql AS $$
BEGIN RETURN CASE WHEN fits OR COALESCE(d->k, 'null') IN ('null', '""') THEN '{}'::jsonb ELSE jsonb_build_object(k, d->k) END; END $$;
-- A CPPE status in which nothing was entered: every value is false, 0 or empty, as for a new clinician.
CREATE OR REPLACE FUNCTION pg_temp.m07_blank(d JSONB) RETURNS BOOLEAN LANGUAGE plpgsql AS $$
BEGIN
  IF d IS NULL OR d = 'null' THEN RETURN true; END IF;
  IF jsonb_typeof(d) <> 'object' THEN RETURN false; END IF;
  RETURN NOT EXISTS (SELECT 1 FROM jsonb_each(d) e WHERE e.value NOT IN ('null', 'false', '0', '""', '[]', '{}'));
END $$;

-- 12a. The copy, before anything moves. Of a clinician only cppeStatus is copied: nothing else moves.
CREATE TABLE IF NOT EXISTS "training_app_records_legacy" (
  "model" TEXT NOT NULL, "id" TEXT NOT NULL, "data" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ(6), "updated_at" TIMESTAMPTZ(6),
  "moved_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "training_app_records_legacy_pkey" PRIMARY KEY ("model", "id")
);
INSERT INTO "training_app_records_legacy" ("model", "id", "data", "created_at", "updated_at")
SELECT "model", "id", "data", "created_at", "updated_at" FROM "app_records" WHERE "model" = 'ClinicianSupervisionLog'
UNION ALL
SELECT "model", "id", jsonb_build_object('cppeStatus', "data"->'cppeStatus'), "created_at", "updated_at"
  FROM "app_records" WHERE "model" = 'Clinician' AND "data" ? 'cppeStatus'
UNION ALL
SELECT 'clinician_supervision_logs', l."id"::text, to_jsonb(l), l."created_at", NULL FROM "clinician_supervision_logs" l
UNION ALL
SELECT 'clinicians.cppe_status', c."id"::text, jsonb_build_object('cppeStatus', c."cppe_status"), c."created_at", c."updated_at"
  FROM "clinicians" c WHERE NOT pg_temp.m07_blank(c."cppe_status")
ON CONFLICT DO NOTHING;

-- 12b. Clinicians that are only in app_records get their clinicians row. Module 06 made these; clinicians
-- added since then may lack one. A user account goes to one clinician only.
INSERT INTO "clinicians" ("id", "full_name", "email", "clinician_type", "contract_type", "smartcard",
                          "start_date", "end_date", "is_active", "user_id", "ops_lead_id", "supervisor_id")
SELECT m.id, COALESCE(d->>'fullName', ''), COALESCE(d->>'email', ''), COALESCE(d->>'clinicianType', ''),
       COALESCE(d->>'contractType', ''), COALESCE(d->>'smartCard', ''),
       pg_temp.m07_date(d->>'startDate'), pg_temp.m07_date(d->>'endDate'),
       COALESCE(d->>'isActive', 'true') = 'true',
       CASE WHEN m.nth_of_user = 1 AND NOT EXISTS (SELECT 1 FROM "clinicians" x WHERE x."user_id" = m.user_id) THEN m.user_id END,
       ol."id", sv."id"
  FROM (SELECT pg_temp.m07_uuid(a."id") AS id, a."data" AS d, u."id" AS user_id,
               row_number() OVER (PARTITION BY u."id" ORDER BY a."created_at", a."id") AS nth_of_user
          FROM "app_records" a LEFT JOIN "users" u ON u."id" = pg_temp.m07_ref(a."data", 'user')
         WHERE a."model" = 'Clinician'
           AND NOT EXISTS (SELECT 1 FROM "clinicians" c WHERE c."id" = pg_temp.m07_uuid(a."id"))) m
  LEFT JOIN "users" ol ON ol."id" = pg_temp.m07_ref(m.d, 'opsLead')
  LEFT JOIN "users" sv ON sv."id" = pg_temp.m07_ref(m.d, 'supervisor')
 WHERE m.id IS NOT NULL
ON CONFLICT ("id") DO NOTHING;

-- 12c. The sessions. The real ones are in app_records (section 6.3); the old SQL table was never used by
-- the code but is read as well, in case a database has rows there. The ids are kept, so the RAG changes
-- in audit_logs still point at their session. nth: the same id in both places moves once, from app_records.
DROP TABLE IF EXISTS pg_temp._m07_sessions;
CREATE TEMP TABLE _m07_sessions ON COMMIT DROP AS
SELECT r.*, pg_temp.m07_uuid(r.source_id) AS id,
       row_number() OVER (PARTITION BY pg_temp.m07_uuid(r.source_id) ORDER BY r.source, r.source_id) AS nth
  FROM (SELECT 'app_records' AS source, "id" AS source_id, "data" AS d, "created_at", "updated_at"
          FROM "app_records" WHERE "model" = 'ClinicianSupervisionLog'
        UNION ALL
        SELECT 'clinician_supervision_logs', l."id"::text,
               jsonb_build_object('clinician', l."clinician_id", 'sessionDate', l."session_date", 'ragStatus', l."rag_status",
                                  'notes', l."notes", 'actionItems', l."action_items", 'supervisor', l."supervisor_id", 'createdBy', l."created_by"),
               l."created_at", l."created_at"
          FROM "clinician_supervision_logs" l) r;

WITH moved AS (
  INSERT INTO "supervisions" (
    "id", "clinician_id", "supervisor_id", "scheduled_date", "type", "rag_status", "rag_manual", "notes",
    "reflection_status", "reflection_text", "reflection_submitted_at", "legacy_fields", "created_by", "created_at", "updated_at")
  SELECT s.id, c."id", sv."id", p.day, p.type, p.rag, true, COALESCE(s.d->>'notes', ''),
         -- The text decides. Submitted without a text = the text was lost: still pending.
         CASE WHEN COALESCE(p.reflection, '') ~ '\S' THEN 'completed'
              WHEN COALESCE(s.d->>'reflectionSubmittedAt', '') <> '' OR p.type IN ('remote', 'reflection_incident') THEN 'pending' END,
         p.reflection, p.submitted_at,
         -- Every key without a column (_idMeta is a copy of the id that lib/model.ts adds), and every
         -- value that does not fit its column.
         (s.d - ARRAY['_id', '_idMeta', 'clinician', 'supervisor', 'createdBy', 'sessionDate', 'type', 'ragStatus', 'notes',
                      'reflection', 'reflectionSubmittedAt', 'createdAt', 'updatedAt'])
           || pg_temp.m07_keep(s.d, 'supervisor', sv."id" IS NOT NULL)
           || pg_temp.m07_keep(s.d, 'createdBy', cb."id" IS NOT NULL)
           || pg_temp.m07_keep(s.d, 'sessionDate', p.day IS NOT NULL)
           || pg_temp.m07_keep(s.d, 'type', p.type IS NOT NULL)
           || pg_temp.m07_keep(s.d, 'ragStatus', p.rag IS NOT NULL)
           || pg_temp.m07_keep(s.d, 'reflectionSubmittedAt', p.submitted_at IS NOT NULL),
         cb."id", COALESCE(pg_temp.m07_time(s.d->>'createdAt'), s."created_at", now()),
         COALESCE(pg_temp.m07_time(s.d->>'updatedAt'), s."updated_at", now())
    FROM _m07_sessions s
    JOIN "clinicians" c  ON c."id"  = pg_temp.m07_ref(s.d, 'clinician')
    LEFT JOIN "users" sv ON sv."id" = pg_temp.m07_ref(s.d, 'supervisor')
    LEFT JOIN "users" cb ON cb."id" = pg_temp.m07_ref(s.d, 'createdBy')
    CROSS JOIN LATERAL (
      SELECT pg_temp.m07_date(s.d->>'sessionDate') AS day,
             CASE WHEN s.d->>'type' IN ('monthly', 'remote', 'reflection_incident') THEN s.d->>'type' END AS type,
             CASE WHEN s.d->>'ragStatus' IN ('red', 'amber', 'green') THEN s.d->>'ragStatus' END AS rag,
             s.d->>'reflection' AS reflection,
             pg_temp.m07_time(s.d->>'reflectionSubmittedAt') AS submitted_at) p
   WHERE s.id IS NOT NULL AND s.nth = 1
  ON CONFLICT ("id") DO NOTHING
  RETURNING "id"),
-- Only what this run moved leaves its old place.
cleared AS (
  DELETE FROM "app_records" a USING moved m JOIN _m07_sessions s ON s.id = m."id" AND s.nth = 1
   WHERE s.source = 'app_records' AND a."model" = 'ClinicianSupervisionLog' AND a."id" = s.source_id)
DELETE FROM "clinician_supervision_logs" l USING moved m JOIN _m07_sessions s ON s.id = m."id" AND s.nth = 1
 WHERE s.source = 'clinician_supervision_logs' AND l."id" = m."id";

-- 12d. CPPE: from the clinician's JSON or, when nothing was entered there, from the unused column
-- clinicians.cppe_status. A clinician with nothing entered gets no row.
DROP TABLE IF EXISTS pg_temp._m07_cppe;
CREATE TEMP TABLE _m07_cppe ON COMMIT DROP AS
SELECT DISTINCT ON (r.id) r.*
  FROM (SELECT pg_temp.m07_uuid("id") AS id, 1 AS place, "id" AS source_id, "data"->'cppeStatus' AS d, "created_at", "updated_at"
          FROM "app_records" WHERE "model" = 'Clinician'
        UNION ALL
        SELECT "id", 2, "id"::text, "cppe_status", "created_at", "updated_at" FROM "clinicians") r
 WHERE r.id IS NOT NULL AND jsonb_typeof(r.d) = 'object' AND NOT pg_temp.m07_blank(r.d)
 ORDER BY r.id, r.place, r.source_id;

WITH moved AS (
  INSERT INTO "cppe_records" ("clinician_id", "enrolled", "exempt", "completed", "start_date", "legacy_fields", "created_at", "updated_at")
  SELECT c."id", COALESCE(s.d->>'enrolled', '') = 'true', COALESCE(s.d->>'exempt', '') = 'true', COALESCE(s.d->>'completed', '') = 'true',
         pg_temp.m07_date(s.d->>'startDate'),
         (s.d - ARRAY['enrolled', 'exempt', 'completed', 'startDate'])
           || pg_temp.m07_keep(s.d, 'enrolled',  jsonb_typeof(s.d->'enrolled')  = 'boolean')
           || pg_temp.m07_keep(s.d, 'exempt',    jsonb_typeof(s.d->'exempt')    = 'boolean')
           || pg_temp.m07_keep(s.d, 'completed', jsonb_typeof(s.d->'completed') = 'boolean')
           || pg_temp.m07_keep(s.d, 'startDate', pg_temp.m07_date(s.d->>'startDate') IS NOT NULL),
         COALESCE(s."created_at", now()), COALESCE(s."updated_at", now())
    FROM _m07_cppe s JOIN "clinicians" c ON c."id" = s.id
  ON CONFLICT ("clinician_id") DO NOTHING
  RETURNING "clinician_id")
UPDATE "app_records" a SET "data" = a."data" - 'cppeStatus'
  FROM moved m JOIN _m07_cppe s ON s.id = m."clinician_id" AND s.place = 1
 WHERE a."model" = 'Clinician' AND a."id" = s.source_id;
-- Where nothing was entered the key goes too: no row reads as the same empty status.
UPDATE "app_records" SET "data" = "data" - 'cppeStatus'
 WHERE "model" = 'Clinician' AND "data" ? 'cppeStatus' AND pg_temp.m07_blank("data"->'cppeStatus');
UPDATE "clinicians" c SET "cppe_status" = '{}'
 WHERE NOT pg_temp.m07_blank(c."cppe_status") AND EXISTS (SELECT 1 FROM "cppe_records" r WHERE r."clinician_id" = c."id")
   AND EXISTS (SELECT 1 FROM "training_app_records_legacy" l
                WHERE l."model" = 'clinicians.cppe_status' AND l."id" = c."id"::text AND l."data"->'cppeStatus' = c."cppe_status");

-- 12e. What needs a person. Numbers only, no names and no text. `prisma migrate deploy` does not print
-- these warnings: DEPLOYMENT.md has the same counts as queries.
DO $$
DECLARE n INTEGER;
BEGIN
  SELECT (SELECT count(*) FROM "app_records" WHERE "model" = 'ClinicianSupervisionLog') + (SELECT count(*) FROM "clinician_supervision_logs") INTO n;
  IF n > 0 THEN RAISE WARNING 'Module 07: % supervision records could not be moved and remain where they were', n; END IF;
  SELECT count(*) INTO n FROM "app_records" WHERE "model" = 'Clinician' AND "data" ? 'cppeStatus';
  IF n > 0 THEN RAISE WARNING 'Module 07: the CPPE status of % clinicians could not be moved and remains in app_records', n; END IF;
  SELECT count(*) INTO n FROM "supervisions" WHERE "reflection_status" <> 'completed'
     AND ("reflection_submitted_at" IS NOT NULL OR "legacy_fields" ? 'reflectionSubmittedAt');
  IF n > 0 THEN RAISE WARNING 'Module 07: % reflections were submitted but their text was never stored', n; END IF;
  SELECT count(*) INTO n FROM "cppe_records" WHERE "exempt" AND ("enrolled" OR "completed");
  IF n > 0 THEN RAISE WARNING 'Module 07: % clinicians are exempt from CPPE and also enrolled or completed', n; END IF;
END $$;
