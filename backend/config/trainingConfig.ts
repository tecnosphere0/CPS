/** config/trainingConfig.ts: what Compliance and Training still has to settle for Module 07, in one place. */

/**
 * TRN 03: the answers that must be there before a monthly form is completed, by their name in `answers`.
 * EMPTY, because the documents do not list the fields of the form. The clinical cases, the one field they name, are
 * always required. The other answers are stored as they are sent.
 */
export const REQUIRED_FORM_ANSWERS: string[] = [];

/** The daily job runs from this hour, UK time, as the one of Module 06 does. */
export const TRAINING_JOB_HOUR = 6;

/** TRN 11: who has a meeting with an absent clinician is told from this hour, UK time. An ESTIMATE in the documents (pt11). */
export const ABSENCE_NOTICE_HOUR = 7;

/** TRN 05: a reflection is overdue on this day, counted from the day the original was shared (decided, section 10 pt6). */
export const REFLECTION_DAYS = 7;
/** TRN 05: the days of the reminders before that. An ESTIMATE in the documents. Once overdue the reminder goes every day. */
export const REFLECTION_REMINDER_DAYS = [3, 6];

/** TRN 06: from this day after an alert was sent, the clinician is reminded daily and Compliance and Training is told once (decided, pt7). */
export const MHRA_DAYS = 7;
/** TRN 06: a clinician who starts later is given the alerts of this many days. PROVISIONAL: the documents do not say it. */
export const MHRA_STARTER_DAYS = 90;

/** TRN 14: a new starter's framework that is not submitted by this day is reported (decided, pt5). */
export const FRAMEWORK_DAYS = 14;

/**
 * How far back the job looks for a missed session, or a new resource, that nobody was told about yet. PROVISIONAL: the
 * documents do not say it. Without a limit an import of last year's tracker would send an email about each old session.
 */
export const MISSED_NOTICE_DAYS = 31;
export const RESOURCE_NOTICE_DAYS = 7;
