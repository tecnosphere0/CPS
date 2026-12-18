// @ts-nocheck
/**
 * models/ContractClinician.ts — Module 04 (Contract Management), CON 08.
 *
 * REAL relational table `contract_clinicians` (raw SQL, like shifts/timesheets), NOT a JSON bucket
 * on the contract. §10 Q1 (confirmed 16 Dec): the assigned-clinicians link table is relational so
 * it is queryable BOTH ways — by contract (who is assigned to this contract?) and by clinician
 * (which contracts is this clinician assigned to?). The row is STANDALONE: `contract_id` is a plain
 * UUID with no FK, because the contract record itself lives in the JSON `app_records` store.
 *
 * Shape (A-pt10): { clinicianId, name, note, assignedBy, assignedAt }.
 */

import { query } from "../config/db.js";

class ContractClinician {
  static _mapRow(row) {
    if (!row) return null;
    return {
      id: row.id,
      contractId: row.contract_id,
      clinicianId: row.clinician_id,
      name: row.name || "",
      note: row.note || "",
      assignedBy: row.assigned_by || null,
      assignedAt: row.assigned_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /** Who is assigned to this contract? */
  static async findByContract(contractId) {
    const result = await query(
      `SELECT * FROM contract_clinicians WHERE contract_id = $1 ORDER BY assigned_at ASC`,
      [contractId]
    );
    return result.rows.map((r) => this._mapRow(r));
  }

  /** Reverse lookup — which contracts is this clinician assigned to? (both-way queryability) */
  static async findByClinician(clinicianId) {
    const result = await query(
      `SELECT * FROM contract_clinicians WHERE clinician_id = $1 ORDER BY assigned_at ASC`,
      [clinicianId]
    );
    return result.rows.map((r) => this._mapRow(r));
  }

  /**
   * Replace the whole assigned-clinician set for a contract (the API sets the list wholesale).
   * Delete-then-insert in order so the stored set always mirrors the request exactly.
   */
  static async replaceForContract(contractId, assignments = [], assignedBy: any = null) {
    await query(`DELETE FROM contract_clinicians WHERE contract_id = $1`, [contractId]);
    const out = [];
    for (const a of assignments) {
      const result = await query(
        `INSERT INTO contract_clinicians (contract_id, clinician_id, name, note, assigned_by)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [contractId, a.clinicianId, a.name ?? null, a.note ?? null, a.assignedBy ?? assignedBy ?? null]
      );
      out.push(this._mapRow(result.rows[0]));
    }
    return out;
  }

  static async deleteForContract(contractId) {
    await query(`DELETE FROM contract_clinicians WHERE contract_id = $1`, [contractId]);
  }
}

export default ContractClinician;
