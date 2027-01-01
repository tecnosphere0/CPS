/**
 * lib/clinicianClients.ts: which clients (PCNs) a clinician works for now: those in their client history that have
 * not ended, and those of their shifts from today on. A practice counts for its PCN.
 */
import { query } from "../config/db.js";

export interface NamedRecord { _id: string; name: string }

/** The clients by person. A person is the clinician record or, on some shifts, its user account: ask for both. */
export async function currentClients(today: string): Promise<Map<string, NamedRecord[]>> {
  const { rows } = await query(
    `WITH placed AS (
       SELECT data->>'clinician' AS person, data->>'pcn' AS client, data->>'practice' AS practice
         FROM app_records
        WHERE model = 'ClinicianClientHistory' AND COALESCE(data->>'status', 'active') = 'active'
          AND COALESCE(NULLIF(left(data->>'endDate', 10), ''), 'none') >= to_char($1::date, 'YYYY-MM-DD')
       UNION
       SELECT clinician_id, client_id, practice_id FROM shifts WHERE date >= $1::date AND clinician_id IS NOT NULL
     )
     SELECT DISTINCT placed.person, c.id, c.data->>'name' AS name
       FROM placed
       LEFT JOIN app_records p ON p.model = 'Practice' AND p.id = placed.practice
       JOIN app_records c ON c.model = 'PCN' AND c.id IN (placed.client, p.data->>'pcn')
      WHERE placed.person IS NOT NULL`,
    [today]
  );
  const byPerson = new Map<string, NamedRecord[]>();
  for (const { person, id, name } of rows) byPerson.set(person, [...(byPerson.get(person) ?? []), { _id: id, name: name || "Unnamed client" }]);
  return byPerson;
}
