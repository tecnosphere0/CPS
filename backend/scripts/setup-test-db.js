import { hashEmail, encryptEmail } from "../lib/crypto.js";
import dotenv from "dotenv";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import pkg from "pg";
import bcrypt from "bcryptjs";
import { v4 as uuidv4 } from "uuid";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const { Client } = pkg;
const TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!TEST_DB_URL) {
  throw new Error("TEST_DATABASE_URL or DATABASE_URL must be set in the environment.");
}

export async function setupTestDb() {
  const client = new Client({ connectionString: TEST_DB_URL });
  await client.connect();

  console.log("[SETUP TEST DB] Connected to cps_test...");

  // Truncate tables for fresh test run
  await client.query(`
    SET session_replication_role = 'replica';
    TRUNCATE TABLE users, clinicians, audit_logs, app_records, auth_rate_limits,
      compliance_catalogue, clinician_compliance_docs, compliance_certificates,
      compliance_reminders_sent, compliance_file_access_log, compliance_app_records_legacy,
      supervisions, cppe_records, competencies, competency_framework_requests, mhra_alerts, resources,
      training_notices_sent, training_app_records_legacy CASCADE;
    SET session_replication_role = 'origin';
  `);

  // The catalogue starts as it does in a new database: the 10 required documents (CMP 01).
  const catalogue = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../seed-data/compliance-docs.json"), "utf8"));
  for (const d of catalogue.filter((doc) => doc.requiredFor.length)) {
    await client.query(
      `INSERT INTO compliance_catalogue (name, aliases, category, required_for, pre_start_required, expires, display_order, reminder_days)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [d.name, d.aliases, d.category, d.requiredFor, d.preStartRequired, d.expirable, d.displayOrder, d.reminderDays ?? [30, 14, 7, 0]]
    );
  }

  const testPassword = process.env.TEST_PASSWORD;
  if (!testPassword) {
    throw new Error("TEST_PASSWORD environment variable is required to set up test database");
  }

  const TEST_USERS = [
    { role: "super_admin", email: "superadmin@coreprescribing.co.uk" },
    { role: "director", email: "director@coreprescribing.co.uk" },
    { role: "ops_manager", email: "ops@coreprescribing.co.uk" },
    { role: "finance", email: "finance@coreprescribing.co.uk" },
    { role: "compliance_training", email: "training@coreprescribing.co.uk" },
    { role: "workforce", email: "workforce@coreprescribing.co.uk" },
    { role: "clinician", email: "clinician@coreprescribing.co.uk" },
  ];

  for (const u of TEST_USERS) {
    const hash = await bcrypt.hash(testPassword, 10);
    const userId = uuidv4();
    const eHash = hashEmail(u.email);
    const eEnc = encryptEmail(u.email);
    await client.query(`
      INSERT INTO users (id, full_name, email, email_hash, email_encrypted, password_hash, role, is_active, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7::"Role", true, NOW())
      ON CONFLICT (email) DO NOTHING
    `, [userId, u.role.toUpperCase(), u.email, eHash, eEnc, hash, u.role]);

    if (u.role === "clinician") {
      // Create clinician record
      await client.query(`
        INSERT INTO clinicians (id, user_id, full_name, email, is_active, created_at, updated_at)
        VALUES ($1, $2, 'Jane Clinician', $3, true, NOW(), NOW())
        ON CONFLICT (id) DO NOTHING
      `, [userId, userId, u.email]);
    }
  }

  // Create an extra clinician user and clinician record for access scoping tests
  const otherClinicianId = uuidv4();
  const otherHash = await bcrypt.hash(testPassword, 10);
  const otherEmail = 'other.clinician@test.local';
  const otherEHash = hashEmail(otherEmail);
  const otherEEnc = encryptEmail(otherEmail);
  await client.query(`
    INSERT INTO users (id, full_name, email, email_hash, email_encrypted, password_hash, role, is_active, created_at)
    VALUES ($1, 'Other Clinician', $2, $3, $4, $5, 'clinician'::"Role", true, NOW())
    ON CONFLICT (email) DO NOTHING
  `, [otherClinicianId, otherEmail, otherEHash, otherEEnc, otherHash]);

  await client.query(`
    INSERT INTO clinicians (id, user_id, full_name, email, is_active, created_at, updated_at)
    VALUES ($1, $2, 'Other Clinician', 'other.clinician@test.local', true, NOW(), NOW())
    ON CONFLICT (id) DO NOTHING
  `, [otherClinicianId, otherClinicianId]);

  console.log("[SETUP TEST DB] Seeded test users and clinicians successfully.");
  await client.end();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  setupTestDb()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
