import { query } from "../config/db.js";
import { SERVICE_CODES } from "../config/rotaConfig.js";

const UUID_RE: RegExp =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PracticeMeta {
  id: string;
  name: string | null;
  /** PCN, GP or EA, from the practice record (Module 02). Null until CPS has filled it in. */
  practiceType: string | null;
  clinical_system: string | null;
}

export async function loadPracticeMeta(practiceId: string | null | undefined): Promise<PracticeMeta> {
  const pid = String(practiceId || "").trim();

  const result = await query(
    `SELECT NULLIF(TRIM(COALESCE(
              p.name,
              pr.data->>'name',
              pr.data->>'practiceName',
              cl.data->>'name'
            )), '') AS name,
            pr.data AS practice_data,
            cl.data AS client_data,
            p.id
       FROM (SELECT $1::text AS pid) x
       LEFT JOIN practices p ON p.id::text = x.pid
       LEFT JOIN app_records pr ON pr.model IN ('practice', 'Practice') AND pr.id::text = x.pid
       LEFT JOIN app_records cl ON cl.model IN ('Client', 'client') AND cl.id::text = x.pid`,
    [pid]
  );

  const row = result.rows[0];
  if (!row) return { id: pid, name: null, practiceType: null, clinical_system: null };

  const data: Record<string, any> = { ...(row.client_data || {}), ...(row.practice_data || {}) };
  const type = String(data.practiceType || "").toUpperCase();

  return {
    id: pid,
    name: row.name || null,
    practiceType: (SERVICE_CODES as readonly string[]).includes(type) ? type : null,
    clinical_system:
      data.clinicalSystem || data.clinical_system || data.system || null,
  };
}

const badRequest = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

/**
 * ROT 04 — the coding of a cover booking: project COVER, and the service code of the practice's type (§10 pt5).
 * Codes that are given must follow the rule. A practice without a type yet (CPS still has to fill it in) takes
 * the code that is given, or else `fallback`, the code the slot already had.
 */
export async function coverCoding(
  practiceId: string,
  given: { project_code?: string | null; service_code?: string | null },
  fallback?: string | null
): Promise<{ is_cover: true; project_code: "COVER"; service_code: string; clinical_system: string | null }> {
  if (given.project_code && given.project_code.trim().toUpperCase() !== "COVER") throw badRequest("Cover shifts must use project_code = COVER");
  const { practiceType, clinical_system } = await loadPracticeMeta(practiceId);
  const code = given.service_code || null;
  if (practiceType && code && code !== practiceType) {
    throw badRequest(`Cover at this practice has service code ${practiceType}, its practice type, not ${code}`);
  }
  const service_code = practiceType || code || fallback;
  if (!service_code) throw badRequest("This practice has no practice type (PCN, GP or EA). Set it on the practice record, or choose a service code");
  return { is_cover: true, project_code: "COVER", service_code, clinical_system };
}

export function stripUuidDisplayName(name: string | null | undefined): string | null {
  if (!name) return null;
  const s = String(name).trim();
  if (UUID_RE.test(s)) return null;
  return s;
}
