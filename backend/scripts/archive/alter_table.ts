import { query } from '../../config/db.js';

async function run() {
  try {
    await query(`ALTER TABLE hubspot_record_mappings ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'hubspot'`);
    console.log('Added provider column');
  } catch (e) {
    console.error(e);
  }
}

if (process.argv[1]?.includes('alter_table')) {
  run().then(() => process.exit(0));
}
