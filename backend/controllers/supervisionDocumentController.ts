/**
 * controllers/supervisionDocumentController.ts: the locked original and its versions (TRN 05, TRN 16) and the
 * monthly supervision form (TRN 03, TRN 04 rule 10).
 */
import { query } from "../config/db.js";
import { ukDay } from "../lib/clinicianCompliance.js";
import { clinicianFor, userIdOf } from "../lib/trainingAccess.js";
import { auditChange, changeOne, handle, now, readOne, refusal, toApi } from "../lib/trainingStore.js";
import { REFLECTION_TYPES, logOpening, mustBeSession, sessionFor } from "../lib/supervisions.js";
import { withStoredFile } from "../lib/trainingFiles.js";
import { REQUIRED_FORM_ANSWERS } from "../config/trainingConfig.js";

/* ── The original document ─────────────────────────────────────────────────── */

/** POST /supervisions/:sessionId/documents: the next version. The first one starts the 7 days of a reflection. */
export const addDocument = handle(async (req, res) => {
  const session = await sessionFor(req, String(req.params.sessionId));
  mustBeSession(session);
  const row = await withStoredFile(req.file, async (file) => {
    const { rows } = await query(
      `WITH doc AS (
         INSERT INTO supervision_documents (supervision_id, version, file_url, file_name, storage_path, bucket, uploaded_by)
         SELECT $1::uuid, COALESCE(max(version), 0) + 1, $2, $3, $4, $5, $6::uuid FROM supervision_documents WHERE supervision_id = $1::uuid
         RETURNING *),
       shared AS (
         UPDATE supervisions s SET reflection_shared_on = COALESCE(s.reflection_shared_on, $7::date), reflection_status = COALESCE(s.reflection_status, 'pending'), updated_at = now()
           FROM doc WHERE s.id = doc.supervision_id AND s.type = ANY($8::text[]))
       SELECT to_jsonb(doc) AS row FROM doc`,
      [session.id, file.file_url, file.file_name, file.storage_path, file.bucket, userIdOf((req as any).user), ukDay(), REFLECTION_TYPES]);
    return rows[0].row;
  });
  await auditChange(req, "ADD_SUPERVISION_DOCUMENT", "SupervisionDocument", {
    id: row.id, clinicianId: session.clinician_id, detail: `Original document, version ${row.version}, uploaded and locked`, after: row,
  });
  res.status(201).json({ document: toApi(row) });
});

/** PATCH /supervisions/:sessionId/documents/:documentId/archive */
export const archiveDocument = handle(async (req, res) => {
  const { sessionId, documentId } = req.params as Record<string, string>;
  const session = await sessionFor(req, sessionId);
  const changed = await changeOne({
    table: "supervision_documents", where: "t.id = $1 AND t.supervision_id = $2 AND t.archived_at IS NULL", params: [documentId, sessionId],
    set: { archived_by: userIdOf((req as any).user), archived_at: now() },
  });
  if (!changed) throw refusal(404, "There is no such document that can be archived");
  await auditChange(req, "ARCHIVE_SUPERVISION_DOCUMENT", "SupervisionDocument", {
    id: documentId, clinicianId: session.clinician_id, detail: `Original document, version ${changed.after.version}, archived`, ...changed,
  });
  res.json({ document: toApi(changed.after) });
});

/** DELETE /supervisions/:sessionId/documents/:documentId: always refused, for super_admin too (TRN 16). */
export const refuseDocumentDelete = handle(async (req, res) => {
  const { sessionId, documentId } = req.params as Record<string, string>;
  await sessionFor(req, sessionId);
  if (!(await readOne("supervision_documents", "t.id = $1 AND t.supervision_id = $2", [documentId, sessionId]))) throw refusal(404, "Document not found");
  res.status(409).json({ code: "DOCUMENT_LOCKED", message: "A locked original is never deleted. Archive it instead." });
});

/* ── The monthly form ──────────────────────────────────────────────────────── */

const formReply = ({ supervision_id, content, clinical_cases, completed_by, completed_at, created_at, updated_at }: any) =>
  ({
    sessionId: supervision_id, clinician: content.clinician ?? {}, answers: content.answers ?? {}, clinicalCases: clinical_cases,
    completedBy: completed_by, completedAt: completed_at, createdAt: created_at, updatedAt: updated_at,
  });

/** The audit log is kept for good and is part of a personal data export, so the clinical cases themselves stay out of it. */
const auditedForm = (row: any) => ({ ...row, clinical_cases: `(${row.clinical_cases.length} characters)` });

/**
 * POST /supervisions/:sessionId/form: a new form with the clinician's details and no clinical cases. In the same
 * statement every competency that was "achieved this session" in an earlier one becomes "reviewed previously" (rule 10).
 */
export const createForm = handle(async (req, res) => {
  const session = await sessionFor(req, String(req.params.sessionId));
  if (session.type !== "monthly") throw refusal(409, "The supervision form is for a monthly session");
  mustBeSession(session);
  const clinician = await clinicianFor(req, session.clinician_id);
  // The documents say "the clinician's details" and list no fields.
  const details = {
    fullName: clinician.fullName, clinicianType: clinician.clinicianType, gphcNumber: clinician.gphcNumber,
    contractType: clinician.contractType, startDate: clinician.startDate,
    supervisorName: session.supervisor_name, sessionDate: session.scheduled_date,
  };
  const { rows } = await query(
    `WITH form AS (
       INSERT INTO supervision_forms (supervision_id, content, created_by) VALUES ($1::uuid, $2::jsonb, $3::uuid) ON CONFLICT DO NOTHING RETURNING *),
     moved AS (
       UPDATE clinician_competencies c SET status = 'reviewed_previously', updated_at = now()
         FROM form WHERE c.clinician_id = $4::uuid AND c.status = 'achieved_this_session' AND c.supervision_id IS DISTINCT FROM form.supervision_id
       RETURNING c.competency_id)
     SELECT to_jsonb(form) AS row, (SELECT COALESCE(jsonb_agg(competency_id), '[]') FROM moved) AS moved FROM form`,
    [session.id, JSON.stringify({ clinician: details, answers: {} }), userIdOf((req as any).user), session.clinician_id]);
  if (!rows[0]) throw refusal(409, "This session already has a form");
  const { row, moved } = rows[0];
  await auditChange(req, "CREATE_SUPERVISION_FORM", "SupervisionForm", {
    id: session.id, clinicianId: session.clinician_id, after: { ...auditedForm(row), reviewed_previously: moved },
    detail: `Supervision form created; ${moved.length} competencies moved to "reviewed previously"`,
  });
  res.status(201).json({ form: formReply(row) });
});

/** GET /supervisions/:sessionId/form */
export const getForm = handle(async (req, res) => {
  const session = await sessionFor(req, String(req.params.sessionId));
  const row = await readOne("supervision_forms", "t.supervision_id = $1", [session.id]);
  if (!row) throw refusal(404, "This session has no form yet");
  await logOpening(req, session, ["form"]);
  res.json({ form: formReply(row) });
});

const filled = (value: any): boolean => value === false || /\S/.test(String(value ?? ""));

/**
 * PUT /supervisions/:sessionId/form. `complete` says that the supervisor has finished it. What is required then must
 * also be there after a later change. The documents do not say that a completed form is locked, so it is not.
 */
export const updateForm = handle(async (req, res) => {
  const session = await sessionFor(req, String(req.params.sessionId));
  const form = await readOne("supervision_forms", "t.supervision_id = $1", [session.id]);
  if (!form) throw refusal(404, "This session has no form yet");
  const { answers, clinicalCases, complete } = req.body;
  if (complete && ["missed", "cancelled"].includes(session.status)) throw refusal(409, "This session was not held, so its form cannot be completed");
  if (complete || form.completed_at) {
    const given = answers ?? form.content.answers ?? {};
    const missing = [
      ...(filled(clinicalCases ?? form.clinical_cases) ? [] : ["the clinical cases"]),
      ...REQUIRED_FORM_ANSWERS.filter((name) => !filled(given[name])),
    ];
    if (missing.length) throw refusal(400, `A completed form needs ${missing.join(", ")}`);
  }
  const changed = await changeOne({
    table: "supervision_forms", key: ["supervision_id"], where: "t.supervision_id = $1", params: [session.id],
    set: {
      ...(clinicalCases !== undefined && { clinical_cases: clinicalCases }),
      ...(complete && !form.completed_at && { completed_by: userIdOf((req as any).user), completed_at: now() }),
      updated_at: now(),
    },
    merge: answers ? { content: { answers } } : {},
  });
  if (!changed) throw refusal(404, "This session has no form yet");
  const casesChanged = changed.before.clinical_cases !== changed.after.clinical_cases;
  await auditChange(req, complete ? "COMPLETE_SUPERVISION_FORM" : "UPDATE_SUPERVISION_FORM", "SupervisionForm", {
    id: session.id, clinicianId: session.clinician_id, detail: `Supervision form ${complete ? "completed" : "saved"}${casesChanged ? "; the clinical cases were changed" : ""}`,
    before: auditedForm(changed.before), after: auditedForm(changed.after),
  });
  res.json({ form: formReply(changed.after) });
});
