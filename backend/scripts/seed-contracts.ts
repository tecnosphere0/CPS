/**
 * Seeds dev/test contract records — one per CON 01 type (ARRS, EA, Direct) linked to seed
 * clients. NO real contract or signatory data (Master SDA 16). Dev/test only — refuses to run
 * when NODE_ENV=production.
 *
 * Run: node scripts/seed-contracts.js
 */
import dotenv from "dotenv";
import { initDB } from "../config/db.js";
import Contract from "../models/Contract.js";
import ContractRequiredSkill from "../models/ContractRequiredSkill.js";
import PCN from "../models/PCN.js";
import Practice from "../models/Practice.js";
import { poundsToPence } from "../lib/money.js";
import { CONTRACT_TYPES } from "../config/contractConfig.js";

dotenv.config();

if (process.env.NODE_ENV === "production") {
  throw new Error("seed-contracts must not run in production (Data Controller rule — no real contract data).");
}

const SEED_REFERENCE_PREFIX = "SEED-CONTRACT";
const MIGRATED_REFERENCE_PREFIX = "MIGRATED-CONTRACT";

/**
 * §10 pt2 ONE-SOURCE-OF-TRUTH migration (dev/test): move each existing PCN/Practice's inline
 * contract fields (type / dates / documents) INTO the contracts store as a real Contract, then
 * clear those fields on the client record (hourly rate + rate history stay on the client until M09).
 * Idempotent: a client that already has a contract (any reference) is skipped; the migrated contract
 * uses a MIGRATED-CONTRACT-<clientId> reference. Dev/test only (production is refused above).
 */
async function migrateClientContractFields(): Promise<number> {
  let migrated = 0;
  const sources: Array<{ model: any; clientType: "PCN" | "Practice"; signedKey: string; startKey?: string; renewalKey?: string; expiryKey?: string }> = [
    { model: PCN, clientType: "PCN", signedKey: "", startKey: "contractStartDate", renewalKey: "contractRenewalDate", expiryKey: "contractExpiryDate" },
    { model: Practice, clientType: "Practice", signedKey: "contractSignedDate" },
  ];

  for (const src of sources) {
    const clients: any[] = await (src.model as any).find({});
    for (const client of clients) {
      const clientId = String(client._id ?? client.id);
      const hasContractData =
        (client.contractType && String(client.contractType).trim()) ||
        client.contractStartDate || client.contractRenewalDate || client.contractExpiryDate ||
        client.contractSignedDate ||
        (Array.isArray(client.contractDocuments) && client.contractDocuments.length > 0);
      if (!hasContractData) continue;

      // Skip if this client already has ANY contract (don't duplicate).
      const existingForClient: any[] = await (Contract as any).find({ client: clientId, clientType: src.clientType });
      if (existingForClient && existingForClient.length > 0) {
        // still clear the stale inline fields so the client stops being a second source of truth
        await clearClientContractFields(src.model, clientId, src.clientType);
        continue;
      }

      await (Contract as any).create({
        title: `${client.name || "Client"} contract (migrated)`,
        reference: `${MIGRATED_REFERENCE_PREFIX}-${clientId}`,
        clientType: src.clientType,
        client: clientId,
        clientName: client.name || "",
        contractType: client.contractType || "Direct",
        status: "active",
        startDate: client.contractStartDate ?? null,
        endDate: client.contractExpiryDate ?? null,
        renewalDate: client.contractRenewalDate ?? null,
        signedDate: client.contractSignedDate ?? null,
        contractDocuments: Array.isArray(client.contractDocuments) ? client.contractDocuments : [],
        currency: "GBP",
        newBusinessOrRenewal: "new_business",
        notes: "Migrated from the client record (§10 pt2 one-source-of-truth).",
      });
      await clearClientContractFields(src.model, clientId, src.clientType);
      migrated += 1;
    }
  }
  return migrated;
}

async function clearClientContractFields(model: any, clientId: string, clientType: "PCN" | "Practice") {
  const set: any =
    clientType === "PCN"
      ? { contractType: "", contractStartDate: null, contractRenewalDate: null, contractExpiryDate: null, contractDocuments: [] }
      : { contractType: "", contractSignedDate: null, contractDocuments: [] };
  await (model as any).findByIdAndUpdate(clientId, { $set: set });
}

// Placeholder seed clients (PCN-level per A-pt3). Clearly fake — not real client data.
const SEED_CLIENTS: Record<string, { clientId: string; clientName: string }> = {
  ARRS:   { clientId: "seed-pcn-arrs",   clientName: "SEED PCN (ARRS)" },
  EA:     { clientId: "seed-pcn-ea",     clientName: "SEED PCN (EA)" },
  Direct: { clientId: "seed-pcn-direct", clientName: "SEED PCN (Direct)" },
};

async function run() {
  await initDB();

  // Remove any previous seed contracts so re-running is idempotent.
  const existing: any[] = await (Contract as any).find({});
  for (const c of existing) {
    if (typeof c.reference === "string" && c.reference.startsWith(SEED_REFERENCE_PREFIX)) {
      await (Contract as any).findByIdAndDelete(String(c._id));
    }
  }

  let created = 0;
  for (const type of CONTRACT_TYPES) {
    const client = SEED_CLIENTS[type];
    const contract: any = await (Contract as any).create({
      title: `SEED ${type} Contract`,
      reference: `${SEED_REFERENCE_PREFIX}-${type}`,
      clientType: "PCN",
      client: client.clientId,
      clientName: client.clientName,
      contractType: type,
      service: "Seed service (dev/test only)",
      status: "active",
      startDate: "2026-04-01",
      endDate: "2027-03-31",
      renewalDate: "2027-01-01",
      renewalDiscussionDate: "2026-12-01",
      currency: "GBP",
      contractValuePence: poundsToPence(100000),
      annualValuePence: poundsToPence(100000),
      hourlyRatePence: poundsToPence(45),
      minClinicians: 1,
      newBusinessOrRenewal: "new_business",
      notes: "Seed contract — no real data.",
    });
    // §10 Q1 — required skills live in the real link table, not on the contract JSON.
    await (ContractRequiredSkill as any).replaceForContract(String(contract._id), [
      { skill: "Structured Medication Review", minExperienceYears: 1 },
    ]);
    created += 1;
  }

  // §10 pt2 — migrate any existing client inline contract fields into the contracts store.
  const migrated = await migrateClientContractFields();

  console.log(`[SEED CONTRACTS] Created ${created} seed contract(s): ${CONTRACT_TYPES.join(", ")}.`);
  console.log(`[SEED CONTRACTS] Migrated ${migrated} client contract(s) into the contracts store (§10 pt2).`);
  process.exit(0);
}

run().catch((err) => {
  console.error("[SEED CONTRACTS] Failed:", err);
  process.exit(1);
});
