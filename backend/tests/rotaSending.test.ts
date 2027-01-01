import { jest } from "@jest/globals";
import { inflateSync } from "zlib";
import request from "supertest";
import { rotaTestWorld } from "./rotaTestWorld.js";

/** Module 05 / Step 5 — confirming and sending the monthly rota (ROT 03). cps_test only. */
const sendMail = jest.fn(async (_mail: any) => ({ messageId: "mock-id" }));
const nodemailer = { createTransport: jest.fn(() => ({ sendMail })) };
jest.unstable_mockModule("nodemailer", () => ({ __esModule: true, default: nodemailer, ...nodemailer }));

const { sendDueRotas, sendDateOf } = await import("../lib/rotaSending.js");
const { default: RotaSettings } = await import("../models/RotaSettings.js");
const { default: ContactHistory } = await import("../models/ContactHistory.js");
const { printable } = await import("../lib/rotaPdf.js");

/** The text of a PDF: its streams unpacked, with the letters of each piece of text put together. */
const pdfText = (pdf: Buffer): string => {
  const raw = pdf.toString("latin1");
  return [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map(([, data]) => {
    try {
      return inflateSync(Buffer.from(data, "latin1")).toString("latin1")
        .replace(/\[([^\]]*)\] TJ/g, (_all, parts) => `\n${[...parts.matchAll(/<([0-9a-f]*)>/g)].map(([, hex]) => Buffer.from(hex, "hex").toString("latin1")).join("")}\n`);
    } catch { return ""; }
  }).join("\n");
};

describe("Module 05 / Step 5 — confirmation and sending", () => {
  let w: Awaited<ReturnType<typeof rotaTestWorld>>;
  const env = { EMAIL_HOST: "mail.test", CRON_SECRET: "cron-secret-of-this-test" };
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  const FEB = { month: 2, year: 2027 };
  const at = (moment: string) => new Date(moment);
  const SEND_DAY = at("2027-01-20T10:00:00Z");

  beforeAll(async () => {
    w = await rotaTestWorld("10.8");
    Object.assign(process.env, env);
  });
  beforeEach(async () => {
    await w.reset();
    sendMail.mockReset();
    sendMail.mockImplementation(async () => ({ messageId: "mock-id" }));
  });
  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await w.prisma.$disconnect();
  });

  /** A confirmed booking: clients are sent nothing else. */
  const shift = (over: any = {}) => w.shift({ booking_status: "confirmed", ...over });
  const confirm = (role: any, client_id = w.ids.ownPcn, over: any = {}) => w.as(role).post("/rota/confirmations", { client_id, ...FEB, ...over });
  /** Both people confirmed, on a day before the send day. */
  const confirmBoth = async (client_id = w.ids.ownPcn, on = "2027-01-10T10:00:00Z") => {
    for (const [role, by] of [["super_admin", "ops"], ["workforce", "workforce"]]) expect((await confirm(role, client_id, { by })).status).toBe(200);
    await w.query(`UPDATE rota_confirmations SET ops_confirmed_at = $2, workforce_confirmed_at = $2 WHERE client_id = $1`, [client_id, on]);
  };
  const setSendDay = (send_day: number | null) => RotaSettings.save({ send_day, changed_on: "2026-12-01" });
  const send = (over: any = {}, role: any = "ops_manager") => w.as(role).post(`/rota/send/${w.ids.ownPcn}`, { ...FEB, ...over });
  const status = async (role: any = "ops_manager") => {
    const { data } = (await w.as(role).get("/rota/month-status?month=2&year=2027")).body;
    return { ...data, own: data.clients.find((c: any) => c.client_id === w.ids.ownPcn) };
  };
  const history = () => (ContactHistory as any).find({ entityType: "PCN", entityId: w.ids.ownPcn }).lean();

  describe("the job of the send day", () => {
    it("a rota only the Workforce VA confirmed is not sent; both people are alerted, once", async () => {
      await shift();
      await setSendDay(20);
      await confirm("workforce");
      expect(await sendDueRotas(SEND_DAY)).toMatchObject({ due: true, sent: 0, not_confirmed: 1 });
      await sendDueRotas(SEND_DAY);
      expect(sendMail).not.toHaveBeenCalled();
      const alerts = await w.events("rota_not_confirmed");
      expect(alerts.map((e: any) => e.userId || e.roles).sort()).toEqual([w.userId.ops_manager, ["workforce"]].sort());
      expect(alerts[0].message).toContain("Own PCN");
      expect(await history()).toHaveLength(0);
    });

    it("a rota both confirmed is sent once, to the contacts, with a PDF, and recorded", async () => {
      await shift();
      await shift({ date: "2027-02-02", status: "sick" });
      await shift({ practice_id: w.ids.other, date: "2027-02-03" });
      await setSendDay(20);
      await confirmBoth();
      expect(await sendDueRotas(at("2027-01-19T10:00:00Z"))).toMatchObject({ due: false, sent: 0 });
      expect(await sendDueRotas(at("2027-01-20T07:59:00Z"))).toMatchObject({ due: false });
      const runs = await Promise.all([sendDueRotas(SEND_DAY), sendDueRotas(SEND_DAY)]);
      expect(runs.map((r) => r.sent).sort()).toEqual([0, 1]);
      await sendDueRotas(at("2027-01-21T10:00:00Z"));

      expect(sendMail).toHaveBeenCalledTimes(1);
      const mail = sendMail.mock.calls[0][0];
      expect(mail).toMatchObject({ to: "lead@own.test", subject: "CPS rota for February 2027" });
      expect(mail.attachments).toMatchObject([{ filename: "Rota February 2027.pdf", contentType: "application/pdf" }]);
      const text = pdfText(mail.attachments[0].content);
      for (const shown of ["Own PCN", "Mon, 1 Feb 2027", "09:00 to 17:00", "Ann Able"]) expect(text).toContain(shown);
      // Names, dates and times only (pt14): no contact details, no sickness, no other client.
      for (const hidden of ["clinician.test", "07700900111", "GPHC123", "2 Feb", "3 Feb", "sick"]) expect(text + mail.html).not.toContain(hidden);

      expect(await history()).toMatchObject([{ type: "email", subject: "Rota sent for February 2027" }]);
      expect((await status()).own.sends).toMatchObject([{ sent_by_type: "job", is_update: false, recipient_emails: ["lead@own.test"] }]);
      expect((await w.events("rota_sent")).length).toBeGreaterThan(0);
      expect((await w.query(`SELECT status, sent_to_client FROM shifts WHERE client_id = $1 ORDER BY date`, [w.ids.ownPcn])).rows)
        .toEqual([{ status: "working", sent_to_client: true }, { status: "sick", sent_to_client: false }]);
    });

    it("one confirmed after the send day is not sent by itself; one the mail server refused is, on the next run", async () => {
      await shift();
      await shift({ practice_id: w.ids.other });
      await setSendDay(20);
      await confirmBoth(w.ids.ownPcn, "2027-01-21T09:00:00Z");
      await confirmBoth(w.ids.otherPcn);
      sendMail.mockRejectedValueOnce(new Error("refused"));
      const log = jest.spyOn(console, "error").mockImplementation(() => {});
      expect(await sendDueRotas(SEND_DAY)).toMatchObject({ sent: 0, failed: 1, not_confirmed: 1 });
      log.mockRestore();
      expect((await w.query(`SELECT 1 FROM rota_sends`)).rows).toHaveLength(0);
      expect(await sendDueRotas(at("2027-01-22T10:00:00Z"))).toMatchObject({ sent: 1, not_confirmed: 1 });
      expect(sendMail.mock.calls.map(([m]) => m.to)).toEqual(["lead@other.test", "lead@other.test"]);
    });

    it("a rota that was changed after it was confirmed waits for both people to confirm it again", async () => {
      expect((await confirm("workforce")).status).toBe(409); // nothing to confirm yet
      const { id } = await shift();
      await setSendDay(20);
      await confirmBoth();
      await w.as("ops_manager").patch(`/rota/shift/${id}`, { start_time: "10:00" });
      expect((await status()).own).toMatchObject({ is_confirmed: false, ops_changed_since: true, workforce_changed_since: true });
      expect(await sendDueRotas(SEND_DAY)).toMatchObject({ sent: 0, not_confirmed: 1 });
      expect((await send()).body.message).toContain("changed after it was confirmed");
      expect(await w.events("rota_not_confirmed")).toHaveLength(2);

      await confirm("workforce");
      expect((await status()).own).toMatchObject({ is_confirmed: false, ops_changed_since: true, workforce_changed_since: false });
      expect((await confirm("ops_manager")).body.data).toMatchObject({ is_confirmed: true, ops_confirmed_by: w.userId.ops_manager });
      await w.query(`UPDATE rota_confirmations SET ops_confirmed_at = $1, workforce_confirmed_at = $1`, [SEND_DAY]);
      expect(await sendDueRotas(SEND_DAY)).toMatchObject({ sent: 1 });
    });

    it("a rota that keeps failing is alerted once and tried until the first days of its month", async () => {
      await shift();
      await setSendDay(28);
      await confirmBoth();
      sendMail.mockRejectedValue(new Error("refused"));
      const log = jest.spyOn(console, "error").mockImplementation(() => {});
      for (const day of ["2027-01-30", "2027-01-31", "2027-02-01"]) expect(await sendDueRotas(at(`${day}T10:00:00Z`))).toMatchObject({ failed: 1, sent: 0 });
      log.mockRestore();
      expect((await w.events("rota_not_sent")).map((e: any) => e.userId || e.roles).sort()).toEqual([w.userId.ops_manager, ["workforce"]].sort());
      sendMail.mockResolvedValue({ messageId: "mock-id" });
      expect(await sendDueRotas(at("2027-02-08T10:00:00Z"))).toMatchObject({ sent: 0 });
      expect(await sendDueRotas(at("2027-02-02T10:00:00Z"))).toMatchObject({ sent: 1 });
    });

    it("a practice that joins a PCN is on the PCN's rota from then on, which has to be confirmed as it is now", async () => {
      await shift();
      await shift({ practice_id: w.ids.direct, clinician_id: w.ids.bob });
      await setSendDay(20);
      await confirmBoth();
      await confirmBoth(w.ids.direct);
      await w.query(`UPDATE app_records SET data = data || jsonb_build_object('pcn', $2::text) WHERE id = $1`, [w.ids.direct, w.ids.ownPcn]);
      expect(await sendDueRotas(SEND_DAY)).toMatchObject({ sent: 0, failed: 0, not_confirmed: 1 });
      expect((await status()).own).toMatchObject({ shifts: 2, is_confirmed: false });
      expect(await w.audit("UPDATE_ROTA_CLIENT")).toHaveLength(1);
      await confirmBoth();
      expect(await sendDueRotas(SEND_DAY)).toMatchObject({ sent: 1 });
      expect(pdfText(sendMail.mock.calls[0][0].attachments[0].content)).toContain("Bob Busy");
    });

    it("records who received it when the server refuses an address, and does not send twice when it never answers", async () => {
      await w.query(`UPDATE app_records SET data = data || '{"contacts":[{"email":"lead@own.test"},{"email":"gone@own.test"}]}' WHERE id = $1`, [w.ids.ownPcn]);
      await shift();
      await confirmBoth();
      sendMail.mockResolvedValueOnce({ messageId: "1", rejected: ["gone@own.test"] } as any);
      expect((await send()).body).toMatchObject({ message: expect.stringContaining("but not to gone@own.test"), data: { recipient_emails: ["lead@own.test"], rejected_emails: ["gone@own.test"] } });
      expect((await history())[0].notes).toContain("to lead@own.test. Not delivered to gone@own.test");
      expect(await w.events("rota_not_sent")).toHaveLength(2);

      await shift({ practice_id: w.ids.other });
      await confirmBoth(w.ids.otherPcn);
      await setSendDay(20);
      sendMail.mockRejectedValueOnce(Object.assign(new Error("Timeout"), { code: "ETIMEDOUT" }));
      expect(await sendDueRotas(SEND_DAY)).toMatchObject({ sent: 1, failed: 0 });
      expect(await sendDueRotas(SEND_DAY)).toMatchObject({ sent: 0, failed: 0 });
      expect((await w.events("rota_not_sent")).some((e: any) => e.message.includes("Other PCN") && e.message.includes("Ask the client"))).toBe(true);
    });

    it("without a send day nothing is sent, and one that had passed when it was set starts the month after", async () => {
      await shift();
      await confirmBoth();
      expect(await sendDueRotas(SEND_DAY)).toMatchObject({ send_date: null, sent: 0 });
      expect(sendDateOf(2, 2027, { send_day: 20, changed_on: "2027-01-21" })).toBeNull();
      expect(sendDateOf(2, 2027, { send_day: 20, changed_on: "2027-01-20" })).toBe("2027-01-20");
      expect(sendDateOf(1, 2027, { send_day: 28, changed_on: null })).toBe("2026-12-28");
      // Moved on the 15th from the 20th to the 10th: this month still goes out on the 20th, the next one on the 10th.
      const moved = { send_day: 10, changed_on: "2027-01-15", previous_send_day: 20 };
      expect([2, 3].map((month) => sendDateOf(month, 2027, moved))).toEqual(["2027-01-20", "2027-02-10"]);
    });

    it("the endpoint needs the secret of the scheduler", async () => {
      expect((await request(w.app).get("/api/v1/rota/cron/send")).status).toBe(401);
      expect((await request(w.app).get("/api/v1/rota/cron/send").set("Authorization", `Bearer ${env.CRON_SECRET}`)).body).toMatchObject({ success: true, sent: 0 });
    });
  });

  describe("sending by hand", () => {
    it("a change after the send is shown but not sent; sending again marks the rota as updated", async () => {
      const { id } = await shift();
      await shift({ date: "2027-02-08" });
      await confirmBoth();
      expect((await send()).body.data).toMatchObject({ is_update: false, recipient_emails: ["lead@own.test"] });
      expect((await status()).own).toMatchObject({ changed_since_send: false, is_confirmed: true, shifts: 2 });

      await w.as("ops_manager").patch(`/rota/shift/${id}`, { hourly_rate: 45 }); // nothing the client was told
      expect((await status()).own.changed_since_send).toBe(false);
      await w.as("ops_manager").delete(`/rota/shift/${id}`);
      expect((await status()).own.changed_since_send).toBe(true);
      await setSendDay(20);
      expect(await sendDueRotas(SEND_DAY)).toMatchObject({ sent: 0 });
      expect((await w.as("ops_manager").post("/rota/send-to-clients", FEB)).body.data).toMatchObject({ sent: [], skipped: [] });
      const toClient = () => sendMail.mock.calls.map(([mail]) => mail).filter((mail) => mail.to === "lead@own.test").map((mail) => mail.subject);
      expect(toClient()).toEqual(["CPS rota for February 2027"]);

      expect((await send()).status).toBe(409); // it does not say that it is a resend
      expect((await send({ resend: true })).body).toMatchObject({ message: "Updated rota sent", data: { is_update: true } });
      expect(toClient()).toEqual(["CPS rota for February 2027", "CPS updated rota for February 2027"]);
      expect((await status()).own).toMatchObject({ changed_since_send: false, sends: [{ is_update: true }, { is_update: false }] });
      expect((await history()).map((h: any) => h.subject).sort()).toEqual(["Rota sent for February 2027", "Updated rota sent for February 2027"]);
    });

    it("two first sends at one moment are one email; an emptied month can be sent again; the record of a change can not be deleted", async () => {
      const { id } = await shift();
      await confirmBoth();
      expect((await Promise.all([send(), send()])).map((r) => r.status).sort()).toEqual([200, 409]);
      expect(sendMail).toHaveBeenCalledTimes(1);
      await w.as("ops_manager").delete(`/rota/shift/${id}`);
      await w.query(`DELETE FROM app_records WHERE model = 'client' AND data->>'recordType' = 'ContactHistory'`);
      expect((await status()).own).toMatchObject({ changed_since_send: true, shifts: 0 });
      sendMail.mockClear();
      expect((await send({ resend: true })).body.data.is_update).toBe(true);
      const [[mail]] = sendMail.mock.calls;
      expect(mail.html).toContain("No shifts are booked");
      expect(pdfText(mail.attachments[0].content)).toContain("No shifts are booked");
      expect((await status()).own.changed_since_send).toBe(false);
      await w.query(`DELETE FROM app_records WHERE model = 'rotaSendContent'`);
      expect((await status()).own.changed_since_send).toBeNull();
    });

    it("is refused until both confirmed, and for a client without contacts; a failed email records nothing", async () => {
      await shift();
      expect((await send()).status).toBe(409);
      await confirmBoth();
      sendMail.mockRejectedValueOnce(new Error("refused"));
      const log = jest.spyOn(console, "error").mockImplementation(() => {});
      expect((await send()).status).toBe(502);
      log.mockRestore();
      expect(await history()).toHaveLength(0);
      expect((await status()).own.sends).toEqual([]);

      await shift({ practice_id: w.ids.direct });
      await confirmBoth(w.ids.direct);
      expect((await w.as("super_admin").post(`/rota/send/${w.ids.direct}`, FEB)).status).toBe(409);
      delete process.env.EMAIL_HOST;
      expect((await send()).status).toBe(503);
      process.env.EMAIL_HOST = env.EMAIL_HOST;
    });
  });

  describe("month status and settings", () => {
    it("shows the addresses only to who may send this client's rota", async () => {
      await shift();
      await shift({ practice_id: w.ids.other });
      await shift({ practice_id: w.ids.direct });
      const own = await status("ops_manager");
      expect(own.clients.map((c: any) => [c.client_name, c.can_edit, c.has_contacts, c.contact_emails])).toEqual([
        ["Direct Surgery", false, false, undefined], ["Other PCN", false, true, undefined], ["Own PCN", true, true, ["lead@own.test"]],
      ]);
      expect(own.clients[0].responsible_ops_manager_name).toBe("Unassigned");
      await confirmBoth();
      await send();
      const sends = async (role: any) => JSON.stringify((await w.as(role).get("/rota/sends?month=2&year=2027")).body.data);
      expect(await sends("ops_manager")).toContain("lead@own.test");
      for (const role of ["workforce", "director", "finance"]) expect(JSON.stringify(await status(role)) + (await sends(role))).not.toContain("@");
    });

    it("the send day is set by a super_admin only, from 1 to 28, and logged", async () => {
      const put = (role: any, send_day: any) => w.as(role).put("/rota/settings", { send_day });
      expect(await w.allowed((r) => put(r, 20))).toEqual(["super_admin"]);
      expect((await put("super_admin", 29)).status).toBe(400);
      expect((await w.as("workforce").get("/rota/settings")).body.data.send_day).toBe(20);
      expect((await status()).send_date).toMatch(/^2027-01-20$/);
      await put("super_admin", null);
      expect((await status()).send_date).toBeNull();
      expect((await w.audit("UPDATE_ROTA_SETTINGS")).map((e) => [e.before.settings.send_day, e.after.settings.send_day])).toEqual([[null, 20], [20, null]]);
    });
  });

  it("a name keeps its letters in the PDF, or loses only the accent", () => {
    expect(printable("Zoë Łukasz Nguyễn O’Neil")).toBe("Zoë Lukasz Nguyen O’Neil");
  });
});
