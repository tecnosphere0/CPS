/**
 * backend/tests/gdpr.test.ts
 *
 * AUTH 12: GDPR Compliance, Anonymisation & DSAR Export Tests
 *
 * Verifies:
 * 1. 7 years and 1 day is anonymised
 * 2. 6 years 364 days is untouched
 * 3. running twice changes nothing more
 * 4. CLI Dry-Run mode reports leavers past retention without mutating records.
 * 5. CLI Execute mode anonymises leavers past retention while preserving active staff.
 * 6. Historical records (shifts, compliance docs, audit logs) remain linked and intact.
 * 7. DSAR Export endpoint (GET /api/auth/users/:id/export) is super_admin only and returns complete data bundle.
 * 8. Direct anonymisation endpoint (POST /api/auth/users/:id/anonymise) works for super_admin and rejects non-admin.
 */

import request from "supertest";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { v4 as uuidv4 } from "uuid";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { testOnlyCleanUsers } from "./testDbHelper.js";
import { query } from "../config/db.js";
import { hashEmail, encryptEmail } from "../lib/crypto.js";
import { runGdprAnonymise } from "../scripts/gdpr-anonymise.js";

const JWT_SECRET = process.env.JWT_SECRET || "cps_jwt_secret_dev_key_2026";
const testPassword = process.env.TEST_PASSWORD || "<redacted_test_password>";

function makeToken(role: string, id: string, tv: number = 0): string {
  return jwt.sign(
    {
      id,
      _id: id,
      role,
      email: `${role}@test.local`,
      tv,
    },
    JWT_SECRET,
    { expiresIn: "1h" }
  );
}

describe("AUTH 12: GDPR Anonymisation & DSAR Export", () => {
  let superAdminToken: string;
  let superAdminUser: any;

  // Test data holders
  let oldLeaverUser: any;
  let oldLeaverClinicianId: string;
  let oldLeaverComplianceDocId: string;

  let recentLeaverUser: any;
  let activeUser: any;

  let user7Years1Day: any;
  let user6Years364Days: any;

  const oldLeaverEmail = `gdpr.old.leaver.${Date.now()}@cps-test.local`;
  const recentLeaverEmail = `gdpr.recent.leaver.${Date.now()}@cps-test.local`;
  const activeUserEmail = `gdpr.active.user.${Date.now()}@cps-test.local`;
  const email7y1d = `gdpr.7y1d.${Date.now()}@cps-test.local`;
  const email6y364d = `gdpr.6y364d.${Date.now()}@cps-test.local`;

  beforeAll(async () => {
    superAdminUser = await prisma.user.findFirst({ where: { role: "super_admin", isActive: true } });
    superAdminToken = superAdminUser
      ? makeToken("super_admin", superAdminUser.id, superAdminUser.tokenVersion ?? 0)
      : makeToken("super_admin", "00000000-0000-0000-0000-000000000001", 0);

    const pwHash = await bcrypt.hash(testPassword, 10);

    // 1. Create Old Leaver (deactivated 10 years ago -> past 7-year retention)
    const tenYearsAgo = new Date(Date.now() - 10 * 365 * 24 * 60 * 60 * 1000);
    oldLeaverUser = await prisma.user.create({
      data: {
        fullName: "Dr Historical Leaver",
        email: oldLeaverEmail,
        emailHash: hashEmail(oldLeaverEmail),
        emailEncrypted: encryptEmail(oldLeaverEmail),
        passwordHash: pwHash,
        role: "clinician",
        isActive: false,
        deactivatedAt: tenYearsAgo,
        deactivatedBy: superAdminUser?.id,
      },
    });

    oldLeaverClinicianId = uuidv4();
    await query(
      `INSERT INTO clinicians (id, user_id, full_name, email, phone, address_line1, city, postcode, is_active, created_at, updated_at)
       VALUES ($1::uuid, $2::uuid, $3, $4, '01234567890', '123 Old St', 'London', 'EC1A 1BB', false, NOW(), NOW())`,
      [oldLeaverClinicianId, oldLeaverUser.id, oldLeaverUser.fullName, oldLeaverUser.email]
    );

    oldLeaverComplianceDocId = uuidv4();
    await query(
      `INSERT INTO clinician_compliance_docs (id, clinician_id, doc_name, status, created_at)
       VALUES ($1::uuid, $2::uuid, 'Historical DBS Certificate', 'approved', NOW())`,
      [oldLeaverComplianceDocId, oldLeaverClinicianId]
    );

    // 2. Create Recent Leaver (deactivated 30 days ago -> within 7-year retention)
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    recentLeaverUser = await prisma.user.create({
      data: {
        fullName: "Recent Leaver Clinician",
        email: recentLeaverEmail,
        emailHash: hashEmail(recentLeaverEmail),
        emailEncrypted: encryptEmail(recentLeaverEmail),
        passwordHash: pwHash,
        role: "clinician",
        isActive: false,
        deactivatedAt: thirtyDaysAgo,
        deactivatedBy: superAdminUser?.id,
      },
    });

    // 3. Create Active Staff (never deactivated)
    activeUser = await prisma.user.create({
      data: {
        fullName: "Active Current Clinician",
        email: activeUserEmail,
        emailHash: hashEmail(activeUserEmail),
        emailEncrypted: encryptEmail(activeUserEmail),
        passwordHash: pwHash,
        role: "clinician",
        isActive: true,
      },
    });

    // 4. Create User deactivated exactly 7 years and 1 day ago
    const now = new Date();
    const date7Years1Day = new Date(now);
    date7Years1Day.setFullYear(now.getFullYear() - 7);
    date7Years1Day.setDate(date7Years1Day.getDate() - 1);

    user7Years1Day = await prisma.user.create({
      data: {
        fullName: "Seven Years One Day User",
        email: email7y1d,
        emailHash: hashEmail(email7y1d),
        emailEncrypted: encryptEmail(email7y1d),
        passwordHash: pwHash,
        role: "clinician",
        isActive: false,
        deactivatedAt: date7Years1Day,
        deactivatedBy: superAdminUser?.id,
      },
    });

    // 5. Create User deactivated exactly 6 years and 364 days ago
    const date6Years364Days = new Date(now);
    date6Years364Days.setFullYear(now.getFullYear() - 7);
    date6Years364Days.setDate(date6Years364Days.getDate() + 1);

    user6Years364Days = await prisma.user.create({
      data: {
        fullName: "Six Years 364 Days User",
        email: email6y364d,
        emailHash: hashEmail(email6y364d),
        emailEncrypted: encryptEmail(email6y364d),
        passwordHash: pwHash,
        role: "clinician",
        isActive: false,
        deactivatedAt: date6Years364Days,
        deactivatedBy: superAdminUser?.id,
      },
    });
  });

  afterAll(async () => {
    // Cleanup created test records
    if (oldLeaverClinicianId) {
      await query(`DELETE FROM clinician_compliance_docs WHERE clinician_id = $1::uuid`, [oldLeaverClinicianId]);
      await query(`DELETE FROM clinicians WHERE id = $1::uuid`, [oldLeaverClinicianId]);
    }
    const idsToDelete = [
      oldLeaverUser?.id,
      recentLeaverUser?.id,
      activeUser?.id,
      user7Years1Day?.id,
      user6Years364Days?.id,
    ].filter(Boolean);
    await testOnlyCleanUsers(idsToDelete);
  });

  describe("1. Strict 7-Year Retention Boundary Verification", () => {
    it("7 years and 1 day is anonymised", async () => {
      const result = await runGdprAnonymise({
        execute: true,
        anonymiseAfterYears: 7,
        userId: user7Years1Day.id,
        silent: true,
      });

      expect(result.eligibleCount).toBe(1);
      expect(result.anonymisedCount).toBe(1);

      const dbUser = await prisma.user.findUnique({ where: { id: user7Years1Day.id } });
      expect(dbUser?.fullName).toBe("Anonymised User");
      expect(dbUser?.email).toMatch(/^anonymised[-_][a-f0-9]+@redacted\.local$/);
      expect(dbUser?.passwordHash).toBe("");
    });

    it("6 years 364 days is untouched", async () => {
      const result = await runGdprAnonymise({
        execute: true,
        anonymiseAfterYears: 7,
        userId: user6Years364Days.id,
        silent: true,
      });

      expect(result.eligibleCount).toBe(0);
      expect(result.anonymisedCount).toBe(0);

      const dbUser = await prisma.user.findUnique({ where: { id: user6Years364Days.id } });
      expect(dbUser?.fullName).toBe("Six Years 364 Days User");
      expect(dbUser?.email).toBe(email6y364d);
    });

    it("running twice changes nothing more", async () => {
      // First execution
      const run1 = await runGdprAnonymise({
        execute: true,
        anonymiseAfterYears: 7,
        userId: user7Years1Day.id,
        silent: true,
      });
      // Already anonymised in previous test, so 0 eligible
      expect(run1.eligibleCount).toBe(0);
      expect(run1.anonymisedCount).toBe(0);

      // Second execution
      const run2 = await runGdprAnonymise({
        execute: true,
        anonymiseAfterYears: 7,
        userId: user7Years1Day.id,
        silent: true,
      });
      expect(run2.eligibleCount).toBe(0);
      expect(run2.anonymisedCount).toBe(0);
    });
  });

  describe("2. CLI Dry-Run Mode", () => {
    it("should identify old leavers past retention period without modifying database", async () => {
      const result = await runGdprAnonymise({
        execute: false,
        anonymiseAfterYears: 7,
        userId: oldLeaverUser.id,
        silent: true,
      });

      expect(result.dryRun).toBe(true);
      expect(result.eligibleCount).toBe(1);
      expect(result.anonymisedCount).toBe(0);

      // Verify DB was NOT mutated
      const dbUser = await prisma.user.findUnique({ where: { id: oldLeaverUser.id } });
      expect(dbUser?.fullName).toBe("Dr Historical Leaver");
      expect(dbUser?.email).toBe(oldLeaverEmail);
    });

    it("should honor dryRun flag to only report eligible count and mutate 0 records", async () => {
      const result = await runGdprAnonymise({
        execute: true,
        dryRun: true,
        anonymiseAfterYears: 7,
        userId: oldLeaverUser.id,
        silent: true,
      });

      expect(result.dryRun).toBe(true);
      expect(result.eligibleCount).toBe(1);
      expect(result.anonymisedCount).toBe(0);

      const dbUser = await prisma.user.findUnique({ where: { id: oldLeaverUser.id } });
      expect(dbUser?.fullName).toBe("Dr Historical Leaver");
      expect(dbUser?.email).toBe(oldLeaverEmail);
    });

    it("should NOT identify recent leavers or active users as eligible", async () => {
      const recentResult = await runGdprAnonymise({
        execute: false,
        anonymiseAfterYears: 7,
        userId: recentLeaverUser.id,
        silent: true,
      });
      expect(recentResult.eligibleCount).toBe(0);

      const activeResult = await runGdprAnonymise({
        execute: false,
        anonymiseAfterYears: 7,
        userId: activeUser.id,
        silent: true,
      });
      expect(activeResult.eligibleCount).toBe(0);
    });
  });

  describe("3. CLI Execute Mode", () => {
    it("should anonymise old leaver past retention and wipe personal identifiers", async () => {
      const result = await runGdprAnonymise({
        execute: true,
        anonymiseAfterYears: 7,
        userId: oldLeaverUser.id,
        silent: true,
      });

      expect(result.dryRun).toBe(false);
      expect(result.anonymisedCount).toBe(1);

      // Verify User record was pseudonymised
      const updatedUser = await prisma.user.findUnique({ where: { id: oldLeaverUser.id } });
      expect(updatedUser?.fullName).toBe("Anonymised User");
      expect(updatedUser?.email).toMatch(/^anonymised_[a-f0-9]+@redacted\.local$/);
      expect(updatedUser?.passwordHash).toBe("");
      expect(updatedUser?.emailHash).not.toBe(hashEmail(oldLeaverEmail));

      // Verify linked Clinician personal identifiers were wiped
      const clinRes = await query(`SELECT full_name, email, phone, address_line1, city, postcode FROM clinicians WHERE id = $1::uuid`, [oldLeaverClinicianId]);
      expect(clinRes.rows[0]?.full_name).toBe("Anonymised User");
      expect(clinRes.rows[0]?.email).toBe(updatedUser?.email);
      expect(clinRes.rows[0]?.phone).toBeNull();
      expect(clinRes.rows[0]?.address_line1).toBeNull();
      expect(clinRes.rows[0]?.city).toBeNull();
      expect(clinRes.rows[0]?.postcode).toBeNull();

      // Verify foreign key relations (compliance docs) are preserved intact
      const compRes = await query(`SELECT doc_name, status FROM clinician_compliance_docs WHERE id = $1::uuid`, [oldLeaverComplianceDocId]);
      expect(compRes.rows[0]?.doc_name).toBe("Historical DBS Certificate");
      expect(compRes.rows[0]?.status).toBe("approved");
    });

    it("should leave active staff and recent leavers completely untouched", async () => {
      const activeDb = await prisma.user.findUnique({ where: { id: activeUser.id } });
      expect(activeDb?.fullName).toBe("Active Current Clinician");
      expect(activeDb?.email).toBe(activeUserEmail);

      const recentDb = await prisma.user.findUnique({ where: { id: recentLeaverUser.id } });
      expect(recentDb?.fullName).toBe("Recent Leaver Clinician");
      expect(recentDb?.email).toBe(recentLeaverEmail);
    });
  });

  describe("4. DSAR Data Export Endpoint (GET /api/auth/users/:id/export)", () => {
    it("should refuse non-super_admin roles with 403", async () => {
      const clinicianToken = makeToken("clinician", activeUser.id);
      const res = await request(app)
        .get(`/api/auth/users/${activeUser.id}/export`)
        .set("Authorization", `Bearer ${clinicianToken}`);

      expect(res.status).toBe(403);
    });

    it("should return complete personal data bundle for super_admin", async () => {
      const res = await request(app)
        .get(`/api/auth/users/${activeUser.id}/export`)
        .set("Authorization", `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toBeDefined();
      expect(res.body.data.profile.id).toBe(activeUser.id);
      expect(res.body.data.profile.fullName).toBe("Active Current Clinician");
      expect(res.body.data.exportMetadata.exportedAt).toBeDefined();

      // Also verify DSAR export for user with linked clinician profile
      const resClin = await request(app)
        .get(`/api/auth/users/${oldLeaverUser.id}/export`)
        .set("Authorization", `Bearer ${superAdminToken}`);

      expect(resClin.status).toBe(200);
      expect(resClin.body.data.clinicianProfile).toBeDefined();
      expect(resClin.body.data.clinicianProfile.id).toBe(oldLeaverClinicianId);
      expect(resClin.body.data.complianceDocuments.length).toBeGreaterThanOrEqual(1);
    });

    it("DSAR export strictly enforces column allowlists and excludes internal/sensitive fields (AUTH 12 / Review #14)", async () => {
      const resClin = await request(app)
        .get(`/api/auth/users/${oldLeaverUser.id}/export`)
        .set("Authorization", `Bearer ${superAdminToken}`);

      expect(resClin.status).toBe(200);
      const { clinicianProfile, complianceDocuments, shifts, timesheets } = resClin.body.data;

      if (clinicianProfile) {
        expect(clinicianProfile.id).toBeDefined();
        expect(clinicianProfile.full_name).toBeDefined();
        // Disallowed internal columns must never be present
        expect(clinicianProfile.xero_contact_id).toBeUndefined();
        expect(clinicianProfile.restrict_reason).toBeUndefined();
        expect(clinicianProfile.notes).toBeUndefined();
        expect(clinicianProfile.created_by).toBeUndefined();
        expect(clinicianProfile.ops_lead_id).toBeUndefined();
        expect(clinicianProfile.supervisor_id).toBeUndefined();
      }

      for (const doc of complianceDocuments) {
        expect(doc.storage_path).toBeUndefined();
        expect(doc.bucket).toBeUndefined();
        expect(doc.file_url).toBeUndefined();
        expect(doc.approved_by).toBeUndefined();
        expect(doc.rejected_by).toBeUndefined();
      }

      for (const shift of shifts) {
        expect(shift.hourly_rate).toBeUndefined();
        expect(shift.total_value).toBeUndefined();
        expect(shift.compliance_override_by).toBeUndefined();
      }

      for (const ts of timesheets) {
        expect(ts.xero_accrec_invoice_id).toBeUndefined();
        expect(ts.xero_accpay_invoice_id).toBeUndefined();
      }
    });
  });

  describe("5. Direct Anonymisation Endpoint (POST /api/auth/users/:id/anonymise)", () => {
    it("should refuse non-super_admin with 403", async () => {
      const clinicianToken = makeToken("clinician", activeUser.id);
      const res = await request(app)
        .post(`/api/auth/users/${recentLeaverUser.id}/anonymise`)
        .set("Authorization", `Bearer ${clinicianToken}`);

      expect(res.status).toBe(403);
    });

    it("should anonymise targeted user when called by super_admin", async () => {
      const res = await request(app)
        .post(`/api/auth/users/${recentLeaverUser.id}/anonymise`)
        .set("Authorization", `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toContain("anonymised");

      const dbUser = await prisma.user.findUnique({ where: { id: recentLeaverUser.id } });
      expect(dbUser?.fullName).toBe("Anonymised User");
      expect(dbUser?.email).toMatch(/^anonymised[-_][a-f0-9]+@redacted\.local$/);
    });

    it("should reject super_admin anonymising their own account with 400 (Review #11)", async () => {
      const res = await request(app)
        .post(`/api/auth/users/${superAdminUser.id}/anonymise`)
        .set("Authorization", `Bearer ${superAdminToken}`);

      expect(res.status).toBe(400);
      expect(res.body.message).toContain("Cannot anonymise your own account");
    });

    it("should reject anonymising the last active super_admin with 400 (Review #11)", async () => {
      const allSuperAdmins = await prisma.user.findMany({ where: { role: "super_admin", isActive: true } });

      const soleAdmin = await prisma.user.create({
        data: {
          fullName: "Sole Anon Admin",
          email: `sole.anon.${Date.now()}@test.local`,
          emailHash: hashEmail(`sole.anon.${Date.now()}@test.local`),
          passwordHash: "$2a$10$dummy",
          role: "super_admin",
          isActive: true,
        },
      });

      // Deactivate all super admins except soleAdmin
      await prisma.user.updateMany({
        where: { role: "super_admin", NOT: { id: soleAdmin.id } },
        data: { isActive: false },
      });

      try {
        const req: any = {
          params: { id: soleAdmin.id },
          user: { id: uuidv4(), role: "super_admin" },
          headers: {},
        };
        const res: any = {
          statusCode: 200,
          status(code: number) { this.statusCode = code; return this; },
          json(data: any) { this.body = data; return this; },
        };

        const { anonymiseUser } = await import("../controllers/authController.js");
        await anonymiseUser(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.message).toContain("At least one other active Super Administrator must remain");
      } finally {
        await prisma.user.updateMany({
          where: { id: { in: allSuperAdmins.map((u) => u.id) } },
          data: { isActive: true },
        });
        await prisma.user.delete({ where: { id: soleAdmin.id } });
      }
    });
  });

  describe("6. Scheduled Leaver Anonymisation Cron Endpoint (AUTH 12 / AUTH 15)", () => {
    const originalCronSecret = process.env.CRON_SECRET;
    const testCronSecret = "cps_test_cron_secret_32_characters_ok_123";

    beforeAll(() => {
      process.env.CRON_SECRET = testCronSecret;
    });

    afterAll(() => {
      process.env.CRON_SECRET = originalCronSecret;
    });

    it("should reject cron execution without valid CRON_SECRET with 401", async () => {
      const resNoHeader = await request(app).post("/api/auth/cron/anonymise-leavers");
      expect(resNoHeader.status).toBe(401);

      const resWrongSecret = await request(app)
        .post("/api/auth/cron/anonymise-leavers")
        .set("Authorization", "Bearer invalid_cron_secret_wrong");
      expect(resWrongSecret.status).toBe(401);
    });

    it("should execute 7-year leaver anonymisation when authenticated with CRON_SECRET", async () => {
      const eightYearsAgo = new Date();
      eightYearsAgo.setFullYear(eightYearsAgo.getFullYear() - 8);

      const cronLeaver = await prisma.user.create({
        data: {
          fullName: "Scheduled Cron Leaver",
          email: `cron.leaver.${Date.now()}@test.local`,
          emailHash: hashEmail(`cron.leaver.${Date.now()}@test.local`),
          passwordHash: "$2a$10$dummy",
          role: "clinician",
          isActive: false,
          deactivatedAt: eightYearsAgo,
        },
      });

      const res = await request(app)
        .post("/api/auth/cron/anonymise-leavers")
        .set("Authorization", `Bearer ${testCronSecret}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.anonymisedCount).toBeGreaterThanOrEqual(1);

      const checkUser = await prisma.user.findUnique({ where: { id: cronLeaver.id } });
      expect(checkUser?.fullName).toBe("Anonymised User");
      expect(checkUser?.email).toMatch(/^anonymised_[a-f0-9]+@redacted\.local$/);

      await prisma.user.delete({ where: { id: cronLeaver.id } });
    });

    it("supports GET on /api/auth/cron/anonymise-leavers for Vercel Cron (same CRON_SECRET bearer)", async () => {
      // Vercel Cron issues GET requests — the alias must run the same logic, guarded identically.
      const resNoHeader = await request(app).get("/api/auth/cron/anonymise-leavers");
      expect(resNoHeader.status).toBe(401);

      const resWrong = await request(app)
        .get("/api/auth/cron/anonymise-leavers")
        .set("Authorization", "Bearer invalid_cron_secret_wrong");
      expect(resWrong.status).toBe(401);

      const res = await request(app)
        .get("/api/auth/cron/anonymise-leavers")
        .set("Authorization", `Bearer ${testCronSecret}`);
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });
  });
});
