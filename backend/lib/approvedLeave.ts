/**
 * Approved leave, sickness and CPPE days, for the rota.
 *
 * Read from the leave entries of Module 03. Module 08 (leave, sickness) and Module 07 (CPPE) will own them
 * (Module 05 §10 pt9); only this file changes then.
 */
import { query } from "../config/db.js";
import { LEAVE_STATUSES } from "../config/rotaConfig.js";

const STATUS_OF_TYPE: Record<string, (typeof LEAVE_STATUSES)[number]> = { annual: "annual_leave", sick: "sick", cppe: "cppe_training" };

export interface Leave {
  id: string;
  clinician_id: string;
  clinician_name: string | null;
  leave_type: string;
  /** The shift status of this leave. Null for "other" leave, which has none. */
  status: (typeof LEAVE_STATUSES)[number] | null;
  from: string;
  to: string;
}

/** The approved leave that touches a date range, both dates included. The leave approved last comes first: it is the one that counts. */
export async function approvedLeave(from: string, to: string): Promise<Leave[]> {
  const { rows } = await query(
    `SELECT DISTINCT ON (e.id) e.id, e.data->>'clinician' AS clinician_id, e.data->>'leaveType' AS leave_type,
            LEFT(e.data->>'startDate', 10) AS "from", LEFT(COALESCE(e.data->>'endDate', e.data->>'startDate'), 10) AS "to",
            COALESCE(e.data->>'approvedAt', '') AS approved_at,
            COALESCE(c.full_name, cr.data->>'fullName', cr.data->>'name') AS clinician_name
       FROM app_records e
       LEFT JOIN clinicians c ON c.id::text = e.data->>'clinician'
       LEFT JOIN app_records cr ON cr.model = 'Clinician' AND cr.id = e.data->>'clinician'
      WHERE e.model = 'ClinicianLeaveEntry' AND e.data->>'approved' = 'true'
        AND COALESCE(e.data->>'rejected', 'false') <> 'true'
        AND e.data->>'clinician' IS NOT NULL
        AND LEFT(e.data->>'startDate', 10) <= $2
        AND LEFT(COALESCE(e.data->>'endDate', e.data->>'startDate'), 10) >= $1`,
    [from, to]
  );
  return rows
    .sort((a: any, b: any) => (a.approved_at < b.approved_at ? 1 : a.approved_at > b.approved_at ? -1 : 0))
    .map(({ approved_at: _approvedAt, ...r }: any) => ({ ...r, status: STATUS_OF_TYPE[r.leave_type] || null }));
}
