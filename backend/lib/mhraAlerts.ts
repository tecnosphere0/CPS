/**
 * lib/mhraAlerts.ts: MHRA alerts for a clinician who started after an alert was sent (TRN 06).
 *
 * An alert goes to the clinicians who are current on the day it is made. Somebody who starts later gets the alerts of the
 * last MHRA_STARTER_DAYS days from the daily job, with 7 days of their own to acknowledge them. PROVISIONAL: the documents
 * only say "all clinicians", and not for how long an alert stays relevant.
 */
import { Request } from "express";
import { query } from "../config/db.js";
import { MHRA_STARTER_DAYS } from "../config/trainingConfig.js";
import Clinician from "../models/Clinician.js";
import { isCurrentClinician } from "./clinicianCompliance.js";
import { ensureClinicianRow } from "./syncClinicianStub.js";
import { isUuid } from "./tableStore.js";
import { auditChange } from "./trainingStore.js";

/** Running it again on the same day adds nothing. */
export async function circulateToStarters(req: Request, today: string): Promise<number> {
  const { rows: recent } = await query(`SELECT 1 FROM mhra_alerts WHERE (created_at AT TIME ZONE 'Europe/London')::date > $1::date - ${MHRA_STARTER_DAYS} LIMIT 1`, [today]);
  if (!recent.length) return 0;
  const current: string[] = (await (Clinician as any).find({}).lean())
    .filter((c: any) => isUuid(c._id) && isCurrentClinician(c, today) && (c.startDate ? String(c.startDate).slice(0, 10) <= today : c.status !== "onboarding")) // their 7 days start on their first day
    .map((c: any) => c._id);
  const { rows: missing } = await query(
    `SELECT DISTINCT c AS id FROM mhra_alerts t CROSS JOIN unnest($2::uuid[]) c
      WHERE (t.created_at AT TIME ZONE 'Europe/London')::date > $1::date - ${MHRA_STARTER_DAYS}
        AND NOT EXISTS (SELECT 1 FROM mhra_acknowledgements k WHERE k.alert_id = t.id AND k.clinician_id = c)`, [today, current]);
  for (const { id } of missing) await ensureClinicianRow(id);
  const { rows } = await query(
    `WITH given AS (
       INSERT INTO mhra_acknowledgements (alert_id, clinician_id)
       SELECT t.id, c FROM mhra_alerts t CROSS JOIN unnest($2::uuid[]) c WHERE (t.created_at AT TIME ZONE 'Europe/London')::date > $1::date - ${MHRA_STARTER_DAYS}
       ON CONFLICT DO NOTHING RETURNING alert_id, clinician_id)
     SELECT t.id, t.title, jsonb_agg(given.clinician_id) AS clinicians FROM given JOIN mhra_alerts t ON t.id = given.alert_id GROUP BY t.id`, [today, missing.map((r: any) => r.id)]);
  for (const { id, title, clinicians } of rows) {
    await auditChange(req, "CIRCULATE_MHRA_ALERT", "MhraAlert", {
      id, detail: `System: MHRA alert "${title}" given to ${clinicians.length} clinicians who started after it was sent`, after: { clinicians },
    });
  }
  return rows.reduce((n: number, r: any) => n + r.clinicians.length, 0);
}
