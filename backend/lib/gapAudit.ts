/**
 * Module 05 ROT 13 — booking, cancelling or removing a shift also changes other records: the gap, its own
 * shift, its cover request, and cover that is handed over. Each of them gets its own audit entry, with the
 * values before and after, next to the entry of the shift the user worked on.
 */
import { Request } from "express";
import { query } from "../config/db.js";
import { logAudit } from "../middleware/auditLogger.js";
import Shift from "../models/Shift.js";
import { toDateOnly } from "./dateOnly.js";

type Rows = Map<string, any>;

const KINDS = [
  {
    table: "shifts", entity: "Shift", key: "shift", map: (r: any) => (Shift as any)._mapRow(r),
    ofGaps: `gap_id = ANY($1::uuid[]) OR id IN (SELECT shift_id FROM gaps WHERE id = ANY($1::uuid[]))`,
  },
  { table: "gaps", entity: "Gap", key: "gap", map: (r: any) => ({ ...r, date: toDateOnly(r.date) }), ofGaps: `id = ANY($1::uuid[])` },
  { table: "cover_requests", entity: "CoverRequest", key: "cover_request", map: (r: any) => r, ofGaps: `gap_id = ANY($1::uuid[])` },
];

const read = async (kind: (typeof KINDS)[number], where: string, ids: string[]): Promise<Rows> => {
  const { rows } = await query(`SELECT * FROM ${kind.table} WHERE ${where}`, [ids]);
  return new Map(rows.map((r: any) => [String(r.id), kind.map(r)]));
};

const content = ({ updated_at, ...rest }: any) => JSON.stringify(rest);

/** Logs the cover requests that were raised or changed. Both are by gap, as `CoverRequest.forGaps` gives them. */
export async function logRequestChanges(req: Request | null, before: Rows, after: Rows, by: string): Promise<void> {
  const changed = [...after].filter(([gapId, is]) => !before.has(gapId) || content(before.get(gapId)) !== content(is));
  const log = ([gapId, is]: [string, any]) => {
    const was = before.get(gapId);
    return logAudit(req as any, was ? "UPDATE_COVER_REQUEST" : "CREATE_COVER_REQUEST", "CoverRequest", {
      resourceId: is.id, detail: `Cover request for gap ${gapId} ${was ? "changed" : "raised"} by ${by}`,
      before: was ? { cover_request: was } : null, after: { cover_request: is },
    });
  };
  // Some at a time: the first search of a new rota raises a request for every slot of the next six months.
  for (let i = 0; i < changed.length; i += 5) await Promise.all(changed.slice(i, i + 5).map(log));
}

/** Runs `change` and logs what it did to the records of these gaps. `shiftId` is the shift the caller logs itself. */
export async function auditGapChange<T>(
  req: Request, gapIds: (string | null | undefined)[], shiftId: string | null, change: () => Promise<T>
): Promise<T> {
  const ids = [...new Set(gapIds.filter(Boolean) as string[])];
  if (ids.length === 0) return change();

  const before = await Promise.all(KINDS.map((kind) => read(kind, kind.ofGaps, ids)));
  const result = await change();
  for (const [i, kind] of KINDS.entries()) {
    const after = await read(kind, `id = ANY($1::uuid[])`, [...before[i].keys()]);
    for (const [id, was] of before[i]) {
      if (id === shiftId) continue;
      const is = after.get(id);
      if (is && content(is) === content(was)) continue;
      const action = `${is ? "UPDATE" : "DELETE"}_${kind.key.toUpperCase()}`;
      await logAudit(req as any, action, kind.entity, {
        resourceId: id,
        detail: `${kind.entity} ${id} ${is ? "changed" : "removed"} with ${shiftId ? `shift ${shiftId}` : "the booking of cover"}`,
        before: { [kind.key]: was },
        after: is ? { [kind.key]: is } : null,
      });
    }
  }
  return result;
}
