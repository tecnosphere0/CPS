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

  static mapRow(row: any) {
    if (!row) return null;
    return { ...row, _id: row.id, is_confirmed: !!(row.workforce_confirmed_at && row.ops_confirmed_at) };
  }
}

export default RotaConfirmation;
