import { query } from '../../config/db.js';

async function clear() {
  await query(`DELETE FROM integration_sync_jobs WHERE provider = 'hubspot'`);
  console.log('Cleared hubspot queue');
}

if (process.argv[1]?.includes('clear_queue')) {
  clear().then(() => process.exit(0));
}
