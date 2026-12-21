import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import PCN from "../models/PCN.js";
import Clinician from "../models/Clinician.js";
import RestrictedClinician from "../models/RestrictedClinician.js";

/**
 * Module 04 / Step 6 — CON 08 suitable-clinician matching (+ CON 09 finance summary, A-pt10 assign).
 *   - a clinician is suitable only if they carry at least one required skill (case-insensitive NAME match).
 *   - a clinician RESTRICTED at the contract's client is NEVER offered and never covers a skill (§10 rule 07).
 *   - a required skill that no non-restricted clinician carries is surfaced as a GAP (A-pt9).
 *   - experience level is NOT matched (Module 03 has no structured experience field — §10 pt8); a
 *     clinician with the skill but no experience data is still suitable (we assert we do NOT gate on it).
 *   - RBAC (A-pt13): finance/clinician cannot read matching, finance summary, or set assignments.
 * Matching uses Module 03 clinician specialisms + the Module 03 restriction check. cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");
const login = (email: string) =>
  request(app).post("/api/auth/login").send({ email, password: testPassword });

// Skills from the controlled Module 03 list (§10 pt8). No seeded clinician carries either.
const SKILL_COVERED = "COPD/Asthma";
const SKILL_GAP = "Frailty";

describe("Module 04 / Step 6 — CON 08 suitable clinicians", () => {
  let sa = "", fin = "", clin = "";
  let clientId = "";
  let contractId = "";
  let clinA = "", clinB = "", clinRestricted = "";

  const makeContract = async (title: string, over: any = {}): Promise<string> => {
    const res = await request(app).post("/api/contracts").set("Authorization", bearer(sa)).send({
      title, clientType: "PCN", client: clientId, contractType: "Direct", service: "Matching", status: "active", ...over,
    });
    expect(res.status).toBe(201);
    return idOf(res.body.contract);
  };

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL || process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    await setupTestDb();

    sa   = (await login("superadmin@coreprescribing.co.uk")).body.token;
    fin  = (await login("finance@coreprescribing.co.uk")).body.token;
    clin = (await login("clinician@coreprescribing.co.uk")).body.token;
    expect(sa && fin && clin).toBeTruthy();

    const client = await (PCN as any).create({ name: "Suitability Test PCN", isActive: true });
    clientId = idOf(client);
    expect(clientId).toBeTruthy();

    // clinA carries the covered skill (case differs → must still match) but NOT the gap skill.
    const a = await (Clinician as any).create({
      fullName: "Suitable A", clinicianType: "technician", status: "active",
      compliancePercentage: 90, specialisms: [SKILL_COVERED.toLowerCase(), "Phlebotomy"],
    });
    clinA = idOf(a);
    // clinB carries NONE of the required skills → never suitable.
    const b = await (Clinician as any).create({
      fullName: "Unrelated B", clinicianType: "technician", status: "active",
      compliancePercentage: 80, specialisms: ["Smoking Cessation"],
    });
    clinB = idOf(b);
    // clinRestricted carries BOTH required skills but is restricted at this client → never offered.
    const r = await (Clinician as any).create({
      fullName: "Restricted R", clinicianType: "technician", status: "active",
      compliancePercentage: 100, specialisms: [SKILL_COVERED.toLowerCase(), SKILL_GAP.toLowerCase()],
    });
    clinRestricted = idOf(r);
    await (RestrictedClinician as any).create({
      clinician: clinRestricted, entityType: "pcn", entityId: clientId, isActive: true, reason: "test restriction",
    });

    // The contract requires one covered skill + one skill only the restricted clinician has.
    contractId = await makeContract("Matching contract", { annualValue: 120000, spendToDate: 50000 });
    const put = await request(app).put(`/api/contracts/${contractId}/required-skills`)
      .set("Authorization", bearer(sa))
      .send({ requiredSkills: [{ skill: SKILL_COVERED }, { skill: SKILL_GAP }], minClinicians: 2 });
    expect(put.status).toBe(200);
  });

  afterAll(async () => { await prisma.$disconnect(); });

  /* ── matching + restriction hard-block + gaps ───────────────────── */

  it("CON 08: a clinician with a required skill on contract A is suitable; one without any is not", async () => {
    const res = await request(app).get(`/api/contracts/${contractId}/suitable-clinicians`).set("Authorization", bearer(sa));
    expect(res.status).toBe(200);
    expect(res.body.matchingImplemented).toBe(true);

    const ids = (res.body.suitable || []).map((s: any) => s.clinicianId);
    expect(ids).toContain(clinA);      // carries the covered skill (case-insensitive) → suitable
    expect(ids).not.toContain(clinB);  // carries none of the required skills → not suitable

    const a = (res.body.suitable || []).find((s: any) => s.clinicianId === clinA);
    expect(a.matchedSkills).toContain(SKILL_COVERED);
    expect(a.missingSkills).toContain(SKILL_GAP);
    expect(a.fullMatch).toBe(false); // missing the gap skill
  });

  it("CON 08 (§10 rule 07): a clinician restricted at the client is NEVER offered, even with the skill", async () => {
    const res = await request(app).get(`/api/contracts/${contractId}/suitable-clinicians`).set("Authorization", bearer(sa));
    expect(res.status).toBe(200);
    const ids = (res.body.suitable || []).map((s: any) => s.clinicianId);
    expect(ids).not.toContain(clinRestricted);
  });

  it("CON 08 (A-pt9): a required skill no non-restricted clinician carries is surfaced as a gap", async () => {
    const res = await request(app).get(`/api/contracts/${contractId}/suitable-clinicians`).set("Authorization", bearer(sa));
    expect(res.status).toBe(200);
    // Only the restricted clinician had the gap skill → it stays uncovered.
    expect(res.body.gaps).toContain(SKILL_GAP);
    expect(res.body.gaps).not.toContain(SKILL_COVERED); // clinA covers this one
  });

  it("CON 08 (§10 pt8): experience is NOT matched; a skilled clinician with no experience data is still suitable", async () => {
    const res = await request(app).get(`/api/contracts/${contractId}/suitable-clinicians`).set("Authorization", bearer(sa));
    expect(res.status).toBe(200);
    // The limitation is reported honestly, not faked as working.
    expect(res.body.experienceMatching.implemented).toBe(false);
    // clinA has NO structured experience recorded yet is suitable → proves we do not gate on experience.
    const ids = (res.body.suitable || []).map((s: any) => s.clinicianId);
    expect(ids).toContain(clinA);
  });

  /* ── RBAC (A-pt13) ──────────────────────────────────────────────── */

  it("RBAC: finance and clinician cannot read suitable clinicians → 403", async () => {
    expect((await request(app).get(`/api/contracts/${contractId}/suitable-clinicians`).set("Authorization", bearer(fin))).status).toBe(403);
    expect((await request(app).get(`/api/contracts/${contractId}/suitable-clinicians`).set("Authorization", bearer(clin))).status).toBe(403);
  });

  /* ── CON 08 (A-pt10): manual assigned clinicians ────────────────── */

  it("CON 08 (A-pt10): assigned clinicians can be recorded and are read back on the contract", async () => {
    const put = await request(app).put(`/api/contracts/${contractId}/assigned-clinicians`).set("Authorization", bearer(sa))
      .send({ assignedClinicians: [{ clinicianId: clinA, name: "Suitable A", note: "lead" }] });
    expect(put.status).toBe(200);
    expect(put.body.assignedClinicians).toHaveLength(1);
    expect(put.body.assignedClinicians[0].clinicianId).toBe(clinA);

    // §10 Q1 — assigned clinicians are a REAL link table, returned at the top level of the detail
    // response (not embedded on the contract JSON record).
    const get = await request(app).get(`/api/contracts/${contractId}`).set("Authorization", bearer(sa));
    expect((get.body.assignedClinicians || []).map((x: any) => x.clinicianId)).toContain(clinA);

    const suit = await request(app).get(`/api/contracts/${contractId}/suitable-clinicians`).set("Authorization", bearer(sa));
    expect((suit.body.assignedClinicians || []).map((x: any) => x.clinicianId)).toContain(clinA);
  });

  it("RBAC: finance and clinician cannot set assigned clinicians → 403", async () => {
    const body = { assignedClinicians: [{ clinicianId: clinA }] };
    expect((await request(app).put(`/api/contracts/${contractId}/assigned-clinicians`).set("Authorization", bearer(fin)).send(body)).status).toBe(403);
    expect((await request(app).put(`/api/contracts/${contractId}/assigned-clinicians`).set("Authorization", bearer(clin)).send(body)).status).toBe(403);
  });

  /* ── FIX 3 (CON 08): assigned-clinicians validation — nothing saved on invalid input ── */

  it("FIX 3: a malformed clinicianId is refused (400) and nothing is saved", async () => {
    const before = await request(app).get(`/api/contracts/${contractId}`).set("Authorization", bearer(sa));
    const beforeIds = (before.body.assignedClinicians || []).map((x: any) => x.clinicianId);

    const put = await request(app).put(`/api/contracts/${contractId}/assigned-clinicians`).set("Authorization", bearer(sa))
      .send({ assignedClinicians: [{ clinicianId: "not-a-uuid", name: "Bad" }] });
    expect(put.status).toBe(400);
    expect(put.body.code).toBe("INVALID_CLINICIAN_ID");

    const after = await request(app).get(`/api/contracts/${contractId}`).set("Authorization", bearer(sa));
    expect((after.body.assignedClinicians || []).map((x: any) => x.clinicianId)).toEqual(beforeIds);
  });

  it("FIX 3: a well-formed id matching no clinician is refused (404) and nothing is saved", async () => {
    const before = await request(app).get(`/api/contracts/${contractId}`).set("Authorization", bearer(sa));
    const beforeIds = (before.body.assignedClinicians || []).map((x: any) => x.clinicianId);

    const put = await request(app).put(`/api/contracts/${contractId}/assigned-clinicians`).set("Authorization", bearer(sa))
      .send({ assignedClinicians: [{ clinicianId: "00000000-0000-0000-0000-000000000000", name: "Ghost" }] });
    expect(put.status).toBe(404);
    expect(put.body.code).toBe("CLINICIAN_NOT_FOUND");

    const after = await request(app).get(`/api/contracts/${contractId}`).set("Authorization", bearer(sa));
    expect((after.body.assignedClinicians || []).map((x: any) => x.clinicianId)).toEqual(beforeIds);
  });

  it("FIX 3: a valid, existing clinician id is accepted and saved → 200", async () => {
    const put = await request(app).put(`/api/contracts/${contractId}/assigned-clinicians`).set("Authorization", bearer(sa))
      .send({ assignedClinicians: [{ clinicianId: clinA, name: "Suitable A" }] });
    expect(put.status).toBe(200);
    expect((put.body.assignedClinicians || []).map((x: any) => x.clinicianId)).toContain(clinA);
  });

  /* ── FIX 4 (CON 07): required skills de-duplication — reject (400), nothing saved ── */

  it("FIX 4: the same skill twice (different experience bars) is rejected (400) and nothing is saved", async () => {
    const before = await request(app).get(`/api/contracts/${contractId}/required-skills`).set("Authorization", bearer(sa));
    const beforeSkills = (before.body.requiredSkills || []).map((s: any) => s.skill).sort();

    const put = await request(app).put(`/api/contracts/${contractId}/required-skills`).set("Authorization", bearer(sa))
      .send({ requiredSkills: [
        { skill: "Diabetes", minExperienceYears: 2 },
        { skill: "Diabetes", minExperienceYears: 5 }, // same controlled skill twice, two experience bars
      ] });
    expect(put.status).toBe(400);
    expect(put.body.code).toBe("DUPLICATE_REQUIRED_SKILL");

    // The existing set is untouched — the rejected write saved nothing.
    const after = await request(app).get(`/api/contracts/${contractId}/required-skills`).set("Authorization", bearer(sa));
    expect((after.body.requiredSkills || []).map((s: any) => s.skill).sort()).toEqual(beforeSkills);
  });

  /* ── CON 09: finance summary exposes annual value + spend/adjustments for M09 ── */

  it("CON 09: finance summary exposes the annual value + spend data (A-pt11 both figures)", async () => {
    const res = await request(app).get(`/api/contracts/${contractId}/finance-summary`).set("Authorization", bearer(sa));
    expect(res.status).toBe(200);
    expect(res.body.moneyUnit).toBe("pence"); // §10 Q2 — unit stated on the money response
    expect(res.body.annualValuePence).toBe(12_000_000); // £120,000 → pence
    expect(res.body.annualValue).toBe(120000);
    expect(res.body).toHaveProperty("adjustedSpendTotalPence");
    expect(res.body).toHaveProperty("effectiveSpendWithAdjustmentsPence");
    expect(res.body.assumptions["A-pt11"]).toBeTruthy();
  });

  it("RBAC §10 pt13: finance (read-only) CAN read the finance summary → 200; clinician cannot → 403", async () => {
    expect((await request(app).get(`/api/contracts/${contractId}/finance-summary`).set("Authorization", bearer(fin))).status).toBe(200);
    expect((await request(app).get(`/api/contracts/${contractId}/finance-summary`).set("Authorization", bearer(clin))).status).toBe(403);
  });
});
