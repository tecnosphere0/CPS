import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import Clinician from "../models/Clinician.js";
import RestrictedClinician from "../models/RestrictedClinician.js";
import { deriveIsRestricted } from "../lib/clinicianRestriction.js";

/**
 * CLN 12 (review F4): a PCN/Practice "Restricted" tab entry (Module 02) must reach
 * Module 03 so the linked clinician reads isRestricted=true. The tab stores USER ids on
 * the client doc; M03 derives isRestricted from RestrictedClinician child rows keyed by
 * CLINICIAN id. The controller bridges the two by syncing source="client-management" rows.
 * cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");

describe("CLN 12 (review F4): M02 restricted-tab changes reach M03 isRestricted", () => {
  let token = "";
  let userId = "";
  let clinicianId = "";
  let pcnId = "";

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL || process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    await setupTestDb();

    token = (await request(app).post("/api/auth/login")
      .send({ email: "superadmin@coreprescribing.co.uk", password: testPassword })).body.token;

    // A real User id to stand in as the person the M02 tab references.
    const u = await prisma.user.findFirst({ where: { role: "ops_manager" } });
    userId = String(u!.id);

    // A Clinician profile LINKED to that user (the `user` ref is how M03 maps a User id to a clinician).
    const c: any = await (Clinician as any).create({
      fullName: "F4 Linked Clinician", clinicianType: "technician", user: userId,
    });
    clinicianId = idOf(c);

    pcnId = idOf((await request(app).post("/api/clients/pcn")
      .set("Authorization", bearer(token)).send({ name: "F4 Restriction PCN" })).body.pcn);
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it("before: the linked clinician is not restricted in M03", async () => {
    expect(await deriveIsRestricted(clinicianId)).toBe(false);
  });

  it("adding the user to the PCN Restricted tab makes the clinician isRestricted=true in M03", async () => {
    const res = await request(app).patch(`/api/clients/pcn/${pcnId}/restricted`)
      .set("Authorization", bearer(token)).send({ clinicianIds: [userId], reason: "Complaint" });
    expect(res.status).toBe(200);
    expect(res.body.restrictionSync.linked).toContain(clinicianId);
    // The crux of F4: previously false (two disjoint stores), now true.
    expect(await deriveIsRestricted(clinicianId)).toBe(true);
  });

  it("removing the user from the tab lifts the restriction in M03", async () => {
    const res = await request(app).patch(`/api/clients/pcn/${pcnId}/restricted`)
      .set("Authorization", bearer(token)).send({ clinicianIds: [] });
    expect(res.status).toBe(200);
    expect(await deriveIsRestricted(clinicianId)).toBe(false);
  });

  it("a manual M03 restriction is NOT lifted by an unrelated M02 tab edit (source isolation)", async () => {
    // A manual per-clinician restriction (the M03 endpoint's store; source defaults to "manual").
    await (RestrictedClinician as any).create({
      clinician: clinicianId, entityType: "practice", entityId: "manual-entity-F4", reason: "manual", isActive: true,
    });
    expect(await deriveIsRestricted(clinicianId)).toBe(true);

    // An unrelated PCN tab edit (empty list) must only reconcile its own client-management rows.
    await request(app).patch(`/api/clients/pcn/${pcnId}/restricted`)
      .set("Authorization", bearer(token)).send({ clinicianIds: [] });
    expect(await deriveIsRestricted(clinicianId)).toBe(true); // manual restriction survives
  });

  it("an unlinked user id (no clinician profile) is reported as unlinked, not silently dropped", async () => {
    const res = await request(app).patch(`/api/clients/pcn/${pcnId}/restricted`)
      .set("Authorization", bearer(token))
      .send({ clinicianIds: ["99999999-9999-9999-9999-999999999999"], reason: "Complaint" });
    expect(res.status).toBe(200);
    expect(res.body.restrictionSync.unlinked).toContain("99999999-9999-9999-9999-999999999999");
    expect(res.body.restrictionSync.linked).not.toContain("99999999-9999-9999-9999-999999999999");
  });
});
