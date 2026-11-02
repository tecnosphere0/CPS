import { query, mergeAppRecordData, findAppRecordById } from '../../../config/db.js';
import { enqueueHubSpotJob } from '../../../integrations/hubspot/hubspot.sync.js';
import { generatePayloadHash } from '../../../integrations/hubspot/hubspot.mapping.js';
import PCN from '../../../models/PCN.js';
import Practice from '../../../models/Practice.js';

const isExecute = process.argv.includes('--execute');
const limitArg = process.argv.find(arg => arg.startsWith('--limit='));
const limit = limitArg ? parseInt(limitArg.split('=')[1], 10) : 50;

export async function runBackfill() {
  console.log(`Starting HubSpot Backfill Script`);
  console.log(`Mode: ${isExecute ? 'EXECUTE' : 'DRY-RUN'}`);
  console.log(`Batch Limit: ${limit}\n`);

  try {
    const pcns = await PCN.find().lean();
    const practices = await Practice.find().lean();
    
    console.log(`Found ${pcns.length} total PCNs.`);
    console.log(`Found ${practices.length} total Practices.\n`);

    const eligibleEntities = [
      ...pcns.map((p: any) => ({ ...p, entityType: 'pcn' })),
      ...practices.map((p: any) => ({ ...p, entityType: 'practice' }))
    ].filter(e => e.isActive !== false);

    console.log(`Total Active Entities: ${eligibleEntities.length}`);

    let processedCount = 0;
    let skippedMappedCount = 0;
    let skippedQueuedCount = 0;
    let failedMappingReportedCount = 0;
    let errorCount = 0;

    for (const entity of eligibleEntities) {
      if (processedCount >= limit) break;

      try {
        const entityIdStr = entity._id.toString();
        
        // 1. Skip if valid mapping exists with non-empty hubspot_object_id and successful sync_status
        const mappingRes = await query(`
          SELECT hubspot_object_id, sync_status FROM hubspot_record_mappings 
          WHERE provider = 'hubspot' AND cps_entity_type = $1 AND cps_entity_id = $2
        `, [entity.entityType, entityIdStr]);
        
        if ((mappingRes.rowCount ?? 0) > 0) {
          const m = mappingRes.rows[0];
          if (m.hubspot_object_id && m.sync_status === 'synced') {
            skippedMappedCount++;
            continue;
          } else {
            console.log(`[REPORT] ${entity.entityType.toUpperCase()} ${entityIdStr} mapping exists but is incomplete/failed (ID: ${m.hubspot_object_id}, status: ${m.sync_status})`);
            failedMappingReportedCount++;
          }
        }

        // Prepare hash for queue check
        const hash = generatePayloadHash(entityIdStr, entity, entity.entityType);
        const idempotencyKey = `hubspot:${entity.entityType}:${entityIdStr}:${hash}`;

        // 2. Skip if a pending or processing job already exists for the same normalized payload
        const queueRes = await query(`
          SELECT 1 FROM integration_sync_jobs
          WHERE idempotency_key = $1 AND status IN ('pending', 'processing')
        `, [idempotencyKey]);

        if ((queueRes.rowCount ?? 0) > 0) {
          skippedQueuedCount++;
          continue;
        }

        if (isExecute) {
          // Explicitly set hubspotSyncEnabled to true on the record
          await mergeAppRecordData(entity.entityType === 'pcn' ? PCN : Practice, entityIdStr, { hubspotSyncEnabled: true });
          
          // Re-fetch to ensure we have the fully normalized payload
          const updatedEntity = await findAppRecordById(entity.entityType === 'pcn' ? PCN : Practice, entityIdStr);
          
          await enqueueHubSpotJob('upsert', entity.entityType, entityIdStr, { entity: updatedEntity, entityType: entity.entityType }, idempotencyKey);
          
          console.log(`[ENQUEUED] ${entity.entityType.toUpperCase()} ${entityIdStr} - ${entity.name}`);
        } else {
          console.log(`[DRY-RUN: WOULD ENQUEUE] ${entity.entityType.toUpperCase()} ${entityIdStr} - ${entity.name} (Hash: ${hash.substring(0,8)}...)`);
        }
        
        processedCount++;
      } catch (err: any) {
        console.error(`[ERROR] Failed to process ${entity.entityType} ${entity._id}: ${err.message}`);
        errorCount++;
      }
    }

    console.log(`\n--- Backfill Summary ---`);
    console.log(`Mode: ${isExecute ? 'EXECUTE' : 'DRY-RUN'}`);
    console.log(`Processed (Enqueued/Would Enqueue): ${processedCount}`);
    console.log(`Skipped (Already Validly Mapped): ${skippedMappedCount}`);
    console.log(`Skipped (Already Queued with Same Payload): ${skippedQueuedCount}`);
    console.log(`Reported (Failed/Incomplete Mappings): ${failedMappingReportedCount}`);
    console.log(`Errors: ${errorCount}`);

  } catch (err: any) {
    console.error('Fatal Script Error:', err.message);
  }
}

// Only execute when run directly from command line
if (process.argv[1]?.includes('backfill_hubspot')) {
  runBackfill().then(() => process.exit(0)).catch(err => {
    console.error("Backfill execution error:", err);
    process.exit(1);
  });
}
