import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import Clinician from "../models/Clinician.js";
import PCN from "../models/PCN.js";
import Practice from "../models/Practice.js";
import RestrictedClinician from "../models/RestrictedClinician.js";
import { deriveIsRestricted, isRestrictedAtEntity } from "../lib/clinicianRestriction.js";

/**
 * CLN 12: the "Restricted" tab of a PCN and of a practice shows who is restricted, why and since when, and any
 * clinician can be restricted, with or without a login. Test data only.
 */
const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const ukToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());

describe("CLN 12: the Restricted tab of a client", () => {
  let token = "", userId = "", withLogin = "", withoutLogin = "";
  let n = 0;

  const send = (method: "get" | "patch", url: string) => request(app)[method](url).set("Authorization", `Bearer ${token}`);
  const make = async (type: string, restrictedClinicians: any[] = []) =>
    (await ((type === "pcn" ? PCN : Practice) as any).create({ name: `Restricted tab ${++n}`, restrictedClinicians }))._id as string;
  const tab = async (type: string, id: string) => {
    const res = await send("get", `/api/clients/${type}/${id}`);
    expect(res.status).toBe(200);
    return res.body[type].restrictedClinicians;
  };
  const save = (type: string, id: string, clinicianIds: string[], reason?: string) => send("patch", `/api/clients/${type}/${id}/restricted`).send({ clinicianIds, reason });
  const rowOf = (clinician: string, entityId: string) => (RestrictedClinician as any).findOne({ clinician, entityId, isActive: true }).lean();

  beforeAll(async () => {
    await setupTestDb();
    token = (await request(app).post("/api/auth/login").send({ email: "superadmin@coreprescribing.co.uk", password: testPassword })).body.token;
    userId = (await prisma.user.findFirst({ where: { role: "clinician" } }))!.id;
    withLogin = (await (Clinician as any).create({ fullName: "Lena Login", clinicianType: "IP", email: "lena@example.test", user: userId }))._id;
    withoutLogin = (await (Clinician as any).create({ fullName: "Noel Nologin", clinicianType: "Technician", email: "noel@example.test" }))._id;
  });
  afterAll(async () => { await prisma.$disconnect(); });

  it.each(["pcn", "practice"])("shows the name of a restricted clinician, also after a reload (%s)", async (type) => {
    const id = await make(type);
    const saved = await save(type, id, [withLogin], "Complaint");
    expect(saved.status).toBe(200);
    expect(saved.body[type].restrictedClinicians[0].name).toBe("Lena Login");
    expect(await tab(type, id)).toEqual([expect.objectContaining({ _id: withLogin, name: "Lena Login", email: "lena@example.test", role: "IP" })]);
    // A save elsewhere on the page answers with the same entries, and does not change the list.
    const other = await request(app).put(`/api/clients/${type}/${id}`).set("Authorization", `Bearer ${token}`).send({ notes: "Changed" });
    expect(other.status).toBe(200);
    expect(other.body[type].restrictedClinicians).toEqual(await tab(type, id));
  });

  it.each(["pcn", "practice"])("asks for the reason, and keeps and shows it with the date (%s)", async (type) => {
    const id = await make(type);
    for (const reason of [undefined, "  "]) expect((await save(type, id, [withLogin], reason)).status).toBe(400);
    expect(await tab(type, id)).toEqual([]);
    expect(await rowOf(withLogin, id)).toBeNull();

    expect((await save(type, id, [withLogin], "Complaint from the surgery")).status).toBe(200);
    expect(await tab(type, id)).toEqual([expect.objectContaining({ reason: "Complaint from the surgery", restrictedOn: ukToday() })]);
    // The next one has a reason of their own, and the first keeps theirs.
    await save(type, id, [withLogin, withoutLogin], "Conflict of interest");
    expect((await tab(type, id)).map((e: any) => e.reason)).toEqual(["Complaint from the surgery", "Conflict of interest"]);
    // Taking someone off needs no reason.
    expect((await save(type, id, [withoutLogin])).status).toBe(200);
    expect((await tab(type, id)).map((e: any) => e.name)).toEqual(["Noel Nologin"]);

    const audit: any = await prisma.auditLog.findFirst({ where: { action: "UPDATE_RESTRICTED_CLINICIANS", entityId: id }, orderBy: { createdAt: "asc" } });
    expect(audit).toMatchObject({ before: { restrictions: [] }, after: { restrictions: [{ clinician: withLogin, reason: "Complaint from the surgery", restrictedOn: ukToday() }] } });
  });

  it.each(["pcn", "practice"])("a clinician without a login is restricted and listed (%s)", async (type) => {
    const id = await make(type);
    const picker = (await send("get", "/api/clinicians?active=true")).body.clinicians.map((c: any) => c._id);
    expect(picker).toContain(withoutLogin);
    const saved = await save(type, id, [withoutLogin], "Complaint");
    expect(saved.body.restrictionSync).toEqual({ linked: [withoutLogin], unlinked: [] });
    expect(await tab(type, id)).toEqual([expect.objectContaining({ _id: withoutLogin, name: "Noel Nologin", reason: "Complaint" })]);
    expect(await isRestrictedAtEntity(withoutLogin, type, id)).toBe(true);
    expect((await send("get", `/api/clinicians/${withoutLogin}`)).body.clinician.isRestricted).toBe(true);
    await save(type, id, []);
    expect(await isRestrictedAtEntity(withoutLogin, type, id)).toBe(false);
  });

  it("the date is the day in the UK, whatever the time zone of the server", async () => {
    const id = await make("pcn", [withLogin, withoutLogin]);
    const row = (clinician: string, addedAt: string) => (RestrictedClinician as any).create({ clinician, entityType: "pcn", entityId: id, reason: "x", source: "client-management", addedAt });
    await row(withLogin, "2026-06-30T23:30:00.000Z");    // summer: already 1 July
    await row(withoutLogin, "2026-12-01T23:30:00.000Z"); // winter: still 1 December
    expect((await tab("pcn", id)).map((e: any) => e.restrictedOn)).toEqual(["2026-07-01", "2026-12-01"]);
  });

  it("entries that were saved before still show, and stay when another clinician is added", async () => {
    const typed = { _id: "manual-1766000000000", name: "Typed Name", email: "typed@example.test", role: "clinician", reason: "Old reason" };
    const id = await make("pcn", [userId, typed]); // the id of an account, and a typed entry
    const before = await tab("pcn", id);
    expect(before).toEqual([
      expect.objectContaining({ _id: withLogin, name: "Lena Login", reason: "", restrictedOn: null }),
      { ...typed, restrictedOn: null },
    ]);
    const saved = await save("pcn", id, [...before.map((e: any) => e._id), withoutLogin], "New reason");
    expect(saved.body.restrictionSync).toEqual({ linked: [withLogin, withoutLogin], unlinked: [typed._id] });
    const after = await tab("pcn", id);
    expect(after.slice(0, 2)).toEqual(before); // no reason or date is made up for them
    expect(after[2]).toMatchObject({ name: "Noel Nologin", reason: "New reason", restrictedOn: ukToday() });
    expect(await deriveIsRestricted(withLogin)).toBe(true);
  });
});
