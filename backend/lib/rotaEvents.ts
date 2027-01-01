/**
 * The events of the rota for Module 12, in the notification store that exists today. Module 12 decides how they
 * are delivered; until then they show on the notifications page and, for a clinician, on the home page.
 */
import { createHash, randomUUID } from "crypto";
import { query } from "../config/db.js";

export type RotaEvent =
  | "rota_gap" | "cover_unfilled" | "cover_email_not_set_up" | "leave_cover_stands" | "restricted_booking_attempt"
  | "rota_not_confirmed" | "rota_not_sent" | "rota_sent"
  | "shift_booked" | "shift_changed" | "shift_cancelled";

export interface Audience {
  /** User accounts, each with a notification of their own. */
  users?: (string | null | undefined)[];
  /** Everybody with one of these roles, who share one notification. */
  roles?: string[];
}

/**
 * With a `key` the event is raised once: a second call with the same key does nothing. Returns whether it was
 * new. What the event is about has happened whether or not it can be stored, so this never throws.
 */
export async function raiseEvent(type: RotaEvent, to: Audience, message: string, data: Record<string, any> = {}, key?: string): Promise<boolean> {
  const targets: Record<string, any>[] = [
    ...[...new Set((to.users || []).filter(Boolean))].map((userId) => ({ userId })),
    ...(to.roles?.length ? [{ audience: "admin", roles: to.roles }] : []),
  ];
  let raised = false;
  for (const target of targets) {
    const id = key ? hashId([type, key, target.userId || "roles"].join("|")) : randomUUID();
    try {
      const { rows } = await query(
        `INSERT INTO app_records (model, id, data, created_at, updated_at) VALUES ('notification', $1, $2, NOW(), NOW())
         ON CONFLICT (model, id) DO NOTHING RETURNING id`,
        [id, JSON.stringify({ ...data, type, ...target, message, read: false, createdAt: new Date().toISOString() })]
      );
      raised ||= rows.length > 0;
    } catch (err: any) {
      console.error(`[ROTA] The event ${type} could not be stored: ${err.message}`);
    }
  }
  return raised;
}

/** Always the same UUID for the same text. */
const hashId = (text: string): string =>
  createHash("sha256").update(text).digest("hex").replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, "$1-$2-4$3-8$4-$5");
