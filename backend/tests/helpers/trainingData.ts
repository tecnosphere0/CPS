import { inTransaction, query } from "../../config/db.js";

/**
 * Takes records of a test away that nobody can delete in the application or the database, such as a submitted reflection
 * or the acknowledgement of an MHRA alert. Only for cleaning up between tests: the locks are off in this transaction only.
 */
const LOCKED = ["supervisions", "mhra_acknowledgements"];
export const removeTestData = (...statements: string[]): Promise<void> =>
  inTransaction(async () => {
    for (const table of LOCKED) await query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
    for (const statement of statements) await query(statement);
    for (const table of LOCKED) await query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
  });
