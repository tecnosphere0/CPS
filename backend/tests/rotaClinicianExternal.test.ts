import { jest } from "@jest/globals";
import { createHash } from "crypto";
import request from "supertest";
import { rotaTestWorld } from "./rotaTestWorld.js";

/** Module 05 / Step 6 — what a clinician is told (ROT 12), the external read (ROT 14) and the timesheet source (ROT 16). cps_test only. */
const sendMail = jest.fn(async (_mail: any) => ({ messageId: "mock-id" }));
const nodemailer = { createTransport: jest.fn(() => ({ sendMail })) };
jest.unstable_mockModule("nodemailer", () => ({ __esModule: true, default: nodemailer, ...nodemailer }));

const { addDays, londonToday } = await import("../lib/dateOnly.js");

describe("Module 05 / Step 6 — clinician view, external read and timesheets", () => {
  let w: Awaited<ReturnType<typeof rotaTestWorld>>;
  const sha = (key: string) => createHash("sha256").update(key).digest("hex");
  const env = {
    EMAIL_HOST: "mail.test",
    EXTERNAL_API_KEYS: JSON.stringify([
      { name: "Reporting", key_sha256: sha("good-key"), scopes: ["read:rota"] }, { name: "Other", key_sha256: sha("other-key"), scopes: ["read:clients"] },
    ]),
  };
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  const soon = addDays(londonToday(), 10);

  beforeAll(async () => {
    w = await rotaTestWorld("10.9");
    Object.assign(process.env, env);
  });
  beforeEach(async () => {
    await w.reset();
    sendMail.mockClear();
  });
  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await w.prisma.$disconnect();
  });

  const book = async (over: any = {}) => (await w.as("workforce").post("/rota/shift", {
    clinician_id: w.ids.ann, practice_id: w.ids.own, date: soon, start_time: "09:00", end_time: "17:00", ...over,
  })).body.data;
  const told = async () => (await w.events()).filter((e: any) => String(e.type).startsWith("shift_")).map((e: any) => [e.type, e.userId]);

  describe("ROT 12 — alerts for the clinician", () => {
    it("an alert when a shift is booked, changed and cancelled; an email only for the cancellation", async () => {
      const { id } = await book();
      await w.as("workforce").patch(`/rota/shift/${id}`, { start_time: "10:00" });
      expect(sendMail).not.toHaveBeenCalled();
      await w.as("workforce").patch(`/rota/shift/${id}`, { status: "cancelled" });
      const me = w.userId.clinician;
      expect(await told()).toEqual([["shift_booked", me], ["shift_changed", me], ["shift_cancelled", me]]);
      expect(sendMail.mock.calls.map(([m]) => [m.to, m.subject.split(":")[0]])).toEqual([["ann@clinician.test", "Shift cancelled"]]);
      const changed = (await w.events("shift_changed"))[0].message;
      expect(changed).toContain("Own Practice");
      expect(changed).toContain("10:00 to 17:00");
    });

    it("a note, a past day and a generated month tell nobody; a deleted shift and another clinician do", async () => {
      const { id } = await book();
      await w.as("workforce").patch(`/rota/shift/${id}`, { workstreams_notes: "x", hourly_rate: 40 });
      await w.as("super_admin").patch(`/rota/shift/${(await w.shift({ date: addDays(londonToday(), -5) })).id}`, { end_time: "12:00" });
      await w.pattern();
      await w.as("super_admin").post("/rota/generate", { month: 6, year: 2027 });
      expect((await told()).map(([type]) => type)).toEqual(["shift_booked"]);
      await w.as("workforce").patch(`/rota/shift/${id}`, { clinician_id: w.ids.bob });
      expect((await told()).map(([type]) => type)).toEqual(["shift_booked", "shift_cancelled"]); // Bob has no login
      const other = await book({ date: addDays(soon, 1) });
      await w.as("super_admin").delete(`/rota/shift/${other.id}`);
      expect((await told()).map(([type]) => type)).toEqual(["shift_booked", "shift_cancelled", "shift_booked", "shift_cancelled"]);
    });

    it("shifts that are booked together, and a cover booking, are one alert", async () => {
      await w.as("workforce").post("/rota/bulk", {
        clinician_id: w.ids.ann, practice_id: w.ids.own, date_from: soon, date_to: addDays(soon, 6), days_of_week: [0, 1, 2, 3, 4, 5, 6], shift_start: "09:00", shift_end: "10:00", status: "working",
      });
      expect((await w.events("shift_booked")).map((e: any) => e.message)).toEqual([expect.stringMatching(/^7 shifts were booked/)]);
      const gap = await book({ clinician_id: null, status: "gap", date: addDays(soon, 1) });
      await w.as("workforce").post("/rota/cover", { gapId: gap.id, clinicianId: w.ids.ann, startTime: "12:00", endTime: "15:00" });
      expect(await w.events("shift_booked")).toHaveLength(2);
      expect((await w.query(`SELECT hours::float AS hours FROM shifts WHERE status = 'cover'`)).rows).toEqual([{ hours: 3 }]);
    });

    it("a clinician who is only linked by email is told too", async () => {
      const { email } = (await w.query(`SELECT email FROM users WHERE id = $1`, [w.userId.clinician])).rows[0];
      await w.updateClinician(w.ids.ann, { user: null, userId: null, email });
      await book();
      expect(await told()).toEqual([["shift_booked", w.userId.clinician]]);
    });

    it("the rota of a clinician shows no contact details to finance or an ops manager, whatever the id looks like", async () => {
      await w.query(`UPDATE app_records SET id = 'legacy-1' WHERE id = $1`, [w.ids.ann]);
      const read = async (role: any) => (await w.as(role).get("/rota/clinician/legacy-1?month=2&year=2027")).body.data.clinician;
      for (const role of ["finance", "ops_manager"]) expect(await read(role)).toEqual({ id: "legacy-1", _id: "legacy-1", fullName: "Ann Able", clinicianType: "Pharmacist", contractType: "employed" });
      expect(await read("workforce")).toMatchObject({ email: "ann@clinician.test" });
    });

    it("a clinician reads their own alerts, and only their own rota", async () => {
      await book();
      await book({ clinician_id: w.ids.bob, start_time: "09:00" });
      const mine = await request(w.app).get("/api/notifications").set("Authorization", w.as("clinician").get("/rota/my").get("Authorization") as any).set("X-Forwarded-For", "10.9.9.1");
      const list = mine.body.notifications ?? mine.body.data ?? mine.body;
      expect(list.map((n: any) => n.type)).toEqual(["shift_booked"]);
      const month = soon.split("-").map(Number);
      const rota = (await w.as("clinician").get(`/rota/my?month=${month[1]}&year=${month[0]}`)).body.data.shifts;
      expect(rota.every((s: any) => [w.ids.ann, w.userId.clinician].includes(s.clinician_id))).toBe(true);
    });
  });

  describe("ROT 14 — external read access", () => {
    const read = (key: string | null, params = "from=2027-02-01&to=2027-02-28") => {
      const r = request(w.app).get(`/api/v1/external/rota?${params}`).set("X-Forwarded-For", "10.9.9.2");
      return key ? r.set("Authorization", `Bearer ${key}`) : r;
    };

    it("gives the agreed fields and nothing else; who is off is absent, without the reason", async () => {
      await w.shift({ workstreams_notes: "secret note", hourly_rate: 40 });
      await w.shift({ clinician_id: w.ids.bob, status: "sick", practice_id: w.ids.direct, booking_status: "provisional" });
      await w.shift({ date: "2027-03-01" });
      const { body } = await read("good-key");
      const row = { date: "2027-02-01", client: "Own PCN", practice: "Own Practice", clinician_name: "Ann Able", clinician_type: "Pharmacist", hours: 8, status: "provisional" };
      expect(body.data.shifts).toHaveLength(2);
      expect(body.data.shifts).toEqual(expect.arrayContaining([
        row, { ...row, client: "Direct Surgery", practice: "Direct Surgery", clinician_name: "Bob Busy", clinician_type: "Technician", hours: 0, status: "absent" },
      ]));
      expect(JSON.stringify(body)).not.toMatch(/sick|secret|@|07700900111|GPHC123/);
      expect((await w.audit("EXTERNAL_READ_ROTA"))[0].after).toMatchObject({ service_account: "Reporting", shifts: 2 });
      expect((await read("good-key", `from=2027-02-01&to=2027-02-28&client_id=${w.ids.direct}`)).body.data.total).toBe(1);
    });

    it("refuses a key without the scope, no key, a login of a user, and everybody when no keys are set", async () => {
      expect((await read("other-key")).status).toBe(403);
      expect((await read(null)).status).toBe(401);
      expect((await w.as("super_admin").get("/external/rota?from=2027-02-01&to=2027-02-28")).status).toBe(401);
      expect((await read("good-key", "from=2027-02-01&to=2028-02-01")).status).toBe(400);
      delete process.env.EXTERNAL_API_KEYS;
      expect((await read("good-key")).status).toBe(401);
      process.env.EXTERNAL_API_KEYS = env.EXTERNAL_API_KEYS;
    });
  });

  describe("ROT 14 — limits", () => {
    const keys = [["Reporting", "good-key"], ["Second", "second-key"]];
    const read = (key: string, params = "", from = "10.9.8.1") =>
      request(w.app).get(`/api/v1/external/rota?from=2027-02-01&to=2027-02-28${params}`).set("X-Forwarded-For", from).set("Authorization", `Bearer ${key}`);
    beforeEach(async () => {
      process.env.EXTERNAL_API_KEYS = JSON.stringify(keys.map(([name, key]) => ({ name, key_sha256: sha(key), scopes: ["read:rota"] })));
      process.env.EXTERNAL_RATE_LIMIT = "3";
      await w.query(`TRUNCATE external_rate_limits`);
    });
    afterEach(() => {
      process.env.EXTERNAL_API_KEYS = env.EXTERNAL_API_KEYS;
      delete process.env.EXTERNAL_RATE_LIMIT;
    });

    it("a key gets so many requests in 15 minutes, from wherever they come; another key has its own", async () => {
      const first = await read("good-key");
      expect([first.status, first.headers["ratelimit-limit"], first.headers["ratelimit-remaining"]]).toEqual([200, "3", "2"]);
      for (const from of ["10.9.8.2", "10.9.8.3"]) expect((await read("good-key", "", from)).status).toBe(200);
      for (const from of ["10.9.8.4", "10.9.8.5"]) {
        const refused = await read("good-key", "", from);
        expect(refused.status).toBe(429);
        expect(Number(refused.headers["retry-after"])).toBeGreaterThan(800);
        expect(refused.body.data).toBeNull();
      }
      expect((await read("second-key")).status).toBe(200);
      expect(await w.audit("RATE_LIMIT_EXCEEDED")).toHaveLength(1);

      await w.query(`UPDATE external_rate_limits SET window_start = now() - INTERVAL '15 minutes 1 second'`);
      expect((await read("good-key")).headers["ratelimit-remaining"]).toBe("2");
    });

    it("gives the shifts in pages, each one once", async () => {
      process.env.EXTERNAL_RATE_LIMIT = "100";
      for (let n = 1; n <= 5; n++) await w.shift({ date: `2027-02-0${n}` });
      await w.shift({ date: "2027-02-01", clinician_id: w.ids.bob }); // the same day and time
      const page = async (params: string) => (await read("good-key", params)).body.data;
      const all = await page("");
      expect(all).toMatchObject({ total: 6, page: 1, page_size: 200, pages: 1 });
      const seen: any[] = [];
      for (const n of [1, 2, 3]) {
        const data = await page(`&page=${n}&page_size=2`);
        expect(data).toMatchObject({ total: 6, page: n, page_size: 2, pages: 3 });
        seen.push(...data.shifts);
      }
      expect(seen).toEqual(all.shifts);
      expect((await page("&page=4&page_size=2")).shifts).toEqual([]);
      for (const wrong of ["&page=0", "&page_size=501", "&page_size=x"]) expect((await read("good-key", wrong)).status).toBe(400);
    });
  });

  describe("ROT 16 — confirmed shifts for the timesheet", () => {
    it("gives the confirmed shifts with cover coding, a clinician only their own, and leaves the timesheet alone", async () => {
      await w.shift({ booking_status: "confirmed" });
      await w.shift({ date: "2027-02-02" });
      await w.shift({ date: "2027-02-03", booking_status: "confirmed", status: "cover", is_cover: true, project_code: "COVER", service_code: "GP", end_time: "13:00" });
      await w.shift({ clinician_id: w.ids.bob, date: "2027-02-04", booking_status: "confirmed" });
      const get = async (role: any, params = "") => (await w.as(role).get(`/rota/confirmed-shifts?month=2&year=2027${params}`)).body.data.shifts;
      const mine = await get("clinician", `&clinician_id=${w.ids.bob}`);
      expect(mine.map((s: any) => [s.date, s.practice_name, s.hours, s.project_code, s.service_code])).toEqual([
        ["2027-02-01", "Own Practice", 8, null, null], ["2027-02-03", "Own Practice", 4, "COVER", "GP"],
      ]);
      expect(await get("finance")).toHaveLength(3);
      expect(await get("finance", `&clinician_id=${w.ids.bob}`)).toHaveLength(1);
      expect(await w.allowed((r) => w.as(r).get("/rota/confirmed-shifts?month=2&year=2027"))).toEqual(["super_admin", "ops_manager", "finance", "clinician"]);
      expect((await w.query(`SELECT 1 FROM timesheets`)).rows).toHaveLength(0);
    });
  });
});
