import { describe, expect, it } from "vitest";
import { confirmSides, confirmationOf, describeNotConfirmed, describeSendReply, describeSendResult, monthState, sendDateText, serverMessage } from "./rotaMessages";

describe("describeSendResult", () => {
  it("names who got the email and why the others did not", () => {
    const result = describeSendResult({
      sent: [{ client_name: "North PCN", recipients: 2 }, { client_name: "Mill Practice", recipients: 1 }],
      skipped: [{ client_name: "South PCN", reason: "not_confirmed" }, { client_name: "East PCN", reason: "failed" }],
    });
    expect(result.title).toBe("The rota was emailed to 2 clients.");
    expect(result.sent).toEqual(["North PCN (2 recipients)", "Mill Practice (1 recipient)"]);
    expect(result.skipped).toEqual(["South PCN: not confirmed by both people yet, or changed after that", "East PCN: the email could not be sent"]);
    expect(result.failed).toBe(true);
  });

  it("never reports an email that was not sent", () => {
    expect(describeSendResult({ sent: [], skipped: [{ client_name: "South PCN", reason: "no_contacts" }] }).title).toBe("No rota was emailed.");
    expect(describeSendResult({ sent: [], skipped: [] }).title).toMatch(/^No rota was emailed/);
    expect(describeSendResult(undefined).title).toMatch(/^No rota was emailed/);
  });
});

describe("describeNotConfirmed", () => {
  const shift = (date: string, over = {}) => ({ shift_id: date, date, clinician_id: "c1", clinician_name: "Ann Lee", practice_name: "Mill Practice", reason: "Missing pre-start documents: DBS", ...over });

  it("gives one line for each clinician and reason", () => {
    const lines = describeNotConfirmed([shift("2027-03-01"), shift("2027-03-02"), shift("2027-03-03", { reason: "Restricted at this practice" }), shift("2027-03-01", { clinician_id: "c2", clinician_name: null })]);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^Ann Lee \(.+, .+\): Missing pre-start documents: DBS$/);
    expect(lines[1]).toMatch(/^Ann Lee \(.+\): Restricted at this practice$/);
    expect(lines[2]).toMatch(/^A clinician \(/);
  });

  it("counts the shifts instead of listing more than three dates", () => {
    expect(describeNotConfirmed(["01", "02", "03", "04"].map((d) => shift(`2027-03-${d}`)))).toEqual(["Ann Lee (4 shifts): Missing pre-start documents: DBS"]);
    expect(describeNotConfirmed([])).toEqual([]);
  });
});

describe("monthState", () => {
  const open = { sends: [], changed_since_send: false, is_confirmed: false, ops_confirmed_at: null, workforce_confirmed_at: null, ops_changed_since: false, workforce_changed_since: false };
  const send = { id: "1", sent_at: "2026-12-01T09:00:00Z", sent_by_name: null, sent_by_type: "job" as const, is_update: false };

  it("follows the confirmations and the sends", () => {
    expect(monthState(open)).toBe("Not confirmed");
    expect(monthState({ ...open, ops_confirmed_at: "2026-12-01T09:00:00Z" })).toBe("Waiting for the other confirmation");
    expect(monthState({ ...open, is_confirmed: true })).toBe("Confirmed");
    expect(monthState({ ...open, is_confirmed: true, sends: [send] })).toBe("Sent");
    expect(monthState({ ...open, is_confirmed: true, sends: [send], changed_since_send: true })).toBe("Sent, changed since");
    expect(monthState({ ...open, sends: [send], changed_since_send: null })).toBe("Sent, not known if changed since");
  });

  it("says that a rota was changed after it was confirmed", () => {
    const at = "2026-12-01T09:00:00Z";
    const changed = { ...open, ops_confirmed_at: at, workforce_confirmed_at: at, ops_changed_since: true };
    expect(monthState(changed)).toBe("Changed after it was confirmed");
    expect(confirmationOf(changed as any, "ops").changed).toBe(true);
    expect(confirmationOf(changed as any, "workforce").changed).toBe(false);
  });
});

describe("sendDateText", () => {
  const text = (send_day: number | null, send_date: string | null) => sendDateText({ send_day, send_date }, "January 2027", "2026-12-26");

  it("only says that no day is set when there is none", () => {
    expect(text(null, null)).toMatch(/^No send day is set/);
    expect(text(10, null)).toMatch(/had already passed when day 10 was set/);
  });

  it("knows whether the date has passed", () => {
    expect(text(28, "2026-12-28")).toMatch(/is sent on Monday/);
    expect(text(20, "2026-12-20")).toMatch(/can still be sent by hand/);
  });
});

describe("describeSendReply", () => {
  it("names the contacts that did not get the rota", () => {
    expect(describeSendReply({ message: "Rota sent.", data: { rejected_emails: ["gone@own.test"] } }, "North PCN"))
      .toEqual({ isWarning: true, text: "Rota sent. The mail server did not take it for: gone@own.test" });
  });

  it("warns when the mail server did not confirm the email", () => {
    expect(describeSendReply({ message: "Not confirmed", data: { rejected_emails: [], unconfirmed: true } }, "North PCN")).toEqual({ isWarning: true, text: "Not confirmed" });
    expect(describeSendReply({}, "North PCN")).toEqual({ isWarning: false, text: "Rota sent to North PCN" });
  });
});

it("each role confirms its own side, a super admin both", () => {
  expect(confirmSides("super_admin")).toEqual(["workforce", "ops"]);
  expect(confirmSides("ops_manager")).toEqual(["ops"]);
  expect(confirmSides("workforce")).toEqual(["workforce"]);
  expect(confirmSides("director")).toEqual([]);
});

it("shows the reason of the server when there is one", () => {
  expect(serverMessage({ message: "Request failed", response: { data: { message: "Double booking" } } })).toBe("Double booking");
  expect(serverMessage(new Error("Network Error"))).toBe("Network Error");
});
