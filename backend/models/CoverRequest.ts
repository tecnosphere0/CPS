/**
 * models/CoverRequest.ts — Module 05 ROT 09
 *
 * One request per gap (unique on gap_id), so the daily job cannot raise the same gap twice. The slot
 * itself (practice, date, times, hours) is on the gap; it is joined in here, and the older field names
 * the screens read (shift_date, surgery_id, assigned_to, ...) are kept in the result.
 */
import { query } from "../config/db.js";
import { COVER_REQUEST_STATUSES } from "../config/rotaConfig.js";
import { toDateOnly } from "../lib/dateOnly.js";
import { SQL_SLOT_IS_UNFILLED } from "./Gap.js";
import { SQL_CLINICAL_SYSTEM, SQL_PRACTICE_JOINS, SQL_PRACTICE_NAME } from "../lib/sqlJoins.js";

const SELECT_REQUEST = `
  SELECT cr.*, g.shift_id, g.base_pattern_id, g.practice_id, g.client_id, g.client_type, g.date, g.start_time, g.end_time,
         g.hours AS hours_needed, g.reason, g.responsible_ops_manager, s.service_code,
         COALESCE((SELECT u.full_name FROM users u WHERE u.id = g.responsible_ops_manager), 'Unassigned') AS responsible_ops_manager_name,
         (SELECT COALESCE(a.data->>'fullName', a.data->>'name') FROM app_records a
           WHERE a.model = 'Clinician' AND cr.filled_by IN (a.id, a.data->>'user') LIMIT 1) AS filled_by_name,
         ${SQL_PRACTICE_NAME} AS practice_name, ${SQL_CLINICAL_SYSTEM("s")} AS clinical_system
    FROM cover_requests cr
    JOIN gaps g ON g.id = cr.gap_id
    LEFT JOIN shifts s ON s.id = g.shift_id
    ${SQL_PRACTICE_JOINS("g.practice_id")}`;

export const checkStatus = (status: string) => {
  if (!(COVER_REQUEST_STATUSES as readonly string[]).includes(status)) {
    throw Object.assign(new Error(`Invalid cover request status: "${status}"`), { statusCode: 400 });
  }
  return status;
};

class CoverRequest {
  /** Raise the request for a gap. If the gap already has one, that one is returned (created: false). */
  static async createForGap(gapId: string, data: { experience_options?: string[]; raised_by?: string | null; status?: string } = {}) {
    const inserted = await query(
      `INSERT INTO cover_requests (gap_id, experience_options, raised_by, status)
       VALUES ($1, $2, (SELECT id FROM users WHERE id::text = $3), $4)
       ON CONFLICT (gap_id) DO NOTHING RETURNING id`,
      [gapId, data.experience_options || [], data.raised_by || null, checkStatus(data.status || "open")]
    );
    return { request: await this.findByGapId(gapId), created: inserted.rows.length > 0 };
  }

  /** Raise the request of every one of these gaps that has none. Returns the new ones. */
  static async createForGaps(gapIds: string[]): Promise<any[]> {
    const { rows } = await query(
      `INSERT INTO cover_requests (gap_id, experience_options, status) SELECT id, '{}', 'open' FROM unnest($1::uuid[]) id ON CONFLICT (gap_id) DO NOTHING RETURNING *`,
      [gapIds]
    );
    return rows;
  }

  /** `from` leaves out the requests for shifts before that date. */
  static async find({ status, from }: { status?: string; from?: string } = {}): Promise<any[]> {
    const { rows } = await query(
      `${SELECT_REQUEST} WHERE ($1::text IS NULL OR cr.status = $1) AND ($2::date IS NULL OR g.date >= $2::date)
        ORDER BY g.date ASC, g.start_time ASC NULLS LAST`,
      [status || null, from || null]
    );
    return Array.from(new Map(rows.map((r: any) => [r.id, this.mapRow(r)])).values());
  }

  static async getOpen() {
    return this.find({ status: "open" });
  }

  static async findById(id: string) {
    const { rows } = await query(`${SELECT_REQUEST} WHERE cr.id::text = $1 LIMIT 1`, [String(id)]);
    return this.mapRow(rows[0]);
  }

  static async findByGapId(gapId: string) {
    const { rows } = await query(`${SELECT_REQUEST} WHERE cr.gap_id = $1 LIMIT 1`, [gapId]);
    return this.mapRow(rows[0]);
  }

  /** The request is filled by this clinician. */
  static async assign(id: string, clinicianId: string) {
    await query(
      `UPDATE cover_requests SET filled_by = $1, filled_at = NOW(), status = 'filled', updated_at = NOW() WHERE id::text = $2`,
      [clinicianId, String(id)]
    );
    return this.findById(id);
  }

  /** Close the request of a gap that has just been given a cover shift. A cancelled one stays cancelled. */
  static async markGapFilled(gapId: string, clinicianId: string) {
    await query(
      `UPDATE cover_requests SET filled_by = $1, filled_at = NOW(), status = 'filled', updated_at = NOW()
        WHERE gap_id = $2 AND status <> 'cancelled'`,
      [clinicianId, gapId]
    );
  }

  /** The slot is not needed any more: its request is closed, unless it was filled. */
  static async cancelForGap(gapId: string) {
    await this.cancelForGaps([gapId]);
  }

  static async cancelForGaps(gapIds: string[]) {
    await query(
      `UPDATE cover_requests SET status = 'cancelled', updated_at = NOW() WHERE gap_id = ANY($1::uuid[]) AND status NOT IN ('filled', 'cancelled')`,
      [gapIds]
    );
  }

  /**
   * Open the closed request of a gap again, as if it was raised now, when nobody works the slot.
   * Returns false when there was nothing to open.
   */
  static async reopenForGap(gapId: string): Promise<boolean> {
    const { rows } = await query(
      `UPDATE cover_requests cr
          SET status = 'open', filled_by = NULL, filled_at = NULL, email_sent_at = NULL, email_claimed_at = NULL, raised_at = NOW(), updated_at = NOW()
         FROM gaps g LEFT JOIN shifts s ON s.id = g.shift_id
        WHERE cr.gap_id = g.id AND g.id = $1 AND cr.status <> 'open' AND ${SQL_SLOT_IS_UNFILLED}
        RETURNING cr.id`,
      [gapId]
    );
    return rows.length > 0;
  }

  static async updateStatus(id: string, status: string) {
    await query(`UPDATE cover_requests SET status = $1, updated_at = NOW() WHERE id::text = $2`, [checkStatus(status), String(id)]);
    return this.findById(id);
  }

  /** The requests of these gaps, by gap. */
  static async forGaps(gapIds: string[]): Promise<Map<string, any>> {
    const { rows } = await query(`SELECT * FROM cover_requests WHERE gap_id = ANY($1::uuid[])`, [gapIds]);
    return new Map(rows.map((r: any) => [r.gap_id, r]));
  }

  static async setExperience(id: string, options: string[]) {
    await query(`UPDATE cover_requests SET experience_options = $1, updated_at = NOW() WHERE id::text = $2`, [options, String(id)]);
    return this.findById(id);
  }

  /**
   * True for the one caller that may send the email of this open request now. A claim that was never answered, because
   * the process stopped half-way, is free again after ten minutes: a cover email that comes twice is better than none.
   */
  static async claimEmail(id: string): Promise<boolean> {
    const { rows } = await query(
      `UPDATE cover_requests SET email_claimed_at = NOW()
        WHERE id::text = $1 AND status = 'open' AND email_sent_at IS NULL
          AND (email_claimed_at IS NULL OR email_claimed_at < NOW() - INTERVAL '10 minutes') RETURNING id`,
      [String(id)]
    );
    return rows.length > 0;
  }

  /** The mail server has answered: the email was sent, or the next run tries again. */
  static async emailAnswered(id: string, sent: boolean): Promise<void> {
    await query(
      `UPDATE cover_requests SET email_sent_at = CASE WHEN $2 THEN NOW() END, email_claimed_at = NULL, updated_at = NOW() WHERE id::text = $1`, [String(id), sent]
    );
  }

  static mapRow(row: any) {
    if (!row) return null;
    const date = toDateOnly(row.date);
    return {
      ...row,
      date,
      hours_needed: row.hours_needed != null ? Number(row.hours_needed) : null,
      project_code: "COVER",
      rota_shift_id: row.shift_id,
      surgery_id: row.practice_id,
      shift_date: date,
      shift_start: row.start_time,
      shift_end: row.end_time,
      required_skills: row.experience_options,
      assigned_to: row.filled_by,
      surgeries: row.practice_name ? { name: row.practice_name } : undefined,
    };
  }
}

export default CoverRequest;
