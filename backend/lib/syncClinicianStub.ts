import { query, findAppRecordById } from "../config/db.js";
import { calcAllBalances } from "./leaveCalc.js";
import { isUuid } from "./tableStore.js";
import ClinicianLeaveEntry from "../models/ClinicianLeaveEntry.js";

export interface ClinicianData {
  _id?: string;
  id?: string;
  leave_balances?: any[];
  opsLead?: any;
  supervisor?: any;
  user?: any;
  userId?: string;
  fullName?: string;
  email?: string;
  clinicianType?: string;
  contractType?: string;
  smartCard?: string;
  startDate?: string | Date;
  endDate?: string | Date;
}

/**
 * Keep SQL `clinicians` stub table in sync with app_records Clinician profile
 * so JOINs and admin reports stay consistent with Supabase PostgreSQL.
 * A user, ops lead or supervisor that is not in `users` is left empty: the columns refer to that table.
 */
export async function syncClinicianStub(clinician: ClinicianData = {}): Promise<void> {
  const id = clinician._id || clinician.id;
  if (!id) return;

  let leaveBalances = clinician.leave_balances;
  if (!Array.isArray(leaveBalances)) {
    try {
      const entries = await ClinicianLeaveEntry.find({ clinician: id }).lean();
      leaveBalances = calcAllBalances(entries).map((b: any) => ({
        contract_type: b.contract,
        total_hours: (b.total || 0) * 7.5,
        taken_hours: (b.used || 0) * 7.5,
        remaining_hours: (b.remaining || 0) * 7.5,
      }));
    } catch {
      leaveBalances = [];
    }
  }

  const opsLeadId = clinician.opsLead?._id || clinician.opsLead || null;
  const supervisorId = clinician.supervisor?._id || clinician.supervisor || null;
  const userId = clinician.user?._id || clinician.user || clinician.userId || null;

  await query(
    `INSERT INTO clinicians (
       id, full_name, email, clinician_type, contract_type,
       user_id, smartcard, start_date, end_date,
       ops_lead_id, supervisor_id, leave_balances
     ) VALUES (
       $1, $2, $3, $4, $5,
       (SELECT id FROM users WHERE id::text = $6), $7, $8::date, $9::date,
       (SELECT id FROM users WHERE id::text = $10), (SELECT id FROM users WHERE id::text = $11), $12::jsonb
     )
     ON CONFLICT (id) DO UPDATE SET
       full_name       = EXCLUDED.full_name,
       email           = EXCLUDED.email,
       clinician_type  = EXCLUDED.clinician_type,
       contract_type   = EXCLUDED.contract_type,
       user_id         = EXCLUDED.user_id,
       smartcard       = EXCLUDED.smartcard,
       start_date      = EXCLUDED.start_date,
       end_date        = EXCLUDED.end_date,
       ops_lead_id     = EXCLUDED.ops_lead_id,
       supervisor_id   = EXCLUDED.supervisor_id,
       leave_balances  = EXCLUDED.leave_balances`,
    [
      id,
      clinician.fullName || "",
      clinician.email || "",
      clinician.clinicianType || "",
      clinician.contractType || "",
      userId,
      clinician.smartCard || "",
      clinician.startDate ? String(clinician.startDate).slice(0, 10) : null,
      clinician.endDate ? String(clinician.endDate).slice(0, 10) : null,
      opsLeadId,
      supervisorId,
      JSON.stringify(leaveBalances),
    ]
  );
}

/**
 * Documents, supervision sessions and CPPE records hang off `clinicians`: a clinician that is only in
 * app_records gets their row first.
 */
export async function ensureClinicianRow(clinicianId: string): Promise<void> {
  if (!isUuid(clinicianId)) throw Object.assign(new Error("clinician is required"), { statusCode: 400, code: "INVALID_VALUE" });
  const found = await query(`SELECT 1 FROM clinicians WHERE id = $1`, [clinicianId]);
  if (found.rows.length) return;
  const clinician = await findAppRecordById("Clinician", clinicianId);
  if (!clinician) throw Object.assign(new Error("Clinician not found"), { statusCode: 404, code: "CLINICIAN_NOT_FOUND" });
  await syncClinicianStub(clinician);
}
