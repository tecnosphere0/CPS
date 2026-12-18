// @ts-nocheck
/**
 * models/ContractRequiredSkill.ts — Module 04 (Contract Management), CON 07.
 *
 * REAL relational table `contract_required_skills` (raw SQL, like shifts/timesheets), NOT a JSON
 * bucket on the contract. §10 Q1 (confirmed 16 Dec): the required-skills link table is relational
 * so it is queryable BOTH ways — by contract (what does this contract need?) and by skill (which
 * contracts need this skill?). The row is STANDALONE: `contract_id` is a plain UUID with no FK,
 * because the contract record itself lives in the JSON `app_records` store.
 *
 * Shape (§10 pt8): { skill (controlled Module-03 list), minExperienceYears (number), clinicianType? }.
 * `level` bands are removed.
 */

import { query } from "../config/db.js";

class ContractRequiredSkill {
  static _mapRow(row) {
    if (!row) return null;
    return {
      id: row.id,
      contractId: row.contract_id,
      skill: row.skill,
      minExperienceYears: row.min_experience_years == null ? 0 : Number(row.min_experience_years),
      clinicianType: row.clinician_type || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /** What skills does this contract require? */
  static async findByContract(contractId) {
    const result = await query(
      `SELECT * FROM contract_required_skills WHERE contract_id = $1 ORDER BY skill ASC`,
      [contractId]
    );
    return result.rows.map((r) => this._mapRow(r));
  }

  /** Reverse lookup — which contracts require this skill? (both-way queryability) */
  static async findBySkill(skill) {
    const result = await query(
      `SELECT * FROM contract_required_skills WHERE skill = $1 ORDER BY contract_id ASC`,
      [skill]
    );
    return result.rows.map((r) => this._mapRow(r));
  }

  /**
   * Replace the whole required-skills set for a contract (the API sets the list wholesale).
   * Delete-then-insert in order so the stored set always mirrors the request exactly.
   */
  static async replaceForContract(contractId, skills = []) {
    await query(`DELETE FROM contract_required_skills WHERE contract_id = $1`, [contractId]);
    const out = [];
    for (const s of skills) {
      const result = await query(
        `INSERT INTO contract_required_skills (contract_id, skill, min_experience_years, clinician_type)
         VALUES ($1, $2, $3, $4) RETURNING *`,
        [contractId, s.skill, s.minExperienceYears ?? 0, s.clinicianType ?? null]
      );
      out.push(this._mapRow(result.rows[0]));
    }
    return out;
  }

  static async deleteForContract(contractId) {
    await query(`DELETE FROM contract_required_skills WHERE contract_id = $1`, [contractId]);
  }
}

export default ContractRequiredSkill;
