/**
 * controllers/competencyController.ts: the competency framework (TRN 04): the master list, a clinician's status for
 * each competency, and the framework a new starter fills in.
 */
import { query } from "../config/db.js";
import { ukDay } from "../lib/clinicianCompliance.js";
import { ensureClinicianRow } from "../lib/syncClinicianStub.js";
import { clinicianFor, userIdOf } from "../lib/trainingAccess.js";
import { DUPLICATE, REFERRED_TO, auditChange, changeOne, deleteOne, handle, insertOne, now, readOne, refusal, toApi, unless } from "../lib/trainingStore.js";

const competencyView = ({ group_name, ...row }: any) => ({ ...toApi(row), group: group_name });
const IN_THE_LIST = "This competency is already in the list";

/* ── The master list ───────────────────────────────────────────────────────── */

export const listCompetencies = handle(async (_req, res) => {
  const { rows } = await query(`SELECT to_jsonb(t) AS row FROM competencies t ORDER BY lower(group_name), lower(name)`);
  res.json({ competencies: rows.map((r: any) => competencyView(r.row)) });
});

export const createCompetency = handle(async (req, res) => {
  const { name, group = "", active = true } = req.body;
  const row = await unless(DUPLICATE, 409, IN_THE_LIST, insertOne("competencies", { name, group_name: group, active }));
  await auditChange(req, "CREATE_COMPETENCY", "Competency", { id: row.id, detail: `Competency "${name}" added`, after: row });
  res.status(201).json({ competency: competencyView(row) });
});

export const updateCompetency = handle(async (req, res) => {
  const { name, group, active } = req.body;
  const changed = await unless(DUPLICATE, 409, IN_THE_LIST, changeOne({
    table: "competencies", where: "t.id = $1", params: [req.params.competencyId],
    set: { ...(name !== undefined && { name }), ...(group !== undefined && { group_name: group }), ...(active !== undefined && { active }), updated_at: now() },
  }));
  if (!changed) throw refusal(404, "Competency not found");
  await auditChange(req, "UPDATE_COMPETENCY", "Competency", { id: changed.after.id, detail: `Competency "${changed.after.name}" changed`, ...changed });
  res.json({ competency: competencyView(changed.after) });
});

export const deleteCompetency = handle(async (req, res) => {
  const row = await unless(REFERRED_TO, 409, "Clinicians have a status for this competency. Make it inactive instead.",
    deleteOne("competencies", String(req.params.competencyId)));
  if (!row) throw refusal(404, "Competency not found");
  await auditChange(req, "DELETE_COMPETENCY", "Competency", { id: row.id, detail: `Competency "${row.name}" deleted`, before: row });
  res.json({ ok: true });
});

/* ── A clinician's status for each competency ──────────────────────────────── */

const latestRequest = (clinicianId: string) =>
  readOne("competency_framework_requests",
    `t.id = (SELECT id FROM competency_framework_requests WHERE clinician_id = $1 ORDER BY requested_on DESC, submitted_at DESC NULLS FIRST LIMIT 1)`, [clinicianId]);

/** Every active competency, and an inactive one the clinician has a status for. No `assessedAt` = not assessed by a supervisor. */
async function frameworkOf(clinicianId: string) {
  const { rows } = await query(
    `SELECT c.id AS "competencyId", c.name, c.group_name AS "group", c.active, COALESCE(s.status, 'not_yet') AS status,
            s.date_demonstrated::text AS "dateDemonstrated", s.supervision_id AS "sessionId", s.self_assessment AS "selfAssessment",
            s.assessed_at AS "assessedAt", s.assessed_by AS "assessedBy", u.full_name AS "assessedByName"
       FROM competencies c
       LEFT JOIN clinician_competencies s ON s.competency_id = c.id AND s.clinician_id = $1
       LEFT JOIN users u ON u.id = s.assessed_by
      WHERE c.active OR s.clinician_id IS NOT NULL ORDER BY lower(c.group_name), lower(c.name)`, [clinicianId]);
  const request = await latestRequest(clinicianId);
  return { competencies: rows, frameworkRequest: request && toApi(request) };
}

export const getClinicianCompetencies = handle(async (req, res) => {
  await clinicianFor(req, String(req.params.id));
  res.json(await frameworkOf(String(req.params.id)));
});

export const setClinicianCompetency = handle(async (req, res) => {
  const { id, competencyId } = req.params as Record<string, string>;
  await clinicianFor(req, id);
  const { status, dateDemonstrated, sessionId } = req.body;
  const competency = await readOne("competencies", "t.id = $1", [competencyId]);
  if (!competency) throw refusal(404, "Competency not found");
  if (sessionId && !(await readOne("supervisions", "t.id = $1 AND t.clinician_id = $2 AND t.empty_month IS NULL", [sessionId, id])))
    throw refusal(400, "The session is not one of this clinician");
  const reached = status !== "not_yet";
  // Without a session it is that of the day it was shown on, when there is exactly one. Rule 10 needs to know which.
  const { rows: thatDay } = reached && !sessionId
    ? await query(`SELECT id FROM supervisions WHERE clinician_id = $1 AND scheduled_date = $2`, [id, dateDemonstrated]) : { rows: [] };
  const earlier = await readOne("clinician_competencies", "t.clinician_id = $1 AND t.competency_id = $2", [id, competencyId]);
  const session = sessionId ?? (thatDay.length === 1 ? thatDay[0].id : earlier && earlier.date_demonstrated === dateDemonstrated && sessionId === undefined ? earlier.supervision_id : null);
  await ensureClinicianRow(id);
  await query(`INSERT INTO clinician_competencies (clinician_id, competency_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [id, competencyId]);
  const changed = (await changeOne({
    table: "clinician_competencies", key: ["clinician_id", "competency_id"], where: "t.clinician_id = $1 AND t.competency_id = $2", params: [id, competencyId],
    set: {
      status, date_demonstrated: reached ? dateDemonstrated : null,
      assessed_by: userIdOf((req as any).user), assessed_at: now(),
      supervision_id: reached ? session : null, updated_at: now(),
    },
  }))!;
  await auditChange(req, "SET_CLINICIAN_COMPETENCY", "ClinicianCompetency", {
    id: competencyId, clinicianId: id, detail: `Competency "${competency.name}" set to ${status}`, ...changed,
  });
  res.json(await frameworkOf(id));
});

/* ── The framework of a new starter ────────────────────────────────────────── */

/** POST: asks the clinician to assess themselves. Module 11 will ask for it automatically. */
export const requestFramework = handle(async (req, res) => {
  const id = String(req.params.id);
  await clinicianFor(req, id);
  await ensureClinicianRow(id);
  const row = await unless(DUPLICATE, 409, "The framework was already requested and is not submitted yet",
    insertOne("competency_framework_requests", { clinician_id: id, requested_on: ukDay() }));
  await auditChange(req, "REQUEST_COMPETENCY_FRAMEWORK", "CompetencyFramework", { id: row.id, clinicianId: id, detail: "Competency framework requested", after: row });
  res.status(201).json({ frameworkRequest: toApi(row) });
});

/** PUT: the clinician's own answers; `submit` hands them in. */
export const saveSelfAssessment = handle(async (req, res) => {
  const id = String(req.params.id);
  await clinicianFor(req, id);
  const { answers, submit } = req.body;
  const earlier = await frameworkOf(id);
  const { rows } = await unless(REFERRED_TO, 400, "One of the competencies is not in the list", query(
    `WITH request AS (SELECT * FROM competency_framework_requests WHERE clinician_id = $1 AND submitted_at IS NULL FOR UPDATE),
     saved AS (
       INSERT INTO clinician_competencies (clinician_id, competency_id, self_assessment)
       SELECT DISTINCT ON (a."competencyId") request.clinician_id, a."competencyId", a."selfAssessment"
         FROM request, jsonb_to_recordset($2::jsonb) AS a("competencyId" uuid, "selfAssessment" text)
       ON CONFLICT (clinician_id, competency_id) DO UPDATE SET self_assessment = EXCLUDED.self_assessment, updated_at = now())
     UPDATE competency_framework_requests r SET submitted_at = CASE WHEN $3 THEN now() END FROM request WHERE r.id = request.id
     RETURNING to_jsonb(request) AS before, to_jsonb(r) AS after`, [id, JSON.stringify(answers), submit]));
  if (!rows[0]) throw refusal(409, "There is no open request for this framework, or it is already submitted");
  const answered = (list: any[]) => list.filter((c) => c.selfAssessment != null).map(({ competencyId, selfAssessment }) => ({ competencyId, selfAssessment }));
  const framework = await frameworkOf(id);
  await auditChange(req, submit ? "SUBMIT_COMPETENCY_FRAMEWORK" : "SAVE_COMPETENCY_FRAMEWORK", "CompetencyFramework", {
    id: rows[0].after.id, clinicianId: id, detail: submit ? "Competency self-assessment submitted" : "Competency self-assessment saved",
    before: { ...rows[0].before, answers: answered(earlier.competencies) }, after: { ...rows[0].after, answers: answered(framework.competencies) },
  });
  res.json(framework);
});

/** POST .../review */
export const reviewFramework = handle(async (req, res) => {
  const id = String(req.params.id);
  await clinicianFor(req, id);
  const request = await latestRequest(id);
  const changed = request && await changeOne({
    table: "competency_framework_requests", where: "t.id = $1 AND t.submitted_at IS NOT NULL AND t.reviewed_at IS NULL", params: [request.id],
    set: { reviewed_by: userIdOf((req as any).user), reviewed_at: now() },
  });
  if (!changed) throw refusal(409, "There is no submitted framework that waits for a review");
  await auditChange(req, "REVIEW_COMPETENCY_FRAMEWORK", "CompetencyFramework", { id: request.id, clinicianId: id, detail: "Competency framework reviewed", ...changed });
  res.json({ frameworkRequest: toApi(changed.after) });
});
