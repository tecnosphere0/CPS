import { jest } from "@jest/globals";
import fs from "fs";

/** Module 05 — how the rota's email leaves the server, and the bank holidays after the published list. No database. */
const sendMailMock = jest.fn(async (_mail: any) => ({ messageId: "mock-id" }));
const nodemailer = { createTransport: jest.fn((_options: any) => ({ sendMail: sendMailMock })) };
jest.unstable_mockModule("nodemailer", () => ({ __esModule: true, default: nodemailer, ...nodemailer }));

const { sendMail } = await import("../lib/mailer.js");
const { bankHolidaysByRule, bankHolidaysOf, knownBankHolidays } = await import("../lib/bankHolidays.js");

describe("the mail server", () => {
  const saved = { EMAIL_HOST: process.env.EMAIL_HOST, EMAIL_PORT: process.env.EMAIL_PORT };
  afterAll(() => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });

  it.each([
    ["mail.example.test", "587", { secure: false, requireTLS: true }],
    ["mail.example.test", "25", { secure: false, requireTLS: true }],
    ["mail.example.test", undefined, { port: 587, secure: false, requireTLS: true }],
    ["mail.example.test", "465", { secure: true, requireTLS: false }], // encrypted from the start
    ["localhost", "1025", { secure: false, requireTLS: false }], // a mail catcher of a developer
  ])("%s on port %s", async (host, port, options) => {
    process.env.EMAIL_HOST = host;
    if (port) process.env.EMAIL_PORT = port; else delete process.env.EMAIL_PORT;
    await sendMail({ to: ["a@b.test"], subject: "x", html: "x" });
    expect(nodemailer.createTransport.mock.calls.at(-1)![0]).toMatchObject(options);
  });
});

describe("the schedule", () => {
  it("looks for gaps every hour in the worker; Vercel, which takes daily jobs only, is the fallback", async () => {
    const { default: jobs } = await import("../jobs/rota.js");
    expect(jobs.find((j) => j.path.endsWith("/cron/gaps"))!.at).toBe("0 * * * *");
    const { crons } = JSON.parse(fs.readFileSync("vercel.json", "utf8"));
    for (const { schedule } of crons) expect(schedule).toMatch(/^\d+ \d+ \* \* \*$/);
  });
});

describe("bank holidays", () => {
  it("the rules give the published dates of 2026, 2027 and 2028", () => {
    for (const year of [2026, 2027, 2028]) expect(bankHolidaysByRule(year)).toEqual(Object.fromEntries(bankHolidaysOf(year)));
  });

  it("gives later years, with Easter and the substitute days", () => {
    expect([...bankHolidaysOf(2029).keys()]).toEqual(["2029-01-01", "2029-03-30", "2029-04-02", "2029-05-07", "2029-05-28", "2029-08-27", "2029-12-25", "2029-12-26"]);
    // Christmas Day 2032 is a Saturday: Monday and Tuesday are taken instead.
    expect([...bankHolidaysOf(2032).keys()].slice(-4)).toEqual(["2032-12-25", "2032-12-26", "2032-12-27", "2032-12-28"]);
    // New Year's Day 2033 is a Saturday.
    expect(bankHolidaysOf(2033).get("2033-01-03")).toBe("New Year's Day (substitute day)");
    expect([...knownBankHolidays("2028-12-26", "2029-01-02")]).toEqual(["2028-12-26", "2029-01-01"]);
  });

  it("refuses a year before the calendar starts", () => {
    expect(() => bankHolidaysOf(2025)).toThrow(/2025 are not in the calendar/);
  });
});
