/**
 * backend/tests/gdpr.test.ts
 *
 * AUTH 12: GDPR Compliance, Anonymisation & DSAR Export Tests
 *
 * Verifies:
 * 1. CLI Dry-Run mode reports leavers past retention without mutating records.
 * 2. CLI Execute mode anonymises leavers past retention while preserving active staff and recent leavers.
 * 3. Historical records (shifts, compliance docs, audit logs) remain linked and intact.
 * 4. DSAR Export endpoint (GET /api/auth/users/:id/export) is super_admin only and returns complete data bundle.
 * 5. Direct anonymisation endpoint (POST /api/auth/users/:id/anonymise) works for super_admin and rejects non-admin.
 */

import request from "supertest";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { v4 as uuidv4 } from "uuid";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { query } from "../config/db.js";
import { hashEmail, encryptEmail } from "../lib/crypto.js";
import { runGdprAnonymise } from "../scripts/gdpr-anonymise.js";

const JWT_SECRET = process.env.JWT_SECRET || "cps_jwt_secret_dev_key_2026";
const testPassword = process.env.TEST_PASSWORD || "<redacted_test_password>";

function makeToken(role: string, id: string): string {
  return jwt.sign(
    {
      id,
      _id: id,
      role,
      email: `${role}@test.local`,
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

  const oldLeaverEmail = `gdpr.old.leaver.${Date.now()}@cps-test.local`;
  const recentLeaverEmail = `gdpr.recent.leaver.${Date.now()}@cps-test.local`;
  const activeUserEmail = `gdpr.active.user.${Date.now()}@cps-test.local`;

  beforeAll(async () => {
    superAdminUser = await prisma.user.findFirst({ where: { role: "super_admin" } });
    superAdminToken = superAdminUser
      ? makeToken("super_admin", superAdminUser.id)
      : makeToken("super_admin", "00000000-0000-0000-0000-000000000001");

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
  });

  afterAll(async () => {
    // Cleanup created test records
    if (oldLeaverClinicianId) {
      await query(`DELETE FROM clinician_compliance_docs WHERE clinician_id = $1::uuid`, [oldLeaverClinicianId]);
      await query(`DELETE FROM clinicians WHERE id = $1::uuid`, [oldLeaverClinicianId]);
    }
    const idsToDelete = [oldLeaverUser?.id, recentLeaverUser?.id, activeUser?.id].filter(Boolean);
    if (idsToDelete.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: idsToDelete } } });
    }
  });

  describe("1. CLI Dry-Run Mode", () => {
    it("should identify old leavers past retention period without modifying database", async () => {
      const result = await runGdprAnonymise({
        execute: false,
        retentionDays: 2555, // 7 years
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

    it("should NOT identify recent leavers or active users as eligible", async () => {
      const recentResult = await runGdprAnonymise({
        execute: false,
        retentionDays: 2555,
        userId: recentLeaverUser.id,
        silent: true,
      });
      expect(recentResult.eligibleCount).toBe(0);

      const activeResult = await runGdprAnonymise({
        execute: false,
        retentionDays: 2555,
        userId: activeUser.id,
        silent: true,
      });
      expect(activeResult.eligibleCount).toBe(0);
    });
  });

  describe("2. CLI Execute Mode", () => {
    it("should anonymise old leaver past retention and wipe personal identifiers", async () => {
      const result = await runGdprAnonymise({
        execute: true,
        retentionDays: 2555,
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

  describe("3. DSAR Data Export Endpoint (GET /api/auth/users/:id/export)", () => {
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

      const bundle = res.body.data;
      expect(bundle.exportMetadata).toBeDefined();
      expect(bundle.exportMetadata.complianceStandard).toContain("GDPR Article 15");
      expect(bundle.exportMetadata.userId).toBe(activeUser.id);
      expect(bundle.profile).toBeDefined();
      expect(bundle.profile.id).toBe(activeUser.id);
      expect(bundle.profile.email).toBe(activeUserEmail);
      expect(bundle.profile.passwordHash).toBeUndefined(); // Sensitive credentials must never be in export
      expect(Array.isArray(bundle.shifts)).toBe(true);
      expect(Array.isArray(bundle.timesheets)).toBe(true);
      expect(Array.isArray(bundle.complianceDocuments)).toBe(true);
      expect(Array.isArray(bundle.auditHistory)).toBe(true);
    });

    it("should return 404 for non-existent user id", async () => {
      const res = await request(app)
        .get(`/api/auth/users/${uuidv4()}/export`)
        .set("Authorization", `Bearer ${superAdminToken}`);

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
    });
  });

  describe("4. Direct User Anonymise Endpoint (POST /api/auth/users/:id/anonymise)", () => {
    it("should refuse non-super_admin with 403", async () => {
      const clinicianToken = makeToken("clinician", activeUser.id);
      const res = await request(app)
        .post(`/api/auth/users/${recentLeaverUser.id}/anonymise`)
        .set("Authorization", `Bearer ${clinicianToken}`);

      expect(res.status).toBe(403);
    });

    it("should allow super_admin to manually anonymise a leaver", async () => {
      const res = await request(app)
        .post(`/api/auth/users/${recentLeaverUser.id}/anonymise`)
        .set("Authorization", `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);

      const dbUser = await prisma.user.findUnique({ where: { id: recentLeaverUser.id } });
      expect(dbUser?.fullName).toBe("Anonymised User");
      expect(dbUser?.isActive).toBe(false);
    });
  });
});
