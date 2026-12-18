import dotenv from "dotenv";
dotenv.config();
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import Contract from "../models/Contract.js";
import ContractAdjustment from "../models/ContractAdjustment.js";
import { poundsToPence, penceToPounds, formatPence, isValidPence } from "../lib/money.js";
import {
  CONTRACT_TYPES,
  CONTRACT_CLIENT_TYPES,
  CONTRACT_STATUSES,
  CONTRACT_DOC_TYPES,
  CONTRACT_ADJUSTMENT_TYPES,
  CONTRACT_ADJUSTMENT_BASES,
} from "../config/contractConfig.js";

/**
 * Module 04 / Step 1 — contract record + adjustment child + inline document repository, on the
 * JSON app_records layer. Monetary values are integer pence (A-money). Data-model only: no
 * routes, RBAC, or DocuSign integration (those are Step 2+). cps_test only.
 */

const idOf = (e: any) => String(e?._id ?? e?.id ?? "");

describe("Module 04 / Step 1 — contract record, adjustment child, money, documents", () => {
  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL || process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    await setupTestDb();
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it("config enums expose the flagged Module-04 defaults", () => {
    expect(CONTRACT_CLIENT_TYPES).toEqual(["PCN", "Practice"]); // A-pt3: one client, PCN|Practice
    expect(CONTRACT_TYPES).toEqual(["ARRS", "EA", "Direct"]);
    expect(CONTRACT_STATUSES).toContain("renewal_due");
    expect(CONTRACT_DOC_TYPES).toContain("Signed Contract");
    expect(CONTRACT_ADJUSTMENT_TYPES).toEqual(["increase", "decrease"]);
    expect(CONTRACT_ADJUSTMENT_BASES).toEqual(["hours", "value"]);
  });

  it("money helper round-trips pounds↔pence and formats GBP", () => {
    expect(poundsToPence(1234.56)).toBe(123456);
    expect(poundsToPence("45")).toBe(4500);
    expect(poundsToPence(null)).toBeNull();
    expect(penceToPounds(123456)).toBe(1234.56);
    expect(isValidPence(123456)).toBe(true);
    expect(isValidPence(1234.56)).toBe(false); // must be integer minor units
    expect(formatPence(123456)).toBe("£1,234.56");
  });

  it("CON 01 — persists the contract record shape and links to one PCN client (A-pt3)", async () => {
    const c: any = await (Contract as any).create({
      title: "2026 ARRS Pharmacy Contract",
      reference: "CPS-2026-ARRS-001",
      clientType: "PCN",
      client: "pcn-seed-id",
      clientName: "Test PCN",
      contractType: "ARRS",
      service: "Structured Medication Reviews",
      status: "active",
      startDate: "2026-04-01",
      endDate: "2027-03-31",
      renewalDate: "2027-01-01",
      renewalDiscussionDate: "2026-12-01",
      contractValuePence: poundsToPence(120000),
      annualValuePence: poundsToPence(120000),
      hourlyRatePence: poundsToPence(45),
      requiredSkills: [{ skill: "SMR", experienceYears: 2, level: "experienced" }],
      requiredSystems: ["EMIS"],
      minClinicians: 2,
      ownerUser: "user-ops-1",
      accountManager: "user-am-1",
      reasonSecured: "Existing relationship",
    });

    const saved: any = await (Contract as any).findById(idOf(c)).lean();
    expect(saved.contractType).toBe("ARRS");
    expect(saved.clientType).toBe("PCN");
    expect(saved.client).toBe("pcn-seed-id");
    expect(saved.status).toBe("active");
    expect(saved.renewalDate).toBe("2027-01-01");
    expect(saved.renewalDiscussionDate).toBe("2026-12-01");
    // CON 09 — money held as integer pence
    expect(saved.contractValuePence).toBe(12000000);
    expect(saved.hourlyRatePence).toBe(4500);
    expect(penceToPounds(saved.hourlyRatePence)).toBe(45);
    // CON 07 — structured required skills
    expect(saved.requiredSkills[0]).toEqual({ skill: "SMR", experienceYears: 2, level: "experienced" });
    expect(saved.minClinicians).toBe(2);
    // A-pt14 ownership
    expect(saved.ownerUser).toBe("user-ops-1");
    expect(saved.accountManager).toBe("user-am-1");
    expect(saved.reasonSecured).toBe("Existing relationship");
    // defaults present
    expect(saved.renewalPresentationStatus).toBe("not_started");
    expect(saved.docusignStatus).toBe("pending"); // canonical §6.1 default
    expect(saved.docusignEnvelope.envelopeId).toBe("");
    expect(Array.isArray(saved.contractDocuments)).toBe(true);
  });

  it("supports one contract of each CON 01 type", async () => {
    for (const t of CONTRACT_TYPES) {
      const c: any = await (Contract as any).create({
        title: `Seed ${t} contract`,
        clientType: "Practice",
        client: `practice-${t}`,
        contractType: t,
        status: "active",
      });
      const saved: any = await (Contract as any).findById(idOf(c)).lean();
      expect(saved.contractType).toBe(t);
      expect(saved.clientType).toBe("Practice");
    }
  });

  it("CON 02/03 — holds inline repository documents with signing metadata", async () => {
    const c: any = await (Contract as any).create({
      title: "Doc-repo contract",
      clientType: "PCN",
      client: "pcn-doc",
      contractType: "ARRS",
      contractDocuments: [
        {
          docName: "2026 ARRS Signed Contract",
          docType: "Signed Contract",
          status: "signed",
          fileUrl: "http://localhost:5055/uploads/contracts/signed.pdf",
          fileName: "signed.pdf",
          version: 1,
          uploadedBy: "user-ops-1",
          signingStatus: "completed",
          docusignEnvelopeId: "env-123",
        },
      ],
    });
    const saved: any = await (Contract as any).findById(idOf(c)).lean();
    expect(saved.contractDocuments).toHaveLength(1);
    expect(saved.contractDocuments[0].docType).toBe("Signed Contract");
    expect(saved.contractDocuments[0].signingStatus).toBe("completed");
    expect(saved.contractDocuments[0].docusignEnvelopeId).toBe("env-123");
  });

  it("CON 06 — persists a mid-contract adjustment (A-pt7 shape) linked to the contract", async () => {
    const c: any = await (Contract as any).create({
      title: "Adjustment contract",
      clientType: "PCN",
      client: "pcn-adj",
      contractType: "Direct",
      status: "active",
      hourlyRatePence: poundsToPence(40),
    });

    const adj: any = await (ContractAdjustment as any).create({
      contract: idOf(c),
      type: "increase",
      basis: "value",
      amount: poundsToPence(500),      // £500 uplift, in pence
      adjustedSpendPence: poundsToPence(500),
      startDate: "2026-07-01",
      reason: "Additional sessions",
      approvedBy: "user-director-1",
      createdBy: "user-ops-1",
    });

    const savedAdj: any = await (ContractAdjustment as any).findById(idOf(adj)).lean();
    expect(savedAdj.contract).toBe(idOf(c));
    expect(savedAdj.type).toBe("increase");
    expect(savedAdj.basis).toBe("value");
    expect(savedAdj.amount).toBe(50000);
    expect(savedAdj.adjustedSpendPence).toBe(50000);
    expect(savedAdj.approvedBy).toBe("user-director-1");

    // the adjustment is queryable by its contract link (CON 06/CON 11 history)
    const history: any[] = await (ContractAdjustment as any).find({ contract: idOf(c) });
    expect(history).toHaveLength(1);
    expect(idOf(history[0])).toBe(idOf(adj));
  });

  it("CON 10 — tracks renewal presentation state", async () => {
    const c: any = await (Contract as any).create({
      title: "Renewal-presentation contract",
      clientType: "Practice",
      client: "practice-rp",
      contractType: "Direct",
      status: "renewal_due",
    });
    await (Contract as any).findByIdAndUpdate(idOf(c), {
      $set: {
        renewalPresentationStatus: "presented",
        "renewalPresentation.preparedBy": "user-ops-1",
        "renewalPresentation.outcome": "pending",
      },
    });
    const saved: any = await (Contract as any).findById(idOf(c)).lean();
    expect(saved.renewalPresentationStatus).toBe("presented");
    expect(saved.renewalPresentation.outcome).toBe("pending");
    expect(saved.status).toBe("renewal_due");
  });
});
