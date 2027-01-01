/**
 * models/RotaConfirmation.ts — Module 05 ROT 03 (§10 pt13)
 *
 * One row per client and month. Both the Workforce VA and the ops manager confirm; the rota is
 * confirmed when both have, and they are two people. Which role confirms which side is checked by the endpoint.
 *
 * What each of them confirmed is kept with it (`content`, one value for the whole rota), in the records of the
 * application: with another content the rota was changed since, and that person has to confirm again.
 */
import { inTransaction, query } from "../config/db.js";
import { SQL_CLIENT_NAME } from "../lib/sqlJoins.js";

export type RotaConfirmer = "workforce" | "ops";

const CONTENT_MODEL = "rotaConfirmationContent";
const SELECT_WITH_CONTENT = `
  SELECT rc.*, k.data->>'workforce' AS workforce_content, k.data->>'ops' AS ops_content`;
const JOIN_CONTENT = `LEFT JOIN app_records k ON k.model = '${CONTENT_MODEL}' AND k.id = rc.id::text`;

class RotaConfirmation {
  /** Record one confirmation. A second one by the same side keeps the first person and time, unless the rota was changed since. */
  static async confirm(data: {
    client_id: string; client_type: "PCN" | "Practice"; month: number; year: number; by: RotaConfirmer; user_id: string; content?: string;
  }) {
    const side = data.by === "ops" ? "ops" : "workforce";
    return inTransaction(async () => {
      // Two confirmations at one moment: the second one has to see who gave the first.
      await query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`rota-confirmation:${data.client_id}|${data.year}-${data.month}`]);
      const before: any = await this.findOne(data.client_id, data.month, data.year);
      const other = side === "ops" ? "workforce" : "ops";
      if (before?.[`${other}_confirmed_at`] && before[`${other}_confirmed_by`] === data.user_id && !this.changedSince(before, other, data.content)) {
        throw Object.assign(new Error("You gave the other confirmation of this rota. Somebody else has to give this one"), { statusCode: 403 });
      }
      const changed = this.changedSince(before, side, data.content);
      const { rows } = await query(
        `INSERT INTO rota_confirmations AS rc (client_id, client_type, month, year, ${side}_confirmed_by, ${side}_confirmed_at)
         VALUES ($1, $2, $3, $4, $5, NOW())
         ON CONFLICT (client_id, year, month) DO UPDATE SET
           ${side}_confirmed_by = CASE WHEN $6::boolean OR rc.${side}_confirmed_at IS NULL THEN EXCLUDED.${side}_confirmed_by ELSE rc.${side}_confirmed_by END,
           ${side}_confirmed_at = CASE WHEN $6::boolean THEN EXCLUDED.${side}_confirmed_at ELSE COALESCE(rc.${side}_confirmed_at, EXCLUDED.${side}_confirmed_at) END,
           updated_at = NOW()
         RETURNING id`,
        [data.client_id, data.client_type, data.month, data.year, data.user_id, changed]
      );
      if (data.content && (changed || !before?.[`${side}_confirmed_at`])) {
        await query(
          `INSERT INTO app_records (model, id, data, created_at, updated_at) VALUES ($1, $2, $3, NOW(), NOW())
           ON CONFLICT (model, id) DO UPDATE SET data = app_records.data || EXCLUDED.data, updated_at = NOW()`,
          [CONTENT_MODEL, rows[0].id, JSON.stringify({ [side]: data.content })]
        );
      }
      return this.findOne(data.client_id, data.month, data.year);
    });
  }

  /** This side confirmed, and the rota is another one by now. */
  static changedSince(confirmation: any, side: RotaConfirmer, content?: string): boolean {
    const was = confirmation?.[`${side}_confirmed_at`] && confirmation[`${side}_content`];
    return Boolean(was && content && was !== content);
  }

  static async findOne(clientId: string, month: number, year: number) {
    const { rows } = await query(
      `${SELECT_WITH_CONTENT} FROM rota_confirmations rc ${JOIN_CONTENT} WHERE client_id = $1 AND month = $2 AND year = $3`, [clientId, month, year]
    );
    return this.mapRow(rows[0]);
  }

  /** With the names of the client and of the people who confirmed. */
  static async find(filter: { client_id?: string; month?: number; year?: number } = {}) {
    const { rows } = await query(
      `${SELECT_WITH_CONTENT}, w.full_name AS workforce_confirmed_by_name, o.full_name AS ops_confirmed_by_name,
              ${SQL_CLIENT_NAME("rc.client_id")} AS client_name
         FROM rota_confirmations rc ${JOIN_CONTENT}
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
