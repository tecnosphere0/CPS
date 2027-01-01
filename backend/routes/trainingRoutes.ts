/**
 * routes/trainingRoutes.ts: training and supervision (Module 07), mounted at /api/v1/training.
 *
 * The order in every route is: session, role, input (Zod), handler. Whose record it may be (an ops_manager's own
 * staff, a clinician's own) is checked where the record is read: clinicianFor and sessionFor. Each role list is
 * explained in lib/trainingAccess.ts.
 */
import { Router } from "express";
import { z } from "zod";
import { uploadComplianceFile } from "../middleware/upload.js";
import {
  validateBody, validateParams, validateQuery, uuidParam, emptyBodySchema, trainingFileLinkSchema,
  createSessionSchema, updateSessionSchema, sessionStatusSchema, sessionRagSchema, reflectionSchema, sessionListQuerySchema, supervisionFormSchema,
  missedLogQuerySchema, rebookingSchema, createCompetencySchema, updateCompetencySchema, clinicianCompetencySchema, selfAssessmentSchema,
  updateCppeSchema, cppeListQuerySchema, cppeSettingsSchema, createAlertSchema, updateAlertSchema, createResourceSchema, updateResourceSchema, resourceListQuerySchema,
} from "../lib/validation.js";
import { only, CONTENT_ROLES, LIBRARY_ROLES, MANAGERS, MISSED_LOG_ROLES, RAG_CHANGE_ROLES, STATUS_ROLES } from "../lib/trainingAccess.js";
import {
  absenceNoticeJob, calendarSyncJob, createSession, dailyTrainingJob, deleteSession, getMissedLog, getSession, getTracker, listAllSessions, listClinicianSessions, listSupervisors, pastSessionsJob,
  saveReflection, setRebooking, setSessionRag, setSessionStatus, updateSession,
} from "../controllers/supervisionController.js";
import { addDocument, archiveDocument, createForm, getForm, refuseDocumentDelete, updateForm } from "../controllers/supervisionDocumentController.js";
import {
  createCompetency, deleteCompetency, getClinicianCompetencies, listCompetencies, requestFramework, reviewFramework, saveSelfAssessment,
  setClinicianCompetency, updateCompetency,
} from "../controllers/competencyController.js";
import { getCppe, getCppeSettings, listCppe, updateCppe, updateCppeSettings } from "../controllers/cppeController.js";
import { acknowledgeAlert, createAlert, deleteAlert, listAcknowledgements, listAlerts, updateAlert } from "../controllers/mhraController.js";
import { addResourceVersion, createResource, deleteResource, listResources, updateResource } from "../controllers/resourceController.js";
import { createTrainingFileLink, openTrainingFile } from "../controllers/trainingFileController.js";

const router = Router();

const superAdmin = only("super_admin"); // the only role that deletes (section 10 pt17)
const managers   = only(...MANAGERS);
const clinician  = only("clinician");
const status     = only(...STATUS_ROLES);
const statusOrOwn  = only(...STATUS_ROLES, "clinician");
const contentOrOwn = only(...CONTENT_ROLES, "clinician");

/** Every name in these paths is an id. */
const ids = (...names: string[]) => validateParams(z.object(Object.fromEntries(names.map((name) => [name, uuidParam]))));

/**
 * @openapi
 * /api/v1/training/supervision-tracker:
 *   get:
 *     summary: Each current clinician with their RAG status, last and next session
 *     description: >
 *       The colour is that of the session in the current calendar month, in the UK (`month`, `ragFrom`): booked is amber,
 *       attended green, missed red, and a colour changed by hand stays. With several sessions in the month, attended comes
 *       before booked and booked before missed. Without one it is red when the month before ended without a session, and
 *       else `null`. `olderEntries` counts the entries from before this module, which have no status.
 *       `autoConfirmed` counts sessions that are green because their day went by and nobody cancelled them; `toConfirm`
 *       counts past bookings that were not marked: the calendar contradicts them, cannot be read, or is the only thing
 *       that says there was a session. `calendarSync` has the state of each calendar that is read.
 *       An ops_manager gets their own staff only.
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ clinicians, total, month, calendarSync: { connected, calendars } }" }
 *       403: { description: Role not allowed }
 * /api/v1/training/cron/daily:
 *   post:
 *     summary: The daily job (CRON_SECRET), also as GET for the scheduler, which does nothing before 06:00 UK time
 *     description: >
 *       A booking whose day went by and that was not cancelled becomes attended and green, marked as confirmed by the
 *       system (`autoConfirmed` on the session). The month that ended last becomes red, with an entry in the missed log, for each clinician who was in service all
 *       month and had no session in it; months the job did not run in are made up for. A reflection becomes overdue on day
 *       7. A clinician who started after an MHRA alert was sent is given it. Then the reminders to clinicians and the
 *       alerts of TRN 14 go out by email. Running it again on the same day changes and sends nothing.
 *       `leaveChecked: false` means that nobody was left out for leave, because Module 08 is not there yet.
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ success, autoConfirmed, emptyMonths: { month, marked, leaveChecked }, reflectionsOverdue, alertsToStarters, notices: { leaveChecked, sent: { <kind>: { sent, failed, noRecipient, postponed } } } }, or { success, skipped }" }
 *       401: { description: The secret is missing or wrong }
 * /api/v1/training/cron/past-sessions:
 *   post:
 *     summary: Just after midnight in the UK (CRON_SECRET), also as GET for the scheduler
 *     description: >
 *       A booking whose day went by and that was not cancelled becomes attended and green, marked as confirmed by the
 *       system. The daily job does the same, for a night on which this one did not run.
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ success, autoConfirmed }" }
 *       401: { description: The secret is missing or wrong }
 * /api/v1/training/cron/absence-notices:
 *   post:
 *     summary: Rule 20 (CRON_SECRET), also as GET for the scheduler, which does nothing before 07:00 UK time
 *     description: >
 *       Whoever has a meeting today with a clinician who is on approved leave or sick is told, and nobody else. Nothing
 *       is sent to someone whose calendar could not be read; `calendarsNotRead` counts those calendars.
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ success, absencesKnown, calendarsNotRead, notices }, or { success, skipped }" }
 *       401: { description: The secret is missing or wrong }
 * /api/v1/training/cron/calendar-sync:
 *   post:
 *     summary: Reads the supervisors' calendars from Microsoft (CRON_SECRET), also as GET for the scheduler
 *     description: >
 *       To be called every 30 minutes; until the calendars are connected it answers `connected: false`. A meeting to come of
 *       a clinician with their own supervisor books a session (amber), and the booking moves or is cancelled with its
 *       meeting. It never sets green or red, and never changes what a person set; past bookings are left to
 *       the job after midnight. When a calendar cannot be read, Compliance and Training is told once. From 07:00 UK time it also sends the
 *       notices of rule 20 that were not finished.
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ success, connected, read, failed, unknown, booked, moved, cancelled, notices }" }
 *       401: { description: The secret is missing or wrong }
 */
router.get("/supervision-tracker", ...status, getTracker);
for (const [path, job] of [["/cron/past-sessions", pastSessionsJob], ["/cron/daily", dailyTrainingJob], ["/cron/absence-notices", absenceNoticeJob], ["/cron/calendar-sync", calendarSyncJob]] as const) {
  router.get(path, job);
  router.post(path, job);
}

/**
 * @openapi
 * /api/v1/training/supervisions:
 *   get:
 *     summary: Supervision sessions, the latest first
 *     description: >
 *       A month that ended without a session is in the list with `emptyMonth` (YYYY-MM) and no date.
 *       An ops_manager gets their own staff only. No role gets notes, action items or a reflection in a list:
 *       `hasNotes`, `hasForm` and `hasOriginal` say that there is something to open. workforce gets the RAG status only.
 *     tags: [Training]
 *     parameters:
 *       - { in: query, name: clinician, schema: { type: string, format: uuid } }
 *       - { in: query, name: supervisor, schema: { type: string, format: uuid } }
 *       - { in: query, name: type, schema: { type: string, enum: [monthly, remote, reflection_incident] } }
 *       - { in: query, name: status, schema: { type: string, enum: [booked, attended, missed, cancelled] } }
 *       - { in: query, name: rag, schema: { type: string, enum: [red, amber, green] } }
 *       - { in: query, name: reflection, description: Not for workforce, schema: { type: string, enum: [pending, in_progress, completed, overdue] } }
 *       - { in: query, name: from, schema: { type: string, format: date } }
 *       - { in: query, name: to, schema: { type: string, format: date } }
 *       - { in: query, name: limit, schema: { type: integer, default: 200, maximum: 500 } }
 *       - { in: query, name: offset, schema: { type: integer, default: 0 } }
 *     responses:
 *       200: { description: "{ sessions, total }" }
 *       403: { description: Role not allowed }
 * /api/v1/training/supervisors:
 *   get:
 *     summary: Who can be chosen as a supervisor (super_admin, compliance_training)
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ supervisors: [{ _id, name }] }" }
 * /api/v1/training/clinicians/{id}/supervisions:
 *   get:
 *     summary: A clinician's sessions, without notes; a clinician gets their own
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ sessions, total }" }
 *       403: { description: Role not allowed, or another clinician's record }
 *   post:
 *     summary: Add a session (super_admin, compliance_training)
 *     description: >
 *       `scheduledDate` and `type` are required. The supervisor is the one on Tab 1 unless `supervisorId` is sent. Without
 *       a `status` a session from today on is booked and an earlier one attended. The RAG status follows the status.
 *     tags: [Training]
 *     responses:
 *       201: { description: "{ session }" }
 *       400: { description: A field is missing, wrong or not known; nothing was saved }
 */
router.get("/supervisions", ...status, validateQuery(sessionListQuerySchema), listAllSessions);
router.get("/supervisors", ...managers, listSupervisors);
router.get("/clinicians/:id/supervisions", ...statusOrOwn, ids("id"), listClinicianSessions);
router.post("/clinicians/:id/supervisions", ...managers, ids("id"), validateBody(createSessionSchema), createSession);

/**
 * @openapi
 * /api/v1/training/supervisions/{sessionId}:
 *   get:
 *     summary: One session
 *     description: >
 *       super_admin, compliance_training, director and the clinician it is about also get the notes, action items,
 *       reflection and documents, and the opening is logged. A reflection that is still a draft is only for its writer.
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ session }" }
 *       403: { description: Role not allowed, or another clinician's record }
 *   put:
 *     summary: Change the date, type, supervisor, notes or action items (super_admin, compliance_training)
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ session }" }
 *       400: { description: A field is wrong or not known; nothing was saved }
 *   delete:
 *     summary: Delete a session (super_admin)
 *     tags: [Training]
 *     responses:
 *       200: { description: Deleted }
 *       409: { description: "The session has an original, a submitted reflection or a form, or is in the missed and cancelled log" }
 * /api/v1/training/supervisions/{sessionId}/status:
 *   patch:
 *     summary: Mark a session booked, attended, missed or cancelled (super_admin, compliance_training)
 *     description: >
 *       `statusReason` is required for missed and cancelled. The RAG status follows: amber, green, red, none. A month
 *       without a session can only be missed or cancelled (for example because of leave). A colour that was set by hand
 *       stays; `resetRag: true` lets it follow the status again.
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ session }" }
 *       400: { description: The reason is missing }
 *       409: { description: The session is still to come, so it cannot be attended or missed yet }
 * /api/v1/training/supervisions/{sessionId}/rag:
 *   patch:
 *     summary: Change the RAG status by hand, with a reason (super_admin, compliance_training, workforce)
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ session }" }
 *       403: { description: Role not allowed }
 * /api/v1/training/supervisions/{sessionId}/reflection:
 *   put:
 *     summary: Save or submit the reflection (the clinician it is about)
 *     description: >
 *       JSON, or multipart/form-data with an optional `file`. `text` saves a draft; `submit` hands it in. The text and the
 *       lock are stored together, and after that the reflection cannot be changed.
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ session }" }
 *       400: { description: Submitted without a text }
 *       409: { description: Locked, or no reflection is asked for }
 */
router.get("/supervisions/:sessionId", ...statusOrOwn, ids("sessionId"), getSession);
router.put("/supervisions/:sessionId", ...managers, ids("sessionId"), validateBody(updateSessionSchema), updateSession);
router.delete("/supervisions/:sessionId", ...superAdmin, ids("sessionId"), deleteSession);
router.patch("/supervisions/:sessionId/status", ...managers, ids("sessionId"), validateBody(sessionStatusSchema), setSessionStatus);
router.patch("/supervisions/:sessionId/rag", ...only(...RAG_CHANGE_ROLES), ids("sessionId"), validateBody(sessionRagSchema), setSessionRag);
router.put("/supervisions/:sessionId/reflection", ...clinician, ids("sessionId"), uploadComplianceFile, validateBody(reflectionSchema), saveReflection);

/**
 * @openapi
 * /api/v1/training/supervisions/{sessionId}/documents:
 *   post:
 *     summary: Upload the original, or its next version (super_admin, compliance_training)
 *     description: The file is in the field `file`. It is locked at once. The first upload is the day a remote or incident session is shared.
 *     tags: [Training]
 *     responses:
 *       201: { description: "{ document }" }
 * /api/v1/training/supervisions/{sessionId}/documents/{documentId}:
 *   delete:
 *     summary: Always refused; a locked original is archived instead (super_admin)
 *     tags: [Training]
 *     responses:
 *       409: { description: Locked }
 * /api/v1/training/supervisions/{sessionId}/documents/{documentId}/archive:
 *   patch:
 *     summary: Archive a version of the original (super_admin)
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ document }" }
 * /api/v1/training/supervisions/{sessionId}/documents/{documentId}/file-link:
 *   post:
 *     summary: A short-lived link to the original; opening it is logged
 *     tags: [Training]
 *     responses:
 *       201: { description: "{ url, expiresInSeconds }" }
 *       403: { description: Role not allowed, or another clinician's record }
 * /api/v1/training/supervisions/{sessionId}/reflection/file-link:
 *   post:
 *     summary: A short-lived link to the file of a reflection; opening it is logged
 *     tags: [Training]
 *     responses:
 *       201: { description: "{ url, expiresInSeconds }" }
 * /api/v1/training/supervisions/{sessionId}/form:
 *   post:
 *     summary: Create the monthly form (super_admin, compliance_training)
 *     description: >
 *       It has the clinician's details and no clinical cases. Competencies "achieved this session" in an earlier session
 *       become "reviewed previously" (rule 10).
 *     tags: [Training]
 *     responses:
 *       201: { description: "{ form }" }
 *       409: { description: The session has a form, or is not a monthly one }
 *   get:
 *     summary: The form; the opening is logged
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ form }" }
 *   put:
 *     summary: Save the answers and the clinical cases, or complete the form (super_admin, compliance_training)
 *     description: "`complete: true` completes it. The clinical cases must then be filled in, and stay filled in after a later change."
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ form }" }
 *       400: { description: Something the completed form needs is missing; nothing was saved }
 *       409: { description: The session was missed or cancelled }
 * /api/v1/training/files/{token}:
 *   get:
 *     summary: Open a file with a link from file-link
 *     tags: [Training]
 *     responses:
 *       200: { description: The file }
 *       403: { description: The link has expired or belongs to someone else }
 */
const link = validateBody(trainingFileLinkSchema);
router.post("/supervisions/:sessionId/documents", ...managers, ids("sessionId"), uploadComplianceFile, validateBody(emptyBodySchema), addDocument);
router.delete("/supervisions/:sessionId/documents/:documentId", ...superAdmin, ids("sessionId", "documentId"), refuseDocumentDelete);
router.patch("/supervisions/:sessionId/documents/:documentId/archive", ...superAdmin, ids("sessionId", "documentId"), validateBody(emptyBodySchema), archiveDocument);
router.post("/supervisions/:sessionId/documents/:documentId/file-link", ...contentOrOwn, ids("sessionId", "documentId"), link, createTrainingFileLink("original"));
router.post("/supervisions/:sessionId/reflection/file-link", ...contentOrOwn, ids("sessionId"), link, createTrainingFileLink("reflection"));
router.post("/supervisions/:sessionId/form", ...managers, ids("sessionId"), validateBody(emptyBodySchema), createForm);
router.get("/supervisions/:sessionId/form", ...contentOrOwn, ids("sessionId"), getForm);
router.put("/supervisions/:sessionId/form", ...managers, ids("sessionId"), validateBody(supervisionFormSchema), updateForm);
router.get("/files/:token", ...only(...LIBRARY_ROLES), validateParams(z.object({ token: z.string().max(2000) })), openTrainingFile);

/**
 * @openapi
 * /api/v1/training/missed-log:
 *   get:
 *     summary: The missed and cancelled sessions with their reason and rebooking status
 *     description: >
 *       An ops_manager gets their own staff only. `ytd` starts on 1 December. Without a filter it is the whole log. A month
 *       without a session has `emptyMonth` and no date.
 *     tags: [Training]
 *     parameters:
 *       - { in: query, name: period, schema: { type: string, enum: [3m, 6m, 9m, 12m, ytd] } }
 *       - { in: query, name: month, description: "YYYY-MM, instead of a period", schema: { type: string } }
 *       - { in: query, name: clinician, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: "{ entries, total }" }
 *       403: { description: Role not allowed }
 * /api/v1/training/missed-log/{sessionId}/rebooking:
 *   put:
 *     summary: Link the new session, or null to take the link away (super_admin, compliance_training)
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ sessionId, rebookedSessionId, rebooking }" }
 */
router.get("/missed-log", ...only(...MISSED_LOG_ROLES), validateQuery(missedLogQuerySchema), getMissedLog);
router.put("/missed-log/:sessionId/rebooking", ...managers, ids("sessionId"), validateBody(rebookingSchema), setRebooking);

/**
 * @openapi
 * /api/v1/training/competencies:
 *   get:
 *     summary: The master list (super_admin, compliance_training, director)
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ competencies }" }
 *   post:
 *     summary: Add a competency (super_admin, compliance_training)
 *     tags: [Training]
 *     responses:
 *       201: { description: "{ competency }" }
 *       409: { description: Already in the list }
 * /api/v1/training/competencies/{competencyId}:
 *   put:
 *     summary: Change the name or group, or make it inactive (super_admin, compliance_training)
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ competency }" }
 *   delete:
 *     summary: Delete a competency no clinician has a status for (super_admin)
 *     tags: [Training]
 *     responses:
 *       200: { description: Deleted }
 *       409: { description: In use }
 * /api/v1/training/clinicians/{id}/competencies:
 *   get:
 *     summary: The clinician's status for each competency, and the framework request; a clinician gets their own
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ competencies, frameworkRequest }" }
 * /api/v1/training/clinicians/{id}/competencies/{competencyId}:
 *   put:
 *     summary: Set the status, with the date it was demonstrated (super_admin, compliance_training)
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ competencies, frameworkRequest }" }
 * /api/v1/training/clinicians/{id}/competency-framework:
 *   post:
 *     summary: Ask a new starter to assess themselves (super_admin, compliance_training)
 *     tags: [Training]
 *     responses:
 *       201: { description: "{ frameworkRequest }" }
 *       409: { description: One is already open }
 *   put:
 *     summary: Save the self-assessment, or hand it in with `submit` (the clinician)
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ competencies, frameworkRequest }" }
 *       409: { description: Nothing is asked for, or it is already submitted }
 * /api/v1/training/clinicians/{id}/competency-framework/review:
 *   post:
 *     summary: Record that a submitted framework was reviewed (super_admin, compliance_training)
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ frameworkRequest }" }
 */
router.get("/competencies", ...only(...CONTENT_ROLES), listCompetencies);
router.post("/competencies", ...managers, validateBody(createCompetencySchema), createCompetency);
router.put("/competencies/:competencyId", ...managers, ids("competencyId"), validateBody(updateCompetencySchema), updateCompetency);
router.delete("/competencies/:competencyId", ...superAdmin, ids("competencyId"), deleteCompetency);
router.get("/clinicians/:id/competencies", ...contentOrOwn, ids("id"), getClinicianCompetencies);
router.put("/clinicians/:id/competencies/:competencyId", ...managers, ids("id", "competencyId"), validateBody(clinicianCompetencySchema), setClinicianCompetency);
router.post("/clinicians/:id/competency-framework", ...managers, ids("id"), validateBody(emptyBodySchema), requestFramework);
router.put("/clinicians/:id/competency-framework", ...clinician, ids("id"), validateBody(selfAssessmentSchema), saveSelfAssessment);
router.post("/clinicians/:id/competency-framework/review", ...managers, ids("id"), validateBody(emptyBodySchema), reviewFramework);

/**
 * @openapi
 * /api/v1/training/cppe:
 *   get:
 *     summary: The CPPE progress of the current clinicians, with the figures over all of them
 *     description: >
 *       An ops_manager gets their own staff only. ops_manager and workforce do not get the notes and the exemption reason.
 *       The days used come from Module 08 and from `daysUsedBefore`. While Module 08 does not answer, `daysKnown` is false, the
 *       days are null and `progress` is `not_known`; that never means 0 days. Once it does, a record without
 *       `daysUsedBefore` counts from 0 and has `daysBeforeMissing`. `daysLeft` is what can still be booked. `progress` compares the days used with those
 *       expected by now, spread evenly over the course (provisional). A filter narrows `records`, not `summary`.
 *     tags: [Training]
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [enrolled, exempt, completed, not_enrolled, to_check] } }
 *       - { in: query, name: progress, schema: { type: string, enum: [on_track, behind, not_known] } }
 *       - { in: query, name: maxMonthsRemaining, description: Whole months until the course ends, schema: { type: integer, minimum: 0 } }
 *     responses:
 *       200: { description: "{ records, total, summary }" }
 *       400: { description: A filter is wrong }
 *       403: { description: Role not allowed }
 * /api/v1/training/cppe/settings:
 *   get:
 *     summary: The days and months of CPPE for everybody
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ settings: { maxDays, courseMonths, updatedAt } }" }
 *   put:
 *     summary: Change them (super_admin, compliance_training)
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ settings }" }
 *       400: { description: A number is out of range }
 * /api/v1/training/clinicians/{id}/cppe:
 *   get:
 *     summary: A clinician's CPPE record; a clinician gets their own
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ cppe }" }
 *   put:
 *     summary: Record enrolment, exemption, completion, the start date, days used before, modules or notes (super_admin, compliance_training)
 *     description: A clinician who is exempt cannot be enrolled or completed at the same time.
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ cppe }" }
 *       400: { description: A field is wrong or not known; nothing was saved }
 */
router.get("/cppe", ...status, validateQuery(cppeListQuerySchema), listCppe);
router.get("/cppe/settings", ...status, getCppeSettings);
router.put("/cppe/settings", ...managers, validateBody(cppeSettingsSchema), updateCppeSettings);
router.get("/clinicians/:id/cppe", ...statusOrOwn, ids("id"), getCppe);
router.put("/clinicians/:id/cppe", ...managers, ids("id"), validateBody(updateCppeSchema), updateCppe);

/**
 * @openapi
 * /api/v1/training/mhra-alerts:
 *   get:
 *     summary: The alerts, with how many have acknowledged; a clinician gets those sent to them
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ alerts }" }
 *   post:
 *     summary: Create an alert for every current clinician (super_admin, compliance_training)
 *     description: >
 *       multipart/form-data with `title`, `alertDate` and the document in `file`. Each clinician gets an email; what could
 *       not be sent goes with the daily job. `emailed` is null when the emails could not be prepared.
 *     tags: [Training]
 *     responses:
 *       201: { description: "{ alert, emailed: { sent, failed, noRecipient, postponed } }" }
 * /api/v1/training/mhra-alerts/{alertId}:
 *   put:
 *     summary: Correct the title or the date (super_admin, compliance_training)
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ alert }" }
 *   delete:
 *     summary: Delete an alert with its acknowledgements (super_admin)
 *     tags: [Training]
 *     responses:
 *       200: { description: Deleted }
 * /api/v1/training/mhra-alerts/{alertId}/acknowledgements:
 *   get:
 *     summary: Who has acknowledged and who has not (super_admin, compliance_training)
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ acknowledgements, total }" }
 * /api/v1/training/mhra-alerts/{alertId}/acknowledge:
 *   post:
 *     summary: Acknowledge an alert (clinician); the first time stays on record
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ acknowledgedAt }" }
 * /api/v1/training/mhra-alerts/{alertId}/file-link:
 *   post:
 *     summary: A short-lived link to the document
 *     tags: [Training]
 *     responses:
 *       201: { description: "{ url, expiresInSeconds }" }
 */
router.get("/mhra-alerts", ...contentOrOwn, listAlerts);
router.post("/mhra-alerts", ...managers, uploadComplianceFile, validateBody(createAlertSchema), createAlert);
router.put("/mhra-alerts/:alertId", ...managers, ids("alertId"), validateBody(updateAlertSchema), updateAlert);
router.delete("/mhra-alerts/:alertId", ...superAdmin, ids("alertId"), deleteAlert);
router.get("/mhra-alerts/:alertId/acknowledgements", ...managers, ids("alertId"), listAcknowledgements);
router.post("/mhra-alerts/:alertId/acknowledge", ...clinician, ids("alertId"), validateBody(emptyBodySchema), acknowledgeAlert);
router.post("/mhra-alerts/:alertId/file-link", ...contentOrOwn, ids("alertId"), link, createTrainingFileLink("mhra"));

/**
 * @openapi
 * /api/v1/training/resources:
 *   get:
 *     summary: The resources library with the versions of each file (every role except finance)
 *     tags: [Training]
 *     parameters:
 *       - { in: query, name: category, schema: { type: string } }
 *       - { in: query, name: search, schema: { type: string } }
 *     responses:
 *       200: { description: "{ resources }" }
 *   post:
 *     summary: Add a resource (super_admin, compliance_training)
 *     description: multipart/form-data with `title`, `category` and `file`. Each clinician gets an email, as for an MHRA alert.
 *     tags: [Training]
 *     responses:
 *       201: { description: "{ resource, emailed: { sent, failed, noRecipient, postponed } }" }
 * /api/v1/training/resources/{resourceId}:
 *   put:
 *     summary: Change the title or the category (super_admin, compliance_training)
 *     tags: [Training]
 *     responses:
 *       200: { description: "{ resource }" }
 *   delete:
 *     summary: Delete a resource with its versions (super_admin)
 *     tags: [Training]
 *     responses:
 *       200: { description: Deleted }
 * /api/v1/training/resources/{resourceId}/versions:
 *   post:
 *     summary: Replace the file; the earlier versions stay (super_admin, compliance_training)
 *     tags: [Training]
 *     responses:
 *       201: { description: "{ resource }" }
 * /api/v1/training/resources/{resourceId}/file-link:
 *   post:
 *     summary: A short-lived link to the current file, or to `version`
 *     tags: [Training]
 *     responses:
 *       201: { description: "{ url, expiresInSeconds }" }
 */
const library = only(...LIBRARY_ROLES);
router.get("/resources", ...library, validateQuery(resourceListQuerySchema), listResources);
router.post("/resources", ...managers, uploadComplianceFile, validateBody(createResourceSchema), createResource);
router.put("/resources/:resourceId", ...managers, ids("resourceId"), validateBody(updateResourceSchema), updateResource);
router.delete("/resources/:resourceId", ...superAdmin, ids("resourceId"), deleteResource);
router.post("/resources/:resourceId/versions", ...managers, ids("resourceId"), uploadComplianceFile, validateBody(emptyBodySchema), addResourceVersion);
router.post("/resources/:resourceId/file-link", ...library, ids("resourceId"), link, createTrainingFileLink("resource"));

export default router;
