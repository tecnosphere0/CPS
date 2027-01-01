import dotenv from "dotenv";
dotenv.config();
import { jest } from "@jest/globals";
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { query } from "../config/db.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import Clinician from "../models/Clinician.js";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";
import ComplianceDocument from "../models/ComplianceDocument.js";
import { signFileLink } from "../lib/complianceFiles.js";
import { filesToMove, moveFiles } from "../lib/complianceFileMove.js";
import { storageService } from "../services/storageService.js";
import { startStoreStandIn } from "./helpers/storeStandIn.js";

/**
 * CMP 11, section 10 pt9: compliance files are in a private store, on S3 as well as on Vercel Blob, and the only way
 * to one is openFile. The real clients talk to a stand-in on this computer. Test data only.
 */
const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD required");

const PDF = Buffer.from("%PDF-1.4 passport");
const PNG = Buffer.from("89504e470d0a1a0a00000000", "hex");
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const SETTINGS = ["STORAGE_DRIVER", "PRIVATE_STORAGE_DRIVER", "PRIVATE_BLOB_READ_WRITE_TOKEN", "BLOB_READ_WRITE_TOKEN", "VERCEL_BLOB_API_URL", "VERCEL_BLOB_RETRIES",
  "PRIVATE_S3_BUCKET", "PRIVATE_S3_ENDPOINT", "AWS_REGION", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "VERCEL", "NODE_ENV"];

describe("compliance files in a private store", () => {
  const before = Object.fromEntries(SETTINGS.map((name) => [name, process.env[name]]));
  let store: Awaited<ReturnType<typeof startStoreStandIn>>;
  const tok: Record<string, string> = {};
  const uid: Record<string, string> = {};
  let own = "", other = "", dbs: any;

  const set = (settings: Record<string, string>) => {
    for (const name of SETTINGS) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
    Object.assign(process.env, settings);
  };
  const S3 = () => ({ PRIVATE_STORAGE_DRIVER: "s3", PRIVATE_S3_BUCKET: "cps-private", PRIVATE_S3_ENDPOINT: store.address, AWS_REGION: "eu-west-2", AWS_ACCESS_KEY_ID: "test", AWS_SECRET_ACCESS_KEY: "test" });
  const BLOB = () => ({ STORAGE_DRIVER: "blob", PRIVATE_BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_store_secret", VERCEL_BLOB_API_URL: `${store.address}/api`, VERCEL_BLOB_RETRIES: "0" });
  const as = (who: string, method: "get" | "post" | "patch" | "delete", url: string) => request(app)[method](url).set("Authorization", `Bearer ${tok[who]}`);
  const docs = (clinician: string) => `/api/v1/compliance/clinicians/${clinician}/documents`;
  const upload = (who: string, content = PDF, name = "dbs.pdf") =>
    as(who, "patch", `${docs(own)}/new`).field("docName", "DBS").field("expiryDate", day(400)).attach("file", content, { filename: name, contentType: "application/pdf" });
  const stored = (id: string) => (ClinicianComplianceDoc as any).findById(id).lean();
  const ownDocs = () => (ClinicianComplianceDoc as any).find({ clinician: own }).lean() as Promise<any[]>;
  const link = async (who: string, docId: string) => (await as(who, "post", `${docs(own)}/${docId}/file-link`).send({})).body.url;
  const openings = async (id: string) => (await query(`SELECT user_id FROM compliance_file_access_log WHERE document_id = $1`, [id])).rows.map((r: any) => r.user_id);

  beforeAll(async () => {
    await setupTestDb();
    store = await startStoreStandIn();
    for (const [role, name] of Object.entries({ training: "training", clinician: "clinician", super_admin: "superadmin" })) {
      const email = `${name}@coreprescribing.co.uk`;
      tok[role] = (await request(app).post("/api/auth/login").send({ email, password: testPassword })).body.token;
      uid[role] = (await prisma.user.findFirst({ where: { email } }))!.id;
    }
    own = (await (Clinician as any).create({ fullName: "Private Own", clinicianType: "IP", user: uid.clinician }))._id;
    other = (await (Clinician as any).create({ fullName: "Private Other", clinicianType: "IP" }))._id;
    dbs = (await (ComplianceDocument as any).find({ name: "DBS" }).lean())[0];
  });
  afterEach(async () => {
    set({});
    store.objects.clear();
    for (const clinician of [own, other]) await query(`DELETE FROM clinician_compliance_docs WHERE clinician_id = $1`, [clinician]);
  });
  afterAll(async () => { await store.stop(); await prisma.$disconnect(); });

  describe.each([["S3", S3], ["Vercel Blob", BLOB]] as Array<[string, () => Record<string, string>]>)("%s", (_name, settings) => {
    beforeEach(() => set(settings()));

    it("its address opens nothing; openFile does, for the one user, for 120 seconds, and logs it", async () => {
      const res = await upload("clinician");
      expect(res.status).toBe(200);
      const [key] = [...store.objects.keys()];
      expect(store.objects.get(key)).toEqual(PDF);
      expect(JSON.stringify(res.body)).not.toContain(key);
      const record = await stored(res.body.doc._id);
      expect(record.storagePath).toBe(key);
      expect(record.fileUrl).not.toMatch(/^https?:/);

      // Somebody who knows exactly where the file is.
      for (const address of [`${store.address}/cps-private/${key}`, `${store.address}/blob/${key}`]) expect((await fetch(address)).status).toBe(403);

      const url = await link("training", record._id);
      const opened = await as("training", "get", `/api${url}`);
      expect([opened.status, opened.body.toString()]).toEqual([200, PDF.toString()]);
      expect((await as("super_admin", "get", `/api${url}`)).status).toBe(403);
      expect((await request(app).get(`/api${url}`)).status).toBe(401);
      const late = signFileLink({ userId: uid.training, documentId: record._id }, -1);
      expect((await as("training", "get", `/api/v1/compliance/files/${late}`)).status).toBe(403);
      expect(await openings(record._id)).toEqual([uid.training]);
    });

    it("refuses a file whose content is not what its name says, and deletes the file with its document", async () => {
      expect((await upload("clinician", PNG)).status).toBe(400);
      expect(store.objects.size).toBe(0);
      const { doc } = (await upload("training")).body;
      expect(store.objects.size).toBe(1);
      expect((await as("super_admin", "delete", `${docs(own)}/${doc._id}`)).status).toBe(200);
      expect(store.objects.size).toBe(0);
    });

    it("a bulk upload goes there as well", async () => {
      const res = await as("training", "post", "/api/v1/compliance/bulk-upload")
        .field("documents", JSON.stringify([{ clinicianId: own, catalogueId: dbs._id, expiryDate: day(300), fileName: "dbs.pdf" }]))
        .attach("files", PDF, { filename: "dbs.pdf", contentType: "application/pdf" });
      expect(res.status).toBe(201);
      expect([...store.objects.keys()]).toEqual([(await stored(res.body.documents[0].docId)).storagePath]);
    });

    it("moves the files that had a public address, and deletes the originals", async () => {
      set({});
      const { doc } = (await upload("training")).body;
      const old = (await stored(doc._id)).storagePath;
      const inTable = async () => (await filesToMove()).filter((f) => f.records.some((r) => r.id === doc._id)).length;
      expect(await inTable()).toBe(1);
      set(settings());
      expect((await moveFiles()).failed).toEqual([]);
      expect(await inTable()).toBe(0);
      expect(await storageService.readFile(old)).toBeNull();
      expect((await as("training", "get", `/api${await link("training", doc._id)}`)).body.toString()).toBe(PDF.toString());
    });
  });

  describe("without a private store nothing is stored", () => {
    it.each([
      ["a Blob store without its own token", { STORAGE_DRIVER: "blob", BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_public_x" }],
      ["the token of the public store", { STORAGE_DRIVER: "blob", BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_public_x", PRIVATE_BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_public_x" }],
      ["S3 without a bucket", { STORAGE_DRIVER: "s3", AWS_REGION: "eu-west-2" }],
      ["Vercel, which has no disk", { VERCEL: "1" }],
      ["a driver that does not exist", { PRIVATE_STORAGE_DRIVER: "ftp" }],
    ])("%s", async (_what, settings) => {
      set({ ...settings, NODE_ENV: "production", VERCEL_BLOB_API_URL: `${store.address}/api` });
      const anywhere = jest.spyOn(storageService, "uploadBuffer");
      const res = await upload("training");
      const bulk = await as("training", "post", "/api/v1/compliance/bulk-upload")
        .field("documents", JSON.stringify([{ clinicianId: own, catalogueId: dbs._id, expiryDate: day(300), fileName: "dbs.pdf" }]))
        .attach("files", PDF, { filename: "dbs.pdf", contentType: "application/pdf" });
      set({});
      expect([res.status, res.body.code, bulk.status]).toEqual([503, "PRIVATE_STORAGE_NOT_CONFIGURED", 503]);
      expect(res.body.message).toMatch(/secure file storage is not set up/);
      expect(anywhere).not.toHaveBeenCalled();
      anywhere.mockRestore();
      expect([store.objects.size, store.refusedPublic.length, (await ownDocs()).length]).toEqual([0, 0, 0]);
    });
  });

  describe("straight from the browser to the private Blob store", () => {
    const ask = (who: string, clinician: string, body: any = { contentType: "application/pdf", size: 1000, fileName: "dbs.pdf" }) =>
      as(who, "post", `${docs(clinician)}/blob-upload-token`).send(body);
    const record = (who: string, clinician: string, fileUrl: string) =>
      as(who, "patch", `${docs(clinician)}/new`).send({ docName: "DBS", expiryDate: day(400), fileUrl, fileName: "dbs.pdf" });
    beforeEach(() => set(BLOB()));

    it("the server gives one path in the clinician's own folder, and the recorded file is checked and private", async () => {
      const { body } = await ask("clinician", own);
      expect(body).toMatchObject({ mode: "blob", pathname: expect.stringMatching(new RegExp(`^compliance/${own}/[0-9a-f-]{36}\\.pdf$`)) });
      const limits = JSON.parse(Buffer.from(Buffer.from(body.clientToken.split("_")[4], "base64").toString().split(".")[1], "base64").toString());
      expect(limits).toMatchObject({ pathname: body.pathname, allowOverwrite: false, addRandomSuffix: false, maximumSizeInBytes: 25 * 1024 * 1024 });

      expect((await record("clinician", own, body.pathname)).status).toBe(400); // nothing was sent yet
      store.objects.set(body.pathname, PDF);
      const saved = await record("clinician", own, body.pathname);
      expect([saved.status, saved.body.doc.status, saved.body.doc.hasFile]).toEqual([200, "uploaded", true]);
      expect((await as("clinician", "get", `/api${await link("clinician", saved.body.doc._id)}`)).body.toString()).toBe(PDF.toString());
    });

    it("a file that is not what its name says is refused and deleted", async () => {
      const { body } = await ask("clinician", own);
      store.objects.set(body.pathname, PNG);
      expect((await record("clinician", own, body.pathname)).body.message).toMatch(/not a valid/);
      expect(store.objects.size).toBe(0);
      expect(await ownDocs()).toEqual([]);
    });

    it("no other address can be recorded: another clinician's, a public one, or a made-up one", async () => {
      const { pathname } = (await ask("training", other)).body;
      store.objects.set(pathname, PDF);
      for (const address of [pathname, `compliance/${own}/../${other}/${pathname.split("/").pop()}`, "https://acme.public.blob.vercel-storage.com/dbs.pdf", `compliance/${own}/dbs.pdf`]) {
        expect((await record("clinician", own, address)).status).toBe(400);
      }
      expect(store.objects.size).toBe(1);
    });

    it("refuses a wrong type or size before the upload, and answers 409 when files go through the API", async () => {
      expect((await ask("training", own, { contentType: "application/x-msdownload", fileName: "a.pdf" })).status).toBe(400);
      expect((await ask("training", own, { contentType: "application/pdf", fileName: "a.exe" })).status).toBe(400);
      expect((await ask("training", own, { contentType: "application/pdf", fileName: "a.pdf", size: 26 * 1024 * 1024 })).status).toBe(400);
      expect((await request(app).post(`${docs(own)}/blob-upload-token`).send({})).status).toBe(401);
      for (const other of [{}, S3()]) { set(other as any); expect((await ask("training", own)).status).toBe(409); }
    });
  });
});
