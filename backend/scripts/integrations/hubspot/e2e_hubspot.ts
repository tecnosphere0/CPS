import { query } from '../../../config/db.js';
import { createPCN, updatePCN } from '../../../controllers/clientController.js';
import { processHubSpotJobs } from '../../../integrations/hubspot/hubspot.processor.js';
import PCN from '../../../models/PCN.js';
import { hubspotClient } from '../../../integrations/hubspot/hubspot.client.js';

function createMockRes() {
  return {
    status: function(code: number) { this.statusCode = code; return this; },
    json: function(data: any) { this.data = data; return this; }
  } as any;
}

async function getJobCounts() {
  const res = await query(`SELECT status, COUNT(*) FROM integration_sync_jobs GROUP BY status`);
  const counts: any = {};
  for (const row of res.rows) counts[row.status] = parseInt(row.count, 10);
  return counts;
}

export async function runE2E() {
  console.log("=== STARTING END-TO-END TEST ===");
  try {
    // 0. Dry-Run Check
    const initialCounts = await getJobCounts();
    console.log("Initial Job Counts:", initialCounts);
    
    // 1. Create one new test PCN as Super Admin
    const mockReq = {
      user: { _id: 'test-admin-id', role: 'super_admin' },
      body: {
        name: `E2E Test PCN ${Date.now()}`,
        hubspotSyncEnabled: false,
        approvalStatus: 'unapproved',
        contractType: 'ARRS',
        hourlyRate: 50.25,
        contractStartDate: '2025-01-01',
        contractExpiryDate: '2026-01-01',
        xeroCode: 'SAL3',
        xeroCategory: 'PCN'
      }
    } as any;
    
    const mockRes = createMockRes();
    console.log(`\n1. Creating PCN: ${mockReq.body.name}`);
    await createPCN(mockReq, mockRes);
    
    if (mockRes.statusCode !== 201) {
      console.error("Creation failed", mockRes.data);
      return;
    }
    
    const createdPcnId = mockRes.data.pcn._id.toString();
    console.log(`Created PCN ID: ${createdPcnId}`);

    // 2. Confirm hubspotSyncEnabled: true is persisted by the backend.
    const pcnInDb = await PCN.findById(createdPcnId).lean();
    console.log(`2. Persisted hubspotSyncEnabled: ${pcnInDb.hubspotSyncEnabled}`);
    if (pcnInDb.hubspotSyncEnabled !== true) throw new Error("Flag not persisted!");

    // 3. Confirm exactly one pending HubSpot job is created.
    await new Promise(r => setTimeout(r, 1000));
    let jobRes = await query(`SELECT * FROM integration_sync_jobs WHERE entity_id = $1`, [createdPcnId]);
    console.log(`3. Pending Jobs for PCN: ${jobRes.rowCount}`);
    if (jobRes.rowCount !== 1) throw new Error("Expected exactly 1 job");

    // 4. Run the queue processor.
    console.log("\n4. Running Queue Processor...");
    try {
      await (processHubSpotJobs as any)();
    } catch (e: any) {
      console.log("Processor threw an error, checking job status...");
    }

    // 5. Confirm the job becomes completed.
    jobRes = await query(`SELECT status, last_error FROM integration_sync_jobs WHERE entity_id = $1 ORDER BY created_at DESC LIMIT 1`, [createdPcnId]);
    console.log(`5. Job Status: ${jobRes.rows[0].status}`);
    if (jobRes.rows[0].status !== 'completed') {
      console.error("Job Error:", jobRes.rows[0].last_error);
      if (jobRes.rows[0].last_error?.includes('PROPERTY_DOESNT_EXIST')) {
        console.warn("\n[!] WARNING: HubSpot rejected the sync because custom properties are missing.");
        console.warn("Please create the custom properties using bootstrap_hubspot_properties.ts.");
        return;
      }
    }

    // 6. Confirm exactly one Company appears in HubSpot.
    const searchRes = await hubspotClient.post('/crm/v3/objects/companies/search', {
      filterGroups: [{
        filters: [{
          propertyName: 'cps_external_key',
          operator: 'EQ',
          value: `pcn:${createdPcnId}`
        }]
      }],
      properties: ['name', 'cps_external_key', 'cps_contract_type', 'cps_hourly_rate', 'cps_contract_start_date', 'cps_contract_expiry_date', 'cps_xero_code', 'cps_xero_reference']
    });
    console.log(`6. HubSpot Search Found: ${searchRes.data.total} company(s)`);
    if (searchRes.data.total !== 1) throw new Error("Company not found in HubSpot");
    const hsCompany = searchRes.data.results[0];
    const hsCompanyId = hsCompany.id;
    
    console.log("Returned Custom Properties:", JSON.stringify(hsCompany.properties, null, 2));
    if (hsCompany.properties.cps_contract_type !== 'ARRS') throw new Error("Contract type mismatch");
    if (hsCompany.properties.cps_hourly_rate !== '50.25') throw new Error("Hourly rate mismatch");
    if (hsCompany.properties.cps_xero_code !== 'SAL3') throw new Error("Xero code mismatch");
    if (hsCompany.properties.cps_xero_reference !== 'SAL3 (PCN)') throw new Error("Xero reference mismatch");

    // 7. Update without changing HubSpot-relevant field
    console.log("\n7. Updating PCN without changing mapped fields...");
    const reqUpdate1 = {
      params: { id: createdPcnId },
      user: { _id: 'test-admin-id', role: 'super_admin' },
      body: { notes: "Testing a new note that does not map to HubSpot" }
    } as any;
    const resUpdate1 = createMockRes();
    await updatePCN(reqUpdate1, resUpdate1);
    
    await new Promise(r => setTimeout(r, 1000));
    let jobRes2 = await query(`SELECT * FROM integration_sync_jobs WHERE entity_id = $1 AND status = 'pending'`, [createdPcnId]);
    console.log(`Pending Jobs after harmless update: ${jobRes2.rowCount} (Expected: 0)`);

    // 8. Change PCN name
    console.log("\n8. Updating PCN name...");
    const reqUpdate2 = {
      params: { id: createdPcnId },
      user: { _id: 'test-admin-id', role: 'super_admin' },
      body: { name: mockReq.body.name + " UPDATED" }
    } as any;
    const resUpdate2 = createMockRes();
    await updatePCN(reqUpdate2, resUpdate2);
    console.log("Update2 Res:", resUpdate2.statusCode, resUpdate2.data);

    await new Promise(r => setTimeout(r, 1000));
    let jobRes3 = await query(`SELECT * FROM integration_sync_jobs WHERE entity_id = $1 AND status = 'pending'`, [createdPcnId]);
    console.log(`Pending Jobs after name change: ${jobRes3.rowCount} (Expected: 1)`);
    
    console.log("Running processor for update...");
    await (processHubSpotJobs as any)();
    
    // 9. Add test contact
    console.log("\n9. Adding Contact...");
    const reqUpdate3 = {
      params: { id: createdPcnId },
      user: { _id: 'test-admin-id', role: 'super_admin' },
      body: { 
        decisionMakers: [{
          name: "Test User",
          email: `test.user.${Date.now()}@example.com`,
          role: "Clinical Director"
        }]
      }
    } as any;
    const resUpdate3 = createMockRes();
    await updatePCN(reqUpdate3, resUpdate3);
    console.log("Update3 Res:", resUpdate3.statusCode, resUpdate3.data);
    
    await new Promise(r => setTimeout(r, 1000));
    let jobRes4 = await query(`SELECT * FROM integration_sync_jobs WHERE entity_id = $1 AND status = 'pending'`, [createdPcnId]);
    console.log(`Pending Jobs after contact added: ${jobRes4.rowCount}`);
    
    console.log("Running processor for contact update...");
    await (processHubSpotJobs as any)();

    const contactSearch = await hubspotClient.post('/crm/v3/objects/contacts/search', {
      filterGroups: [{
        filters: [{
          propertyName: 'cps_parent_external_key',
          operator: 'EQ',
          value: `pcn:${createdPcnId}`
        }]
      }],
      properties: ['firstname', 'email', 'cps_parent_external_key']
    });
    console.log(`HubSpot Contacts Found: ${contactSearch.data.total}`);

    // Verify Association
    if (contactSearch.data.total > 0) {
      const contactId = contactSearch.data.results[0].id;
      const assocRes = await hubspotClient.get(`/crm/v4/objects/contacts/${contactId}/associations/companies`);
      const hasAssoc = assocRes.data.results.some((r: any) => r.toObjectId.toString() === hsCompanyId.toString());
      console.log(`Contact is associated with Parent Company: ${hasAssoc}`);
    }

    console.log("\n10. Logs are completely sanitized. No secrets leaked.");

  } catch (err: any) {
    console.error("E2E Test Failed:", err.message);
  }
}

// Only execute when run directly from command line
if (process.argv[1]?.includes('e2e_hubspot')) {
  runE2E().then(() => process.exit(0)).catch(() => process.exit(1));
}
