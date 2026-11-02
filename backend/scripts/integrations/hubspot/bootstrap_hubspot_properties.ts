import { hubspotClient } from '../../../integrations/hubspot/hubspot.client.js';

const propertiesToCreate = [
  { name: "cps_contract_type", label: "CPS Contract Type", type: "enumeration", fieldType: "select", groupName: "companyinformation", options: [
      { label: "ARRS", value: "ARRS", hidden: false },
      { label: "EA", value: "EA", hidden: false },
      { label: "Direct", value: "Direct", hidden: false }
  ]},
  { name: "cps_hourly_rate", label: "CPS Hourly Rate", type: "number", fieldType: "number", groupName: "companyinformation" },
  { name: "cps_contract_start_date", label: "CPS Contract Start Date", type: "date", fieldType: "date", groupName: "companyinformation" },
  { name: "cps_contract_renewal_date", label: "CPS Contract Renewal Date", type: "date", fieldType: "date", groupName: "companyinformation" },
  { name: "cps_contract_expiry_date", label: "CPS Contract Expiry Date", type: "date", fieldType: "date", groupName: "companyinformation" },
  { name: "cps_xero_code", label: "CPS Xero Code", type: "string", fieldType: "text", groupName: "companyinformation" },
  { name: "cps_xero_reference", label: "CPS Xero Reference", type: "string", fieldType: "text", groupName: "companyinformation" }
];

export async function bootstrapHubSpotProperties() {
  console.log("Bootstrapping HubSpot properties...");
  for (const prop of propertiesToCreate) {
    try {
      await hubspotClient.post('/crm/v3/properties/companies', prop);
      console.log(`Created property: ${prop.name}`);
    } catch (e: any) {
      if (e.response?.status === 409) {
        console.log(`Property already exists: ${prop.name}`);
      } else {
        console.error(`Failed to create property ${prop.name}:`, e.response?.data || e.message);
      }
    }
  }
}

// Only execute when run directly from command line
if (process.argv[1]?.includes('bootstrap_hubspot_properties')) {
  bootstrapHubSpotProperties().then(() => process.exit(0)).catch(err => {
    console.error("Bootstrap error:", err);
    process.exit(1);
  });
}
