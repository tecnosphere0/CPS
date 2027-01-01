import dotenv from "dotenv";
dotenv.config();
import { jest } from "@jest/globals";
import fs from "fs";
import path from "path";
import pg from "pg";

/**
 * Module 05 — the second rota migration (what the first one left behind, the status of the past, the 7 years), the one
 * way in which both are applied, and the way back. On a database of its own.
 */
const DIR = path.join(process.cwd(), "prisma", "migrations");
const M05 = "20261224000000_module05_rota_data_model", FOLLOW_UP = "20261230000000_module05_rota_follow_up";
const DB = "cps_test_m05_follow_up";
const testUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || "";
const urlFor = (db: string) => { const u = new URL(testUrl); u.pathname = `/${db}`; return u.toString(); };
const file = (name: string, which = "migration.sql") => fs.readFileSync(path.join(DIR, name, which), "utf8");
const older = fs.readdirSync(DIR).filter((d) => d < M05 && fs.existsSync(path.join(DIR, d, "migration.sql"))).sort();

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CLIN = id(1), CLIN2 = id(2), PRACTICE = id(10), PCN = id(20), USER = id(30);

describe("Module 05 — the follow-up of the rota migration", () => {
  let admin: pg.Client, db: pg.Client;
  const rows = async (sql: string, params: any[] = []) => (await db.query(sql, params)).rows as any[];
  const one = async (sql: string, params: any[] = []) => (await rows(sql, params))[0];
  const freshDb = async () => {
    if (db) await db.end();
    await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${DB}`);
    db = new pg.Client({ connectionString: urlFor(DB) });
    await db.connect();
    for (const m of older) await db.query(file(m));
  };
  /** Rows as the code from before Module 05 wrote them. */
  const oldRows = () => db.query(`
    INSERT INTO users (id, full_name, email, password_hash, role) VALUES ('${USER}', 'Ops', 'ops@test.local', 'x', 'ops_manager');
    INSERT INTO app_records (model, id, data) VALUES ('Practice', '${PRACTICE}', '{"name":"A","pcn":"${PCN}"}');
    INSERT INTO shifts (id, clinician_id, practice_id, date, start_time, end_time, hours, status) VALUES
      ('${id(101)}', '${CLIN}', '${PRACTICE}', '2026-02-02', '09:00', '17:00', 8, 'working'),
      ('${id(102)}', NULL,      '${PRACTICE}', '2026-02-03', '09:00', '17:00', 8, 'gap'),
      ('${id(104)}', '${CLIN}', '${PRACTICE}', '2026-02-05', '09:00', '17:00', 0, 'sick');
    INSERT INTO rota_shifts (id, clinician_id, surgery_id, shift_date, shift_type, start_time, end_time, expected_hours, rota_month, rota_year, is_cover, cover_for, is_filled, sent_to_client) VALUES
      ('${id(201)}', '${CLIN2}', '${PRACTICE}', '2026-02-03', 'cover', '09:00', '17:00', 8, 2, 2026, true, '${CLIN}', true, true),
      ('${id(202)}', '${CLIN}', '${PRACTICE}', '2026-02-06', 'bank_holiday', NULL, NULL, 0, 2, 2026, false, NULL, false, false),
      ('${id(203)}', '${CLIN}', '${PRACTICE}', '2099-02-02', 'working', '09:00', '17:00', 8, 2, 2099, false, NULL, false, true),
      -- the second copy of 101, under an id of its own
      ('${id(204)}', '${CLIN}', '${PRACTICE}', '2026-02-02', 'working', '09:00', '17:00', 8, 2, 2026, false, '${CLIN2}', false, false);
    INSERT INTO cover_requests (id, shift_id, practice_id, date, start_time, end_time, hours_needed, status) VALUES
      ('${id(301)}', '${id(102)}', '${PRACTICE}', '2026-02-03', '09:00', '17:00', 8, 'open');
    INSERT INTO rota_distributions (client_id, client_name, month, year, sent_by, recipient_emails) VALUES ('${PCN}', 'A', 2, 2026, '${USER}', '{a@test.local}');`);

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: testUrl });
    await admin.connect();
  });
  afterAll(async () => {
    if (db) await db.end();
    await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await admin.end();
  });

  describe("on a database with old rows that has had the first migration for a day", () => {
    beforeAll(async () => {
      await freshDb();
      await oldRows();
      await db.query(file(M05));
      await db.query(`
        UPDATE shifts SET created_at = now() - INTERVAL '30 days';
        CREATE TABLE _prisma_migrations (migration_name VARCHAR(255), started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ);
        INSERT INTO _prisma_migrations VALUES ('${M05}', now() - INTERVAL '1 day', now() - INTERVAL '1 day');
        -- booked with Module 05, for a day that has passed: nobody confirmed it
        INSERT INTO shifts (id, clinician_id, practice_id, date, start_time, end_time, hours, status) VALUES ('${id(105)}', '${CLIN}', '${PRACTICE}', '2026-02-09', '09:00', '17:00', 8, 'working');`);
      await db.query(file(FOLLOW_UP));
    });
    const shift = (n: number) => one(`SELECT * FROM shifts WHERE id = $1`, [id(n)]);

    it("carries over who was covered for, whether it was filled and the month of the rota, also from a second copy", async () => {
      expect(await shift(201)).toMatchObject({ cover_for: CLIN, is_filled: true, rota_month: 2, rota_year: 2026 });
      expect(await shift(101)).toMatchObject({ cover_for: CLIN2, is_filled: false, rota_month: 2, rota_year: 2026 });
      expect(await shift(102)).toMatchObject({ cover_for: null, rota_month: null }); // it was never in rota_shifts
    });

    it("the past that was worked is confirmed; what is ahead, and what was booked since, is not", async () => {
      const status = async (n: number) => { const s = await shift(n); return [s.booking_status, s.compliance_checked]; };
      expect(await status(101)).toEqual(["confirmed", false]); // it also says that nobody checked the documents
      expect(await status(201)).toEqual(["confirmed", false]);
      expect((await shift(203)).booking_status).toBe("provisional"); // although the client was sent it
      expect((await shift(105)).booking_status).toBe("provisional");
      for (const n of [102, 104]) expect((await shift(n)).booking_status).toBe("provisional"); // a gap and a sick day
    });

    it("a cancelled shift that was a bank holiday says so", async () => {
      expect(await shift(202)).toMatchObject({ status: "cancelled", workstreams_notes: "Bank holiday" });
    });

    it("a second run does not touch the booking status again", async () => {
      await db.query(`UPDATE shifts SET booking_status = 'provisional' WHERE id = '${id(101)}'`);
      await db.query(file(FOLLOW_UP));
      expect((await shift(101)).booking_status).toBe("provisional");
      await db.query(`UPDATE shifts SET booking_status = 'confirmed' WHERE id = '${id(101)}'`);
    });

    it("rota records under 7 years old are kept: what a deleted shift takes along stays, and cannot be changed or removed", async () => {
      await db.query(`DELETE FROM shifts WHERE id = '${id(102)}'`);
      expect(await rows(`SELECT 1 FROM cover_requests WHERE id = '${id(301)}'`)).toHaveLength(0);
      const kept = await rows(`SELECT kind, record, keep_until >= (now() + INTERVAL '7 years')::date - 1 AS long_enough FROM rota_deleted_records ORDER BY kind`);
      expect(kept.map((k) => [k.kind, k.long_enough])).toEqual([["cover_requests", true], ["gaps", true], ["shifts", true]]);
      expect(kept[2].record).toMatchObject({ id: id(102), date: "2026-02-03", status: "gap" });
      await expect(db.query(`DELETE FROM rota_deleted_records`)).rejects.toThrow(/kept for 7 years/);
      await expect(db.query(`UPDATE rota_deleted_records SET keep_until = '2000-01-01'`)).rejects.toThrow(/kept for 7 years/);
      // One of more than 7 years ago may go; the others stay.
      await db.query(`INSERT INTO rota_deleted_records (kind, record_id, record, keep_until) VALUES ('shifts', '${id(9)}', '{}', '2020-01-01')`);
      await db.query(`DELETE FROM rota_deleted_records WHERE keep_until <= now()::date`);
      expect((await one(`SELECT COUNT(*)::int AS n FROM rota_deleted_records`)).n).toBe(3);
    });

    it("both can be taken back, with what changed since, and applied again", async () => {
      await db.query(`UPDATE shifts SET start_time = '10:00', hours = 7 WHERE id = '${id(203)}'`);
      const before = await rows(`SELECT id, status FROM shifts ORDER BY id`);
      const down = async (name: string) => {
        await db.query("BEGIN");
        await db.query(file(name, "down.sql"));
        await db.query("COMMIT");
      };
      await down(FOLLOW_UP);
      await down(M05);
      expect(await rows(`SELECT id::text, shift_type, start_time, expected_hours, sent_to_client, cover_for FROM rota_shifts WHERE id = ANY($1) ORDER BY id`, [[101, 201, 203].map(id)])).toMatchObject([
        { id: id(101), shift_type: "working" }, { id: id(201), shift_type: "cover", cover_for: CLIN, sent_to_client: true },
        { id: id(203), shift_type: "working", start_time: "10:00:00", expected_hours: "7.00" },
      ]);
      const columns = async (table: string) => (await rows(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY 1`, [table])).map((r) => r.c);
      const was: Record<string, string[]> = {};
      for (const t of ["shifts", "rota_shifts", "cover_requests", "rota_distributions"]) was[t] = await columns(t);
      expect(was.cover_requests).toContain("shift_id");
      expect(was.shifts).not.toContain("booking_status");
      for (const t of ["gaps", "rota_sends", "rota_confirmations", "rota_deleted_records"]) expect((await one(`SELECT to_regclass('public.${t}') AS t`)).t).toBeNull();
      expect(await rows(`SELECT client_id FROM rota_distributions`)).toEqual([{ client_id: PCN }]);
      expect(await rows(`SELECT migration_name FROM _prisma_migrations`)).toEqual([]);

      // The copies are moved away, and both migrations go over it again.
      await db.query(`DROP SCHEMA m05_rolled_back CASCADE`);
      await db.query(file(M05));
      await db.query(file(FOLLOW_UP));
      expect(await rows(`SELECT id, status FROM shifts ORDER BY id`)).toEqual(before);

      // What the older code finds after a rollback has the shape of a database that never had Module 05.
      await freshDb();
      for (const [t, list] of Object.entries(was)) expect([t, list]).toEqual([t, await columns(t)]);
    });
  });

  describe("the way in which a server applies them", () => {
    let ensureRotaDataModel: () => Promise<string[]>, pool: pg.Pool;
    beforeAll(async () => {
      await freshDb();
      await oldRows();
      // config/db.ts on this database instead of cps_test.
      const saved = { ...process.env }, savedPool = (globalThis as any).__cpsPgPool;
      process.env.DATABASE_URL = process.env.TEST_DATABASE_URL = urlFor(DB);
      (globalThis as any).__cpsPgPool = undefined;
      jest.resetModules();
      ({ ensureRotaDataModel } = await import("../config/db.js"));
      pool = (globalThis as any).__cpsPgPool;
      (globalThis as any).__cpsPgPool = savedPool;
      Object.assign(process.env, { DATABASE_URL: saved.DATABASE_URL, TEST_DATABASE_URL: saved.TEST_DATABASE_URL });
      expect((await pool.query(`SELECT current_database() AS db`)).rows[0].db).toBe(DB);
    });
    afterAll(async () => { await pool?.end(); });

    it("servers that start together apply both once, and wait for a deploy that is running", async () => {
      await db.query(`SELECT pg_advisory_lock(72707369)`); // as prisma migrate deploy does
      let done = 0;
      const starts = [1, 2, 3].map(() => ensureRotaDataModel().then((names) => { done++; return names; }));
      await new Promise((resolve) => setTimeout(resolve, 700));
      expect([done, (await one(`SELECT to_regclass('public.gaps') AS t`)).t]).toEqual([0, null]);
      await db.query(`SELECT pg_advisory_unlock(72707369)`);
      expect((await Promise.all(starts)).sort((a, b) => b.length - a.length)).toEqual([[M05, FOLLOW_UP], [], []]);
      expect((await one(`SELECT COUNT(*)::int AS n FROM shifts`)).n).toBe(6);
      expect(await ensureRotaDataModel()).toEqual([]);
    });

    it("applies only the second one to a database that has the first, and nothing at all when it fails", async () => {
      await db.query(`DROP TABLE rota_deleted_records; ALTER TABLE shifts DROP COLUMN cover_for, DROP COLUMN is_filled, DROP COLUMN rota_month, DROP COLUMN rota_year;
        ALTER TABLE rota_sends RENAME TO rota_sends_away;`);
      await expect(ensureRotaDataModel()).rejects.toThrow(/rota_sends/);
      expect(await rows(`SELECT 1 FROM information_schema.columns WHERE table_name = 'shifts' AND column_name = 'cover_for'`)).toHaveLength(0);
      await db.query(`ALTER TABLE rota_sends_away RENAME TO rota_sends`);
      expect(await ensureRotaDataModel()).toEqual([FOLLOW_UP]);
    });
  });
});
