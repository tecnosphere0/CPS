import { jest } from "@jest/globals";
import { rotaTestWorld } from "./rotaTestWorld.js";

/** Module 05 ROT 03 / ROT 06 — confirming the shifts of a client's month together, and what is sent of it. cps_test only. */
const sendMail = jest.fn(async (_mail: any) => ({ messageId: "mock-id" }));
const nodemailer = { createTransport: jest.fn(() => ({ sendMail })) };
jest.unstable_mockModule("nodemailer", () => ({ __esModule: true, default: nodemailer, ...nodemailer }));

const { default: ComplianceDocument } = await import("../models/ComplianceDocument.js");
const { default: ClinicianComplianceDoc } = await import("../models/ClinicianComplianceDoc.js");
const { default: RotaSend } = await import("../models/RotaSend.js");
const { default: RotaSettings } = await import("../models/RotaSettings.js");
const { sendDueRotas } = await import("../lib/rotaSending.js");
const { default: Practice } = await import("../models/Practice.js");
const { londonToday } = await import("../lib/dateOnly.js");

describe("Module 05 — confirming a client's month and sending it", () => {
  let w: Awaited<ReturnType<typeof rotaTestWorld>>;
  const DOC = "Test client confirm DBS";
  const savedHost = process.env.EMAIL_HOST;
  // A month from next year on, so that none of its days has passed.
  const year = Number(londonToday().slice(0, 4)) + 1, month = 2;
  const day = (n: number) => `${year}-02-${String(n).padStart(2, "0")}`;

  beforeAll(async () => {
    w = await rotaTestWorld("10.22");
    process.env.EMAIL_HOST = "mail.test";
  });
  const dropDocument = () => w.query(`DELETE FROM app_records WHERE model = 'ComplianceDocument' AND data->>'name' = $1`, [DOC]);
  beforeEach(async () => {
    await w.reset();
    await dropDocument();
    await (ComplianceDocument as any).create({ name: DOC, active: true, preStartRequired: true, applicableTo: ["Clinician"] });
    sendMail.mockReset();
    sendMail.mockImplementation(async () => ({ messageId: "mock-id" }));
    nodemailer.createTransport.mockClear();
  });
  afterAll(async () => {
    await dropDocument();
    if (savedHost === undefined) delete process.env.EMAIL_HOST; else process.env.EMAIL_HOST = savedHost;
    await w.prisma.$disconnect();
  });

  const approve = (clinician: string) => (ClinicianComplianceDoc as any).create({ clinician, docKey: DOC, docName: DOC, status: "approved", expiryDate: "2099-01-01" });
  const confirmShifts = (role: any = "workforce", client_id = w.ids.ownPcn) => w.as(role).post("/rota/confirm-shifts", { client_id, month, year });
  const confirm = (role: any, over: any = {}) => w.as(role).post("/rota/confirmations", { client_id: w.ids.ownPcn, month, year, ...over });
  const both = async () => { for (const role of ["workforce", "ops_manager"]) expect((await confirm(role)).status).toBe(200); };
  const send = (over: any = {}) => w.as("ops_manager").post(`/rota/send/${w.ids.ownPcn}`, { month, year, ...over });
  const own = async () => (await w.as("ops_manager").get(`/rota/month-status?month=${month}&year=${year}`)).body.data.clients.find((c: any) => c.client_id === w.ids.ownPcn);
  const statuses = async () => (await w.query(`SELECT to_char(date, 'FMDD') AS day, booking_status FROM shifts ORDER BY date, clinician_id = $1 DESC`, [w.ids.ann])).rows.map((r: any) => [Number(r.day), r.booking_status]);

  describe("the shifts of the month together", () => {
    it("each is checked as when it is confirmed alone: a missing document or a restriction keeps it provisional, with the reason", async () => {
      await approve(w.ids.ann);
      await w.shift({ date: day(1) });
      await w.shift({ date: day(2) });
      await w.shift({ date: day(3), clinician_id: w.ids.bob }); // no document
      await w.shift({ date: day(4), clinician_id: w.ids.bob });
      const second = String((await (Practice as any).create({ name: "Second Practice", pcn: w.ids.ownPcn, practiceType: "GP", isActive: true }))._id);
      await w.restrict("practice", second);
      await w.shift({ date: day(5), practice_id: second });
      await w.shift({ date: day(8), status: "sick" });
      await w.shift({ date: day(9), practice_id: w.ids.other }); // another client

      const r = await confirmShifts();
      expect(r.status).toBe(200);
      expect(r.body.data).toMatchObject({ confirmed: 2, not_confirmed: [
        { date: day(3), clinician_name: "Bob Busy", reason: expect.stringContaining(DOC) }, { date: day(4) },
        { date: day(5), clinician_name: "Ann Able", practice_name: "Second Practice", reason: expect.stringContaining("cannot be booked here") },
      ] });
      expect(await statuses()).toEqual([[1, "confirmed"], [2, "confirmed"], [3, "provisional"], [4, "provisional"], [5, "provisional"], [8, "provisional"], [9, "provisional"]]);
      expect((await w.query(`SELECT bool_and(compliance_checked) AS ok FROM shifts WHERE booking_status = 'confirmed'`)).rows[0].ok).toBe(true);
      // One log entry for each clinician, as for a single shift, not one for each of the shifts.
      expect((await w.audit("BOOKING_BLOCKED")).map((e) => e.after.code).sort()).toEqual(["COMPLIANCE", "RESTRICTED"]);
      expect((await w.audit("CONFIRM_SHIFTS"))[0].after).toMatchObject({ booking_status: "confirmed", not_confirmed: 3 });

      await approve(w.ids.bob);
      expect((await confirmShifts()).body.data).toMatchObject({ confirmed: 2, not_confirmed: [{ date: day(5) }] });
    });

    it("is for the roles that confirm, an ops manager for their own clients only", async () => {
      expect(await w.allowed((r) => confirmShifts(r))).toEqual(["super_admin", "ops_manager", "workforce"]);
      expect((await confirmShifts("ops_manager", w.ids.otherPcn)).status).toBe(403);
      expect((await confirmShifts("workforce", "nobody")).status).toBe(404);
      expect((await w.as("workforce").post("/rota/confirm-shifts", { client_id: w.ids.ownPcn, month: 13, year })).status).toBe(400);
    });
  });

  describe("only confirmed shifts are confirmed for the client and sent", () => {
    it("a month without a confirmed shift cannot be confirmed; shifts left out are named", async () => {
      await approve(w.ids.ann);
      await w.shift({ date: day(1) });
      await w.shift({ date: day(3), clinician_id: w.ids.bob });
      const refused = await confirm("workforce");
      expect([refused.status, refused.body.message]).toEqual([409, expect.stringContaining("provisional")]);
      await confirmShifts();
      const given = await confirm("workforce");
      expect([given.status, given.body.data.provisional_shifts, given.body.message]).toEqual([200, 1, expect.stringContaining("1 provisional shift")]);
      await confirm("ops_manager");
      await send();
      const pdf = sendMail.mock.calls[0][0];
      expect(pdf.to).toBe("lead@own.test");
      expect((await w.query(`SELECT to_char(date, 'FMDD') AS day, sent_to_client FROM shifts ORDER BY date`)).rows).toEqual([{ day: "1", sent_to_client: true }, { day: "3", sent_to_client: false }]);
    });

    it("a shift that is confirmed after the send is a change: both confirm again and the client gets an update", async () => {
      await approve(w.ids.ann);
      await w.shift({ date: day(1) });
      await w.shift({ date: day(3), clinician_id: w.ids.bob });
      await confirmShifts();
      await both();
      await send();
      expect(await own()).toMatchObject({ changed_since_send: false, is_confirmed: true, provisional_shifts: 1 });
      await approve(w.ids.bob);
      await confirmShifts();
      expect(await own()).toMatchObject({ changed_since_send: true, provisional_shifts: 0 });
      expect((await confirm("workforce")).status).toBe(200);
      await confirm("ops_manager");
      expect((await send({ resend: true })).body.data.is_update).toBe(true);
    });

    it("when every shift is provisional again on the send day, nothing is sent and both people are told", async () => {
      await w.shift({ date: day(1), booking_status: "confirmed" });
      await both();
      await w.query(`UPDATE rota_confirmations SET ops_confirmed_at = $1, workforce_confirmed_at = $1`, [`${year}-01-10T10:00:00Z`]);
      await w.query(`UPDATE shifts SET booking_status = 'provisional'`);
      await RotaSettings.save({ send_day: 20, changed_on: `${year - 1}-12-01` });
      expect(await sendDueRotas(new Date(`${year}-01-20T10:00:00Z`))).toMatchObject({ sent: 0, not_confirmed: 1 });
      expect(await w.events("rota_not_confirmed")).toHaveLength(2);
      expect((await send()).status).toBe(409);
      expect(sendMail).not.toHaveBeenCalled();
    });

    it("the two confirmations are of two people", async () => {
      await w.shift({ date: day(1), booking_status: "confirmed" });
      expect((await confirm("super_admin", { by: "ops" })).status).toBe(200);
      expect((await confirm("super_admin", { by: "workforce" })).status).toBe(403);
      expect((await own()).is_confirmed).toBe(false);
      expect((await send()).status).toBe(409);
      expect((await confirm("workforce")).body.data.is_confirmed).toBe(true);
    });

    it("only the client's contacts get it, not its decision makers or finance contacts", async () => {
      await w.query(`UPDATE app_records SET data = data || $2::jsonb WHERE id = $1`, [w.ids.ownPcn, JSON.stringify({
        contacts: [{ name: "Lead", email: "lead@own.test" }], decisionMakers: [{ name: "Board", email: "board@own.test" }], financeContacts: [{ name: "Bills", email: "bills@own.test" }],
      })]);
      await w.shift({ date: day(1), booking_status: "confirmed" });
      await both();
      expect((await send({ recipients: ["board@own.test"] })).status).toBe(400);
      expect((await send()).body.data.recipient_emails).toEqual(["lead@own.test"]);
      expect(String(sendMail.mock.calls[0][0].to)).toBe("lead@own.test");
      await w.query(`UPDATE app_records SET data = data || '{"contacts":[]}' WHERE id = $1`, [w.ids.ownPcn]);
      expect((await send({ resend: true })).status).toBe(409);
    });
  });

  describe("the email is sent outside the database transaction", () => {
    const sends = async () => (await w.query(`SELECT delivery_status, recipient_emails FROM rota_sends`)).rows;

    it("the send is on record and the tables are free while the mail server is busy", async () => {
      await w.shift({ date: day(1), booking_status: "confirmed" });
      await both();
      let during: any;
      sendMail.mockImplementationOnce(async () => {
        // On other connections: a transaction that is still open would hold these rows, or hide the record.
        const { default: pg } = await import("pg");
        const other = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
        await other.connect();
        await other.query("SET lock_timeout = '1s'");
        during = {
          send: (await other.query(`SELECT delivery_status FROM rota_sends`)).rows,
          updated: (await other.query(`UPDATE shifts SET updated_at = NOW()`)).rowCount,
          open: (await other.query(`SELECT COUNT(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state = 'idle in transaction'`)).rows[0].n,
        };
        await other.end();
        return { messageId: "1" };
      });
      expect((await send()).status).toBe(200);
      expect(during).toEqual({ send: [{ delivery_status: "pending" }], updated: 1, open: 0 });
      expect(await sends()).toEqual([{ delivery_status: "sent", recipient_emails: ["lead@own.test"] }]);
    });

    it("a resend waits for one that is still being sent", async () => {
      await w.shift({ date: day(1), booking_status: "confirmed" });
      await both();
      let answer = (_: any) => {};
      sendMail.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
      const first = send().then((r: any) => r);
      for (let i = 0; i < 500 && !sendMail.mock.calls.length; i++) await new Promise((resolve) => setTimeout(resolve, 20));
      expect((await send({ resend: true })).status).toBe(409);
      answer({ messageId: "1" });
      expect((await first).status).toBe(200);
      expect((await send({ resend: true })).body.data.is_update).toBe(true);
    });

    it("a send that was cut off is not sent again by itself: people are told once", async () => {
      await w.shift({ date: day(1), booking_status: "confirmed" });
      await both();
      await RotaSend.record({ client_id: w.ids.ownPcn, month, year, sent_by_type: "job", recipient_emails: ["lead@own.test"], delivery_status: "pending" } as any);
      await w.query(`UPDATE rota_sends SET sent_at = now() - INTERVAL '1 hour'`);
      await RotaSettings.save({ send_day: 20, changed_on: `${year - 1}-12-01` });
      const sendDay = new Date(`${year}-01-20T10:00:00Z`);
      for (let i = 0; i < 2; i++) expect(await sendDueRotas(sendDay)).toMatchObject({ sent: 0 });
      expect(sendMail).not.toHaveBeenCalled();
      expect((await sends())[0].delivery_status).toBe("unconfirmed");
      expect(await w.events("rota_not_sent")).toHaveLength(2); // the ops manager and Workforce
      expect((await own()).sends).toMatchObject([{ delivery_status: "unconfirmed" }]);
    });
  });

  it("a month of 500 shifts answers in under a second (section 8)", async () => {
    await w.query(
      `INSERT INTO shifts (clinician_id, practice_id, date, start_time, end_time, hours, status, client_id, client_type)
       SELECT CASE WHEN n % 2 = 0 THEN $1 ELSE $2 END, $3, make_date($4, 2, 1 + n % 28), make_time(6 + n / 28 % 16, (n / 28 / 16) * 30, 0), make_time(7 + n / 28 % 16, 0, 0), 1, 'working', $5, 'PCN'
         FROM generate_series(0, 499) AS n`, [w.ids.ann, w.ids.bob, w.ids.own, year, w.ids.ownPcn]);
    const month2 = () => w.as("workforce").get(`/rota?month=2&year=${year}`);
    await month2(); // the first request of a process also compiles and connects
    const started = Date.now();
    const r = await month2();
    const took = Date.now() - started;
    expect(JSON.stringify(r.body.data).split('"working"').length - 1).toBeGreaterThanOrEqual(500);
    expect(took).toBeLessThan(1000);
  });

});
