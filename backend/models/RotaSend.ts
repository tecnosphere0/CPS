/**
 * models/RotaSend.ts — Module 05 ROT 03 (§10 pt14)
 *
 * Every send of a client's monthly rota is its own row: who or which job sent it, when, and to whom.
 * The first send happens once per client and month (partial unique index); any later one is a resend
 * and is marked is_update ("updated").
 */
import { query } from "../config/db.js";

class RotaSend {
  /** With `firstOnly` a month that was sent before is not recorded again, and null is returned. */
  static async record(data: {
    client_id: string; client_type?: string | null; client_name?: string | null; month: number; year: number;
    sent_by?: string | null; sent_by_type?: "user" | "job"; recipient_emails?: string[];
  }, { firstOnly = false } = {}) {
    if (!data.client_id || !data.month || !data.year) {
      throw Object.assign(new Error("client_id, month, and year are required"), { statusCode: 400 });
    }
    const insert = (isUpdate: boolean) =>
      query(
        `INSERT INTO rota_sends (client_id, client_type, client_name, month, year, sent_by, sent_by_type, recipient_emails, is_update)
         VALUES ($1, $2, $3, $4, $5, (SELECT id FROM users WHERE id::text = $6), $7, $8, $9)
         ON CONFLICT (client_id, year, month) WHERE NOT is_update DO NOTHING
         RETURNING *`,
        [
          data.client_id, data.client_type || null, data.client_name || null, data.month, data.year,
          data.sent_by || null, data.sent_by_type || "user", data.recipient_emails || [], isUpdate,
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

  /** The mail server refused some of the addresses: only the others received it. */
  static async setRecipients(id: string, emails: string[]) {
    return this.mapRow((await query(`UPDATE rota_sends SET recipient_emails = $2 WHERE id = $1 RETURNING *`, [id, emails])).rows[0]);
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
