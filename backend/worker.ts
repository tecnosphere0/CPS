/**
 * worker.ts: runs the scheduled jobs with node-cron, as a process of its own next to the API (npm run worker).
 *
 * The jobs are the endpoints that need CRON_SECRET, and the files in jobs/ say when each one runs. The worker starts
 * the app for itself on a port that only this machine can reach and calls them there. So a job does the same whether
 * this worker, another scheduler or a person starts it.
 */
import cron from "node-cron";
import dotenv from "dotenv";
import fs from "fs";
import http from "http";
import path from "path";
import { randomBytes } from "crypto";
import type { AddressInfo } from "net";
import { fileURLToPath, pathToFileURL } from "url";

dotenv.config();

export interface ScheduledJob {
  /** An endpoint that answers GET with `Authorization: Bearer <CRON_SECRET>`. */
  path: string;
  /** A cron expression, in UK time. */
  at: string;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The jobs of every file in jobs/. Each module has its own file there. */
export async function loadJobs(): Promise<ScheduledJob[]> {
  const files = fs.readdirSync(path.join(HERE, "jobs")).filter((f) => /\.(ts|js)$/.test(f) && !f.endsWith(".d.ts")).sort();
  const lists = await Promise.all(files.map(async (f) => (await import(pathToFileURL(path.join(HERE, "jobs", f)).href)).default as ScheduledJob[]));
  return lists.flat();
}

/** No time limit: a job may take longer than the five minutes after which fetch gives up. */
function call(port: number, url: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: url, headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (part) => { body += part; }).on("end", () => resolve({ status: res.statusCode ?? 0, body })).on("error", reject);
    }).on("error", reject);
  });
}

/** Runs one job, unless another worker is running it: a lock in the database, which goes away with its connection. */
export async function runJob(port: number, job: ScheduledJob): Promise<"done" | "failed" | "busy"> {
  const lock = [`cps-job:${job.path}`];
  let client;
  try {
    client = await globalThis.__cpsPgPool!.connect();
    if (!(await client.query("SELECT pg_try_advisory_lock(hashtext($1)) AS free", lock)).rows[0].free) return "busy";
    try {
      const { status, body } = await call(port, job.path);
      console[status === 200 ? "log" : "error"](`[WORKER] ${job.path}: ${status} ${body.slice(0, 500)}`);
      return status === 200 ? "done" : "failed";
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtext($1))", lock);
    }
  } catch (err: any) {
    console.error(`[WORKER] ${job.path} failed: ${err.message}`);
    return "failed";
  } finally {
    client?.release();
  }
}

async function startWorker() {
  process.env.CRON_SECRET ||= randomBytes(32).toString("hex"); // only this process calls its own copy of the app
  const { validateSecurityConfig } = await import("./lib/crypto.js");
  validateSecurityConfig();
  const { default: app } = await import("./server.js");
  const server = app.listen(0, "127.0.0.1");
  await new Promise((ready) => server.once("listening", ready));
  const { port } = server.address() as AddressInfo;

  const jobs = await loadJobs();
  for (const job of jobs) cron.schedule(job.at, async () => { await runJob(port, job); }, { timezone: "Europe/London", noOverlap: true });
  console.log(`[WORKER] ${jobs.length} jobs:\n${jobs.map((j) => `  ${j.at.padEnd(14)} ${j.path}`).join("\n")}`);

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, async () => {
      for (const task of cron.getTasks().values()) await task.stop();
      server.close(async () => { await globalThis.__cpsPgPool?.end(); process.exit(0); }); // after the job that is running
    });
  }
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  startWorker().catch((err) => { console.error("[WORKER] could not start:", err.message); process.exit(1); });
}
