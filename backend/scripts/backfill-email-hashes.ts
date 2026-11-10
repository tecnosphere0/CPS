/**
 * scripts/backfill-email-hashes.ts
 *
 * Idempotent migration script to compute email_hash (HMAC-SHA256) and
 * email_encrypted (AES-256-GCM) for all existing user records across databases.
 *
 * Requirements:
 * - Shows counts only: NEVER prints emails or crypto keys.
 * - Idempotent: safe to run multiple times without corrupting existing records.
 */

import dotenv from "dotenv";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import pg from "pg";
import { hashEmail, encryptEmail, decryptEmail } from "../lib/crypto.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const { Client } = pg;

interface DatabaseTarget {
  name: string;
  config: pg.ClientConfig;
}

export async function backfillDatabase(target: DatabaseTarget) {
  console.log(`\n=== Backfilling Database: ${target.name} ===`);
  const client = new Client(target.config);

  try {
    await client.connect();

    // Query all users
    const res = await client.query(`
      SELECT id, email, email_hash, email_encrypted 
      FROM users
    `);

    const users = res.rows;
    console.log(`Total user records found: ${users.length}`);

    let updatedCount = 0;
    let unchangedCount = 0;
    let skippedEmptyCount = 0;

    for (const u of users) {
      if (!u.email || !String(u.email).trim()) {
        skippedEmptyCount++;
        continue;
      }

      const emailStr = String(u.email).trim().toLowerCase();
      const expectedHash = hashEmail(emailStr);

      let needsUpdate = false;

      // Check if hash matches
      if (u.email_hash !== expectedHash) {
        needsUpdate = true;
      }

      // Check if encrypted email is valid and decrypts
      if (!u.email_encrypted) {
        needsUpdate = true;
      } else {
        try {
          const decrypted = decryptEmail(u.email_encrypted);
          if (decrypted !== emailStr) {
            needsUpdate = true;
          }
        } catch {
          needsUpdate = true;
        }
      }

      if (needsUpdate) {
        const encrypted = encryptEmail(emailStr);
        await client.query(
          `UPDATE users SET email_hash = $1, email_encrypted = $2 WHERE id = $3`,
          [expectedHash, encrypted, u.id]
        );
        updatedCount++;
      } else {
        unchangedCount++;
      }
    }

    console.log(`Backfill summary for ${target.name}:`);
    console.log(`  - Records updated with hash & encryption : ${updatedCount}`);
    console.log(`  - Records already up to date (unchanged): ${unchangedCount}`);
    console.log(`  - Records skipped (empty/null email)    : ${skippedEmptyCount}`);
  } catch (err: any) {
    console.error(`Error backfilling ${target.name}:`, err.message);
    throw err;
  } finally {
    await client.end().catch(() => {});
  }
}

export async function runBackfill(connectionString?: string) {
  if (connectionString) {
    await backfillDatabase({
      name: "Explicit Connection Target",
      config: { connectionString },
    });
    return;
  }

  const targets: DatabaseTarget[] = [];

  // In production or single-target mode, ONLY backfill DATABASE_URL
  if (process.env.NODE_ENV === "production" || process.env.TARGET_DB_ONLY === "true") {
    if (process.env.DATABASE_URL) {
      targets.push({
        name: "Production Database (DATABASE_URL)",
        config: { connectionString: process.env.DATABASE_URL },
      });
    }
    for (const t of targets) {
      await backfillDatabase(t);
    }
    console.log("\n[SUCCESS] Idempotent backfill completed for target database.");
    return;
  }

  // 1. Local Windows PostgreSQL (cps-dev on port 5432)
  if (process.env.DATABASE_URL) {
    targets.push({
      name: "Local Windows PostgreSQL (port 5432, database cps-dev)",
      config: { connectionString: process.env.DATABASE_URL },
    });
  }

  // 2. Local Windows PostgreSQL Test DB (cps_test on port 5432)
  const testDbUrl =
    process.env.TEST_DATABASE_URL ||
    (process.env.DATABASE_URL ? process.env.DATABASE_URL.replace("/cps-dev", "/cps_test") : "");
  if (testDbUrl && testDbUrl !== process.env.DATABASE_URL) {
    targets.push({
      name: "Local Windows PostgreSQL Test DB (port 5432, database cps_test)",
      config: { connectionString: testDbUrl },
    });
  }

  // 3. Docker PostgreSQL (cps-dev on port 5433)
  let dockerPassword = process.env.POSTGRES_PASSWORD;
  if (!dockerPassword) {
    const dockerEnvPath = path.resolve(__dirname, "../../deployment/docker/.env.docker");
    if (fs.existsSync(dockerEnvPath)) {
      const parsed = dotenv.parse(fs.readFileSync(dockerEnvPath));
      dockerPassword = parsed.POSTGRES_PASSWORD;
    }
  }

  if (dockerPassword) {
    targets.push({
      name: "Docker PostgreSQL (port 5433, database cps-dev)",
      config: {
        host: "localhost",
        port: 5433,
        user: "postgres",
        password: dockerPassword,
        database: "cps-dev",
      },
    });
  }

  for (const t of targets) {
    try {
      await backfillDatabase(t);
    } catch (err: any) {
      if (t.name.includes("Docker") || t.name.includes("Test DB")) {
        console.warn(`[WARN] Optional local dev target ${t.name} skipped: ${err.message}`);
      } else {
        throw err;
      }
    }
  }

  console.log("\n[SUCCESS] Idempotent backfill completed across all target databases.");
}

const isMainScript = fileURLToPath(import.meta.url) === process.argv[1];
if (isMainScript) {
  runBackfill().catch((e) => {
    console.error("Backfill failed:", e);
    process.exit(1);
  });
}
