import dotenv from "dotenv";
dotenv.config();
import { v4 as uuidv4 } from "uuid";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";

const JWT_SECRET = process.env.JWT_SECRET || "default_test_jwt_secret_must_be_at_least_32_chars";

describe("R8: Password Policy Enforcement on User Creation", () => {
  let superAdminToken: string;
  let createdUserId: string | null = null;

  beforeAll(async () => {
    const superAdmin = await prisma.user.findFirst({
      where: { role: "super_admin" },
    });
    superAdminToken = jwt.sign(
      { id: superAdmin!.id, tv: superAdmin!.tokenVersion, jti: uuidv4() },
      JWT_SECRET,
      { expiresIn: "1h" }
    );
  });

  afterAll(async () => {
    if (createdUserId) {
      await prisma.$executeRawUnsafe(`UPDATE users SET is_active = false WHERE id = $1::uuid`, createdUserId);
    }
  });

  it("createUser with 'abcdef' returns 400", async () => {
    const res = await request(app)
      .post("/api/auth/users")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        name: "Weak Password Test User",
        email: `weak-pwd-${uuidv4()}@example.com`,
        role: "clinician",
        password: "abcdef",
      });

    expect(res.status).toBe(400);
  });

  it("createUser with strong password satisfying policy succeeds with 201", async () => {
    const strongPassword = "StrongValidPass123!";
    const res = await request(app)
      .post("/api/auth/users")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        name: "Strong Password Test User",
        email: `strong-pwd-${uuidv4()}@example.com`,
        role: "clinician",
        password: strongPassword,
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.user).toBeDefined();
    createdUserId = res.body.user.id;
  });
});
