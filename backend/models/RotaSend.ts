/**
 * models/RotaSend.ts — Module 05 ROT 03 (§10 pt14)
 *
 * Every send of a client's monthly rota is its own row: who or which job sent it, when, and to whom.
 * The first send happens once per client and month (partial unique index); any later one is a resend
 * and is marked is_update ("updated").
 */
import { query } from "../config/db.js";

class RotaSend {
  static async record(data: {
    client_id: string; client_type?: string | null; client_name?: string | null; month: number; year: number;
    sent_by?: string | null; sent_by_type?: "user" | "job"; recipient_emails?: string[];
  }) {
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
    return this.mapRow(first.rows[0] || (await insert(true)).rows[0]);
  }

  /** Send history, newest first. */
  static async find(filter: { client_id?: string; month?: number; year?: number } = {}) {
    const { rows } = await query(
      `SELECT * FROM rota_sends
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
