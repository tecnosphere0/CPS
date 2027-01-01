/**
 * Module 05 ROT 12 — tells a clinician about their own shifts: an alert when a shift is booked for them, changed or
 * cancelled, and an email only when it is cancelled (§10 pt21). Not for a month that is generated from the base
 * pattern, for leave the clinician asked for, or for a day that has passed. What is said is the practice, the date
 * and the times: never why, because a clinician may not see a restriction (pt8).
 */
import { query } from "../config/db.js";
import { LEAVE_STATUSES } from "../config/rotaConfig.js";
import { isBooking } from "./bookingRules.js";
import { idsOfClinician } from "./clinicianRestriction.js";
import { londonToday } from "./dateOnly.js";
import { mailHtml, mailIsConfigured, sendMail } from "./mailer.js";
import { raiseEvent, RotaEvent } from "./rotaEvents.js";
import { loadPracticeMeta } from "./rotaPracticeEnrich.js";

const clock = (t: any) => String(t || "").slice(0, 5);
const dateText = (date: string) =>
  new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
const timeText = (s: any) => (s.start_time && s.end_time ? `, ${clock(s.start_time)} to ${clock(s.end_time)}` : "");
const isUpcoming = (s: any) => s.date >= londonToday();
const books = (s: any) => Boolean(s?.clinician_id) && isBooking(s.status);

/** The user account and the email address of a clinician. The account is found by the same links as when they log in (lib/clinicianLink). */
async function contactOf(clinicianId: string): Promise<{ userId: string | null; email: string | null }> {
  const ids = await idsOfClinician(clinicianId);
  const records = await query(
    `SELECT NULLIF(TRIM(data->>'email'), '') AS email FROM app_records WHERE model = 'Clinician' AND id = ANY($1) AND COALESCE(data->>'email', '') <> '' LIMIT 1`, [ids]
  );
  const users = await query(
    `SELECT u.id, u.email FROM users u
      WHERE u.id::text = ANY($1) OR u.id IN (SELECT user_id FROM clinicians WHERE id::text = ANY($1))
         OR (u.role = 'clinician' AND u.is_active AND LOWER(u.email) = LOWER($2))
      ORDER BY (u.id::text = ANY($1)) DESC LIMIT 1`,
    [ids, records.rows[0]?.email ?? null]
  );
  if (!users.rows[0]) console.warn(`[ROTA] Clinician ${clinicianId} has no user account, so no alert is shown to them`);
  return { userId: users.rows[0]?.id ?? null, email: records.rows[0]?.email ?? users.rows[0]?.email ?? null };
}

async function tell(type: RotaEvent, clinicianId: string, message: string, shift: any): Promise<void> {
  try {
    const { userId, email } = await contactOf(clinicianId);
    await raiseEvent(type, { users: [userId] }, message, { shiftId: shift.id, clinicianId, date: shift.date });
    if (type !== "shift_cancelled") return;
    if (!email || !mailIsConfigured()) {
      console.warn(`[ROTA] The clinician of shift ${shift.id} got no cancellation email: ${email ? "EMAIL_HOST is not set" : "there is no email address"}`);
      return;
    }
    await sendMail({ to: [email], subject: `Shift cancelled: ${dateText(shift.date)}`, html: mailHtml("Shift cancelled", message) });
  } catch (err: any) {
    // The change to the rota is saved; it does not fail because the clinician could not be told.
    console.error(`[ROTA] The clinician of shift ${shift.id} was not told (${type}): ${err.message}`);
  }
}

const place = async (shift: any) => (await loadPracticeMeta(shift.practice_id)).name || "the practice";

/** One alert for shifts that were booked together, for one clinician at one practice. */
export async function noticeBooked(shifts: any[]): Promise<void> {
  const booked = shifts.filter((s) => books(s) && isUpcoming(s));
  if (booked.length === 0) return;
  const [first] = booked, last = booked[booked.length - 1];
  const at = await place(first);
  await tell("shift_booked", first.clinician_id, booked.length === 1
    ? `A shift was booked for you at ${at} on ${dateText(first.date)}${timeText(first)}`
    : `${booked.length} shifts were booked for you at ${at} from ${dateText(first.date)} to ${dateText(last.date)}${timeText(first)}`, first);
}

/** After a shift was edited, or removed (`after` is null). */
export async function noticeChanged(before: any, after: any | null): Promise<void> {
  const was = books(before), is = books(after);
  const samePerson = before.clinician_id === after?.clinician_id;
  if (is && (!was || !samePerson)) await noticeBooked([after]);
  if (!was || !(isUpcoming(before) || (after && isUpcoming(after)))) return;

  const wasAt = `${await place(before)} on ${dateText(before.date)}${timeText(before)}`;
  if (!samePerson || (!is && !(LEAVE_STATUSES as readonly string[]).includes(after.status))) {
    await tell("shift_cancelled", before.clinician_id, `Your shift at ${wasAt} was cancelled`, before);
    return;
  }
  const same = (k: string) => clock(before[k]) === clock(after[k]);
  if (is && before.date === after.date && before.practice_id === after.practice_id && same("start_time") && same("end_time")) return;
  await tell("shift_changed", before.clinician_id, is
    ? `Your shift at ${wasAt} is now at ${await place(after)} on ${dateText(after.date)}${timeText(after)}`
    : `Your shift at ${wasAt} is now ${after.status.replace("_", " ").replace("cppe", "CPPE")}`, after);
}
