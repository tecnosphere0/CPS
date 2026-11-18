import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";

/**
 * Module 02 / CLI 01 — configurable terminology source.
 * GET /api/config/terminology returns { pcnLabel }, default "PCN", overridable via env
 * PCN_LABEL. Public, no DB access (does not touch cps_test / cps-dev).
 */
describe("GET /api/config/terminology", () => {
  const original = process.env.PCN_LABEL;

  afterAll(() => {
    if (original === undefined) delete process.env.PCN_LABEL;
    else process.env.PCN_LABEL = original;
  });

  it("defaults pcnLabel to 'PCN' when PCN_LABEL is not set", async () => {
    delete process.env.PCN_LABEL;
    const res = await request(app).get("/api/config/terminology");
    expect(res.status).toBe(200);
    expect(res.body.pcnLabel).toBe("PCN");
  });

  it("respects the PCN_LABEL env override", async () => {
    process.env.PCN_LABEL = "INT";
    const res = await request(app).get("/api/config/terminology");
    expect(res.status).toBe(200);
    expect(res.body.pcnLabel).toBe("INT");
  });
});
