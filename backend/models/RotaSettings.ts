/**
 * models/RotaSettings.ts — Module 05 ROT 03 (§10 pt13: the send date is set once, in the settings).
 *
 * PROVISIONAL: Module 14 will own the settings. Until then the one setting of the rota is a record here.
 */
import { query } from "../config/db.js";

const KEY = ["settings", "rota"];

export interface RotaSettingsValue {
  /** On this day of each month the rota of the NEXT month is sent. Null: rotas are only sent by hand. */
  send_day: number | null;
  /** The day it was last changed: a send day that had already passed then starts the month after. */
  changed_on: string | null;
  /** The day before that change. It still counts for a month whose new send day had already passed. */
  previous_send_day?: number | null;
}

class RotaSettings {
  static async get(): Promise<RotaSettingsValue> {
    const { rows } = await query(`SELECT data FROM app_records WHERE model = $1 AND id = $2`, KEY);
    const { send_day = null, changed_on = null, previous_send_day = null } = rows[0]?.data ?? {};
    return { send_day, changed_on, previous_send_day };
  }

  static async save(value: RotaSettingsValue): Promise<RotaSettingsValue> {
    await query(
      `INSERT INTO app_records (model, id, data, created_at, updated_at) VALUES ($1, $2, $3, NOW(), NOW())
       ON CONFLICT (model, id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
      [...KEY, JSON.stringify(value)]
    );
    return this.get();
  }
}

export default RotaSettings;
