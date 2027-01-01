/**
 * controllers/mhraController.ts: MHRA alerts and who has acknowledged them (TRN 06). To act on an alert is to
 * acknowledge it, and each clinician does that for themselves. The reminders are in lib/trainingNotices.ts. The message to
 * surgeries is one of Module 02, which has no "MHRA alert" type yet.
 */
import { query } from "../config/db.js";
import Clinician from "../models/Clinician.js";
import { isCurrentClinician, ukDay } from "../lib/clinicianCompliance.js";
import { resolveClinicianIdForUser } from "../lib/clinicianLink.js";
import { ensureClinicianRow } from "../lib/syncClinicianStub.js";
import { roleOf, userIdOf } from "../lib/trainingAccess.js";
import { auditChange, changeOne, deleteOne, handle, now, readOne, refusal, toApi } from "../lib/trainingStore.js";
import { removeFile, withStoredFile } from "../lib/trainingFiles.js";
import { sendAtOnce } from "../lib/trainingNotices.js";

/** GET /mhra-alerts: with the counts for staff; for a clinician the alerts that were sent to them. */
export const listAlerts = handle(async (req, res) => {
  const user = (req as any).user;
  if (roleOf(user) === "clinician") {
    const { rows } = await query(
      `SELECT to_jsonb(t) || jsonb_build_object('circulated_at', k.circulated_at, 'acknowledged_at', k.acknowledged_at) AS row
         FROM mhra_alerts t JOIN mhra_acknowledgements k ON k.alert_id = t.id AND k.clinician_id = $1
        ORDER BY t.alert_date DESC, t.created_at DESC`, [await resolveClinicianIdForUser(user)]);
    return res.json({ alerts: rows.map((r: any) => toApi(r.row)) });
  }
  const { rows } = await query(
    `SELECT to_jsonb(t) || jsonb_build_object('sent_to', count(k.alert_id), 'acknowledged', count(k.acknowledged_at),
              'acknowledged_pct', CASE WHEN count(k.alert_id) > 0 THEN round(100.0 * count(k.acknowledged_at) / count(k.alert_id)) END) AS row
       FROM mhra_alerts t LEFT JOIN mhra_acknowledgements k ON k.alert_id = t.id
      GROUP BY t.id ORDER BY t.alert_date DESC, t.created_at DESC`);
  res.json({ alerts: rows.map((r: any) => toApi(r.row)) });
});

/** POST /mhra-alerts: the alert, its document, one row for each current clinician, and the email to each of them. */
export const createAlert = handle(async (req, res) => {
  const { title, alertDate } = req.body;
  const today = ukDay();
  const clinicians: string[] = (await (Clinician as any).find({}).lean()).filter((c: any) => isCurrentClinician(c, today)).map((c: any) => c._id);
  for (const id of clinicians) await ensureClinicianRow(id);
  const row = await withStoredFile(req.file, async (file) => {
    const { rows } = await query(
      `WITH alert AS (
         INSERT INTO mhra_alerts (title, alert_date, file_url, file_name, storage_path, bucket, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *),
       sent AS (
         INSERT INTO mhra_acknowledgements (alert_id, clinician_id) SELECT alert.id, c FROM alert, unnest($8::uuid[]) c RETURNING 1)
       SELECT to_jsonb(alert) || jsonb_build_object('sent_to', (SELECT count(*) FROM sent)) AS row FROM alert`,
      [title, alertDate, file.file_url, file.file_name, file.storage_path, file.bucket, userIdOf((req as any).user), clinicians]);
    return rows[0].row;
  });
  await auditChange(req, "CREATE_MHRA_ALERT", "MhraAlert", { id: row.id, detail: `MHRA alert "${title}" created for ${row.sent_to} clinicians`, after: row });
  res.status(201).json({ alert: toApi(row), emailed: await sendAtOnce("mhra_alert") });
});

/** PUT /mhra-alerts/:alertId: a correction of the title or the date. */
export const updateAlert = handle(async (req, res) => {
  const { title, alertDate } = req.body;
  const changed = await changeOne({
    table: "mhra_alerts", where: "t.id = $1", params: [req.params.alertId],
    set: { ...(title !== undefined && { title }), ...(alertDate !== undefined && { alert_date: alertDate }), updated_at: now() },
  });
  if (!changed) throw refusal(404, "Alert not found");
  await auditChange(req, "UPDATE_MHRA_ALERT", "MhraAlert", { id: changed.after.id, detail: `MHRA alert "${changed.after.title}" changed`, ...changed });
  res.json({ alert: toApi(changed.after) });
});

/** DELETE /mhra-alerts/:alertId, for one sent by mistake. Once a clinician has acknowledged it, it is evidence and stays (TRN 16); the database refuses it too. */
export const deleteAlert = handle(async (req, res) => {
  const { rows: acknowledgements } = await query(`SELECT to_jsonb(k) - 'alert_id' AS row FROM mhra_acknowledgements k WHERE alert_id = $1`, [req.params.alertId]);
  const given = acknowledgements.filter((r: any) => r.row.acknowledged_at).length;
  if (given) throw refusal(409, `${given} ${given === 1 ? "clinician has" : "clinicians have"} acknowledged this alert, so it cannot be deleted`);
  const row = await deleteOne("mhra_alerts", String(req.params.alertId));
  if (!row) throw refusal(404, "Alert not found");
  await removeFile(row.storage_path);
  await auditChange(req, "DELETE_MHRA_ALERT", "MhraAlert", {
    id: row.id, detail: `MHRA alert "${row.title}" deleted`, before: { ...row, acknowledgements: acknowledgements.map((r: any) => toApi(r.row)) },
  });
  res.json({ ok: true });
});

/** GET /mhra-alerts/:alertId/acknowledgements: those who have not acknowledged come first. */
export const listAcknowledgements = handle(async (req, res) => {
  if (!(await readOne("mhra_alerts", "t.id = $1", [req.params.alertId]))) throw refusal(404, "Alert not found");
  const { rows } = await query(
    `SELECT k.clinician_id AS "clinicianId", COALESCE(a.data->>'fullName', c.full_name) AS "clinicianName", k.circulated_at AS "circulatedAt", k.acknowledged_at AS "acknowledgedAt"
       FROM mhra_acknowledgements k JOIN clinicians c ON c.id = k.clinician_id
       LEFT JOIN app_records a ON a.model = 'Clinician' AND a.id = k.clinician_id::text
      WHERE k.alert_id = $1 ORDER BY k.acknowledged_at DESC NULLS FIRST, 2`, [req.params.alertId]);
  res.json({ acknowledgements: rows, total: rows.length });
});

/** POST /mhra-alerts/:alertId/acknowledge. A second time changes nothing: the first time stays on record. */
export const acknowledgeAlert = handle(async (req, res) => {
  const { alertId } = req.params as Record<string, string>;
  const clinicianId = await resolveClinicianIdForUser((req as any).user);
  const own = "t.alert_id = $1 AND t.clinician_id = $2";
  const changed = await changeOne({
    table: "mhra_acknowledgements", key: ["alert_id", "clinician_id"], where: `${own} AND t.acknowledged_at IS NULL`, params: [alertId, clinicianId],
    set: { acknowledged_at: now() },
  });
  const row = changed?.after ?? await readOne("mhra_acknowledgements", own, [alertId, clinicianId]);
  if (!row) throw refusal(404, "This alert was not sent to you");
  if (changed) await auditChange(req, "ACKNOWLEDGE_MHRA_ALERT", "MhraAlert", { id: alertId, clinicianId: clinicianId!, detail: "MHRA alert acknowledged", ...changed });
  res.json({ acknowledgedAt: row.acknowledged_at });
});
