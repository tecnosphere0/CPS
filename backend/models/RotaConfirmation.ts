/**
 * models/RotaConfirmation.ts — Module 05 ROT 03 (§10 pt13)
 *
 * One row per client and month. Both the Workforce VA and the ops manager confirm; the rota is
 * confirmed when both have. Who may confirm is checked by the endpoint, not here.
 */
import { query } from "../config/db.js";

export type RotaConfirmer = "workforce" | "ops";

class RotaConfirmation {
  /** Record one confirmation. A second one by the same side keeps the first person and time. */
  static async confirm(data: {
    client_id: string; client_type: "PCN" | "Practice"; month: number; year: number; by: RotaConfirmer; user_id: string;
  }) {
    const side = data.by === "ops" ? "ops" : "workforce";
    const { rows } = await query(
      `INSERT INTO rota_confirmations AS rc (client_id, client_type, month, year, ${side}_confirmed_by, ${side}_confirmed_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (client_id, year, month) DO UPDATE SET
         ${side}_confirmed_by = CASE WHEN rc.${side}_confirmed_at IS NULL THEN EXCLUDED.${side}_confirmed_by ELSE rc.${side}_confirmed_by END,
         ${side}_confirmed_at = COALESCE(rc.${side}_confirmed_at, EXCLUDED.${side}_confirmed_at),
         updated_at = NOW()
       RETURNING *`,
      [data.client_id, data.client_type, data.month, data.year, data.user_id]
    );
    return this.mapRow(rows[0]);
  }

  static async findOne(clientId: string, month: number, year: number) {
    const { rows } = await query(
      `SELECT * FROM rota_confirmations WHERE client_id = $1 AND month = $2 AND year = $3`, [clientId, month, year]
    );
    return this.mapRow(rows[0]);
  }

  /** With the names of the client and of the people who confirmed. */
  static async find(filter: { client_id?: string; month?: number; year?: number } = {}) {
    const { rows } = await query(
      `SELECT rc.*, w.full_name AS workforce_confirmed_by_name, o.full_name AS ops_confirmed_by_name,
              (SELECT NULLIF(TRIM(a.data->>'name'), '') FROM app_records a WHERE a.id = rc.client_id AND a.data ? 'name' LIMIT 1) AS client_name
         FROM rota_confirmations rc
         LEFT JOIN users w ON w.id::text = rc.workforce_confirmed_by::text
         LEFT JOIN users o ON o.id::text = rc.ops_confirmed_by::text
        WHERE ($1::text IS NULL OR rc.client_id = $1) AND ($2::int IS NULL OR rc.month = $2) AND ($3::int IS NULL OR rc.year = $3)
        ORDER BY rc.year DESC, rc.month DESC, client_name`,
      [filter.client_id || null, filter.month || null, filter.year || null]
    );
    return rows.map((r: any) => this.mapRow(r));
  }

  static mapRow(row: any) {
    if (!row) return null;
    return { ...row, _id: row.id, is_confirmed: !!(row.workforce_confirmed_at && row.ops_confirmed_at) };
  }
}

export default RotaConfirmation;
