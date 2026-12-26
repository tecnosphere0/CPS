import dotenv from "dotenv";
dotenv.config();
import fs from "fs";
import path from "path";
import pg from "pg";

/**
 * Module 05 / Step 1 — the migration that merges `rota_shifts` into the one shift table (§10 pt2) and
 * moves cover requests to one per gap. Runs every migration on a database of its own, puts old-shape
 * rows in before the Module 05 one, and checks where each row went.
 */
const DIR = path.join(process.cwd(), "prisma", "migrations");
const M05 = "20261224000000_module05_rota_data_model";
const DB = "cps_test_m05_migration";
const testUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || "";
const urlFor = (db: string) => { const u = new URL(testUrl); u.pathname = `/${db}`; return u.toString(); };
const file = (name: string) => fs.readFileSync(path.join(DIR, name, "migration.sql"), "utf8");
const older = fs.readdirSync(DIR).filter((d) => d < M05 && fs.existsSync(path.join(DIR, d, "migration.sql"))).sort();

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CLIN = id(1), CLIN2 = id(2), PRACTICE = id(10), DIRECT = id(11), PCN = id(20), USER = id(30);

describe("Module 05 / Step 1 — rota data model migration", () => {
  let admin: pg.Client, db: pg.Client;
  const one = async (sql: string, params: any[] = []) => (await db.query(sql, params)).rows[0];

  const freshDb = async () => {
    if (db) await db.end();
    await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
    await admin.query(`CREATE DATABASE ${DB}`);
    db = new pg.Client({ connectionString: urlFor(DB) });
    await db.connect();
    for (const m of older) await db.query(file(m));
  };

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: testUrl });
    await admin.connect();
  });
  afterAll(async () => {
    if (db) await db.end();
    await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
    await admin.end();
  });

  describe("a database with old rows", () => {
    beforeAll(async () => {
      await freshDb();
      await db.query(`
        INSERT INTO users (id, full_name, email, password_hash, role) VALUES ('${USER}', 'Ops', 'ops@test.local', 'x', 'ops_manager');
        INSERT INTO app_records (model, id, data) VALUES
          ('Practice', '${PRACTICE}', '{"name":"A","pcn":"${PCN}"}'), ('Practice', '${DIRECT}', '{"name":"B","pcn":null}');

        INSERT INTO shifts (id, clinician_id, practice_id, date, start_time, end_time, hours, status, original_gap_id, cover_reason, updated_at) VALUES
          ('${id(101)}', '${CLIN}',  '${PRACTICE}', '2027-02-01', '09:00', '17:00', 8, 'working', NULL, NULL, '2027-01-01'),
          ('${id(102)}', '${CLIN}',  '${PRACTICE}', '2027-02-02', '09:00', '17:00', 8, 'annual_leave', NULL, NULL, '2027-01-09'),
          ('${id(103)}', '${CLIN}',  '${PRACTICE}', '2027-02-03', '09:00', '13:00', 4, 'cppe', NULL, NULL, '2027-01-01'),
          ('${id(104)}', '${CLIN2}', '${DIRECT}',   '2027-02-04', '09:00', '17:00', 8, 'working', NULL, NULL, '2027-01-01'),
          ('${id(105)}', NULL,       '${PRACTICE}', '2027-02-05', '09:00', '17:00', 8, 'gap', NULL, 'Clinician off sick', '2027-01-01'),
          ('${id(106)}', NULL,       '${PRACTICE}', '2027-02-08', '09:00', '17:00', 8, 'cancelled', NULL, NULL, '2027-01-01'),
          ('${id(107)}', '${CLIN2}', '${PRACTICE}', '2027-02-08', '09:00', '17:00', 8, 'cover', '${id(106)}', NULL, '2027-01-01'),
          ('${id(108)}', '${CLIN}',  '${PRACTICE}', '2027-02-12', '09:00', '17:00', 0, 'sick', NULL, NULL, '2027-01-01');
        INSERT INTO shifts (id, clinician_id, practice_id, date, start_time, end_time, hours, status, source, hourly_rate, clinical_system, updated_at) VALUES
          ('${id(109)}', '${CLIN}',  '${PRACTICE}', '2027-02-15', '09:00', '17:00', 0, 'annual_leave', 'annual_log', NULL, NULL, '2027-01-02'),
          ('${id(110)}', '${CLIN}',  '${PRACTICE}', '2027-02-16', '09:00', '17:00', 8, 'working', 'manual', 40, 'EMIS', '2027-01-01'),
          ('${id(111)}', '${CLIN}',  '${PRACTICE}', '2027-02-18', '09:00', '17:00', 0, 'sick', 'sick_log', NULL, NULL, '2027-01-03'),
          ('${id(112)}', '${CLIN}',  '${PRACTICE}', '2027-02-19', '09:00', '17:00', 8, 'working', 'manual', 42, 'EMIS', '2027-01-01');

        -- mirrored, marked as sent after the leave was approved: that is no edit, the leave stays
        INSERT INTO rota_shifts (id, clinician_id, surgery_id, shift_date, shift_type, start_time, end_time, expected_hours, rota_month, rota_year, sent_to_client, created_at, updated_at) VALUES
          ('${id(109)}', '${CLIN}',  '${PRACTICE}', '2027-02-15', 'working', '09:00', '17:00', 8, 2, 2027, true, '2027-01-01', '2027-01-10'),
          -- mirrored, rate and system cleared in a later edit: they stay empty
          ('${id(110)}', '${CLIN}',  '${PRACTICE}', '2027-02-16', 'working', '09:00', '17:00', 8, 2, 2027, false, '2027-01-01', '2027-01-05'),
          -- mirrored and sent, then sick on both sides (0 hours), then given to someone else: that edit wins
          ('${id(111)}', '${CLIN2}', '${PRACTICE}', '2027-02-18', 'working', '09:00', '17:00', 0, 2, 2027, true, '2027-01-01', '2027-01-04'),
          -- mirrored without its rate and only marked as sent: the rate was not cleared
          ('${id(112)}', '${CLIN}',  '${PRACTICE}', '2027-02-19', 'working', '09:00', '17:00', 8, 2, 2027, true, '2027-01-01', '2027-01-05');
        INSERT INTO rota_shifts (id, clinician_id, surgery_id, shift_date, shift_type, start_time, end_time, expected_hours, rota_month, rota_year, sent_to_client, hourly_rate, updated_at) VALUES
          -- mirrored, edited later on this side: the edit wins
          ('${id(101)}', '${CLIN}',  '${PRACTICE}', '2027-02-01', 'working', '10:00', '18:00', 8, 2, 2027, true, 42, '2027-01-05'),
          -- mirrored, the leave was written later on the other side: the leave stays
          ('${id(102)}', '${CLIN}',  '${PRACTICE}', '2027-02-02', 'working', '09:00', '17:00', 8, 2, 2027, false, NULL, '2027-01-02'),
          -- same booking under another id
          ('${id(204)}', '${CLIN2}', '${DIRECT}',   '2027-02-04', 'working', '09:00', '17:00', 8, 2, 2027, false, NULL, '2026-12-01'),
          -- same day and practice at another time: a booking of its own
          ('${id(205)}', '${CLIN2}', '${DIRECT}',   '2027-02-04', 'cover', '18:00', '20:00', 2, 2, 2027, false, NULL, '2027-01-01'),
          ('${id(206)}', '${CLIN}',  '${PRACTICE}', '2027-02-10', 'cppe_training', '09:00', '13:00', 4, 2, 2027, false, NULL, '2027-01-01'),
          ('${id(207)}', '${CLIN}',  '${PRACTICE}', '2027-02-11', 'bank_holiday', NULL, NULL, 0, 2, 2027, false, NULL, '2027-01-01');

        -- Databases made by ensureSchema have no foreign key here, and allow a request without a slot.
        ALTER TABLE cover_requests DROP CONSTRAINT IF EXISTS cover_requests_shift_id_fkey;
        ALTER TABLE cover_requests ALTER COLUMN practice_id DROP NOT NULL, ALTER COLUMN date DROP NOT NULL;
        INSERT INTO cover_requests (id, shift_id, practice_id, date, start_time, end_time, hours_needed, status, filled_by, email_sent_at, created_at) VALUES
          ('${id(301)}', '${id(105)}', '${PRACTICE}', '2027-02-05', '09:00', '17:00', 8, 'open', NULL, NULL, '2027-01-01T08:00Z'),
          ('${id(302)}', '${id(105)}', '${PRACTICE}', '2027-02-05', '09:00', '17:00', 8, 'open', NULL, '2027-01-03T08:00Z', '2027-01-02T08:00Z'),
          ('${id(303)}', '${id(106)}', '${PRACTICE}', '2027-02-08', '09:00', '17:00', 8, 'open', NULL, NULL, '2027-01-01T08:00Z'),
          ('${id(304)}', NULL,         '${DIRECT}',   '2027-02-20', '09:00', '12:00', 3, 'open', NULL, NULL, '2027-01-01T08:00Z'),
          ('${id(305)}', '${id(108)}', '${PRACTICE}', '2027-02-12', NULL, NULL, NULL, 'open', NULL, NULL, '2027-01-01T08:00Z'),
          -- the rota_shifts id of a booking that is in shifts under another id
          ('${id(306)}', '${id(204)}', '${DIRECT}',   '2027-02-04', '09:00', '17:00', 8, 'open', NULL, NULL, '2027-01-01T08:00Z'),
          -- describes no slot
          ('${id(307)}', NULL, NULL, NULL, NULL, NULL, NULL, 'open', NULL, NULL, '2027-01-01T08:00Z');

        INSERT INTO rota_distributions (client_id, client_name, month, year, sent_by, recipient_emails) VALUES
          ('${PCN}', 'A', 1, 2027, '${USER}', '{a@test.local}'), ('${DIRECT}', 'B', 1, 2027, 'not-a-user', '{}');
      `);
      await db.query(file(M05));
    });

    it("every rota_shifts row is in the one shift table, and no booking is there twice", async () => {
      const { rows } = await db.query(`SELECT id FROM shifts ORDER BY id`);
      expect(rows.map((r) => r.id)).toEqual([101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 205, 206, 207].map(id));
      expect((await one(`SELECT to_regclass('public.rota_shifts') AS t`)).t).toBeNull();
      expect((await one(`SELECT COUNT(*)::int AS n FROM rota_shifts_legacy`)).n).toBe(10); // kept for checking
    });

    it("the later edit wins between two copies of the same shift", async () => {
      const edited = await one(`SELECT * FROM shifts WHERE id = $1`, [id(101)]);
      expect(edited).toMatchObject({ start_time: "10:00:00", end_time: "18:00:00", hourly_rate: "42.00", sent_to_client: true });
      expect((await one(`SELECT status FROM shifts WHERE id = $1`, [id(102)])).status).toBe("annual_leave");
      expect(await one(`SELECT status, sent_to_client FROM shifts WHERE id = $1`, [id(109)])).toEqual({ status: "annual_leave", sent_to_client: true });
      expect(await one(`SELECT hourly_rate, clinical_system FROM shifts WHERE id = $1`, [id(110)])).toEqual({ hourly_rate: null, clinical_system: null });
      expect(await one(`SELECT clinician_id, status, hours FROM shifts WHERE id = $1`, [id(111)])).toEqual({ clinician_id: CLIN2, status: "working", hours: "8.00" });
      expect(await one(`SELECT hourly_rate, clinical_system FROM shifts WHERE id = $1`, [id(112)])).toEqual({ hourly_rate: "42.00", clinical_system: "EMIS" });
    });

    it("statuses use one list: cppe becomes cppe_training, bank_holiday becomes cancelled, others are refused", async () => {
      const { rows } = await db.query(`SELECT id, status FROM shifts WHERE id = ANY($1) ORDER BY id`, [[103, 206, 207].map(id)]);
      expect(rows.map((r) => r.status)).toEqual(["cppe_training", "cppe_training", "cancelled"]);
      await expect(db.query(`UPDATE shifts SET status = 'bank_holiday' WHERE id = $1`, [id(101)])).rejects.toThrow(/shifts_status_check/);
      await expect(db.query(`UPDATE shifts SET booking_status = 'x' WHERE id = $1`, [id(101)])).rejects.toThrow(/shifts_booking_status_check/);
    });

    it("each shift gets its client (PCN, or the practice when it has none) and starts provisional", async () => {
      expect(await one(`SELECT client_id, client_type, booking_status FROM shifts WHERE id = $1`, [id(101)]))
        .toEqual({ client_id: PCN, client_type: "PCN", booking_status: "provisional" });
      expect(await one(`SELECT client_id, client_type FROM shifts WHERE id = $1`, [id(205)]))
        .toEqual({ client_id: DIRECT, client_type: "Practice" });
    });

    it("gap shifts become gaps, with the reason, and the cover shift points to the gap it fills", async () => {
      expect(await one(`SELECT reason, responsible_ops_manager, date::text FROM gaps WHERE shift_id = $1`, [id(105)]))
        .toEqual({ reason: "sick", responsible_ops_manager: null, date: "2027-02-05" });
      // A sick shift holds 0 hours; its gap needs the hours of the slot.
      expect(await one(`SELECT reason, hours, clinician_id FROM gaps WHERE shift_id = $1`, [id(108)]))
        .toEqual({ reason: "sick", hours: "8.00", clinician_id: CLIN });
      expect((await one(`SELECT g.shift_id FROM shifts s JOIN gaps g ON g.id = s.gap_id WHERE s.id = $1`, [id(107)])).shift_id).toBe(id(106));
    });

    it("repeated cover requests become one per gap; one that already has cover is closed", async () => {
      const { rows } = await db.query(`SELECT cr.*, g.shift_id FROM cover_requests cr JOIN gaps g ON g.id = cr.gap_id ORDER BY cr.id`);
      expect(rows.map((r) => [r.id, r.shift_id, r.status])).toEqual([
        [id(301), id(105), "open"], [id(303), id(106), "filled"], [id(304), null, "open"],
        [id(305), id(108), "open"], [id(306), id(104), "filled"],
      ]);
      expect(rows[0].email_sent_at.toISOString()).toBe("2027-01-03T08:00:00.000Z");
      expect(rows[1].filled_by).toBe(CLIN2);
      expect((await one(`SELECT COUNT(*)::int AS n FROM cover_requests_legacy`)).n).toBe(7); // 307 is only here
      await expect(db.query(`INSERT INTO cover_requests (gap_id) VALUES ($1)`, [rows[0].gap_id])).rejects.toThrow(/idx_cover_requests_gap/);
    });

    it("rota_distributions becomes rota_sends with its history", async () => {
      const { rows } = await db.query(`SELECT client_id, sent_by, is_update, sent_by_type FROM rota_sends ORDER BY client_id DESC`);
      expect(rows).toEqual([
        { client_id: PCN, sent_by: USER, is_update: false, sent_by_type: "user" },
        { client_id: DIRECT, sent_by: null, is_update: false, sent_by_type: "user" },
      ]);
    });

    it("running it a second time changes nothing", async () => {
      const counts = `SELECT (SELECT COUNT(*) FROM shifts)::int s, (SELECT COUNT(*) FROM gaps)::int g,
                             (SELECT COUNT(*) FROM cover_requests)::int c, (SELECT COUNT(*) FROM rota_sends)::int r`;
      const before = await one(counts);
      await db.query(file(M05));
      expect(await one(counts)).toEqual(before);
    });

    it("rows that older code writes to rota_shifts afterwards are merged too", async () => {
      await db.query(`
        CREATE TABLE rota_shifts (LIKE rota_shifts_legacy INCLUDING ALL);
        INSERT INTO rota_shifts (id, clinician_id, surgery_id, shift_date, shift_type, start_time, end_time, expected_hours, rota_month, rota_year)
        VALUES ('${id(208)}', '${CLIN}', '${PRACTICE}', '2027-02-17', 'working', '09:00', '17:00', 8, 2, 2027)`);
      await db.query(file(M05));
      expect((await one(`SELECT status FROM shifts WHERE id = $1`, [id(208)])).status).toBe("working");
      expect((await one(`SELECT to_regclass('public.rota_shifts') AS t`)).t).toBeNull();
      expect((await one(`SELECT COUNT(*)::int AS n FROM rota_shifts_legacy`)).n).toBe(10);
    });
  });

  it("stops and changes nothing when a rota_shifts row has no practice", async () => {
    await freshDb();
    await db.query(`INSERT INTO rota_shifts (clinician_id, shift_date, rota_month, rota_year) VALUES ('${CLIN}', '2027-02-01', 2, 2027)`);
    await expect(db.query(file(M05))).rejects.toThrow(/have no practice/);
    expect((await one(`SELECT COUNT(*)::int AS n FROM rota_shifts`)).n).toBe(1);
    expect((await one(`SELECT to_regclass('public.gaps') AS t`)).t).toBeNull();
  });

  it("on an empty database it leaves no old tables behind", async () => {
    await freshDb();
    await db.query(file(M05));
    const { rows } = await db.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
          AND table_name ~ '^(shifts|rota_|gaps|cover_)' ORDER BY 1`);
    expect(rows.map((r) => r.table_name)).toEqual(["cover_requests", "gaps", "rota_confirmations", "rota_sends", "shifts"]);
  });
});
