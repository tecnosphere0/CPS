/**
 * models/Gap.ts — Module 05 ROT 08 / ROT 10
 *
 * A slot nobody is working: a shift (`shift_id`) or a base-pattern slot, with the reason, the
 * responsible ops manager and the urgency band. responsible_ops_manager null is shown as "Unassigned".
 *
 * "Open" is worked out, not stored: no cover shift that is not cancelled points to the gap
 * (shifts.gap_id), and its own shift has not been staffed or cancelled. A gap that belongs to no shift
 * and no base pattern exists only through its cover request, so closing that request closes the gap.
 */
import { query } from "../config/db.js";
import { GAP_REASONS, GapReason, gapUrgencyBand } from "../config/rotaConfig.js";
import { toDateOnly } from "../lib/dateOnly.js";
import { SQL_CLIENT_NAME, SQL_CLINICAL_SYSTEM, SQL_PRACTICE_JOINS, SQL_PRACTICE_NAME } from "../lib/sqlJoins.js";

const badRequest = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

const SELECT_GAP = `
  SELECT g.*, ${SQL_PRACTICE_NAME} AS practice_name, ${SQL_CLINICAL_SYSTEM("s")} AS clinical_system,
         s.status AS shift_status, s.service_code, s.day_of_week, s.hourly_rate,
         u.full_name AS responsible_ops_manager_name, ${SQL_CLIENT_NAME("g.client_id")} AS client_name,
         (SELECT COALESCE(a.data->>'fullName', a.data->>'name') FROM app_records a
           WHERE a.model = 'Clinician' AND g.clinician_id IN (a.id, a.data->>'user') LIMIT 1) AS clinician_name
    FROM gaps g
    LEFT JOIN shifts s ON s.id = g.shift_id
    ${SQL_PRACTICE_JOINS("g.practice_id")}
    LEFT JOIN users u ON u.id = g.responsible_ops_manager`;

/** Shift statuses that leave their slot unfilled (§10 pt4). */
export const UNFILLED_STATUSES = ["gap", "annual_leave", "sick"];

/** Nobody works the slot. Reads gaps as `g` and the gap's own shift as `s`. */
export const SQL_SLOT_IS_UNFILLED = `
  NOT EXISTS (SELECT 1 FROM shifts c WHERE c.gap_id = g.id AND c.status <> 'cancelled')
  AND (s.id IS NULL OR s.status IN ('${UNFILLED_STATUSES.join("', '")}'))`;

export const SQL_GAP_IS_OPEN = `${SQL_SLOT_IS_UNFILLED}
  AND NOT (g.shift_id IS NULL AND g.base_pattern_id IS NULL AND EXISTS (
    SELECT 1 FROM cover_requests r WHERE r.gap_id = g.id AND r.status IN ('filled', 'cancelled')))`;

class Gap {
  /**
   * Record the gap for a slot. For a slot that already has one (same shift) the gap follows the
   * shift's date, times and practice; its reason only changes when one is given.
   */
  static async upsert(data: {
    shift_id?: string | null; base_pattern_id?: string | null; clinician_id?: string | null;
    practice_id: string; client_id?: string | null; client_type?: string | null;
    date: string; start_time?: string | null; end_time?: string | null; hours?: number | null;
    reason?: GapReason | null; responsible_ops_manager?: string | null; source_leave_id?: string | null;
  }) {
    if (!data.practice_id || !data.date) throw badRequest("practice_id and date are required for a gap");
    if (data.reason && !GAP_REASONS.includes(data.reason)) throw badRequest(`Invalid gap reason: "${data.reason}"`);
    const date = toDateOnly(data.date);
    const { rows } = await query(
      `INSERT INTO gaps (shift_id, base_pattern_id, clinician_id, practice_id, client_id, client_type, date,
                         start_time, end_time, hours, reason, responsible_ops_manager, urgency_band, source_leave_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11, 'vacancy'),
               (SELECT id FROM users WHERE id::text = $12), $13, $14)
       ON CONFLICT (shift_id) DO UPDATE SET
         clinician_id = EXCLUDED.clinician_id, practice_id = EXCLUDED.practice_id,
         client_id = EXCLUDED.client_id, client_type = EXCLUDED.client_type, date = EXCLUDED.date,
         start_time = EXCLUDED.start_time, end_time = EXCLUDED.end_time, hours = EXCLUDED.hours,
         reason = COALESCE($11, gaps.reason), responsible_ops_manager = EXCLUDED.responsible_ops_manager,
         urgency_band = EXCLUDED.urgency_band,
         source_leave_id = COALESCE(EXCLUDED.source_leave_id, gaps.source_leave_id), updated_at = NOW()
       RETURNING id`,
      [
        data.shift_id || null, data.base_pattern_id || null, data.clinician_id || null, data.practice_id,
        data.client_id || null, data.client_type || null, date, data.start_time || null, data.end_time || null,
        data.hours ?? null, data.reason || null, data.responsible_ops_manager || null, gapUrgencyBand(date),
        data.source_leave_id || null,
      ]
    );
    return this.findById(rows[0].id);
  }

  /** The gaps of base-pattern slots that have no shift. A slot that has one by now keeps the gap of its shift. */
  static async recordForPatterns(gaps: {
    base_pattern_id: string; date: string; practice_id: string; client_id: string | null; client_type: string | null; clinician_id: string | null;
    start_time: string; end_time: string; hours: number; reason: GapReason; responsible_ops_manager: string | null; source_leave_id: string | null;
  }[]): Promise<void> {
    if (gaps.length === 0) return;
    await query(
      `INSERT INTO gaps (base_pattern_id, clinician_id, practice_id, client_id, client_type, date, start_time, end_time, hours,
                         reason, responsible_ops_manager, urgency_band, source_leave_id)
       SELECT n.base_pattern_id, n.clinician_id, n.practice_id, n.client_id, n.client_type, n.date, n.start_time, n.end_time, n.hours,
              n.reason, (SELECT id FROM users WHERE id::text = n.responsible_ops_manager), n.urgency_band, n.source_leave_id
         FROM jsonb_to_recordset($1::jsonb) AS n(base_pattern_id uuid, clinician_id text, practice_id text, client_id text, client_type text, date date,
              start_time time, end_time time, hours numeric, reason text, responsible_ops_manager text, urgency_band text, source_leave_id uuid)
       ON CONFLICT (base_pattern_id, date) WHERE base_pattern_id IS NOT NULL DO UPDATE SET
         clinician_id = EXCLUDED.clinician_id, reason = EXCLUDED.reason, start_time = EXCLUDED.start_time, end_time = EXCLUDED.end_time,
         hours = EXCLUDED.hours, source_leave_id = EXCLUDED.source_leave_id, updated_at = NOW()
         WHERE gaps.shift_id IS NULL`,
      [JSON.stringify(gaps.map((g) => ({ ...g, urgency_band: gapUrgencyBand(g.date) })))]
    );
  }

  static async findById(id: string) {
    const { rows } = await query(`${SELECT_GAP} WHERE g.id = $1 LIMIT 1`, [id]);
    return this.mapRow(rows[0]);
  }

  /** By the gap's own id, or by the id of the shift it is about (what the screens hold). */
  static async findByIdOrShiftId(id: string) {
    const { rows } = await query(
      `${SELECT_GAP} WHERE g.id = $1 OR g.shift_id = $1 ORDER BY (g.id = $1) DESC LIMIT 1`, [id]
    );
    return this.mapRow(rows[0]);
  }

  /** True when a cover shift that is not cancelled points to the gap. */
  static async hasCover(id: string): Promise<boolean> {
    const { rows } = await query(`SELECT 1 FROM shifts WHERE gap_id = $1 AND status <> 'cancelled' LIMIT 1`, [id]);
    return rows.length > 0;
  }

  /** Open gaps from one calendar date to another, both included. */
  static async findOpen({ from, to }: { from: string; to: string }): Promise<any[]> {
    const { rows } = await query(
      `${SELECT_GAP} WHERE g.date BETWEEN $1::date AND $2::date AND ${SQL_GAP_IS_OPEN}
        ORDER BY g.date ASC, g.start_time ASC NULLS LAST, g.id`,
      [from, to]
    );
    // A practice stored under two model names joins twice.
    return Array.from(new Map(rows.map((r: any) => [r.id, this.mapRow(r)])).values());
  }

  static mapRow(row: any) {
    if (!row) return null;
    const date = toDateOnly(row.date);
    return {
      ...row,
      _id: row.id,
      date,
      hours: row.hours != null ? Number(row.hours) : null,
      hourly_rate: row.hourly_rate != null ? Number(row.hourly_rate) : null,
      // The stored band is from the last write; the days move on, so it is worked out again on read.
      urgency_band: gapUrgencyBand(date),
      responsible_ops_manager_name: row.responsible_ops_manager_name || "Unassigned",
    };
  }
}

export default Gap;
