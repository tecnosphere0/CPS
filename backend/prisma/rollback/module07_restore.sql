-- Module 07 (Training & Supervision): the way back, to a version from before it.
--
-- Run it with the application stopped, as one transaction, on staging first:
--   psql "$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -f prisma/rollback/module07_restore.sql
-- or `npx prisma db execute --schema prisma/schema.prisma --file prisma/rollback/module07_restore.sql`.
--
-- What it does:
--   1. puts every supervision log and CPPE status back where the older version reads it, from the copy the migration made
--      (training_app_records_legacy), unchanged;
--   2. moves the tables of Module 07 to the schema "module07_removed". NOTHING IS DELETED: records are kept for 7 years
--      (TRN 16), and what was entered after the release is only there;
--   3. takes the Module 07 migrations out of Prisma's list, so a later `npm run db:deploy` can apply them again.
--
-- What it cannot do: an older version has no place for what was entered after the release (statuses, forms, originals,
-- acknowledgements). A change made after the release to a moved record is not in the copy either. The counts at the end say
-- how much that is. It does nothing when Module 07 is not in the database.
DO $$
DECLARE
  t TEXT;
  n INTEGER;
  legacy CONSTANT TEXT := 'training_app_records_legacy';
BEGIN
  IF to_regclass(format('%I.%I', current_schema(), legacy)) IS NULL THEN
    RAISE NOTICE 'Module 07 is not in this database: nothing to restore';
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'module07_removed') THEN
    RAISE EXCEPTION 'The schema module07_removed is there already, from an earlier restore. Keep it under another name first';
  END IF;
  LOCK TABLE "app_records" IN SHARE ROW EXCLUSIVE MODE;

  -- 1. The records, as they were. One that an older version has written again since then is newer, and stays.
  INSERT INTO "app_records" ("model", "id", "data", "created_at", "updated_at")
  SELECT "model", "id", "data", "created_at", "updated_at" FROM "training_app_records_legacy" WHERE "model" = 'ClinicianSupervisionLog'
  ON CONFLICT ("model", "id") DO NOTHING;
  UPDATE "app_records" a SET "data" = a."data" || l."data"
    FROM "training_app_records_legacy" l
   WHERE l."model" = 'Clinician' AND a."model" = 'Clinician' AND a."id" = l."id" AND NOT a."data" ? 'cppeStatus';
  INSERT INTO "clinician_supervision_logs"
  SELECT (jsonb_populate_record(NULL::"clinician_supervision_logs", l."data")).* FROM "training_app_records_legacy" l WHERE l."model" = 'clinician_supervision_logs'
  ON CONFLICT ("id") DO NOTHING;
  UPDATE "clinicians" c SET "cppe_status" = l."data"->'cppeStatus'
    FROM "training_app_records_legacy" l WHERE l."model" = 'clinicians.cppe_status' AND l."id" = c."id"::text;

  SELECT count(*) INTO n FROM "supervisions" s WHERE NOT EXISTS (SELECT 1 FROM "training_app_records_legacy" l WHERE l."id" = s."id"::text);
  RAISE WARNING 'Module 07 restore: % sessions were entered after the release and are only in module07_removed', n;
  SELECT count(*) INTO n FROM "supervisions" s WHERE s."status" IS NOT NULL AND EXISTS (SELECT 1 FROM "training_app_records_legacy" l WHERE l."id" = s."id"::text);
  RAISE WARNING 'Module 07 restore: % moved sessions got a status after the release and are restored without it', n;

  -- 2. The tables, with their data, keys and locks.
  CREATE SCHEMA "module07_removed";
  FOREACH t IN ARRAY ARRAY['supervisions', 'supervision_documents', 'supervision_forms', 'supervision_missed_log', 'competencies', 'clinician_competencies',
    'competency_framework_requests', 'cppe_settings', 'cppe_records', 'mhra_alerts', 'mhra_acknowledgements', 'resources', 'resource_versions',
    'supervisor_calendar_sync', 'supervision_access_log', 'training_notices_sent', 'calendar_meetings', 'supervision_months_checked', legacy]
  LOOP
    EXECUTE format('ALTER TABLE IF EXISTS %I SET SCHEMA "module07_removed"', t);
  END LOOP;
  -- Their trigger functions go with them, because a later release makes its own.
  FOREACH t IN ARRAY ARRAY['training_refuse_locked', 'supervision_log_missed', 'supervision_status_changed', 'supervision_refuse_delete'] LOOP
    IF to_regproc(format('%I.%I', current_schema(), t)) IS NOT NULL THEN EXECUTE format('ALTER FUNCTION %I() SET SCHEMA "module07_removed"', t); END IF;
  END LOOP;

  -- 3. Prisma's list.
  IF to_regclass(format('%I.%I', current_schema(), '_prisma_migrations')) IS NOT NULL THEN
    DELETE FROM "_prisma_migrations" WHERE "migration_name" LIKE '%\_module07\_%';
  END IF;
END $$;
