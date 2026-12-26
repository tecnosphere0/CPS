/**
 * Shared PostgreSQL JOIN fragments for Supabase (via pg pool / DATABASE_URL).
 * Never fall back to raw UUID in display name columns.
 */

/** Resolved practice/client name — practices + app_records + clients (never UUID) */
export const SQL_PRACTICE_NAME: string = `NULLIF(TRIM(COALESCE(
  p.name,
  pr.data->>'name',
  pr.data->>'practiceName',
  cl.data->>'name',
  cli.name
)), '')`;

/** Clinical system from shift row or linked practice/client */
export const SQL_CLINICAL_SYSTEM = (shiftAlias: string = "s"): string =>
  `NULLIF(TRIM(COALESCE(
    ${shiftAlias}.clinical_system,
    p.clinical_system,
    pr.data->>'clinicalSystem',
    pr.data->>'system',
    cl.data->>'clinicalSystem',
    cli.clinical_system
  )), '')`;

/** Standard joins for shift queries (practice_id column) */
export const SQL_PRACTICE_JOINS = (practiceIdCol: string = "s.practice_id"): string => `
  LEFT JOIN practices p ON p.id::text = ${practiceIdCol}::text
  LEFT JOIN app_records pr ON pr.model IN ('practice', 'Practice') AND pr.id::text = ${practiceIdCol}::text
  LEFT JOIN app_records cl ON cl.model IN ('Client', 'client') AND cl.id::text = ${practiceIdCol}::text
  LEFT JOIN clients cli ON cli.id::text = ${practiceIdCol}::text
`;

/** The name of a rota client, a PCN or a practice, by its id column. */
export const SQL_CLIENT_NAME = (clientIdCol: string): string =>
  `(SELECT NULLIF(TRIM(a.data->>'name'), '') FROM app_records a
     WHERE a.model IN ('client', 'pcn', 'PCN', 'practice', 'Practice') AND a.id = ${clientIdCol} AND a.data ? 'name' LIMIT 1)`;
