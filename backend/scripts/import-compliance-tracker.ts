/**
 * scripts/import-compliance-tracker.ts
 *
 * CMP 12: the one-off import of the Excel compliance trackers. The rules are in lib/complianceImport.ts.
 *
 * Without --execute it only reports what it would do. To write, name the database, so that the import cannot
 * reach another one than intended: run it on the test environment first. The DPIA (Module 01 AUTH 12) must
 * cover these documents before real data is loaded (section 10 pt19).
 *
 * Usage:
 *   npm run compliance:import -- tracker.xlsx [another.xlsx]
 *   npm run compliance:import -- tracker.xlsx --execute --database=<name>
 */
import path from "path";
import { query } from "../config/db.js";
import { planImport, readTracker, runImport, type TrackerRow } from "../lib/complianceImport.js";
import { getAuditFailureCount } from "../middleware/auditLogger.js";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const files = args.filter((a) => !a.startsWith("--"));
  const execute = args.includes("--execute");
  const named = args.find((a) => a.startsWith("--database="))?.split("=")[1];
  const unknown = args.find((a) => a.startsWith("--") && a !== "--execute" && !a.startsWith("--database="));
  if (unknown) throw new Error(`Unknown option ${unknown}`);
  if (!files.length) throw new Error("Name the tracker: npm run compliance:import -- tracker.xlsx [--execute --database=<name>]");

  const database = (await query("SELECT current_database() AS name")).rows[0].name;
  console.log(`Database: ${database}${execute ? "" : " (nothing is written without --execute)"}`);
  if (execute && named !== database) throw new Error(`Add --database=${database} to confirm that this is the database to write to`);

  const rows: TrackerRow[] = [];
  for (const file of files) {
    const read = await readTracker(path.resolve(file), path.basename(file));
    rows.push(...read.rows);
    for (const sheet of read.skipped) console.log(`Skipped: ${sheet} has no clinician, document type, expiry date and status columns`);
  }

  const plan = await planImport(rows);
  console.log(`Rows read: ${rows.length}`);
  console.log(`  to import, with no file on record: ${plan.add.length} (${plan.add.filter((i) => i.status === "expired").length} expired)`);
  console.log(`  on record already, left as they are: ${plan.onRecord.length}`);
  console.log(`  not held according to the tracker: ${plan.notHeld.length}`);
  console.log(`  the same as another row: ${plan.repeated.length}`);
  console.log(`  to correct in the tracker: ${plan.problems.length}`);
  for (const { where, problem } of plan.problems) console.log(`    ${where}: ${problem}`);

  if (!execute) return;
  console.log(`Imported: ${await runImport(plan)}`);
  if (getAuditFailureCount() > 0) throw new Error("The documents were imported but the audit entry could not be written");
}

main().then(() => process.exit(0), (err) => {
  console.error(`Import failed: ${err.message}`);
  process.exit(1);
});
