-- Module 06 (Compliance Tracking) data model: CMP 01, 02, 04, 07, 08, 11, 12 (spec sections 6.1 and 6.2).
--
-- The catalogue and the clinicians' documents move out of the JSON store (app_records) into real
-- tables, so the documents hang off clinicians by a foreign key and are part of the GDPR export.
--
-- This file is the ONLY definition of these tables. `prisma migrate deploy` runs it, and
-- config/db.ts (ensureSchema) runs the same file on a database that has not had it yet, so it is
-- written to be safe to run twice. It runs as one implicit transaction: it applies fully or not at all.
--
-- Data safety: every app_records row that is moved is first copied, unchanged, to
-- compliance_app_records_legacy. No code reads that table. It holds personal data, so drop it once
-- the move has been checked.

-- Two servers that start at the same time: the second waits, and then finds the tables there.
SELECT pg_advisory_xact_lock(hashtext('cps-module06-migration'));

CREATE TEMP TABLE _m06_first_run ON COMMIT DROP AS
  SELECT to_regclass('public.compliance_catalogue') IS NULL AS yes;

-- Text that is not a date, a time or an id gives NULL; the original stays in the legacy copy.
-- A date keeps the calendar day it was written with: no time zone is applied.
CREATE OR REPLACE FUNCTION pg_temp.m06_date(v TEXT) RETURNS DATE LANGUAGE plpgsql AS $$
BEGIN RETURN CASE WHEN v ~ '^\d{4}-\d{2}-\d{2}' THEN left(v, 10)::date END;
EXCEPTION WHEN OTHERS THEN RETURN NULL; END $$;
CREATE OR REPLACE FUNCTION pg_temp.m06_time(v TEXT) RETURNS TIMESTAMPTZ LANGUAGE plpgsql AS $$
BEGIN RETURN NULLIF(v, '')::timestamptz;
EXCEPTION WHEN OTHERS THEN RETURN NULL; END $$;
CREATE OR REPLACE FUNCTION pg_temp.m06_uuid(v TEXT) RETURNS UUID LANGUAGE plpgsql AS $$
BEGIN RETURN NULLIF(v, '')::uuid;
EXCEPTION WHEN OTHERS THEN RETURN NULL; END $$;
CREATE OR REPLACE FUNCTION pg_temp.m06_int(v TEXT) RETURNS INTEGER LANGUAGE plpgsql AS $$
BEGIN RETURN NULLIF(v, '')::numeric::integer;
EXCEPTION WHEN OTHERS THEN RETURN NULL; END $$;

-- ── 1. The catalogue (CMP 01) ───────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "compliance_catalogue" (
  "id"                    UUID NOT NULL DEFAULT gen_random_uuid(),
  "name"                  TEXT NOT NULL,
  -- Other names the same document is known by, so a document stored under one still links here.
  "aliases"               TEXT[] NOT NULL DEFAULT '{}',
  "description"           TEXT NOT NULL DEFAULT '',
  "category"              TEXT NOT NULL DEFAULT 'other',
  -- The clinician types that must hold it. Empty = optional: never part of the percentage.
  "required_for"          TEXT[] NOT NULL DEFAULT '{}',
  "pre_start_required"    BOOLEAN NOT NULL DEFAULT false,
  -- NULL = CPS has not said yet (section 10 pt22, open).
  "expires"               BOOLEAN,
  "default_validity_days" INTEGER,
  "default_reminder_days" INTEGER,
  "reminder_days"         INTEGER[] NOT NULL DEFAULT '{30,14,7,0}',
  "display_order"         INTEGER NOT NULL DEFAULT 0,
  "active"                BOOLEAN NOT NULL DEFAULT true,
  "auto_send_on_booking"  BOOLEAN NOT NULL DEFAULT false,
  "clinician_can_upload"  BOOLEAN NOT NULL DEFAULT true,
  "visible_to_clinician"  BOOLEAN NOT NULL DEFAULT true,
  "template_file_url"     TEXT NOT NULL DEFAULT '',
  "template_file_name"    TEXT NOT NULL DEFAULT '',
  "notes"                 TEXT NOT NULL DEFAULT '',
  "created_by"            UUID,
  "updated_by"            UUID,
  "created_at"            TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"            TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "compliance_catalogue_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "compliance_catalogue_required_for_check" CHECK ("required_for" <@ ARRAY['technician','ip','pharmacist']),
  CONSTRAINT "compliance_catalogue_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION,
  CONSTRAINT "compliance_catalogue_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX IF NOT EXISTS "compliance_catalogue_name_key" ON "compliance_catalogue" (lower("name"));

-- ── 2. The clinicians' documents (CMP 02, CMP 12): the existing table, extended ─────────────────
ALTER TABLE "clinician_compliance_docs" ADD COLUMN IF NOT EXISTS "catalogue_id"      UUID;
-- Section 10 pt16: an imported entry with no file counts as compliant and is flagged.
ALTER TABLE "clinician_compliance_docs" ADD COLUMN IF NOT EXISTS "no_file_on_record" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "clinician_compliance_docs" ADD COLUMN IF NOT EXISTS "updated_at"        TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP;
CREATE INDEX IF NOT EXISTS "idx_ccd_catalogue" ON "clinician_compliance_docs" ("catalogue_id");
-- The column had no rule so far. A status that is not one of the five is not guessed at: with a file the
-- document is reviewed (again), without one it is missing.
UPDATE "clinician_compliance_docs" SET "status" = lower(btrim("status"))
 WHERE "status" <> lower(btrim("status")) AND lower(btrim("status")) IN ('missing','uploaded','approved','rejected','expired');
UPDATE "clinician_compliance_docs" SET "status" = CASE WHEN COALESCE("file_url", '') <> '' THEN 'uploaded' ELSE 'missing' END
 WHERE "status" IS NULL OR "status" NOT IN ('missing','uploaded','approved','rejected','expired');
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clinician_compliance_docs_catalogue_id_fkey') THEN
    ALTER TABLE "clinician_compliance_docs" ADD CONSTRAINT "clinician_compliance_docs_catalogue_id_fkey"
      FOREIGN KEY ("catalogue_id") REFERENCES "compliance_catalogue"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.clinician_compliance_docs'::regclass
                    AND contype = 'c' AND pg_get_constraintdef(oid) ~ '\mstatus\M') THEN
    ALTER TABLE "clinician_compliance_docs" ADD CONSTRAINT "clinician_compliance_docs_status_check"
      CHECK ("status" IN ('missing','uploaded','approved','rejected','expired'));
  END IF;
END $$;

-- ── 3. Certificates under Mandatory Training (CMP 04) ───────────────────────────────────────────
-- Each has its own file and expiry and, since every upload is reviewed (CMP 02), its own review.
CREATE TABLE IF NOT EXISTS "compliance_certificates" (
  "id"                UUID NOT NULL DEFAULT gen_random_uuid(),
  "document_id"       UUID NOT NULL,
  "name"              TEXT NOT NULL,
  "status"            TEXT NOT NULL DEFAULT 'uploaded',
  "file_url"          TEXT,
  "file_name"         TEXT,
  "storage_path"      TEXT,
  "bucket"            TEXT,
  "expiry_date"       DATE,
  "no_file_on_record" BOOLEAN NOT NULL DEFAULT false,
  "uploaded_by"       TEXT,
  "uploaded_at"       TIMESTAMPTZ(6),
  "approved_by"       UUID,
  "approved_at"       TIMESTAMPTZ(6),
  "rejected_by"       UUID,
  "rejected_at"       TIMESTAMPTZ(6),
  "reject_reason"     TEXT,
  "created_at"        TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"        TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "compliance_certificates_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "compliance_certificates_status_check" CHECK ("status" IN ('uploaded','approved','rejected','expired')),
  CONSTRAINT "compliance_certificates_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "clinician_compliance_docs"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "compliance_certificates_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
  CONSTRAINT "compliance_certificates_rejected_by_fkey" FOREIGN KEY ("rejected_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
);
CREATE INDEX IF NOT EXISTS "idx_compliance_certificates_document" ON "compliance_certificates" ("document_id");
CREATE INDEX IF NOT EXISTS "idx_compliance_certificates_expiry"   ON "compliance_certificates" ("expiry_date");

-- ── 4. Reminders sent (CMP 07, CMP 08) ──────────────────────────────────────────────────────────
-- reminder_point is the number of days to expiry the message was for: 30, 14, 7, 0, then -1, -2 ...
-- for the daily ones after expiry. With the expiry date in the key, each point is sent once for one
-- expiry, and a renewed document (a new date) starts again.
CREATE TABLE IF NOT EXISTS "compliance_reminders_sent" (
  "id"             UUID NOT NULL DEFAULT gen_random_uuid(),
  "document_id"    UUID NOT NULL,
  "audience"       TEXT NOT NULL DEFAULT 'clinician',
  "reminder_point" INTEGER NOT NULL,
  "expiry_date"    DATE NOT NULL,
  "sent_on"        DATE NOT NULL,
  "created_at"     TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "compliance_reminders_sent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "compliance_reminders_sent_audience_check" CHECK ("audience" IN ('clinician','management')),
  CONSTRAINT "compliance_reminders_sent_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "clinician_compliance_docs"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX IF NOT EXISTS "compliance_reminders_sent_once_key"
  ON "compliance_reminders_sent" ("document_id", "audience", "expiry_date", "reminder_point");

-- ── 5. File access log (CMP 11) ─────────────────────────────────────────────────────────────────
-- The names are copied in, so an entry still says what was opened after the document is deleted.
CREATE TABLE IF NOT EXISTS "compliance_file_access_log" (
  "id"             UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id"        UUID NOT NULL,
  "document_id"    UUID,
  "certificate_id" UUID,
  "clinician_id"   UUID,
  "doc_name"       TEXT NOT NULL,
  "file_name"      TEXT,
  "action"         TEXT NOT NULL DEFAULT 'open',
  "accessed_at"    TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "compliance_file_access_log_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "compliance_file_access_log_action_check" CHECK ("action" IN ('open','download')),
  CONSTRAINT "compliance_file_access_log_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
  CONSTRAINT "compliance_file_access_log_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "clinician_compliance_docs"("id") ON DELETE SET NULL ON UPDATE NO ACTION,
  CONSTRAINT "compliance_file_access_log_certificate_id_fkey" FOREIGN KEY ("certificate_id") REFERENCES "compliance_certificates"("id") ON DELETE SET NULL ON UPDATE NO ACTION,
  CONSTRAINT "compliance_file_access_log_clinician_id_fkey" FOREIGN KEY ("clinician_id") REFERENCES "clinicians"("id") ON DELETE SET NULL ON UPDATE NO ACTION
);
CREATE INDEX IF NOT EXISTS "idx_compliance_file_access_document" ON "compliance_file_access_log" ("document_id");
CREATE INDEX IF NOT EXISTS "idx_compliance_file_access_user"     ON "compliance_file_access_log" ("user_id", "accessed_at");

-- ── 6. Move the data out of app_records ─────────────────────────────────────────────────────────
-- app_records is created by ensureSchema, not by a migration, so a new database may not have it yet.
CREATE TABLE IF NOT EXISTS "app_records" (
  "model" TEXT NOT NULL, "id" TEXT NOT NULL, "data" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ DEFAULT NOW(), "updated_at" TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY ("model", "id")
);
CREATE TABLE IF NOT EXISTS "compliance_app_records_legacy" (
  "model" TEXT NOT NULL, "id" TEXT NOT NULL, "data" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ(6), "updated_at" TIMESTAMPTZ(6),
  "moved_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "compliance_app_records_legacy_pkey" PRIMARY KEY ("model", "id")
);
INSERT INTO "compliance_app_records_legacy" ("model", "id", "data", "created_at", "updated_at")
SELECT "model", "id", "data", "created_at", "updated_at" FROM "app_records"
 WHERE "model" IN ('ComplianceDocument', 'ClinicianComplianceDoc')
ON CONFLICT DO NOTHING;

-- 6a. The catalogue. The ids are kept: document groups and uploads point at them. Every existing
-- entry starts as optional. A repeated name gets a number, since a name is now unique.
INSERT INTO "compliance_catalogue" (
  "id", "name", "description", "category", "expires", "default_validity_days", "default_reminder_days",
  "reminder_days", "display_order", "active", "auto_send_on_booking", "clinician_can_upload",
  "visible_to_clinician", "template_file_url", "template_file_name", "notes",
  "created_by", "updated_by", "created_at", "updated_at")
SELECT s.uid, s.name || CASE WHEN s.n > 1 THEN ' (' || s.n || ')' ELSE '' END,
       COALESCE(d->>'description', ''), COALESCE(NULLIF(d->>'category', ''), 'other'),
       (d->>'expirable') = 'true', pg_temp.m06_int(d->>'defaultExpiryDays'), pg_temp.m06_int(d->>'defaultReminderDays'),
       CASE WHEN jsonb_typeof(d->'reminderDays') = 'array'
            THEN ARRAY(SELECT x FROM (SELECT pg_temp.m06_int(e) AS x, o FROM jsonb_array_elements_text(d->'reminderDays') WITH ORDINALITY t(e, o)) q WHERE x IS NOT NULL ORDER BY o)
            ELSE '{30,14,7,0}' END,
       COALESCE(pg_temp.m06_int(d->>'displayOrder'), 0), COALESCE(d->>'active', 'true') = 'true',
       COALESCE(d->>'autoSendOnBooking', 'false') = 'true', COALESCE(d->>'clinicianCanUpload', 'true') = 'true',
       COALESCE(d->>'visibleToClinician', 'true') = 'true',
       COALESCE(d->>'templateFileUrl', ''), COALESCE(d->>'templateFileName', ''), COALESCE(d->>'notes', ''),
       cu.id, uu.id, COALESCE(pg_temp.m06_time(d->>'createdAt'), s.created_at, now()),
       COALESCE(pg_temp.m06_time(d->>'updatedAt'), s.updated_at, now())
  FROM (SELECT pg_temp.m06_uuid(id) AS uid, data AS d, created_at, updated_at,
               COALESCE(NULLIF(btrim(data->>'name'), ''), 'Unnamed document') AS name,
               row_number() OVER (PARTITION BY lower(COALESCE(NULLIF(btrim(data->>'name'), ''), 'Unnamed document')) ORDER BY created_at, id) AS n
          FROM "app_records" WHERE "model" = 'ComplianceDocument') s
  LEFT JOIN "users" cu ON cu.id::text = d->>'createdBy'
  LEFT JOIN "users" uu ON uu.id::text = d->>'updatedBy'
 WHERE s.uid IS NOT NULL
ON CONFLICT DO NOTHING;

-- 6b. The 10 documents of Appendix A Module 06, required for every clinician type and before the
-- start (section 10 pt3). Five are already in the catalogue under a longer name: that entry becomes
-- the document (same id, old name kept as an alias). Its "expires" setting stays, because the client
-- Documents tab uses it; whether each document expires, and for how long, is open (pt22).
CREATE TEMP TABLE _m06_spec ON COMMIT DROP AS
SELECT * FROM (VALUES
  (1,  'DPA',                  'other',     ARRAY['Signed Data Protection Statement']),
  (2,  'NDA',                  'other',     ARRAY['Signed Non-Disclosure Agreement']),
  (3,  'Confidentiality',      'other',     ARRAY['Signed Confidentiality Statement']),
  (4,  'Passport',             'identity',  ARRAY[]::text[]),
  (5,  'Indemnity',            'insurance', ARRAY['Indemnity Insurance Certificate']),
  (6,  'DBS',                  'dbs',       ARRAY['DBS Check/Update Service']),
  (7,  'Mandatory Training',   'training',  ARRAY[]::text[]),
  (8,  'GPhC',                 'clinical',  ARRAY[]::text[]),
  (9,  'CCG NMP',              'clinical',  ARRAY[]::text[]),
  (10, 'Prescribing Policies', 'clinical',  ARRAY[]::text[])
) AS t(ord, name, category, aliases)
WHERE (SELECT yes FROM _m06_first_run);

UPDATE "compliance_catalogue" c SET "name" = s.name
  FROM _m06_spec s
 WHERE lower(c.name) = lower(s.aliases[1])
   AND NOT EXISTS (SELECT 1 FROM "compliance_catalogue" x WHERE lower(x.name) = lower(s.name));
INSERT INTO "compliance_catalogue" ("name", "display_order")
SELECT s.name, s.ord FROM _m06_spec s
 WHERE NOT EXISTS (SELECT 1 FROM "compliance_catalogue" x WHERE lower(x.name) = lower(s.name));
UPDATE "compliance_catalogue" c
   SET "name" = s.name, "category" = s.category, "active" = true, "aliases" = s.aliases,
       "required_for" = '{technician,ip,pharmacist}', "pre_start_required" = true, "default_validity_days" = NULL
  FROM _m06_spec s WHERE lower(c.name) = lower(s.name);

-- 6c. A document needs its clinician in the clinicians table. Clinicians that are only in
-- app_records get their row; one that has a row without its user account gets the link, because the
-- GDPR export finds a person's clinician record by the account.
CREATE TEMP TABLE _m06_clinicians ON COMMIT DROP AS
SELECT pg_temp.m06_uuid(a.id) AS id, a.data AS d, u.id AS user_id, ol.id AS ops_lead_id, sv.id AS supervisor_id,
       row_number() OVER (PARTITION BY u.id ORDER BY a.created_at, a.id) AS nth_of_user
  FROM "app_records" a
  LEFT JOIN "users" u  ON u.id::text  = a.data->>'user'
  LEFT JOIN "users" ol ON ol.id::text = a.data->>'opsLead'
  LEFT JOIN "users" sv ON sv.id::text = a.data->>'supervisor'
 WHERE a.model = 'Clinician' AND pg_temp.m06_uuid(a.id) IS NOT NULL;
UPDATE _m06_clinicians m SET user_id = NULL
 WHERE m.nth_of_user > 1 OR EXISTS (SELECT 1 FROM "clinicians" c WHERE c.user_id = m.user_id AND c.id <> m.id);
UPDATE "clinicians" c SET "user_id" = m.user_id
  FROM _m06_clinicians m WHERE c.id = m.id AND c.user_id IS NULL AND m.user_id IS NOT NULL;
INSERT INTO "clinicians" ("id", "full_name", "email", "clinician_type", "contract_type", "smartcard",
                          "start_date", "end_date", "is_active", "user_id", "ops_lead_id", "supervisor_id")
SELECT m.id, COALESCE(d->>'fullName', ''), COALESCE(d->>'email', ''), COALESCE(d->>'clinicianType', ''),
       COALESCE(d->>'contractType', ''), COALESCE(d->>'smartCard', ''),
       pg_temp.m06_date(d->>'startDate'), pg_temp.m06_date(d->>'endDate'),
       COALESCE(d->>'isActive', 'true') = 'true', m.user_id, m.ops_lead_id, m.supervisor_id
  FROM _m06_clinicians m
ON CONFLICT ("id") DO NOTHING;

-- 6d. The clinicians' documents.
INSERT INTO "clinician_compliance_docs" (
  "id", "clinician_id", "doc_name", "doc_key", "status", "file_url", "file_name",
  "storage_path", "bucket", "expiry_date", "mandatory", "no_file_on_record", "uploaded_by", "uploaded_at",
  "approved_by", "approved_at", "rejected_by", "rejected_at", "reject_reason", "notes", "created_at", "updated_at")
SELECT s.uid, c.id, COALESCE(d->>'docName', ''), COALESCE(d->>'docKey', ''), s.status,
       d->>'fileUrl', d->>'fileName', d->>'storagePath', d->>'bucket',
       pg_temp.m06_date(d->>'expiryDate'), COALESCE(d->>'mandatory', 'true') = 'true',
       s.status = 'approved' AND COALESCE(d->>'fileUrl', '') = '',
       d->>'uploadedBy', pg_temp.m06_time(d->>'uploadedAt'),
       ap.id, pg_temp.m06_time(d->>'approvedAt'), rj.id, pg_temp.m06_time(d->>'rejectedAt'),
       d->>'rejectReason', d->>'notes', COALESCE(pg_temp.m06_time(d->>'createdAt'), s.created_at, now()),
       COALESCE(pg_temp.m06_time(d->>'updatedAt'), s.updated_at, now())
  FROM (SELECT pg_temp.m06_uuid(id) AS uid, data AS d, created_at, updated_at,
               CASE WHEN data->>'status' IN ('missing','uploaded','approved','rejected','expired')
                    THEN data->>'status' WHEN COALESCE(data->>'fileUrl', '') <> '' THEN 'uploaded' ELSE 'missing' END AS status
          FROM "app_records" WHERE "model" = 'ClinicianComplianceDoc') s
  JOIN "clinicians" c ON c.id::text = d->>'clinician'
  LEFT JOIN "users" ap ON ap.id::text = d->>'approvedBy'
  LEFT JOIN "users" rj ON rj.id::text = d->>'rejectedBy'
 WHERE s.uid IS NOT NULL
ON CONFLICT ("id") DO NOTHING;

-- 6e. Each document is linked to its catalogue entry by key, name or alias. One with no key takes the
-- entry's id as its key, which is how the group and pre-start screens look a document up.
UPDATE "clinician_compliance_docs" t
   SET "catalogue_id" = m.catalogue_id, "doc_key" = COALESCE(NULLIF(t.doc_key, ''), m.catalogue_id::text)
  FROM (SELECT DISTINCT ON (x.id) x.id, k.id AS catalogue_id
          FROM "clinician_compliance_docs" x
          JOIN "compliance_catalogue" k
            ON k.id::text = x.doc_key OR lower(k.name) = lower(btrim(x.doc_name))
            OR lower(btrim(x.doc_name)) IN (SELECT lower(a) FROM unnest(k.aliases) a)
         WHERE x.catalogue_id IS NULL
         ORDER BY x.id, (k.id::text = x.doc_key) DESC NULLS LAST, (lower(k.name) = lower(btrim(x.doc_name))) DESC) m
 WHERE t.id = m.id;

-- 6f. What was moved leaves app_records. A row that could not be moved (no such clinician, or an id
-- that is not a UUID) stays where it is, as well as in the legacy copy, and is reported here.
DELETE FROM "app_records" a USING "compliance_catalogue" c      WHERE a.model = 'ComplianceDocument'     AND a.id = c.id::text;
DELETE FROM "app_records" a USING "clinician_compliance_docs" c WHERE a.model = 'ClinicianComplianceDoc' AND a.id = c.id::text;
DO $$
DECLARE n INTEGER;
BEGIN
  SELECT count(*) INTO n FROM "app_records" WHERE "model" IN ('ComplianceDocument', 'ClinicianComplianceDoc');
  IF n > 0 THEN RAISE WARNING 'Module 06: % compliance rows could not be moved and remain in app_records', n; END IF;
END $$;
