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
import { poundsToPence } from "../lib/money.js";
import { CONTRACT_TYPES } from "../config/contractConfig.js";

dotenv.config();

if (process.env.NODE_ENV === "production") {
  throw new Error("seed-contracts must not run in production (Data Controller rule — no real contract data).");
}

const SEED_REFERENCE_PREFIX = "SEED-CONTRACT";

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
    await (Contract as any).create({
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
      requiredSkills: [{ skill: "Structured Medication Review", minExperienceYears: 1 }],
      minClinicians: 1,
      newBusinessOrRenewal: "new_business",
      notes: "Seed contract — no real data.",
    });
    created += 1;
  }

  console.log(`[SEED CONTRACTS] Created ${created} seed contract(s): ${CONTRACT_TYPES.join(", ")}.`);
  process.exit(0);
}

run().catch((err) => {
  console.error("[SEED CONTRACTS] Failed:", err);
  process.exit(1);
});
