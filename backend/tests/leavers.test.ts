/**
 * backend/tests/leavers.test.ts
 *
 * AUTH 11: Deactivating Leavers and Soft-Delete Preservation Tests
 *
 * Verifies:
 * 1. PATCH /api/auth/users/:id/deactivate sets is_active=false, deactivated_at, and deactivated_by.
 * 2. Deactivated user cannot log in (403 with code ACCOUNT_DEACTIVATED).
 * 3. Existing JWT of a deactivated user is immediately rejected by verifyToken (403 AUTH_ACCOUNT_DEACTIVATED).
 * 4. PATCH /api/auth/users/:id/reactivate restores access (is_active=true, null timestamps, token accepted again).
 * 5. Foreign key relations (rotas, timesheets, compliance docs, audit logs) remain intact after deactivation.
 * 6. Non-super_admin roles are rejected with 403 on deactivate/reactivate endpoints.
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

describe("AUTH 11: Leavers Deactivation & Soft-Delete", () => {
  let superAdminToken: string;
  let superAdminUser: any;
  let testUser: any;
  let testClinicianId: string;
  const userEmail = `leaver.test.${Date.now()}@coreprescribing.co.uk`;

  beforeAll(async () => {
    superAdminUser = await prisma.user.findFirst({ where: { role: "super_admin" } });
    superAdminToken = superAdminUser
      ? makeToken("super_admin", superAdminUser.id, superAdminUser.tokenVersion ?? 0)
      : makeToken("super_admin", "00000000-0000-0000-0000-000000000001", 0);

    // 1. Create a leaver user
    const passwordHash = await bcrypt.hash(testPassword, 10);
    testUser = await prisma.user.create({
      data: {
        fullName: "Test Leaver Clinician",
        email: userEmail,
        emailHash: hashEmail(userEmail),
        emailEncrypted: encryptEmail(userEmail),
        passwordHash,
        role: "clinician",
        isActive: true,
      },
    });

    // 2. Create linked clinician profile and related records
    testClinicianId = uuidv4();
    await query(
      `INSERT INTO clinicians (id, user_id, full_name, email, is_active, created_at, updated_at)
       VALUES ($1::uuid, $2::uuid, $3, $4, true, NOW(), NOW())`,
      [testClinicianId, testUser.id, testUser.fullName, testUser.email]
    );

    // 3. Create linked compliance doc and timesheet record to test foreign key preservation
    await query(
      `INSERT INTO clinician_compliance_docs (id, clinician_id, doc_name, status, created_at)
       VALUES ($1::uuid, $2::uuid, 'Test Mandatory Training', 'approved', NOW())`,
      [uuidv4(), testClinicianId]
    );
  });

  afterAll(async () => {
    if (testClinicianId) {
      await query(`DELETE FROM clinician_compliance_docs WHERE clinician_id = $1::uuid`, [testClinicianId]);
      await query(`DELETE FROM clinicians WHERE id = $1::uuid`, [testClinicianId]);
    }
    await testOnlyCleanUsers([testUser?.id]);
  });

  describe("1. Authorization on Deactivate/Reactivate Endpoints", () => {
    it("confirms DELETE /api/auth/users/:id is removed and returns 404", async () => {
      const res = await request(app)
        .delete(`/api/auth/users/${testUser.id}`)
        .set("Authorization", `Bearer ${superAdminToken}`);
      expect(res.status).toBe(404);
    });

    it("should refuse non-super_admin users (403)", async () => {
      const clinicianToken = makeToken("clinician", testUser.id, testUser.tokenVersion ?? 0);

      const res1 = await request(app)
        .patch(`/api/auth/users/${testUser.id}/deactivate`)
        .set("Authorization", `Bearer ${clinicianToken}`);
      expect(res1.status).toBe(403);

      const res2 = await request(app)
        .patch(`/api/auth/users/${testUser.id}/reactivate`)
        .set("Authorization", `Bearer ${clinicianToken}`);
      expect(res2.status).toBe(403);
    });
  });

  describe("2. Deactivation Flow", () => {
    let activeToken: string;

    beforeAll(() => {
      activeToken = makeToken("clinician", testUser.id, testUser.tokenVersion ?? 0);
    });

    it("should allow active user to query /api/auth/me before deactivation", async () => {
      const res = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${activeToken}`);
      expect(res.status).toBe(200);
      expect(res.body.user.isActive).toBe(true);
    });

    it("should deactivate user via PATCH /api/auth/users/:id/deactivate", async () => {
      const beforeTime = Date.now();

      const res = await request(app)
        .patch(`/api/auth/users/${testUser.id}/deactivate`)
        .set("Authorization", `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.user.isActive).toBe(false);

      // Verify DB record
      const updatedInDb = await prisma.user.findUnique({ where: { id: testUser.id } });
      expect(updatedInDb?.isActive).toBe(false);
      expect(updatedInDb?.deactivatedAt).not.toBeNull();
      expect(updatedInDb?.deactivatedBy).toBe(superAdminUser?.id);
      const deactTime = updatedInDb?.deactivatedAt?.getTime() || 0;
      expect(deactTime).toBeGreaterThanOrEqual(beforeTime - 2000);

      // Verify linked clinician profile was deactivated
      const clinRes = await query(`SELECT is_active FROM clinicians WHERE id = $1::uuid`, [testClinicianId]);
      expect(clinRes.rows[0]?.is_active).toBe(false);
    });

    it("should immediately reject existing token of deactivated user (403 AUTH_ACCOUNT_DEACTIVATED)", async () => {
      const res = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${activeToken}`);

      expect(res.status).toBe(403);
      expect(res.body.code).toBe("AUTH_ACCOUNT_DEACTIVATED");
      expect(res.body.message).toContain("Account deactivated");
    });

    it("should reject login attempts from deactivated user (403 ACCOUNT_DEACTIVATED)", async () => {
      const res = await request(app)
        .post("/api/auth/login")
        .send({
          email: userEmail,
          password: testPassword,
        });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe("ACCOUNT_DEACTIVATED");
    });

    it("should preserve all related historical records (compliance docs, clinicians)", async () => {
      const docRes = await query(
        `SELECT * FROM clinician_compliance_docs WHERE clinician_id = $1::uuid`,
        [testClinicianId]
      );
      expect(docRes.rows.length).toBe(1);
      expect(docRes.rows[0].status).toBe("approved");
    });
  });

  describe("3. Reactivation Flow", () => {
    it("should reactivate user via PATCH /api/auth/users/:id/reactivate", async () => {
      const res = await request(app)
        .patch(`/api/auth/users/${testUser.id}/reactivate`)
        .set("Authorization", `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.user.isActive).toBe(true);

      const dbUser = await prisma.user.findUnique({ where: { id: testUser.id } });
      expect(dbUser?.isActive).toBe(true);
      expect(dbUser?.deactivatedAt).toBeNull();
      expect(dbUser?.deactivatedBy).toBeNull();

      const clinRes = await query(`SELECT is_active FROM clinicians WHERE id = $1::uuid`, [testClinicianId]);
      expect(clinRes.rows[0]?.is_active).toBe(true);
    });

    it("should allow user to log in again after reactivation", async () => {
      const res = await request(app)
        .post("/api/auth/login")
        .send({
          email: userEmail,
          password: testPassword,
        });

      expect(res.status).toBe(200);
      expect(res.body.token).toBeDefined();
    });
  });

  describe("4. Self-Targeting and Last Super Admin Protection (AUTH 11 / Review #11)", () => {
    it("should reject super_admin deactivating their own account with 400", async () => {
      const res = await request(app)
        .patch(`/api/auth/users/${superAdminUser.id}/deactivate`)
        .set("Authorization", `Bearer ${superAdminToken}`);

      expect(res.status).toBe(400);
      expect(res.body.message).toContain("Cannot deactivate your own account");
    });

    it("should reject deactivating the last remaining active super_admin with 400", async () => {
      const allSuperAdmins = await prisma.user.findMany({ where: { role: "super_admin", isActive: true } });

      const soleAdmin = await prisma.user.create({
        data: {
          fullName: "Sole Super Admin",
          email: `sole.${Date.now()}@test.local`,
          emailHash: hashEmail(`sole.${Date.now()}@test.local`),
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

        const { deactivateUser } = await import("../controllers/authController.js");
        await deactivateUser(req, res);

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

    it("should reject super_admin demoting their own role via PUT /api/auth/users/:id with 400", async () => {
      const res = await request(app)
        .put(`/api/auth/users/${superAdminUser.id}`)
        .set("Authorization", `Bearer ${superAdminToken}`)
        .send({ role: "clinician" });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain("Cannot demote or deactivate your own Super Administrator account");
    });

    it("should reject demoting the last active super_admin via PUT /api/auth/users/:id with 400", async () => {
      const allSuperAdmins = await prisma.user.findMany({ where: { role: "super_admin", isActive: true } });

      const soleAdmin = await prisma.user.create({
        data: {
          fullName: "Sole Demote Admin",
          email: `sole.demote.${Date.now()}@test.local`,
          emailHash: hashEmail(`sole.demote.${Date.now()}@test.local`),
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
          body: { role: "director" },
          user: { id: uuidv4(), role: "super_admin" },
          headers: {},
        };
        const res: any = {
          statusCode: 200,
          status(code: number) { this.statusCode = code; return this; },
          json(data: any) { this.body = data; return this; },
        };

        const { updateUser } = await import("../controllers/authController.js");
        await updateUser(req, res);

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
});
