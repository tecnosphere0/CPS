import { query } from "../config/db.js";

/** Per-clinician shift count (excludes cancelled/gap). */
export async function fetchShiftCountsByClinician(): Promise<Map<string, number>> {
  const { rows } = await query(`
    SELECT TRIM(clinician_id) AS clinician_id, COUNT(*)::int AS shift_count
      FROM shifts
     WHERE COALESCE(TRIM(clinician_id), '') <> ''
       AND status NOT IN ('cancelled', 'gap')
     GROUP BY 1
  `);

  return new Map<string, number>(rows.map((r: { clinician_id: string; shift_count: number | string }) => [String(r.clinician_id), Number(r.shift_count) || 0]));
}
