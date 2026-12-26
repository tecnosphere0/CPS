/**
 * backend/tests/uploads.test.ts
 *
 * AUTH 14: Upload Security Integration Tests
 *
 * Verifies:
 * 1. Allowlist of MIME types AND extensions that must agree (pdf, png, jpg/jpeg, docx, xlsx, csv, txt).
 * 2. Prohibited types: html, svg, js, exe, etc. rejected with 400.
 * 3. Extension and MIME mismatch rejected with 400.
 * 4. Path traversal characters in original name (../) rejected with 400.
 * 5. Size limit per file (10MB) enforced with 400.
 * 6. File count limit per request (5 files) enforced with 400.
 * 7. Random server-generated stored names (never user-supplied name or path).
 * 8. Per-user upload rate limit (30 per hour) returns 429.
 * 9. Clinician attaching to another clinician's compliance record returns 403 Forbidden.
 * 10. Static serving /uploads sets X-Content-Type-Options: nosniff and Content-Disposition: attachment for non-images/non-PDF.
 */

import dotenv from "dotenv";
dotenv.config();

import request from "supertest";
import jwt from "jsonwebtoken";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import authConfig from "../config/authConfig.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const JWT_SECRET = process.env.JWT_SECRET as string;

function makeToken(role: string, id: string, clinicianId?: string, tv: number = 0): string {
  return jwt.sign(
    {
      id,
      _id: id,
      role,
      email: `${role}@coreprescribing.co.uk`,
      clinicianId,
      tv,
    },
    JWT_SECRET,
    { expiresIn: "1h" }
  );
}

describe("AUTH 14: Upload Validation, Limits, and Ownership", () => {
  let adminToken: string;
  let clinicianAToken: string;
  let clinicianRecordAId: string;
  const clinicianBId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

  beforeAll(async () => {
    const adminUser = await prisma.user.findFirst({ where: { role: "super_admin" } });
    if (!adminUser) throw new Error("super_admin not found in test db");
    adminToken = makeToken("super_admin", adminUser.id, undefined, adminUser.tokenVersion ?? 0);

    const clinicianUser = await prisma.user.findFirst({ where: { role: "clinician" } });
    if (!clinicianUser) throw new Error("clinician not found in test db");

    const clinicianRecord = await prisma.clinicians.findFirst({ where: { user_id: clinicianUser.id } });
    clinicianRecordAId = clinicianRecord?.id || "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    clinicianAToken = makeToken("clinician", clinicianUser.id, clinicianRecordAId, clinicianUser.tokenVersion ?? 0);

    // Isolation: these tests exercise uploads, not account lifecycle. The cps_test DB is
    // shared across files and an earlier suite can leave the chosen super_admin/clinician
    // deactivated (isActive=false); verifyToken then rejects every authed upload with 403.
    // Re-assert the precondition this suite depends on — an active user for each token —
    // so the suite is deterministic regardless of prior-file state. No runtime change.
    await prisma.user.update({ where: { id: adminUser.id }, data: { isActive: true } });
    await prisma.user.update({ where: { id: clinicianUser.id }, data: { isActive: true } });

    // Ensure uploads directory exists with sample test files
    const uploadsDir = path.resolve(__dirname, "../uploads");
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }
    fs.writeFileSync(path.join(uploadsDir, "test-attachment.csv"), "col1,col2\nval1,val2\n");
    fs.writeFileSync(path.join(uploadsDir, "test-inline.pdf"), "%PDF-1.4 sample pdf\n");
  });

  afterAll(() => {
    // Cleanup test static files
    const uploadsDir = path.resolve(__dirname, "../uploads");
    try {
      if (fs.existsSync(path.join(uploadsDir, "test-attachment.csv"))) {
        fs.unlinkSync(path.join(uploadsDir, "test-attachment.csv"));
      }
      if (fs.existsSync(path.join(uploadsDir, "test-inline.pdf"))) {
        fs.unlinkSync(path.join(uploadsDir, "test-inline.pdf"));
      }
    } catch (e) {
      // Ignore cleanup error
    }
  });

  describe("1. MIME and Extension Validation", () => {
    it("should accept valid PDF upload", async () => {
      const res = await request(app)
        .post("/api/upload")
        .set("Authorization", `Bearer ${adminToken}`)
        .attach("file", Buffer.from("%PDF-1.4 test file"), {
          filename: "document.pdf",
          contentType: "application/pdf",
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.fileName).toMatch(/\.pdf$/);
      // Confirms stored name is random hex/timestamp, not original "document.pdf"
      expect(res.body.data.fileName).not.toBe("document.pdf");
      expect(res.body.data.fileName).not.toContain("document");
    });

    it("should reject disallowed file type (.exe)", async () => {
      const res = await request(app)
        .post("/api/upload")
        .set("Authorization", `Bearer ${adminToken}`)
        .attach("file", Buffer.from("MZ dummy binary"), {
          filename: "payload.exe",
          contentType: "application/octet-stream",
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/not allowed|not supported/i);
    });

    it("should reject disallowed script format (.html)", async () => {
      const res = await request(app)
        .post("/api/upload")
        .set("Authorization", `Bearer ${adminToken}`)
        .attach("file", Buffer.from("<html><body>XSS</body></html>"), {
          filename: "exploit.html",
          contentType: "text/html",
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/not allowed|not supported/i);
    });

    it("should reject MIME type and extension mismatch (.png with application/pdf)", async () => {
      const res = await request(app)
        .post("/api/upload")
        .set("Authorization", `Bearer ${adminToken}`)
        .attach("file", Buffer.from("fake png"), {
          filename: "image.png",
          contentType: "application/pdf",
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/does not match/i);
    });

    it("should reject path traversal in original file name (../ in name)", async () => {
      const boundary = "----WebKitFormBoundary7MA4YWxkTrZu0gW";
      const rawPayload = [
        `--${boundary}`,
        'Content-Disposition: form-data; name="file"; filename="../evil.pdf"',
        'Content-Type: application/pdf',
        '',
        '%PDF-1.4 evil data',
        `--${boundary}--`,
        '',
      ].join("\r\n");

      const res = await request(app)
        .post("/api/upload")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("Content-Type", `multipart/form-data; boundary=${boundary}`)
        .send(Buffer.from(rawPayload));

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/path traversal/i);
    });

    it("should reject file with .pdf extension but invalid magic bytes (HTML disguised as PDF)", async () => {
      const res = await request(app)
        .post("/api/upload")
        .set("Authorization", `Bearer ${adminToken}`)
        .attach("file", Buffer.from("<html><body>Fake PDF</body></html>"), {
          filename: "fake.pdf",
          contentType: "application/pdf",
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/not match|prohibited/i);
    });
  });

  describe("2. File Size and Count Limits", () => {
    it("should reject oversize file exceeding limit", async () => {
      const originalLimit = authConfig.uploads.maxFileSize;
      try {
        // Temporarily lower threshold to 1KB to test rejection deterministically in HTTP client
        authConfig.uploads.maxFileSize = 1024;
        const res = await request(app)
          .post("/api/upload")
          .set("Authorization", `Bearer ${adminToken}`)
          .attach("file", Buffer.alloc(2048), {
            filename: "huge.pdf",
            contentType: "application/pdf",
          });

        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
        expect(res.body.message).toMatch(/File too large/i);
      } finally {
        authConfig.uploads.maxFileSize = originalLimit;
      }
    });

    it("should reject too many files exceeding limit of 5 on /api/upload/multiple", async () => {
      const req = request(app)
        .post("/api/upload/multiple")
        .set("Authorization", `Bearer ${adminToken}`);

      // Attach 6 files (limit is 5)
      for (let i = 1; i <= 6; i++) {
        req.attach("files", Buffer.from(`%PDF-1.4 file ${i}`), {
          filename: `doc${i}.pdf`,
          contentType: "application/pdf",
        });
      }

      const res = await req;
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/Too many files/i);
    });
  });

  describe("3. Per-User Upload Rate Limiting", () => {
    it("should enforce per-user rate limit when threshold is exceeded", async () => {
      // Use admin user token; fire 32 requests (limit is 30 per hour)
      let rateLimitedRes: request.Response | null = null;
      for (let i = 0; i < 32; i++) {
        const res = await request(app)
          .post("/api/upload")
          .set("Authorization", `Bearer ${adminToken}`)
          .attach("file", Buffer.from("%PDF-1.4 dummy"), {
            filename: `ratetest_${i}.pdf`,
            contentType: "application/pdf",
          });

        if (res.status === 429) {
          rateLimitedRes = res;
          break;
        }
      }

      expect(rateLimitedRes).not.toBeNull();
      expect(rateLimitedRes!.status).toBe(429);
      expect(rateLimitedRes!.body.message).toMatch(/rate limit exceeded/i);
    });
  });

  describe("4. Ownership Enforcement on Attachment", () => {
    it("should refuse clinician attempting to attach or update another clinician's compliance record", async () => {
      // Clinician A attempts to PATCH clinician B's compliance record
      const res = await request(app)
        .patch(`/api/v1/compliance/clinicians/${clinicianBId}/documents/new`)
        .set("Authorization", `Bearer ${clinicianAToken}`)
        .field("docName", "GPhC Certificate")
        .field("mandatory", "true")
        .attach("file", Buffer.from("%PDF-1.4 certificate data"), {
          filename: "cert.pdf",
          contentType: "application/pdf",
        });

      // Refused with 403 Forbidden
      expect(res.status).toBe(403);
    });
  });

  describe("5. Authenticated Serving of /uploads (nosniff and Content-Disposition)", () => {
    it("should reject unauthenticated access to /uploads with 401", async () => {
      const res = await request(app).get("/uploads/test-attachment.csv");
      expect(res.status).toBe(401);
    });

    it("should serve CSV file with nosniff and attachment Content-Disposition when authenticated", async () => {
      const res = await request(app)
        .get("/uploads/test-attachment.csv")
        .set("Authorization", `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["content-disposition"]).toMatch(/attachment;\s*filename="test-attachment\.csv"/i);
    });

    it("should serve PDF files with nosniff and attachment Content-Disposition when authenticated", async () => {
      const res = await request(app)
        .get("/uploads/test-inline.pdf")
        .set("Authorization", `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["content-disposition"]).toMatch(/attachment;\s*filename="test-inline\.pdf"/i);
    });

    it("should reject path traversal attempts in /uploads with 400 or 404", async () => {
      const res = await request(app)
        .get("/uploads/..%2fpackage.json")
        .set("Authorization", `Bearer ${adminToken}`);

      expect([400, 404]).toContain(res.status);
    });

    it("should reject sibling-directory escapes (e.g. uploads-old) with 400 or 404", async () => {
      const res = await request(app)
        .get("/uploads/..%2fuploads-old%2ffile.txt")
        .set("Authorization", `Bearer ${adminToken}`);

      expect([400, 404]).toContain(res.status);
    });

    it("should stream upload content correctly and asynchronously", async () => {
      const res = await request(app)
        .get("/uploads/test-attachment.csv")
        .set("Authorization", `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.text).toBe("col1,col2\nval1,val2\n");
    });
  });
});
