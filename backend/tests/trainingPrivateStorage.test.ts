import dotenv from "dotenv";
dotenv.config();
import { jest } from "@jest/globals";
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { query } from "../config/db.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import { emailServiceDelegate } from "../utils/sendEmail.js";
import Clinician from "../models/Clinician.js";
import { storageService } from "../services/storageService.js";
import { startStoreStandIn } from "./helpers/storeStandIn.js";

/**
 * TRN 12: the files of training and supervision are in the private store of Module 06, on S3 as well as on Vercel Blob,
 * and a link of this system is the only way to one. The real clients talk to a stand-in on this computer. Test data only.
 */
const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD required");

const pdf = (text: string) => Buffer.from(`%PDF-1.4 ${text}`);
const FILE = { filename: "file.pdf", contentType: "application/pdf" };
const SETTINGS = ["STORAGE_DRIVER", "PRIVATE_STORAGE_DRIVER", "PRIVATE_BLOB_READ_WRITE_TOKEN", "BLOB_READ_WRITE_TOKEN", "VERCEL_BLOB_API_URL", "VERCEL_BLOB_RETRIES",
  "PRIVATE_S3_BUCKET", "PRIVATE_S3_ENDPOINT", "AWS_REGION", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "VERCEL", "NODE_ENV"];

describe("training files in a private store", () => {
  const before = Object.fromEntries(SETTINGS.map((name) => [name, process.env[name]]));
  let store: Awaited<ReturnType<typeof startStoreStandIn>>;
  const tok: Record<string, string> = {};
  let own = "", session = "", calls = 0;

  const set = (settings: Record<string, string>) => {
    for (const name of SETTINGS) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
    Object.assign(process.env, settings);
  };
  const S3 = () => ({ PRIVATE_STORAGE_DRIVER: "s3", PRIVATE_S3_BUCKET: "cps-private", PRIVATE_S3_ENDPOINT: store.address, AWS_REGION: "eu-west-2", AWS_ACCESS_KEY_ID: "test", AWS_SECRET_ACCESS_KEY: "test" });
  const BLOB = () => ({ STORAGE_DRIVER: "blob", PRIVATE_BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_store_secret", VERCEL_BLOB_API_URL: `${store.address}/api`, VERCEL_BLOB_RETRIES: "0" });
  const as = (who: string, method: "get" | "post" | "put" | "delete", url: string) =>
    request(app)[method](`/api/v1/training${url}`).set("Authorization", `Bearer ${tok[who]}`).set("X-Forwarded-For", `10.14.0.${calls++ & 255}`);
  const counts = async () => (await Promise.all(["supervision_documents", "mhra_alerts", "resource_versions"].map((t) => query(`SELECT 1 FROM ${t}`)))).map((r) => r.rows.length);

  /** Every kind of training file: how it is stored, where its link comes from and how it is deleted. */
  const kinds: Array<[string, () => request.Test, (body: any) => string, ((body: any) => string) | null]> = [
    ["an original", () => as("training", "post", `/supervisions/${session}/documents`), (b) => `/supervisions/${session}/documents/${b.document._id}/file-link`, null],
    ["a reflection", () => as("clinician", "put", `/supervisions/${session}/reflection`).field("text", "Done").field("submit", "true"), () => `/supervisions/${session}/reflection/file-link`, () => `/supervisions/${session}`],
    ["an MHRA alert", () => as("training", "post", "/mhra-alerts").field("title", "Private").field("alertDate", new Date().toISOString().slice(0, 10)), (b) => `/mhra-alerts/${b.alert._id}/file-link`, (b) => `/mhra-alerts/${b.alert._id}`],
    ["a resource", () => as("training", "post", "/resources").field("title", "Private").field("category", "SOP"), (b) => `/resources/${b.resource._id}/file-link`, (b) => `/resources/${b.resource._id}`],
  ];

  beforeAll(async () => {
    await setupTestDb();
    app.set("trust proxy", 1);
    store = await startStoreStandIn();
    jest.spyOn(emailServiceDelegate, "sendTrainingNoticeEmail").mockImplementation(async () => {});
    for (const [role, name] of Object.entries({ training: "training", clinician: "clinician", director: "director", super_admin: "superadmin" })) {
      tok[role] = (await request(app).post("/api/auth/login").send({ email: `${name}@coreprescribing.co.uk`, password: testPassword })).body.token;
    }
    const idOf = async (name: string) => (await prisma.user.findFirst({ where: { email: `${name}@coreprescribing.co.uk` } }))!.id;
    own = (await (Clinician as any).create({ fullName: "Private Training", status: "active", clinicianType: "IP", user: await idOf("clinician"), supervisor: await idOf("training") }))._id;
  });
  beforeEach(async () => {
    const created = await as("training", "post", `/clinicians/${own}/supervisions`).send({ scheduledDate: new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10), type: "remote" });
    expect([created.status, created.status === 201 ? "" : created.body]).toEqual([201, ""]);
    session = created.body.session._id;
  });
  afterEach(() => { set({}); store.objects.clear(); });
  afterAll(async () => {
    jest.restoreAllMocks();
    await query(`UPDATE app_records SET data = data || '{"status":"inactive"}' WHERE model = 'Clinician' AND id = $1`, [own]);
    await store.stop();
    await prisma.$disconnect();
  });

  describe.each([["S3", S3], ["Vercel Blob", BLOB]] as Array<[string, () => Record<string, string>]>)("%s", (_name, settings) => {
    beforeEach(() => set(settings()));

    it.each(kinds)("REGRESSION: the address of %s opens nothing; the link of this system does, for the user it was made for", async (what, send, linkOf, deleteAt) => {
      const res = await send().attach("file", pdf(what), FILE);
      expect([res.status < 300, res.status < 300 ? "" : res.body]).toEqual([true, ""]);
      const [key, ...more] = [...store.objects.keys()];
      expect([key, more]).toEqual([expect.stringMatching(/^training\/[0-9a-f-]{36}\.pdf$/), []]);
      expect(JSON.stringify(res.body)).not.toContain(key);
      for (const address of [`${store.address}/cps-private/${key}`, `${store.address}/blob/${key}`]) expect((await fetch(address)).status).toBe(403);

      const { url, fileName } = (await as("director", "post", linkOf(res.body)).send({})).body;
      expect(fileName).toBe("file.pdf");
      const open = (who: string) => as(who, "get", url.replace("/v1/training", ""));
      expect((await open("director")).body.toString()).toBe(pdf(what).toString());
      expect((await open("super_admin")).status).toBe(403);
      const denied = await prisma.auditLog.findFirst({ where: { action: "ACCESS_DENIED", entity: "Training" }, orderBy: { createdAt: "desc" } });
      expect(JSON.stringify(denied!.before)).toContain("linkMadeFor");

      if (deleteAt && what !== "a reflection") {
        expect((await as("super_admin", "delete", deleteAt(res.body))).status).toBe(200);
        expect(store.objects.size).toBe(0);
      }
    });

    it("a file that does not match its name is refused, and nothing of it is stored", async () => {
      expect((await as("training", "post", `/supervisions/${session}/documents`).attach("file", Buffer.from("MZ program"), FILE)).status).toBe(400);
      expect(store.objects.size).toBe(0);
    });
  });

  it.each([
    ["a Blob store without its own token", { STORAGE_DRIVER: "blob", BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_public_x" }],
    ["S3 without a bucket", { STORAGE_DRIVER: "s3", AWS_REGION: "eu-west-2" }],
    ["Vercel, which has no disk", { VERCEL: "1" }],
  ])("REGRESSION: without a private store nothing is stored: %s", async (_what, settings) => {
    const had = await counts();
    const anywhere = jest.spyOn(storageService, "uploadBuffer");
    set({ ...settings, NODE_ENV: "production", VERCEL_BLOB_API_URL: `${store.address}/api` });
    const answers = [];
    for (const [, send] of kinds) answers.push(await send().attach("file", pdf("x"), FILE));
    set({});
    for (const res of answers) expect([res.status, res.body.message]).toEqual([503, expect.stringMatching(/secure file storage is not set up/)]);
    expect(anywhere).not.toHaveBeenCalled();
    anywhere.mockRestore();
    expect([store.objects.size, store.refusedPublic.length, await counts()]).toEqual([0, 0, had]);
  });
});
