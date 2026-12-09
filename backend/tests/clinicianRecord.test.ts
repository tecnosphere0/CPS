import dotenv from "dotenv";
dotenv.config();
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import Clinician from "../models/Clinician.js";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";
import ClinicianLeaveEntry from "../models/ClinicianLeaveEntry.js";
import ClinicianScopeOfPractice from "../models/ClinicianScopeOfPractice.js";
import ClinicianClientHistory from "../models/ClinicianClientHistory.js";
import RestrictedClinician from "../models/RestrictedClinician.js";
import { deriveIsRestricted, isRestrictedAtEntity } from "../lib/clinicianRestriction.js";
import { sanitizeLeavePayload } from "../lib/leaveSerializer.js";

/**
 * Module 03 / Step 1 — clinician record + child shapes (JSON app_records layer),
 * is_restricted derivation (flagged client only; other clients NOT blocked — CLN 12),
 * and leave-balance redaction (a clinician can never read balances). cps_test only.
 */

const idOf = (e: any) => String(e?._id ?? e?.id ?? "");

describe("Module 03 / Step 1 — clinician record, children, restriction, redaction", () => {
  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL || process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    await setupTestDb();
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it("persists the §6.1 clinician record shape", async () => {
    const c: any = await (Clinician as any).create({
      fullName: "Test Pharmacist",
      clinicianType: "pharmacist",
      gphcNumber: "9000001",
      gphcExpiry: "2027-01-31",
      contractType: "employed",
      compliancePercentage: 75,
      status: "active",
      availability: { shape: "weekly", days: ["Mon", "Tue"], hours: 16, notes: "" },
      shadowing: { days: ["Wed"], times: "mornings" },
      cppeStatus: { enrolled: true, startDate: "2026-01-01", progressPct: 40 },
    });
    const saved: any = await (Clinician as any).findById(idOf(c)).lean();
    expect(saved.clinicianType).toBe("pharmacist");
    expect(saved.gphcNumber).toBe("9000001");
    expect(saved.gphcExpiry).toBe("2027-01-31");
    expect(saved.contractType).toBe("employed");
    expect(saved.compliancePercentage).toBe(75);
    expect(saved.status).toBe("active");
    expect(saved.availability.hours).toBe(16);
    expect(saved.shadowing.times).toBe("mornings");
    expect(saved.cppeStatus.startDate).toBe("2026-01-01");
  });

  it("defaults are the §6.1/§10 sensible defaults", async () => {
    const c: any = await (Clinician as any).create({ fullName: "Defaults Clinician" });
    expect(c.status).toBe("onboarding");
    expect(c.contractType).toBe("employed");
    expect(c.compliancePercentage).toBe(0);
    expect(c.availability.shape).toBe("weekly");
  });

  it("persists child shapes linked by clinician_id", async () => {
    const c: any = await (Clinician as any).create({ fullName: "Child Owner", clinicianType: "ip" });
    const cid = idOf(c);

    await (ClinicianComplianceDoc as any).create({ clinician: cid, docName: "DBS Certificate", status: "approved", mandatory: true });
    await (ClinicianLeaveEntry as any).create({ clinician: cid, leaveType: "annual", days: 3.5, startDate: "2026-02-01", endDate: "2026-02-05" });
    await (ClinicianScopeOfPractice as any).create({ clinician: cid, workstreams: [{ name: "SMR", activelyUsing: true }], systemsInUse: [{ name: "EMIS", accessGranted: true }] });
    await (ClinicianClientHistory as any).create({ clinician: cid, contract: "ARRS", status: "active", systemAccess: [{ system: "EMIS", status: "granted" }] });

    expect((await (ClinicianComplianceDoc as any).find({ clinician: cid }).lean())).toHaveLength(1);
    const leaves = await (ClinicianLeaveEntry as any).find({ clinician: cid }).lean();
    expect(leaves[0].days).toBe(3.5);
    const scope = await (ClinicianScopeOfPractice as any).find({ clinician: cid }).lean();
    expect(scope[0].workstreams[0].name).toBe("SMR");
    const hist = await (ClinicianClientHistory as any).find({ clinician: cid }).lean();
    expect(hist[0].systemAccess[0].system).toBe("EMIS");
  });

  it("derives is_restricted from Module 02 data — flagged client only; other clients NOT blocked (CLN 12)", async () => {
    const c: any = await (Clinician as any).create({ fullName: "Restricted Elsewhere", clinicianType: "technician" });
    const cid = idOf(c);
    const flagged = "practice-A-id";
    const other = "practice-B-id";

    await (RestrictedClinician as any).create({
      clinician: cid, entityType: "practice", entityId: flagged, reason: "conflict", isActive: true,
    });

    // badge/filter: restricted somewhere
    expect(await deriveIsRestricted(cid)).toBe(true);
    // booking gate: blocked ONLY at the flagged client
    expect(await isRestrictedAtEntity(cid, "practice", flagged)).toBe(true);
    // a non-flagged client must NOT be blocked
    expect(await isRestrictedAtEntity(cid, "practice", other)).toBe(false);
    expect(await isRestrictedAtEntity(cid, "pcn", flagged)).toBe(false); // different entityType
  });

  it("a clinician with no restriction rows derives is_restricted=false", async () => {
    const c: any = await (Clinician as any).create({ fullName: "Unrestricted", clinicianType: "pharmacist" });
    expect(await deriveIsRestricted(idOf(c))).toBe(false);
  });

  it("an inactive (lifted) restriction does not count", async () => {
    const c: any = await (Clinician as any).create({ fullName: "Lifted", clinicianType: "ip" });
    const cid = idOf(c);
    await (RestrictedClinician as any).create({ clinician: cid, entityType: "practice", entityId: "x", isActive: false });
    expect(await deriveIsRestricted(cid)).toBe(false);
    expect(await isRestrictedAtEntity(cid, "practice", "x")).toBe(false);
  });

  it("redacts leave balances from a clinician but not from management", () => {
    const payload = { leaveType: "annual", days: 3, balance: 12, remaining: 9, entitlement: 28, taken: 19 };

    const forClinician: any = sanitizeLeavePayload(payload, "clinician");
    expect(forClinician.balance).toBeUndefined();
    expect(forClinician.remaining).toBeUndefined();
    expect(forClinician.entitlement).toBeUndefined();
    expect(forClinician.taken).toBeUndefined();
    expect(forClinician.days).toBe(3); // non-balance fields survive

    const forOps: any = sanitizeLeavePayload(payload, "ops_manager");
    expect(forOps.balance).toBe(12);
    expect(forOps.remaining).toBe(9);
    expect(forOps.entitlement).toBe(28);
  });
});
