import fs from "fs";
import request from "supertest";
import pkg from "pg";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { ensureDataModels, query } from "../config/db.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import { leaveModule } from "../lib/leaveModule.js";
import { coverSearch } from "../lib/clinicianCover.js";
import Clinician from "../models/Clinician.js";
import ClinicianSupervisionLog from "../models/ClinicianSupervisionLog.js";

/**
 * Module 07 / Step 1 — training and supervision data model (TRN 01 to TRN 12, TRN 16), and the move of
 * supervision logs and CPPE out of app_records (spec section 6.3). Test data only.
 */
const MIGRATION = "prisma/migrations/20261227000000_module07_training_data_model/migration.sql";
const RESTORE = "prisma/rollback/module07_restore.sql";
const LATER = ["20261228000000_module07_supervision_rules", "20261229000000_module07_calendar_and_auto_confirm", "20261230000000_module07_calendar_bookings_and_locks"]
  .map((name) => `prisma/migrations/${name}/migration.sql`);
const TABLES = [
  "supervisions", "supervision_documents", "supervision_forms", "supervision_missed_log", "competencies",
  "clinician_competencies", "competency_framework_requests", "cppe_settings", "cppe_records", "mhra_alerts",
  "mhra_acknowledgements", "resources", "resource_versions", "supervisor_calendar_sync", "supervision_access_log",
  "training_notices_sent", "training_app_records_legacy",
];
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const Log = ClinicianSupervisionLog as any;
const login = async (email: string) =>
  (await request(app).post("/api/auth/login").send({ email, password: process.env.TEST_PASSWORD })).body.token;
const newClinician = async (extra: any = {}) =>
  String((await (Clinician as any).create({ fullName: "Training Clin", clinicianType: "IP", ...extra }))._id);

describe("Module 07 / Step 1 — training data model", () => {
  let sa = "";

  beforeAll(async () => {
    await setupTestDb();
    sa = await login("superadmin@coreprescribing.co.uk");
  });
  afterAll(async () => { await prisma.$disconnect(); });

  // The tables are removed, old records put back, and the file run, inside one transaction that is rolled
  // back, so the rest of the suite never sees it.
  describe.each(["UTC", "Europe/London"])("migration, with the database in %s", (zone) => {
    const client = new pkg.Client({ connectionString: process.env.TEST_DATABASE_URL });
    const sql = fs.readFileSync(MIGRATION, "utf8");
    const warnings: string[] = [];
    const rows = async (text: string, params: any[] = []) => (await client.query(text, params)).rows;
    const put = (model: string, key: string, data: any) =>
      client.query(`INSERT INTO app_records (model, id, data) VALUES ($1, $2, $3)`, [model, key, JSON.stringify(data)]);
    const session = async (n: number) =>
      (await rows(`SELECT *, scheduled_date::text AS day FROM supervisions WHERE id = $1`, [id(n)]))[0];
    const cppeOf = async (n: number) =>
      (await rows(`SELECT *, start_date::text AS start FROM cppe_records WHERE clinician_id = $1`, [id(n)]))[0];

    const actionItems = [{ text: "Submit notes", dueDate: "2026-06-01", done: true }];
    const modules = [{ name: "Module A", status: "done", completedAt: "2026-05-01" }];
    const blank = { enrolled: false, exempt: false, completed: false, startDate: null, enrolledAt: null, completedAt: null, progressPct: 0, modules: [], notes: "" };
    const cppe = { ...blank, enrolled: true, startDate: "2026-06-30T23:30:00.000Z", enrolledAt: "2026-06-30", progressPct: 40, modules, notes: "On course", mentorEmail: "mentor@test.local" };
    const log = (extra: any) => ({ clinician: id(10), sessionDate: "2026-05-04", ragStatus: "green", notes: "", actionItems: [], ...extra });
    let user = "";
    const old: Record<string, any> = {};

    beforeAll(async () => {
      client.on("notice", (n: any) => { if (n.severity === "WARNING") warnings.push(n.message); });
      await client.connect();
      await client.query("BEGIN");
      await client.query(`SET LOCAL TIME ZONE '${zone}'`);
      await client.query(`DROP TABLE ${TABLES.join(", ")} CASCADE; DELETE FROM app_records; DELETE FROM clinician_supervision_logs;`);
      user = (await rows(`SELECT id FROM users WHERE role = 'finance'`))[0].id;

      await put("Clinician", id(10), { fullName: "Only In Records", clinicianType: "IP", user, cppeStatus: cppe });
      await put("Clinician", id(11), { fullName: "Contradicts", cppeStatus: { ...blank, exempt: true, enrolled: true, completed: "yes", startDate: "soon" } });
      await put("Clinician", id(12), { fullName: "Nothing Entered", cppeStatus: blank });
      await put("Clinician", id(13), { fullName: "In The Column", cppeStatus: blank });
      await client.query(`INSERT INTO clinicians (id, full_name, cppe_status) VALUES ($1, 'In The Column', '{"exempt":true}'), ($2, 'Records Win', '{"exempt":true}')`, [id(13), id(14)]);
      await put("Clinician", id(14), { fullName: "Records Win", cppeStatus: { ...blank, completed: true } });

      Object.assign(old, {
        [id(20)]: log({ sessionDate: "2026-03-28T23:30:00.000Z", ragStatus: "red", notes: "  Concerns \n", actionItems, supervisor: user, createdBy: user, customKey: { a: 1 }, createdAt: "2026-03-29T08:00:00.000Z" }),
        [id(21)]: log({ sessionDate: "2026-06-30T23:30:00.000Z", type: "remote", reflection: "What I learned", reflectionSubmittedAt: "2026-07-02T09:00:00.123Z" }),
        [id(22)]: log({ type: "remote", reflection: "", reflectionSubmittedAt: "2026-07-02T09:00:00.000Z" }),
        [id(23)]: log({ sessionDate: "next week", type: "telephone", ragStatus: "Purple", supervisor: "Dr Free Text", reflectionSubmittedAt: "yesterday" }),
        [id(24)]: log({ supervisor: { _id: user, email: "x@test.local" }, reflection: "No time stored" }),
        [id(25)]: log({ clinician: id(99) }),
        [id(26)]: log({ sessionDate: "2026-05-04 to 2026-05-08" }),
        "not-a-uuid": log({ notes: "Bad id" }),
      });
      for (const [key, data] of Object.entries(old)) await put("ClinicianSupervisionLog", key, data);
      await client.query(
        `INSERT INTO clinician_supervision_logs (id, clinician_id, session_date, rag_status, notes, action_items)
         VALUES ($1, $3, '2026-02-01', 'amber', 'From the table', '[{"text":"T"}]'), ($2, $3, '2026-02-02', 'red', 'Older copy', '[]')`,
        [id(30), id(20), id(13)]);
      await client.query(sql);
    });
    afterAll(async () => { await client.query("ROLLBACK"); await client.end(); });

    it("keeps an exact copy of every old record", async () => {
      const copy = await rows(`SELECT id, data FROM training_app_records_legacy WHERE model = 'ClinicianSupervisionLog'`);
      expect(Object.fromEntries(copy.map((r) => [r.id, r.data]))).toEqual(old);
      expect(await rows(`SELECT model, count(*)::int AS n FROM training_app_records_legacy GROUP BY 1 ORDER BY model COLLATE "C"`)).toEqual([
        { model: "Clinician", n: 5 }, { model: "ClinicianSupervisionLog", n: 8 },
        { model: "clinician_supervision_logs", n: 2 }, { model: "clinicians.cppe_status", n: 2 },
      ]);
      expect((await rows(`SELECT data FROM training_app_records_legacy WHERE model = 'Clinician' AND id = $1`, [id(10)]))[0].data).toEqual({ cppeStatus: cppe });
    });

    it("moves a session with its id, day, colour, notes and action items, and does not guess the rest", async () => {
      const s = await session(20);
      expect(s).toMatchObject({
        clinician_id: id(10), supervisor_id: user, created_by: user, day: "2026-03-28", rag_status: "red", rag_manual: true,
        notes: "  Concerns \n", type: null, status: null, reflection_status: null, legacy_fields: { actionItems, customKey: { a: 1 } },
      });
      expect(s.created_at.toISOString()).toBe("2026-03-29T08:00:00.000Z");
      // An old red meant "significant concerns", so it is not a missed session.
      expect(await rows(`SELECT * FROM supervision_missed_log`)).toEqual([]);
    });

    it("keeps the reflection, and never calls one without a text completed", async () => {
      const done = await session(21);
      expect(done).toMatchObject({ day: "2026-06-30", type: "remote", reflection_status: "completed", reflection_text: "What I learned" });
      expect(done.reflection_submitted_at.toISOString()).toBe("2026-07-02T09:00:00.123Z");
      expect(await session(24)).toMatchObject({ reflection_status: "completed", reflection_text: "No time stored", reflection_submitted_at: null, supervisor_id: user });
      const lost = await session(22);
      expect(lost.reflection_status).toBe("pending");
      expect(lost.reflection_submitted_at.toISOString()).toBe("2026-07-02T09:00:00.000Z");
    });

    it("keeps a value its column cannot hold, as it was entered", async () => {
      expect(await session(23)).toMatchObject({
        day: null, type: null, rag_status: null, supervisor_id: null, reflection_submitted_at: null,
        legacy_fields: { sessionDate: "next week", type: "telephone", ragStatus: "Purple", supervisor: "Dr Free Text", reflectionSubmittedAt: "yesterday" },
      });
      expect(await session(26)).toMatchObject({ day: null, legacy_fields: { sessionDate: "2026-05-04 to 2026-05-08" } });
    });

    it("moves the rows of the old table too, and an id that is in both places once", async () => {
      expect(await session(30)).toMatchObject({ clinician_id: id(13), day: "2026-02-01", rag_status: "amber", notes: "From the table", legacy_fields: { actionItems: [{ text: "T" }] } });
      expect(await rows(`SELECT id FROM clinician_supervision_logs`)).toEqual([{ id: id(20) }]);
    });

    it("leaves a record it cannot move where it was, and says how many", async () => {
      expect(await rows(`SELECT id FROM app_records WHERE model = 'ClinicianSupervisionLog' ORDER BY id`)).toEqual([{ id: id(25) }, { id: "not-a-uuid" }]);
      expect(warnings).toEqual([
        expect.stringContaining("3 supervision records could not be moved"),
        expect.stringContaining("2 reflections were submitted but their text was never stored"),
        expect.stringContaining("1 clinicians are exempt from CPPE and also enrolled or completed"),
      ]);
    });

    it("moves CPPE with its modules and other fields, and creates the missing clinicians row", async () => {
      expect((await rows(`SELECT full_name, user_id FROM clinicians WHERE id = $1`, [id(10)]))[0]).toEqual({ full_name: "Only In Records", user_id: user });
      const { enrolled, exempt, completed, startDate, ...rest } = cppe;
      expect(await cppeOf(10)).toMatchObject({ enrolled, exempt, completed, start: "2026-06-30", max_days: null, course_months: null, days_used_before: null });
      expect((await cppeOf(10)).legacy_fields).toEqual(rest);
      expect(await cppeOf(11)).toMatchObject({ enrolled: true, exempt: true, completed: false, start: null, legacy_fields: { completed: "yes", startDate: "soon" } });
      expect(await cppeOf(12)).toBeUndefined();
      expect(await cppeOf(13)).toMatchObject({ exempt: true });
      expect(await cppeOf(14)).toMatchObject({ exempt: false, completed: true });
      expect(await rows(`SELECT id FROM app_records WHERE model = 'Clinician' AND data ? 'cppeStatus'`)).toEqual([]);
      expect(await rows(`SELECT id FROM clinicians WHERE cppe_status::text <> '{}'`)).toEqual([]);
    });

    it("changes nothing when it runs again, and does not touch a record an old server writes meanwhile", async () => {
      const snapshot = async () => [
        await rows(`SELECT * FROM supervisions ORDER BY id`), await rows(`SELECT * FROM cppe_records ORDER BY clinician_id`),
        await rows(`SELECT * FROM training_app_records_legacy ORDER BY model, id`), await rows(`SELECT * FROM cppe_settings`),
      ];
      await client.query(`UPDATE cppe_settings SET max_days = 30`);
      const before = await snapshot();
      await client.query(sql);
      expect(await snapshot()).toEqual(before);

      await put("ClinicianSupervisionLog", id(21), log({ notes: "Written later" }));
      await client.query(`UPDATE app_records SET data = data || '{"cppeStatus":{"enrolled":true,"notes":"Written later"}}' WHERE id = $1`, [id(14)]);
      await client.query(sql);
      expect((await snapshot()).slice(0, 2)).toEqual(before.slice(0, 2));
      expect(await rows(`SELECT data->>'notes' AS notes FROM app_records WHERE id = $1`, [id(21)])).toEqual([{ notes: "Written later" }]);
      expect(await rows(`SELECT data->'cppeStatus'->>'notes' AS notes FROM app_records WHERE id = $1`, [id(14)])).toEqual([{ notes: "Written later" }]);
    });
  });

  // Rolled back as well: what is moved away here is back afterwards.
  describe("the way back (prisma/rollback)", () => {
    it("REGRESSION: puts every old record back as it was, keeps the new tables with their data, and lets the release be applied again", async () => {
      const client = new pkg.Client({ connectionString: process.env.TEST_DATABASE_URL });
      const warnings: string[] = [];
      const rows = async (text: string, params: any[] = []) => (await client.query(text, params)).rows;
      const old = async () => [
        await rows(`SELECT model, id, data FROM app_records WHERE model IN ('Clinician','ClinicianSupervisionLog') ORDER BY model, id`),
        await rows(`SELECT * FROM clinician_supervision_logs ORDER BY id`), await rows(`SELECT id, cppe_status FROM clinicians ORDER BY id`),
      ];
      client.on("notice", (n: any) => { if (n.severity === "WARNING") warnings.push(n.message); });
      await client.connect();
      try {
        await client.query(`BEGIN; DROP TABLE ${[...TABLES, "calendar_meetings", "supervision_months_checked"].join(", ")} CASCADE; DELETE FROM app_records; DELETE FROM clinician_supervision_logs;
          CREATE TABLE IF NOT EXISTS _prisma_migrations (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, migration_name TEXT NOT NULL);`);
        const put = (model: string, key: string, data: any) => client.query(`INSERT INTO app_records (model, id, data) VALUES ($1, $2, $3)`, [model, key, JSON.stringify(data)]);
        await put("Clinician", id(40), { fullName: "Goes back", cppeStatus: { enrolled: true, startDate: "2026-06-30T23:30:00.000Z", mentorEmail: "mentor@test.local" } });
        await put("Clinician", id(41), { fullName: "No CPPE" });
        await put("ClinicianSupervisionLog", id(42), { clinician: id(40), sessionDate: "2026-03-28T23:30:00.000Z", ragStatus: "red", notes: "  Concerns ", actionItems: [{ text: "T" }] });
        await put("ClinicianSupervisionLog", "not-a-uuid", { clinician: id(40), notes: "Could not be moved" });
        await client.query(`INSERT INTO clinicians (id, full_name, cppe_status) VALUES ($1, 'In the column', '{"exempt":true}')`, [id(43)]);
        await client.query(`INSERT INTO clinician_supervision_logs (id, clinician_id, session_date, rag_status, notes, action_items) VALUES ($1, $2, '2026-02-01', 'amber', 'Table', '[]')`, [id(44), id(43)]);
        const before = await old();

        for (const file of [MIGRATION, ...LATER]) await client.query(fs.readFileSync(file, "utf8"));
        expect(await rows(`SELECT count(*)::int AS n FROM supervisions`)).toEqual([{ n: 2 }]);
        expect(await old()).not.toEqual(before);
        // Work after the release: a new session with its form, and a status for a moved one.
        await client.query(`INSERT INTO supervisions (id, clinician_id, scheduled_date, type, status, rag_status) VALUES ('${id(45)}', '${id(40)}', '2026-12-29', 'monthly', 'attended', 'green');
          INSERT INTO supervision_forms (supervision_id, clinical_cases) VALUES ('${id(45)}', 'Case');
          UPDATE supervisions SET type = 'monthly', status = 'attended', rag_status = 'green' WHERE id = '${id(42)}';`);

        const moved = await rows(`SELECT * FROM supervisions ORDER BY id`);
        warnings.length = 0;
        await client.query(fs.readFileSync(RESTORE, "utf8"));
        // Apart from the clinicians rows the first migration added for those who were only in app_records.
        const after = await old();
        expect([after[0], after[1]]).toEqual([before[0], before[1]]);
        expect(after[2].filter((c: any) => ![id(40), id(41)].includes(c.id))).toEqual(before[2]);
        expect(warnings).toEqual([expect.stringContaining("1 sessions were entered after the release"), expect.stringContaining("1 moved sessions got a status after the release")]);
        expect(await rows(`SELECT * FROM module07_removed.supervisions ORDER BY id`)).toEqual(moved);
        expect(await rows(`SELECT clinical_cases FROM module07_removed.supervision_forms`)).toEqual([{ clinical_cases: "Case" }]);
        expect(await rows(`SELECT to_regclass('public.supervisions') AS t, (SELECT count(*)::int FROM _prisma_migrations WHERE migration_name LIKE '%module07%') AS n`)).toEqual([{ t: null, n: 0 }]);

        await client.query(fs.readFileSync(RESTORE, "utf8")); // again: nothing to do
        for (const file of [MIGRATION, ...LATER]) await client.query(fs.readFileSync(file, "utf8")); // and the release once more
        expect(await rows(`SELECT count(*)::int AS n FROM supervisions`)).toEqual([{ n: 2 }]);
      } finally {
        await client.query("ROLLBACK");
        await client.end();
      }
    });
  });

  describe("a server on a database without the data model", () => {
    const has = async () => (await query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'supervisions' AND column_name = 'source'`)).rows.length === 1;
    const saved = { NODE_ENV: process.env.NODE_ENV, VERCEL: process.env.VERCEL };
    const restore = () => { for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value; };
    afterEach(async () => { restore(); await ensureDataModels(); });

    it.each([["in production", { NODE_ENV: "production" }], ["on Vercel", { VERCEL: "1" }]])("REGRESSION: %s it stops and says what to run, and changes nothing", async (_where, env) => {
      await query(`ALTER TABLE supervisions DROP COLUMN source CASCADE`);
      Object.assign(process.env, env);
      await expect(ensureDataModels()).rejects.toThrow(/Module 07 calendar bookings and locks.*npm run db:deploy/);
      restore();
      expect(await has()).toBe(false);
    });

    it("REGRESSION: in development several servers that start together apply it once", async () => {
      const { rows } = await query(`INSERT INTO competencies (name, group_name) VALUES ('Kept by CPS', 'Clinical') RETURNING id`);
      await query(`ALTER TABLE supervisions DROP COLUMN source CASCADE`);
      await Promise.all(Array.from({ length: 4 }, () => ensureDataModels()));
      expect(await has()).toBe(true);
      expect((await query(`SELECT 1 FROM competencies WHERE id = $1`, [rows[0].id])).rows).toHaveLength(1);
      expect((await query(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND granted`)).rows).toEqual([{ n: 0 }]);
    });

    it("REGRESSION: no competency names that CPS has not given are in the list", async () => {
      expect((await query(`SELECT name FROM competencies WHERE group_name LIKE 'Provisional%'`)).rows).toEqual([]);
    });
  });

  describe("rules in the database", () => {
    let clinician = "", user = "";
    const add = async (fields: Record<string, any>) => {
      const all = { clinician_id: clinician, scheduled_date: "2026-05-04", type: "monthly", rag_status: "amber", status: "booked", ...fields };
      const names = Object.keys(all);
      return (await query(`INSERT INTO supervisions (${names.join(", ")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, Object.values(all))).rows[0].id;
    };
    beforeAll(async () => {
      clinician = await newClinician();
      await Log.create({ clinician, sessionDate: "2026-01-01" }); // gives them their clinicians row
      user = (await query(`SELECT id FROM users WHERE role = 'super_admin' LIMIT 1`)).rows[0].id;
    });

    it("a missed or cancelled session needs a reason, and then has one entry in the missed log", async () => {
      await expect(add({ status: "missed", rag_status: "red" })).rejects.toThrow("supervisions_reason_check");
      await expect(add({ status: "cancelled", rag_status: null, status_reason: " " })).rejects.toThrow("supervisions_reason_check");
      const s = await add({});
      await query(`UPDATE supervisions SET status = 'missed', rag_status = 'red', status_reason = 'Did not join' WHERE id = $1`, [s]);
      await query(`UPDATE supervisions SET notes = 'Edited' WHERE id = $1`, [s]);
      expect((await query(`SELECT rebooked_supervision_id FROM supervision_missed_log WHERE supervision_id = $1`, [s])).rows).toEqual([{ rebooked_supervision_id: null }]);
      const cancelled = await add({ status: "cancelled", rag_status: null, status_reason: "Away" });
      await query(`UPDATE supervision_missed_log SET rebooked_supervision_id = $2 WHERE supervision_id = $1`, [cancelled, s]);
      expect((await query(`SELECT rebooked_supervision_id FROM supervision_missed_log WHERE supervision_id = $1`, [cancelled])).rows).toEqual([{ rebooked_supervision_id: s }]);
      await expect(query(`UPDATE supervision_missed_log SET rebooked_supervision_id = $1 WHERE supervision_id = $1`, [s])).rejects.toThrow("rebooked_check");
    });

    it("a new session needs a date, a type and a colour", async () => {
      for (const gap of [{ scheduled_date: null }, { type: null }, { rag_status: null }]) {
        await expect(add(gap)).rejects.toThrow("supervisions_complete_check");
      }
      await expect(add({ status: "cancelled", rag_status: null, status_reason: "Away" })).resolves.toBeDefined();
    });

    it("the original is locked: a new version and archiving are allowed, a change and a delete are not", async () => {
      const s = await add({ type: "remote" });
      const version = (n: number) => query(`INSERT INTO supervision_documents (supervision_id, version, file_url, file_name) VALUES ($1, $2, 'u', 'n')`, [s, n]);
      await version(1);
      await expect(version(1)).rejects.toThrow("supervision_documents_version_key");
      await version(2);
      await expect(query(`UPDATE supervision_documents SET file_url = 'other' WHERE supervision_id = $1`, [s])).rejects.toThrow("is locked");
      await expect(query(`DELETE FROM supervision_documents WHERE supervision_id = $1`, [s])).rejects.toThrow("is locked");
      await expect(query(`DELETE FROM supervisions WHERE id = $1`, [s])).rejects.toThrow();
      await query(`UPDATE supervision_documents SET archived_at = now(), archived_by = $2 WHERE supervision_id = $1 AND version = 1`, [s, user]);
      expect((await query(`SELECT 1 FROM supervision_documents WHERE supervision_id = $1`, [s])).rows).toHaveLength(2);
    });

    it("a submitted reflection is locked, while the supervisor's notes are not", async () => {
      const s = await add({ type: "remote", reflection_status: "in_progress", reflection_text: "Draft" });
      await query(`UPDATE supervisions SET reflection_text = 'Final', reflection_status = 'completed', reflection_submitted_at = now() WHERE id = $1`, [s]);
      await query(`UPDATE supervisions SET notes = 'Read' WHERE id = $1`, [s]);
      await expect(query(`UPDATE supervisions SET reflection_text = 'Changed' WHERE id = $1`, [s])).rejects.toThrow("is locked");
      await expect(query(`UPDATE supervisions SET reflection_status = 'pending' WHERE id = $1`, [s])).rejects.toThrow("is locked");
      await expect(add({ reflection_status: "completed" })).rejects.toThrow("supervisions_reflection_text_check");
    });

    it("a competency that was achieved has its date, and a new starter has one open framework request", async () => {
      const c = (await query(`INSERT INTO competencies (name) VALUES ('Test competency') RETURNING id`)).rows[0].id;
      const set = (status: string, date: string | null) =>
        query(`INSERT INTO clinician_competencies (clinician_id, competency_id, status, date_demonstrated) VALUES ($1, $2, $3, $4)`, [clinician, c, status, date]);
      await expect(set("achieved_this_session", null)).rejects.toThrow("clinician_competencies_date_check");
      await set("achieved_this_session", "2026-05-04");
      const ask = () => query(`INSERT INTO competency_framework_requests (clinician_id, requested_on) VALUES ($1, '2026-05-04')`, [clinician]);
      await ask();
      await expect(ask()).rejects.toThrow("competency_framework_requests_open_key");
    });

    it("a notice is recorded once for each recipient and day, and the CPPE limits are 28 days and 18 months", async () => {
      const sent = (to: string, day: string) =>
        query(`INSERT INTO training_notices_sent (event, subject_id, recipient_id, due_on) VALUES ('reflection_reminder', $1, $2, $3)`, [id(1), to, day]);
      await sent(id(2), "2026-05-07");
      await sent(id(3), "2026-05-07");
      await sent(id(2), "2026-05-10");
      await expect(sent(id(2), "2026-05-07")).rejects.toThrow("training_notices_sent_pkey");
      expect((await query(`SELECT max_days, course_months FROM cppe_settings`)).rows).toEqual([{ max_days: 28, course_months: 18 }]);
    });
  });

  describe("the earlier models, on the new tables", () => {
    it("the log is stored in supervisions, with what has no column kept as it was sent", async () => {
      const c = await newClinician();
      const { _id } = await Log.create({ clinician: c, sessionDate: "2026-03-28", notes: "First", supervisor: "Dr Free Text", actionItems: [{ text: "Keep me" }] });
      expect((await query(`SELECT clinician_id, scheduled_date::text AS day, status, rag_status FROM supervisions WHERE id = $1`, [_id])).rows)
        .toEqual([{ clinician_id: c, day: "2026-03-28", status: null, rag_status: "green" }]);
      expect((await query(`SELECT 1 FROM app_records WHERE model = 'ClinicianSupervisionLog'`)).rows).toEqual([]);
      await Log.findByIdAndUpdate(_id, { notes: "Second" });
      expect(await Log.find({ clinician: c }).lean()).toEqual([expect.objectContaining({ _id, sessionDate: "2026-03-28", notes: "Second", supervisor: "Dr Free Text", actionItems: [{ text: "Keep me" }] })]);
      await Log.findByIdAndDelete(_id);
      expect(await Log.find({ clinician: c }).lean()).toEqual([]);
    });

    it("a save through the log leaves the new fields of a session alone", async () => {
      const c = await newClinician();
      const { _id } = await Log.create({ clinician: c, sessionDate: "2026-05-04" });
      await query(`UPDATE supervisions SET type = 'monthly', status = 'missed', status_reason = 'Did not join', rag_status = 'red', rag_manual = false WHERE id = $1`, [_id]);
      await Log.findByIdAndUpdate(_id, { notes: "Edited" });
      expect((await query(`SELECT type, status, status_reason, rag_status, rag_manual, notes FROM supervisions WHERE id = $1`, [_id])).rows)
        .toEqual([{ type: "monthly", status: "missed", status_reason: "Did not join", rag_status: "red", rag_manual: false, notes: "Edited" }]);
    });

    it("a reflection is completed only when its text arrives", async () => {
      const c = await newClinician();
      const { _id } = await Log.create({ clinician: c, sessionDate: "2026-05-04", type: "remote", reflectionSubmittedAt: "2026-05-05T10:00:00.000Z" });
      expect((await query(`SELECT reflection_status, reflection_text, reflection_submitted_at IS NOT NULL AS sent FROM supervisions WHERE id = $1`, [_id])).rows)
        .toEqual([{ reflection_status: "pending", reflection_text: null, sent: true }]);

      const saved = await Log.create({ clinician: c, type: "remote", reflection: "My words", reflectionSubmittedAt: "2026-05-05T10:00:00.000Z" });
      await Log.findByIdAndUpdate(saved._id, { notes: "Read" });
      expect(await Log.findById(saved._id).lean()).toMatchObject({ reflection: "My words", reflectionStatus: "completed", reflectionSubmittedAt: "2026-05-05T10:00:00.000Z", notes: "Read" });
    });

    it("CPPE has one place, and every reader and writer uses it", async () => {
      const modules = [{ name: "A", status: "completed" }, { name: "B", status: "not_started" }];
      const c = await newClinician({ status: "active", cppeStatus: { enrolled: true, startDate: "2026-01-01", progressPct: 50, modules, mentorEmail: "mentor@test.local" } });
      const stored = async () => (await query(`SELECT enrolled, exempt, start_date::text AS start, legacy_fields, updated_at FROM cppe_records WHERE clinician_id = $1`, [c])).rows[0];
      expect(await stored()).toMatchObject({ enrolled: true, exempt: false, start: "2026-01-01", legacy_fields: { progressPct: 50, modules } });
      expect((await query(`SELECT data ? 'cppeStatus' AS json FROM app_records WHERE model = 'Clinician' AND id = $1`, [c])).rows).toEqual([{ json: false }]);

      const cppe = `/api/v1/training/clinicians/${c}/cppe`;
      expect((await request(app).put(cppe).set("Authorization", `Bearer ${sa}`).send({ notes: "Mentor found" })).status).toBe(200);
      expect((await request(app).get(cppe).set("Authorization", `Bearer ${sa}`)).body.cppe).toMatchObject({ enrolled: true, startDate: "2026-01-01", progressPct: 50, modules, notes: "Mentor found" });
      expect((await (Clinician as any).findById(c).lean()).cppeStatus).toMatchObject({ enrolled: true, progressPct: 50, notes: "Mentor found", mentorEmail: "mentor@test.local" });

      const before = await stored();
      await (Clinician as any).findByIdAndUpdate(c, { notes: "Not about CPPE" });
      expect(await stored()).toEqual(before);

      const ids = async (status: string) => (await coverSearch({ cppe: status })).map((r: any) => String(r.id));
      expect(await ids("enrolled")).toContain(c);
      expect(await ids("exempt")).not.toContain(c);
    });

    it("a CPPE status an old server writes after the move is not used, and not lost", async () => {
      const c = await newClinician({ cppeStatus: { enrolled: true } });
      const late = { enrolled: false, notes: "Written by the old server" };
      await query(`UPDATE app_records SET data = data || jsonb_build_object('cppeStatus', $2::jsonb) WHERE model = 'Clinician' AND id = $1`, [c, JSON.stringify(late)]);
      const saved = await (Clinician as any).findByIdAndUpdate(c, { notes: "Edited" }, { new: true });
      expect(saved.cppeStatus.enrolled).toBe(true);
      expect((await query(`SELECT data->'cppeStatus' AS cppe, data->>'notes' AS notes FROM app_records WHERE model = 'Clinician' AND id = $1`, [c])).rows)
        .toEqual([{ cppe: late, notes: "Edited" }]);
    });

    it("null empties a note and clears a CPPE flag, and a day with other text is kept whole", async () => {
      const c = await newClinician({ cppeStatus: { enrolled: true } });
      await (Clinician as any).findByIdAndUpdate(c, { cppeStatus: { enrolled: null } });
      expect((await query(`SELECT enrolled FROM cppe_records WHERE clinician_id = $1`, [c])).rows).toEqual([{ enrolled: false }]);
      const { _id } = await Log.create({ clinician: c, notes: "Old", sessionDate: "2026-05-04 to 2026-05-08" });
      await Log.findByIdAndUpdate(_id, { notes: null });
      expect(await Log.findById(_id).lean()).toMatchObject({ notes: "", sessionDate: "2026-05-04 to 2026-05-08" });
    });

    it("a clinician with no CPPE entered has the empty status and no row", async () => {
      const c = await newClinician();
      expect((await (Clinician as any).findById(c).lean()).cppeStatus).toMatchObject({ enrolled: false, exempt: false, completed: false, modules: [] });
      expect((await query(`SELECT 1 FROM cppe_records WHERE clinician_id = $1`, [c])).rows).toEqual([]);
    });

    it("the GDPR export has the person's sessions and CPPE, without clinical cases", async () => {
      const user = await prisma.user.findFirst({ where: { role: "workforce" } });
      const c = await newClinician({ user: user!.id, cppeStatus: { enrolled: true, startDate: "2026-03-29", modules: [{ name: "A" }] } });
      const { _id } = await Log.create({ clinician: c, sessionDate: "2026-03-29", notes: "My supervision", actionItems: [{ text: "T" }] });
      await query(`INSERT INTO supervision_forms (supervision_id, clinical_cases) VALUES ($1, 'SECRET-CASE')`, [_id]);
      const res = await request(app).get(`/api/auth/users/${user!.id}/export`).set("Authorization", `Bearer ${sa}`);
      expect(res.status).toBe(200);
      const text = JSON.stringify(res.body);
      expect(text).toContain(`"scheduled_date":"2026-03-29"`);
      expect(text).toContain("My supervision");
      expect(text).toContain(`"start_date":"2026-03-29"`);
      expect(text).not.toContain("SECRET-CASE");
    });
  });

  it("Module 08 is a stub that says it does not know; an absence comes from the leave log only (TRN 11)", async () => {
    expect(await leaveModule.approvedCppeDays([id(1)])).toBeNull();
    expect(await leaveModule.absentThroughout([id(1)], "2026-11-01", "2026-11-30")).toBeNull();
    expect(await leaveModule.absencesOn("1999-01-01")).toEqual([]);
  });
});
