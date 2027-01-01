/** Words for the replies of the rota API and for the state of a client's month. */
import type { ConfirmShiftsResult, MonthClient, MonthStatus } from "../../../hooks/useRota";
import { formatDate } from "./rotaDates";

/** The server says why it refused something. */
export const serverMessage = (err: any): string =>
  err?.response?.data?.message || err?.message || "Something went wrong. Please try again.";

export const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/* ── Send to all clients ─────────────────────────────────────────────── */

export interface SendAllResult {
  sent?: { client_name: string; recipients: number }[];
  skipped?: { client_name: string; reason: string }[];
}

const SKIP_REASONS: Record<string, string> = {
  not_confirmed: "not confirmed by both people yet, or changed after that",
  no_contacts: "no contact with an email address",
  no_shifts: "no confirmed shifts in this month",
  failed: "the email could not be sent",
  unconfirmed: "the mail server did not confirm the email: ask the client before you send it again",
};

export function describeSendResult(result: SendAllResult | undefined) {
  const sent = result?.sent ?? [];
  const skipped = result?.skipped ?? [];
  return {
    title: sent.length
      ? `The rota was emailed to ${plural(sent.length, "client")}.`
      : skipped.length ? "No rota was emailed." : "No rota was emailed: there is nothing left to send for this month.",
    sent: sent.map((s) => `${s.client_name} (${plural(s.recipients, "recipient")})`),
    skipped: skipped.map((s) => `${s.client_name}: ${SKIP_REASONS[s.reason] ?? s.reason}`),
    failed: skipped.some((s) => s.reason === "failed"),
  };
}

export interface SendReply { message?: string; data?: { rejected_emails?: string[]; unconfirmed?: boolean } }

/** The reply to a send of one client; `isWarning` when somebody may not have the rota. */
export function describeSendReply(reply: SendReply | undefined, clientName: string) {
  const rejected = reply?.data?.rejected_emails ?? [];
  const message = reply?.message || `Rota sent to ${clientName}`;
  return {
    isWarning: rejected.length > 0 || !!reply?.data?.unconfirmed,
    text: rejected.length ? `${message.replace(/\.$/, "")}. The mail server did not take it for: ${rejected.join(", ")}` : message,
  };
}

/** When the rota of a month is sent. */
export function sendDateText({ send_date, send_day }: Pick<MonthStatus, "send_date" | "send_day">, title: string, today: string): string {
  if (!send_day && !send_date) return "No send day is set: rotas are only sent by hand.";
  if (!send_date) return `The send date of the rota of ${title} had already passed when day ${send_day} was set as the send day, so this month is only sent by hand.`;
  return send_date < today
    ? `The send date of the rota of ${title} was ${formatDate(send_date)}. It can still be sent by hand.`
    : `The rota of ${title} is sent on ${formatDate(send_date)}, to every client that both people have confirmed by then.`;
}

/* ── Confirming ──────────────────────────────────────────────────────── */

/** The shifts that stay provisional, as one line for each clinician and reason. */
export function describeNotConfirmed(list: ConfirmShiftsResult["not_confirmed"]): string[] {
  const groups = new Map<string, { who: string; reason: string; dates: string[] }>();
  for (const { clinician_id, clinician_name, date, reason } of list) {
    const key = `${clinician_id}|${reason}`;
    const group = groups.get(key) ?? { who: clinician_name || "A clinician", reason, dates: [] };
    group.dates.push(formatDate(date));
    groups.set(key, group);
  }
  return [...groups.values()].map(({ who, reason, dates }) => `${who} (${dates.length > 3 ? plural(dates.length, "shift") : dates.join(", ")}): ${reason}`);
}

export type ConfirmSide = "ops" | "workforce";

/** Whose confirmation a role gives; a super admin gives either of the two. */
export const confirmSides = (role?: string): ConfirmSide[] => {
  if (role === "super_admin") return ["workforce", "ops"];
  if (role === "ops_manager") return ["ops"];
  return role === "workforce" || role === "workforce_manager" ? ["workforce"] : [];
};

export type MonthState =
  | "Not confirmed" | "Waiting for the other confirmation" | "Changed after it was confirmed" | "Confirmed"
  | "Sent" | "Sent, changed since" | "Sent, not known if changed since";

/** Who confirmed for a side and when, and whether that still counts. */
export const confirmationOf = (client: MonthClient, side: ConfirmSide) => side === "ops"
  ? { at: client.ops_confirmed_at, by: client.ops_confirmed_by_name, changed: client.ops_changed_since }
  : { at: client.workforce_confirmed_at, by: client.workforce_confirmed_by_name, changed: client.workforce_changed_since };

export const monthState = (
  client: Pick<MonthClient, "sends" | "changed_since_send" | "is_confirmed" | "ops_confirmed_at" | "workforce_confirmed_at" | "ops_changed_since" | "workforce_changed_since">
): MonthState => {
  if (client.sends.length) {
    if (client.changed_since_send === null) return "Sent, not known if changed since";
    return client.changed_since_send ? "Sent, changed since" : "Sent";
  }
  if (client.is_confirmed) return "Confirmed";
  if (client.ops_changed_since || client.workforce_changed_since) return "Changed after it was confirmed";
  return client.ops_confirmed_at || client.workforce_confirmed_at ? "Waiting for the other confirmation" : "Not confirmed";
};
