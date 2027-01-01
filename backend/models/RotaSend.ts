/**
 * models/RotaSend.ts — Module 05 ROT 03 (§10 pt14)
 *
 * Every send of a client's monthly rota is its own row: who or which job sent it, when, and to whom.
 * The first send happens once per client and month (partial unique index); any later one is a resend
 * and is marked is_update ("updated"). `delivery_status` is "pending" from before the email goes out until the mail
 * server has answered, then "sent", or "unconfirmed" when nobody knows whether the client has it.
 */
import { query } from "../config/db.js";

export type DeliveryStatus = "pending" | "sent" | "unconfirmed";

class RotaSend {
  /** With `firstOnly` a month that was sent before is not recorded again, and null is returned. */
  static async record(data: {
    client_id: string; client_type?: string | null; client_name?: string | null; month: number; year: number;
    sent_by?: string | null; sent_by_type?: "user" | "job"; recipient_emails?: string[]; delivery_status?: DeliveryStatus;
  }, { firstOnly = false } = {}) {
    if (!data.client_id || !data.month || !data.year) {
      throw Object.assign(new Error("client_id, month, and year are required"), { statusCode: 400 });
    }
    const insert = (isUpdate: boolean) =>
      query(
        `INSERT INTO rota_sends (client_id, client_type, client_name, month, year, sent_by, sent_by_type, recipient_emails, is_update, delivery_status)
         VALUES ($1, $2, $3, $4, $5, (SELECT id FROM users WHERE id::text = $6), $7, $8, $9, $10)
         ON CONFLICT (client_id, year, month) WHERE NOT is_update DO NOTHING
         RETURNING *`,
        [
          data.client_id, data.client_type || null, data.client_name || null, data.month, data.year,
          data.sent_by || null, data.sent_by_type || "user", data.recipient_emails || [], isUpdate, data.delivery_status || "sent",
        ]
      );
    // Two sends at the same moment: the index lets one be the first, the other becomes the resend.
    const first = await insert(false);
    if (first.rows[0] || firstOnly) return this.mapRow(first.rows[0]);
    return this.mapRow((await insert(true)).rows[0]);
  }

  /** Keeps what was sent, so that a later change to the rota shows. */
  static async keepContent(id: string, content: string): Promise<void> {
    await query(`INSERT INTO app_records (model, id, data, created_at, updated_at) VALUES ('rotaSendContent', $1, $2, NOW(), NOW())`, [id, JSON.stringify({ content })]);
  }

  static async contentOf(ids: string[]): Promise<Map<string, string>> {
    const { rows } = await query(`SELECT id, data->>'content' AS content FROM app_records WHERE model = 'rotaSendContent' AND id = ANY($1)`, [ids]);
    return new Map(rows.map((r: any) => [r.id, r.content]));
  }

  /** The mail server has answered: who received it, and whether that is certain. */
  static async finish(id: string, status: DeliveryStatus, emails: string[]) {
    return this.mapRow((await query(`UPDATE rota_sends SET delivery_status = $2, recipient_emails = $3 WHERE id = $1 RETURNING *`, [id, status, emails])).rows[0]);
  }

  /** The mail server refused the email: nothing was sent. */
  static async remove(id: string): Promise<void> {
    await query(`WITH gone AS (DELETE FROM rota_sends WHERE id = $1) DELETE FROM app_records WHERE model = 'rotaSendContent' AND id = $1::text`, [id]);
  }

  static async isBeingSent(clientId: string, month: number, year: number, withinMinutes: number): Promise<boolean> {
    const { rows } = await query(
      `SELECT 1 FROM rota_sends WHERE client_id = $1 AND month = $2 AND year = $3 AND delivery_status = 'pending'
          AND sent_at > NOW() - make_interval(mins => $4) LIMIT 1`, [clientId, month, year, withinMinutes]
    );
    return rows.length > 0;
  }

  /** The sends that never got to an answer. They are "unconfirmed" from now on, so each is returned once. */
  static async takeCutOff(afterMinutes: number): Promise<any[]> {
    return (await query(
      `UPDATE rota_sends SET delivery_status = 'unconfirmed' WHERE delivery_status = 'pending' AND sent_at <= NOW() - make_interval(mins => $1) RETURNING *`, [afterMinutes]
    )).rows;
  }

  /** Send history, newest first. */
  static async find(filter: { client_id?: string; month?: number; year?: number } = {}) {
    const { rows } = await query(
      `SELECT rs.*, u.full_name AS sent_by_name FROM rota_sends rs LEFT JOIN users u ON u.id = rs.sent_by
        WHERE ($1::text IS NULL OR client_id = $1) AND ($2::int IS NULL OR month = $2) AND ($3::int IS NULL OR year = $3)
        ORDER BY sent_at DESC, is_update DESC`,
      [filter.client_id || null, filter.month || null, filter.year || null]
    );
    return rows.map((r: any) => this.mapRow(r));
  }

  static mapRow(row: any) {
    return row ? { ...row, _id: row.id } : null;
  }
}

export default RotaSend;
