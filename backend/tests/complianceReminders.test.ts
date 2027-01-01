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
import ComplianceCertificate from "../models/ComplianceCertificate.js";
import User from "../models/User.js";
import { syncFromCertificates, ukDay, ukHour } from "../lib/clinicianCompliance.js";
import { complianceSummary, dueReminders, sendClinicianReminders, sendManagementAlerts, sendWeeklySummaries, summaryDay } from "../lib/complianceReminders.js";
import { complianceAlertTemplate, complianceReminderTemplate, complianceSummaryTemplate } from "../lib/emailTemplates.js";
import { emailServiceDelegate } from "../utils/sendEmail.js";

/**
 * Module 06 / Step 5: the daily job, the reminders to clinicians and the alerts to management (CMP 07, CMP 08).
 * Test data only; no mail is sent.
 */
const JOB = "/api/clinicians/cron/compliance-expiry";
const DAY = 86_400_000;
const NOW = Date.now();
/** The UK calendar day `offset` days from today. */
const day = (offset: number) => new Date(Date.parse(ukDay(NOW)) + offset * DAY).toISOString().slice(0, 10);
/** Midday `offset` days from today, so a change of the clock does not move it to another day. */
const at = (offset: number) => Date.parse(`${day(offset)}T12:00:00Z`);

describe("Module 06 / Step 5: daily job, reminders and alerts", () => {
  const cronSecret = process.env.CRON_SECRET;
  let ops = "", otherOps = "", director = "";
  let reminder: any, alert: any, summary: any;
  let n = 0;

  const makeUser = async (role: string) =>
    (await (User as any).create({ fullName: `Step5 ${role}`, email: `step5.${role}.${++n}.${NOW}@example.test`, role, isActive: true }))._id;
  const makeClinician = async (fields: any = {}) =>
    (await (Clinician as any).create({ fullName: "Reminder Clinician", clinicianType: "IP", status: "active", opsLead: ops, email: `step5.${++n}@example.test`, ...fields }))._id;
  const addDoc = async (clinician: string, docName: string, expiryDate: string | null, fields: any = {}) =>
    (await (ClinicianComplianceDoc as any).create({ clinician, docName, status: "approved", expiryDate, uploadedAt: new Date(NOW - 300 * DAY).toISOString(), ...fields }))._id;
  const addCertificate = async (document: string, name: string, expiryDate: string, fields: any = {}) => {
    const id = (await (ComplianceCertificate as any).create({ document, name, status: "approved", expiryDate, uploadedAt: new Date(NOW - 300 * DAY).toISOString(), ...fields }))._id;
    await syncFromCertificates(document);
    return id;
  };
  /** The messages that went out about these documents, as [document, days left]. */
  const about = (spy: any, ...ids: string[]) => spy.mock.calls.map((c: any) => c[0]).filter((m: any) => ids.includes(m.documentId)).map((m: any) => [m.document, m.daysLeft]);
  const runJob = async () => {
    const res = await request(app).post(JOB).set("Authorization", `Bearer ${process.env.CRON_SECRET}`);
    expect(res.status).toBe(200);
    return res.body;
  };
  /** Runs one kind of message on each of these days and returns the days on which it went out about this document. */
  const daysSent = async (send: (now: number) => Promise<any>, spy: any, id: string, offsets: number[]) => {
    const sent: number[] = [];
    for (const offset of offsets) {
      const before = about(spy, id).length;
      await send(at(offset));
      if (about(spy, id).length > before) sent.push(offset);
    }
    return sent;
  };
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

  beforeAll(async () => {
    process.env.CRON_SECRET = "cps_test_cron_secret_32_characters_ok_123";
    await setupTestDb();
    [ops, otherOps, director] = [await makeUser("ops_manager"), await makeUser("ops_manager"), await makeUser("director")];
  });
  beforeEach(() => {
    reminder = jest.spyOn(emailServiceDelegate, "sendComplianceReminderEmail").mockImplementation(async () => {});
    alert = jest.spyOn(emailServiceDelegate, "sendComplianceAlertEmail").mockImplementation(async () => {});
    summary = jest.spyOn(emailServiceDelegate, "sendComplianceSummaryEmail").mockImplementation(async () => {});
  });
  // Later tests do not see the documents of earlier ones.
  afterEach(async () => {
    jest.restoreAllMocks();
    await query(`DELETE FROM clinician_compliance_docs WHERE clinician_id::text IN (SELECT id FROM app_records WHERE model = 'Clinician' AND data->>'email' LIKE 'step5.%')`);
  });
  afterAll(async () => {
    if (cronSecret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = cronSecret;
    await prisma.$disconnect();
  });

  describe("reminders to the clinician (CMP 07)", () => {
    it("30, 14, 7 and 0 days before expiry and 3 days after it: one reminder each; a second run on the same day sends nothing", async () => {
      const c = await makeClinician();
      const names = ["DBS", "Indemnity", "Passport", "GPhC", "CCG NMP"];
      const ids: string[] = [];
      for (const [i, left] of [30, 14, 7, 0, -3].entries()) ids.push(await addDoc(c, names[i], day(left)));
      const later = await addDoc(c, "Prescribing Policies", day(31));

      const first = await runJob();
      expect(about(reminder, ...ids, later).sort()).toEqual([["CCG NMP", -3], ["DBS", 30], ["GPhC", 0], ["Indemnity", 14], ["Passport", 7]]);
      expect(first.reminders.sent).toBeGreaterThanOrEqual(5);
      expect(reminder.mock.calls.map((m: any) => m[0]).find((m: any) => m.documentId === ids[0])).toMatchObject({ email: expect.stringMatching(/^step5\./), name: "Reminder Clinician", expiryDate: day(30) });

      const second = await runJob();
      expect(second.reminders.sent).toBe(0);
      expect(second.managementAlerts.sent).toBe(0);
      expect(second.weeklySummaries.sent).toBe(0);
      expect(about(reminder, ...ids, later)).toHaveLength(5);
    });

    it("a document gets its reminders on those days and then daily, and none in between", async () => {
      const id = await addDoc(await makeClinician(), "DBS", day(31));
      expect(await daysSent(sendClinicianReminders, reminder, id, range(0, 34))).toEqual([1, 17, 24, 31, 32, 33, 34]);
      expect(about(reminder, id).map(([, left]: any) => left)).toEqual([30, 14, 7, 0, -1, -2, -3]);
    });

    it("mandatory training: 60, 30 and 7 days before, then daily from the expiry date, naming the certificate", async () => {
      const id = await addDoc(await makeClinician(), "Mandatory Training", null, { status: "missing" });
      await addCertificate(id, "Fire Safety", day(61));
      await addCertificate(id, "Moving and Handling", day(300));
      expect(await daysSent(sendClinicianReminders, reminder, id, range(0, 63))).toEqual([1, 31, 54, 61, 62, 63]);
      expect(reminder.mock.calls.map((m: any) => m[0]).find((m: any) => m.documentId === id).certificates).toEqual(["Fire Safety"]);
    });

    it("only active and onboarding clinicians: not an inactive one, and not a leaver", async () => {
      const get = await addDoc(await makeClinician({ status: "active", endDate: `${day(0)}T00:00:00.000Z` }), "DBS", day(7)); // the last day
      const also = await addDoc(await makeClinician({ status: "onboarding" }), "DBS", day(7));
      const none = [
        await addDoc(await makeClinician({ status: "inactive" }), "DBS", day(7)),
        await addDoc(await makeClinician({ isActive: false }), "DBS", day(-1)),
        await addDoc(await makeClinician({ endDate: `${day(-1)}T00:00:00.000Z` }), "DBS", day(7)),
      ];
      await runJob();
      expect(about(reminder, get)).toHaveLength(1);
      expect(about(reminder, also)).toHaveLength(1);
      expect(about(reminder, ...none)).toEqual([]);
      expect(about(alert, ...none)).toEqual([]);
    });

    it("stops when the document is renewed, and starts again for the new expiry date", async () => {
      const c = await makeClinician();
      const old = await addDoc(c, "DBS", day(-2));
      await sendClinicianReminders(at(0));
      expect(about(reminder, old)).toEqual([["DBS", -2]]);
      const renewed = await addDoc(c, "DBS", day(20));
      expect(await daysSent(sendClinicianReminders, reminder, old, range(1, 22))).toEqual([]);
      // Approved 20 days before its date, it gets the reminder of the 30-day point, then the others.
      expect(about(reminder, renewed).map(([, left]: any) => left)).toEqual([19, 14, 7, 0, -1, -2]);
    });

    it("a renewal that waits for review pauses the clinician's reminders, not the alerts; a rejection resumes them", async () => {
      const c = await makeClinician();
      const old = await addDoc(c, "DBS", day(-2));
      const renewal = await addDoc(c, "DBS", day(300), { status: "uploaded", uploadedAt: new Date(NOW).toISOString() });
      await sendClinicianReminders(at(0));
      await sendManagementAlerts(at(0));
      expect(about(reminder, old)).toEqual([]);
      expect(alert.mock.calls.map((m: any) => m[0]).find((m: any) => m.documentId === old)).toMatchObject({ renewalWaiting: true });
      await (ClinicianComplianceDoc as any).findByIdAndUpdate(renewal, { status: "rejected" });
      await sendClinicianReminders(at(1));
      expect(about(reminder, old)).toEqual([["DBS", -3]]);
    });

    it("a point is made up for when the job did not run that day, once", async () => {
      const id = await addDoc(await makeClinician(), "DBS", day(31));
      expect(await daysSent(sendClinicianReminders, reminder, id, [0, 3, 4, 5])).toEqual([3]);
    });

    it("a reminder that could not be sent goes with the next run, and the others still go", async () => {
      const [bad, good] = [await makeClinician({ email: `step5.bad.${NOW}@example.test` }), await makeClinician()];
      const [first, second] = [await addDoc(bad, "DBS", day(7)), await addDoc(good, "DBS", day(7))];
      let down = true;
      reminder.mockImplementation(async (m: any) => { if (down && m.email.startsWith("step5.bad")) throw new Error("mailbox unavailable"); });
      jest.spyOn(console, "error").mockImplementation(() => {});
      expect((await sendClinicianReminders(at(0))).failed).toBe(1);
      expect(about(reminder, second)).toHaveLength(1);
      down = false;
      expect(await sendClinicianReminders(at(0))).toMatchObject({ sent: 1, failed: 0 });
      expect(about(reminder, first)).toHaveLength(2); // refused, then sent
      expect(about(reminder, second)).toHaveLength(1);
    });

    it("a mail server that is down is not tried for every document, and nothing is lost", async () => {
      const c = await makeClinician();
      const ids: string[] = [];
      for (const name of ["DBS", "Indemnity", "Passport", "GPhC", "CCG NMP", "Prescribing Policies", "DPA"]) ids.push(await addDoc(c, name, day(7)));
      reminder.mockImplementation(async () => { throw new Error("connect ECONNREFUSED"); });
      jest.spyOn(console, "error").mockImplementation(() => {});
      expect((await sendClinicianReminders(at(0))).failed).toBeGreaterThanOrEqual(7);
      expect(reminder).toHaveBeenCalledTimes(5);
      reminder.mockClear();
      reminder.mockImplementation(async () => {});
      await sendClinicianReminders(at(0));
      expect(about(reminder, ...ids)).toHaveLength(7);
    });

    it("two runs at the same time send one reminder", async () => {
      const id = await addDoc(await makeClinician(), "DBS", day(7));
      await Promise.all([sendClinicianReminders(at(0)), sendClinicianReminders(at(0))]);
      expect(about(reminder, id)).toHaveLength(1);
    });

    it("uses the address of the account when the record has none; without any, it is counted", async () => {
      const user = await makeUser("clinician");
      const withAccount = await makeClinician({ email: "", user });
      const without = await makeClinician({ email: "" });
      const [a, b] = [await addDoc(withAccount, "DBS", day(7)), await addDoc(without, "DBS", day(7))];
      const result = await sendClinicianReminders(at(0));
      expect(reminder.mock.calls.map((m: any) => m[0]).find((m: any) => m.documentId === a).email).toMatch(/^step5\.clinician\./);
      expect(about(reminder, b)).toEqual([]);
      expect(result.noRecipient).toBeGreaterThanOrEqual(1);
      await query(`DELETE FROM clinician_compliance_docs WHERE id = ANY($1::uuid[])`, [[a, b]]);
    });

    it("the database gives only the documents that are due", async () => {
      const c = await makeClinician();
      const due = await addDoc(c, "DBS", day(14));
      const others = [
        await addDoc(c, "Indemnity", day(200)), await addDoc(c, "Passport", null), await addDoc(c, "GPhC", day(5), { status: "rejected" }),
        await addDoc(c, "CCG NMP", day(5), { status: "uploaded" }),
      ];
      const ids = (await dueReminders("clinician", at(0))).map((d) => d.documentId);
      expect(ids).toContain(due);
      expect(ids.filter((id) => others.includes(id))).toEqual([]);
    });
  });

  describe("alerts to management (CMP 08)", () => {
    it("28 days before expiry, then weekly, then daily once expired", async () => {
      const id = await addDoc(await makeClinician(), "DBS", day(29));
      expect(await daysSent(sendManagementAlerts, alert, id, range(0, 36))).toEqual([1, 8, 15, 22, 29, 30, 31, 32, 33, 34, 35, 36]);
    });

    it("mandatory training: 60, 30 and 7 days, then daily", async () => {
      const id = await addDoc(await makeClinician(), "Mandatory Training", day(61));
      expect(await daysSent(sendManagementAlerts, alert, id, range(0, 63))).toEqual([1, 31, 54, 61, 62, 63]);
    });

    it("an expired document: to the clinician's own ops manager, not to another one, and not to the director", async () => {
      const mine = await addDoc(await makeClinician(), "DBS", day(-1));
      const theirs = await addDoc(await makeClinician({ opsLead: otherOps }), "DBS", day(-1));
      const directors = await addDoc(await makeClinician({ opsLead: director }), "DBS", day(-1));
      const nobodys = await addDoc(await makeClinician({ opsLead: null }), "DBS", day(-1));
      const result = await runJob();
      const emailOf = async (id: string) => (await (User as any).findById(id).lean()).email;
      const to = (id: string) => alert.mock.calls.map((m: any) => m[0]).filter((m: any) => m.documentId === id).map((m: any) => m.email);
      expect(to(mine)).toEqual([await emailOf(ops)]);
      expect(to(theirs)).toEqual([await emailOf(otherOps)]);
      expect([...to(directors), ...to(nobodys)]).toEqual([]);
      expect(result.managementAlerts.noRecipient).toBeGreaterThanOrEqual(2);
      const everyone = [reminder, alert, summary].flatMap((spy: any) => spy.mock.calls.map((m: any) => m[0].email));
      for (const u of (await (User as any).find({ role: "director" }).lean())) expect(everyone).not.toContain(u.email);
      // The event of Step 3 is stored for the same people.
      const events = (await query(`SELECT data->>'userId' AS "userId" FROM app_records WHERE model = 'notification' AND data->>'documentId' = $1 AND data->>'userId' IS NOT NULL`, [mine])).rows;
      expect(events).toEqual([{ userId: ops }]);
    });

    it("not to an ops manager who has left, and not about a document that is not required", async () => {
      const gone = await makeUser("ops_manager");
      await (User as any).findByIdAndUpdate(gone, { isActive: false });
      const a = await addDoc(await makeClinician({ opsLead: gone }), "DBS", day(-1));
      const entry = (await query(`SELECT id, required_for FROM compliance_catalogue WHERE name = 'CCG NMP'`)).rows[0];
      await query(`UPDATE compliance_catalogue SET required_for = '{technician}' WHERE id = $1`, [entry.id]);
      try {
        const b = await addDoc(await makeClinician(), "CCG NMP", day(-1));
        await runJob();
        expect(about(alert, a, b)).toEqual([]);
        expect(about(reminder, b)).toHaveLength(1); // the clinician is still reminded
      } finally {
        await query(`UPDATE compliance_catalogue SET required_for = $2 WHERE id = $1`, [entry.id, entry.required_for]);
      }
    });
  });

  describe("weekly summary for Compliance and Training (CMP 08)", () => {
    it("once a week to each of them and nobody else; a missed Monday is made up for", async () => {
      const monday = Array.from({ length: 7 }, (_, i) => 700 + i).find((o) => new Date(at(o)).getUTCDay() === 1)!;
      expect([-1, 0, 6, 7].map((o) => summaryDay(at(monday + o)))).toEqual([day(monday - 7), day(monday), day(monday), day(monday + 7)]);

      const team = (await (User as any).find({ isActive: true }).lean()).filter((u: any) => ["compliance_training", "training", "training_manager"].includes(u.role)).map((u: any) => u.email).sort();
      expect(team.length).toBeGreaterThanOrEqual(1);
      await sendWeeklySummaries(at(monday));
      expect(summary.mock.calls.map((m: any) => m[0].email).sort()).toEqual(team);
      for (const o of [0, 1, 6]) expect((await sendWeeklySummaries(at(monday + o))).sent).toBe(0);
      expect((await sendWeeklySummaries(at(monday + 9))).sent).toBe(team.length); // the Wednesday after
      expect((await sendWeeklySummaries(at(monday + 10))).sent).toBe(0);
    });

    it("lists what has expired and what is about to, of current clinicians only", async () => {
      const c = await makeClinician({ fullName: "Summary Clinician" });
      const left = await makeClinician({ fullName: "Summary Leaver", status: "inactive" });
      const before = await complianceSummary(at(0));
      await addDoc(c, "DBS", day(-4));
      await addDoc(c, "Indemnity", day(10));
      await addDoc(c, "Passport", day(200), { status: "uploaded" });
      await addDoc(left, "DBS", day(-4));
      const after = await complianceSummary(at(0));
      expect(after.expired.filter((l) => l.clinician.startsWith("Summary"))).toEqual([{ clinician: "Summary Clinician", document: "DBS", expiryDate: day(-4) }]);
      expect(after.expiring.filter((l) => l.clinician.startsWith("Summary"))).toEqual([{ clinician: "Summary Clinician", document: "Indemnity", expiryDate: day(10) }]);
      expect(after.waitingForReview).toBe(before.waitingForReview + 1);
      expect(after.missing).toBe(before.missing - 3);
      expect(after.clinicians).toBe(before.clinicians);
    });
  });

  describe("the job (section 10 pt13)", () => {
    it("starts at 06:00 UK time in winter and in summer", async () => {
      expect(["2027-01-15T05:59:00Z", "2027-01-15T06:00:00Z", "2027-07-15T04:59:00Z", "2027-07-15T05:00:00Z", "2027-07-15T23:30:00Z"].map((t) => ukHour(Date.parse(t))))
        .toEqual([5, 6, 5, 6, 0]);
      const id = await addDoc(await makeClinician(), "DBS", day(7));
      const hourly = Array.from({ length: 30 }, (_, i) => Date.parse(`${day(0)}T00:00:00Z`) + (i - 3) * 3_600_000).filter((t) => ukDay(t) === day(0));
      const call = async (hour: number) => {
        const clock = jest.spyOn(Date, "now").mockReturnValue(hourly.find((t) => ukHour(t) === hour)!);
        try { return (await request(app).get(JOB).set("Authorization", `Bearer ${process.env.CRON_SECRET}`)).body; } finally { clock.mockRestore(); }
      };
      expect(await call(5)).toEqual({ success: true, skipped: expect.any(String) });
      expect(about(reminder, id)).toEqual([]);
      expect((await call(6)).skipped).toBeUndefined();
      expect(about(reminder, id)).toHaveLength(1);
      await call(7);
      expect(about(reminder, id)).toHaveLength(1);
    });

    it("needs the secret", async () => {
      expect((await request(app).get(JOB)).status).toBe(401);
      expect((await request(app).post(JOB).set("Authorization", "Bearer wrong")).status).toBe(401);
    });
  });

  it("the emails say what, whose and when, and names are escaped", () => {
    const base = { document: "DBS", certificates: [], expiryDate: "2027-01-05", portalUrl: "https://x.test/p" };
    expect(complianceReminderTemplate({ ...base, daysLeft: 14 }).subject).toBe("Your DBS expires in 14 days");
    expect(complianceReminderTemplate({ ...base, daysLeft: 0 }).subject).toBe("Your DBS expires today");
    expect(complianceReminderTemplate({ ...base, daysLeft: -3 }).text).toContain("Your DBS expired 3 days ago. Expiry date: 5 January 2027.");
    const alertMail = complianceAlertTemplate({ ...base, certificates: ["Fire Safety"], daysLeft: -1, clinicianName: "<b>Ann</b>", preStartRequired: true, renewalWaiting: false, clinicianUrl: "https://x.test/c" });
    expect(alertMail.html).toContain("&lt;b&gt;Ann&lt;/b&gt;");
    expect(alertMail.text).toContain("DBS (Fire Safety) of <b>Ann</b> expired yesterday");
    expect(alertMail.text).toContain("New bookings cannot be confirmed");
    expect(alertMail.subject).not.toContain("Ann");
    const line = { clinician: "Ann", document: "DBS", expiryDate: "2027-01-05" };
    const mail = complianceSummaryTemplate({ clinicians: 4, fullyCompliant: 1, overallPercentage: 62, missing: 3, waitingForReview: 2, expired: Array(53).fill(line), expiring: [], listUrl: "https://x.test/l" });
    expect(mail.text).toContain("Overall compliance: 62%");
    expect(mail.text).toContain("and 3 more");
    expect(mail.text).not.toContain("About to expire:");
  });
});
