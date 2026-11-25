import { jest } from "@jest/globals";
import crypto from "crypto";
import dotenv from "dotenv";
dotenv.config();
import { query } from "../config/db.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import { handleFailedJob, processCompanyJob } from "../integrations/hubspot/hubspot.sync.js";
import { hubspotClient } from "../integrations/hubspot/hubspot.client.js";

/**
 * Module 02 / CLI 13 — admin alert on terminal HubSpot sync failure (§8 acceptance).
 * A dead-letter (retries exhausted / non-retryable) failure raises exactly ONE admin
 * alert; a successful sync and a transient-then-retried failure raise none. The alert
 * reuses the existing in-app notification store (app_records model "notification").
 * cps_test only.
 */

const ALERT_TYPE = "hubspot_sync_failure";

const countAlerts = async (): Promise<number> => {
  const r = await query(
    `SELECT COUNT(*)::int AS n FROM app_records WHERE model = 'notification' AND data->>'type' = $1`,
    [ALERT_TYPE]
  );
  return r.rows[0].n;
};

const latestAlert = async (jobId: string): Promise<any> => {
  const r = await query(
    `SELECT data FROM app_records WHERE model = 'notification' AND data->>'type' = $1 AND data->>'jobId' = $2`,
    [ALERT_TYPE, jobId]
  );
  return r.rows[0]?.data;
};

const insertJob = async (overrides: Record<string, any> = {}): Promise<any> => {
  const job = {
    action: "upsert_company",
    entity_type: "pcn",
    entity_id: `pcn-${Math.random().toString(36).slice(2, 8)}`,
    retry_count: 0,
    max_retries: 5,
    ...overrides,
  };
  const r = await query(
    `INSERT INTO integration_sync_jobs
       (provider, action, entity_type, entity_id, payload, idempotency_key, status, retry_count, max_retries)
     VALUES ('hubspot', $1, $2, $3, '{}'::jsonb, $4, 'pending', $5, $6)
     RETURNING *`,
    [job.action, job.entity_type, job.entity_id, `key-${crypto.randomUUID()}`, job.retry_count, job.max_retries]
  );
  return r.rows[0];
};

const jobStatus = async (id: string): Promise<string> => {
  const r = await query(`SELECT status FROM integration_sync_jobs WHERE id = $1`, [id]);
  return r.rows[0]?.status;
};

describe("Module 02 / CLI 13: admin alert on HubSpot sync failure", () => {
  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    await setupTestDb();
  });

  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => { await prisma.$disconnect(); });

  it("raises exactly ONE admin alert with the right fields on terminal (dead-letter) failure", async () => {
    // retry_count 4 of max 5 → the next failure exhausts retries → terminal.
    const job = await insertJob({ retry_count: 4, max_retries: 5, action: "upsert_company", entity_type: "pcn" });
    const before = await countAlerts();

    await handleFailedJob(job, { status: 500, message: "HubSpot 500 Boom" });

    // Job moved to dead_letter (existing behaviour, unchanged).
    expect(await jobStatus(job.id)).toBe("dead_letter");

    // Exactly one new alert, scoped to admin, with what/when/why.
    expect(await countAlerts()).toBe(before + 1);
    const alert = await latestAlert(job.id);
    expect(alert).toBeDefined();
    expect(alert.type).toBe(ALERT_TYPE);
    expect(alert.audience).toBe("admin");
    expect(alert.roles).toEqual(["super_admin", "director", "ops_manager"]);
    expect(alert.entityType).toBe("pcn");
    expect(alert.entityId).toBe(job.entity_id);
    expect(alert.operation).toBe("upsert_company");
    expect(alert.reason).toContain("Boom");
    expect(alert.failedAt).toBeTruthy();
    expect(alert.read).toBe(false);
  });

  it("raises NO alert on a successful sync", async () => {
    jest.spyOn(hubspotClient, "post").mockResolvedValue({ data: { results: [{ id: "HS-CO-1" }] } } as any);
    const before = await countAlerts();

    const companyId = await processCompanyJob({
      payload: { entityId: "pcn-success-1", entity: { name: "Success PCN" }, entityType: "pcn" },
    });

    expect(companyId).toBe("HS-CO-1");
    expect(await countAlerts()).toBe(before); // no new alert
  });

  it("raises NO alert on a transient failure that then succeeds on retry", async () => {
    const before = await countAlerts();

    // Transient failure with retries remaining → reschedule, NOT dead-letter.
    const job = await insertJob({ retry_count: 0, max_retries: 5 });
    await handleFailedJob(job, { status: 503, message: "Temporary 503" });
    expect(await jobStatus(job.id)).toBe("pending");          // rescheduled
    expect(await countAlerts()).toBe(before);                 // no alert on transient

    // Retry succeeds → still no alert.
    jest.spyOn(hubspotClient, "post").mockResolvedValue({ data: { results: [{ id: "HS-CO-2" }] } } as any);
    await processCompanyJob({
      payload: { entityId: job.entity_id, entity: { name: "Eventually OK PCN" }, entityType: "pcn" },
    });
    expect(await countAlerts()).toBe(before);
  });
});
