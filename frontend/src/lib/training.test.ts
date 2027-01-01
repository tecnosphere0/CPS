import { describe, expect, it } from "vitest";
import { byCategory, canReplace, countByMonth, countRag, logFilter, needsAttention, trackerRows, trainingToDo, ukToday } from "./training";

const row = (values: object = {}) => ({ clinicianName: "Ann Lee", supervisorId: "s1", ragStatus: "green", toConfirm: 0, autoConfirmed: 0, unrecordedMeeting: null, calendarFailed: false, ...values });
const all = { rag: "all", search: "", supervisor: "", attention: false };

describe("rebooking a missed session (TRN 08)", () => {
  const session = (values: object) => ({ _id: "new", status: "booked", scheduledDate: "2026-12-10", ...values });
  it("only a session that is booked or was held, and is not earlier, can take its place", () => {
    const entry = { sessionId: "missed", date: "2026-12-10", emptyMonth: null };
    for (const good of [{}, { status: "attended" }, { scheduledDate: "2027-01-05" }]) expect([good, canReplace(session(good), entry)]).toEqual([good, true]);
    for (const wrong of [{ _id: "missed" }, { status: "missed" }, { status: "cancelled" }, { status: null }, { scheduledDate: "2026-12-09" }, { scheduledDate: null }]) expect([wrong, canReplace(session(wrong), entry)]).toEqual([wrong, false]);
    expect(canReplace(session({ scheduledDate: "2026-11-01" }), { sessionId: "missed", date: null, emptyMonth: "2026-11" })).toBe(true);
  });
});

describe("the supervision tracker (TRN 01, TRN 02)", () => {
  it("counts each clinician once, and one without a status is not given a colour", () => {
    expect(countRag([row(), row({ ragStatus: "red" }), row({ ragStatus: null }), row()])).toEqual({ red: 1, amber: 0, green: 2, none: 1 });
  });

  it("a green nobody has confirmed, a past booking, an unread calendar and an unrecorded meeting are to be looked at", () => {
    expect(needsAttention(row())).toBe(false);
    for (const reason of [{ autoConfirmed: 1 }, { toConfirm: 1 }, { calendarFailed: true }, { unrecordedMeeting: { day: "2026-12-30" } }]) expect([reason, needsAttention(row(reason))]).toEqual([reason, true]);
  });

  it("filters by colour, name, supervisor and what is to be looked at, together", () => {
    const rows = [row(), row({ clinicianName: "Bob Ray", ragStatus: null }), row({ clinicianName: "Anna Fox", supervisorId: "s2", autoConfirmed: 2 })];
    const names = (filter: object) => trackerRows(rows, { ...all, ...filter }).map((r) => r.clinicianName);
    expect(names({})).toHaveLength(3);
    expect(names({ rag: "none" })).toEqual(["Bob Ray"]);
    expect(names({ search: " ann" })).toEqual(["Ann Lee", "Anna Fox"]);
    expect(names({ search: "ann", supervisor: "s2" })).toEqual(["Anna Fox"]);
    expect(names({ attention: true, rag: "green" })).toEqual(["Anna Fox"]);
  });
});

describe("the missed and cancelled log (TRN 08)", () => {
  it("asks for a period or a month, never for both, and for nothing before a month is chosen", () => {
    expect([logFilter("ytd", "2026-11"), logFilter("month", "2026-11"), logFilter("month", "")]).toEqual([{ period: "ytd" }, { month: "2026-11" }, null]);
  });

  it("counts by month, a month without a session in its own month", () => {
    expect(countByMonth([
      { date: "2026-10-31", status: "missed" }, { date: null, emptyMonth: "2026-11", status: "missed" }, { date: "2026-11-02", status: "cancelled" },
    ])).toEqual([{ month: "2026-11", missed: 1, cancelled: 1 }, { month: "2026-10", missed: 1, cancelled: 0 }]);
  });
});

it("puts resources in their categories, whatever the letters (TRN 07)", () => {
  expect(byCategory([{ category: "SOPs", n: 1 }, { category: "Guides", n: 2 }, { category: "sops", n: 3 }]).map((g) => [g.category, g.resources.map((r) => r.n)]))
    .toEqual([["SOPs", [1, 3]], ["Guides", [2]]]);
});

describe("what waits for a clinician (TRN 13)", () => {
  const today = "2026-12-28";
  it("a reflection that was shared and not submitted, unless the session was not held", () => {
    const session = (values: object) => ({ status: "attended", reflectionStatus: "pending", reflectionSharedOn: "2026-12-20", ...values });
    const sessions = [session({ _id: "open" }), session({ _id: "late", reflectionStatus: "overdue" }), session({ _id: "done", reflectionStatus: "completed" }),
      session({ _id: "not shared", reflectionSharedOn: null }), session({ _id: "missed", status: "missed" }), session({ _id: "monthly", reflectionStatus: null })];
    expect(trainingToDo(sessions, [], null, today).reflections.map((s) => s._id)).toEqual(["open", "late"]);
  });

  it("the next session is the first booked one from today", () => {
    const booked = (scheduledDate: string, status = "booked") => ({ scheduledDate, status });
    expect(trainingToDo([booked("2027-02-01"), booked("2026-12-28"), booked("2026-12-01"), booked("2026-12-29", "cancelled")], [], null, today).next).toEqual(booked("2026-12-28"));
    expect(trainingToDo([booked("2026-12-01")], [], null, today).next).toBeNull();
  });

  it("an alert not acknowledged, and a self-assessment that was asked for", () => {
    const alerts = [{ _id: "a", acknowledgedAt: null }, { _id: "b", acknowledgedAt: "2026-12-20T10:00:00Z" }];
    expect(trainingToDo([], alerts, { submittedAt: null }, today)).toMatchObject({ unread: [{ _id: "a" }], selfAssessment: true });
    expect([trainingToDo([], [], { submittedAt: "2026-12-20" }, today), trainingToDo([], [], null, today)].map((x) => x.selfAssessment)).toEqual([false, false]);
  });
});

it("today is the day in the UK", () => {
  expect([ukToday(new Date("2026-06-30T23:30:00Z")), ukToday(new Date("2026-12-31T23:30:00Z"))]).toEqual(["2026-07-01", "2026-12-31"]);
});
