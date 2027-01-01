/** The worker: its jobs exist, are valid and need the secret, and two workers never run the same one together. */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import cron from "node-cron";
import fs from "fs";
import type { Server } from "http";
import type { AddressInfo } from "net";
import request from "supertest";
import app from "../server.js";
import { loadJobs, runJob, type ScheduledJob } from "../worker.js";

let jobs: ScheduledJob[];
let server: Server;
let port: number;

beforeAll(async () => {
  jobs = await loadJobs();
  server = app.listen(0, "127.0.0.1");
  await new Promise((ready) => server.once("listening", ready as () => void));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => { server.close(); });

describe("the scheduled jobs", () => {
  it("have a valid time and an endpoint that refuses a call without the secret", async () => {
    expect(jobs.length).toBeGreaterThan(0);
    for (const job of jobs) {
      expect([job.path, cron.validate(job.at)]).toEqual([job.path, true]);
      expect([job.path, (await request(app).get(job.path)).status]).toEqual([job.path, 401]);
    }
  });

  it("include everything that Vercel Cron runs", () => {
    const vercel = JSON.parse(fs.readFileSync("vercel.json", "utf8")).crons.map((c: any) => c.path);
    expect(jobs.map((j) => j.path)).toEqual(expect.arrayContaining(vercel));
  });

  it("run once when two workers start them together, and run again afterwards", async () => {
    const job = { path: "/api/clinicians/cron/basic-info-reminders", at: "0 6 * * *" };
    const other = await globalThis.__cpsPgPool!.connect();
    try {
      await other.query("SELECT pg_advisory_lock(hashtext($1))", [`cps-job:${job.path}`]);
      expect(await runJob(port, job)).toBe("busy");
      await other.query("SELECT pg_advisory_unlock(hashtext($1))", [`cps-job:${job.path}`]);
    } finally {
      other.release();
    }
    expect(await runJob(port, job)).toBe("done");
    expect(await runJob(port, job)).toBe("done");
  });

  it("that fail are reported and do not stop the worker", async () => {
    expect(await runJob(port, { path: "/api/no-such-job", at: "0 6 * * *" })).toBe("failed");
    expect(await runJob(1, { path: "/api/no-such-job", at: "0 6 * * *" })).toBe("failed");
  });
});
