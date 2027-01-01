/**
 * scripts/move-compliance-files.ts
 *
 * Moves the compliance files that were stored with a public address to the private store (CMP 11). Keep the settings of
 * the old store (STORAGE_DRIVER, BLOB_*) next to those of the private one (PRIVATE_*) while it runs. It can be run again.
 *
 * Usage:
 *   npm run compliance:move-files                                   says how many there are
 *   npm run compliance:move-files -- --execute --database=<name>    moves them
 */
import { query } from "../config/db.js";
import { filesToMove, moveFiles } from "../lib/complianceFileMove.js";
import { privateStorage } from "../services/privateStorage.js";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const execute = args.includes("--execute");
  const database = (await query("SELECT current_database() AS name")).rows[0].name;
  console.log(`Database: ${database}. Private store: ${privateStorage().driver}. Files outside it: ${(await filesToMove()).length}`);
  if (!execute) { console.log("Nothing is moved without --execute"); return; }
  if (!args.includes(`--database=${database}`)) throw new Error(`Add --database=${database} to confirm that this is the database to write to`);
  const { moved, notFound, failed, left } = await moveFiles();
  console.log(`Moved: ${moved}`);
  for (const [what, names] of Object.entries({ "Not found": notFound, "Not moved": failed, "Moved, but the original is still there": left })) {
    for (const name of names) console.log(`${what}: ${name}`);
  }
  if (failed.length || left.length) process.exitCode = 1;
}

main().then(() => process.exit(), (err) => {
  console.error(`Failed: ${err.message}`);
  process.exit(1);
});
