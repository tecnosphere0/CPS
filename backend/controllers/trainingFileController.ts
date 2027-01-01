/**
 * controllers/trainingFileController.ts: opening a file of Module 07 (TRN 12), in two steps as in Module 06: a link
 * is asked for, then opened. Both steps check that this user may open this file, and what holds supervision
 * content is written to the access log before it is sent.
 */
import { Request, RequestHandler } from "express";
import { logAudit } from "../middleware/auditLogger.js";
import { sendFile } from "../lib/fileLinks.js";
import { resolveClinicianIdForUser } from "../lib/clinicianLink.js";
import { maySeeContent, roleOf, userIdOf } from "../lib/trainingAccess.js";
import { handle, readOne, refusal } from "../lib/trainingStore.js";
import { logOpening, reflectionOf, sessionFor } from "../lib/supervisions.js";
import { readTrainingFile, readTrainingLink, trainingLink, type TrainingFileKind, type TrainingFileLink } from "../lib/trainingFiles.js";

type Wanted = Pick<TrainingFileLink, "kind" | "id" | "documentId" | "version">;
interface Openable { file: { storage_path: string; bucket: string }; fileName: string; session?: any; item?: "original" | "reflection" }

/** The file, once this user is allowed to open it. The role was checked by the route or, for a link, when it was made. */
async function openable(req: Request, { kind, id, documentId, version }: Wanted): Promise<Openable> {
  const user = (req as any).user;
  const isClinician = roleOf(user) === "clinician";
  const missing = () => refusal(404, "There is no file on record");
  if (kind === "original" || kind === "reflection") {
    if (!maySeeContent(user)) throw refusal(403, "Access denied: this role cannot open supervision documents");
    const session = await sessionFor(req, id);
    if (kind === "reflection") {
      const { fileName } = reflectionOf(session, user);
      if (!fileName) throw missing();
      return { file: { storage_path: session.reflection_storage_path, bucket: session.reflection_bucket }, fileName, session, item: "reflection" };
    }
    const doc = await readOne("supervision_documents", "t.id = $1 AND t.supervision_id = $2", [documentId, id]);
    if (!doc || (isClinician && doc.archived_at)) throw missing();
    return { file: doc, fileName: doc.file_name, session, item: "original" };
  }
  if (kind === "mhra") {
    const row = await readOne("mhra_alerts", "t.id = $1", [id]);
    const sent = !isClinician || await readOne("mhra_acknowledgements", "t.alert_id = $1 AND t.clinician_id = $2", [id, await resolveClinicianIdForUser(user)]);
    if (!row?.storage_path || !sent) throw missing();
    return { file: row, fileName: row.file_name };
  }
  const row = await readOne("resource_versions",
    "t.resource_id = $1 AND t.version = COALESCE($2::int, (SELECT max(version) FROM resource_versions WHERE resource_id = $1))", [id, version ?? null]);
  if (!row) throw missing();
  return { file: row, fileName: row.file_name };
}

/** POST .../file-link: the address the file can be opened at, for this user, for a short time. */
export const createTrainingFileLink = (kind: TrainingFileKind): RequestHandler =>
  handle(async (req, res) => {
    const { sessionId, documentId, alertId, resourceId } = req.params as Record<string, string>;
    const wanted: Wanted = { kind, id: sessionId ?? alertId ?? resourceId, documentId, version: req.body.version };
    const { fileName } = await openable(req, wanted);
    res.status(201).json(trainingLink({ ...wanted, userId: userIdOf((req as any).user), download: req.body.download }, fileName));
  });

/** GET /files/:token */
export const openTrainingFile = handle(async (req, res) => {
  const link = readTrainingLink(String(req.params.token));
  const userId = userIdOf((req as any).user);
  // A link that is genuine and someone else's was passed on, or taken (as for the files of Module 06).
  if (link && link.userId !== userId) {
    await logAudit(req as any, "ACCESS_DENIED", "Training", {
      resourceId: link.documentId ?? link.id, status: "forbidden",
      detail: "Access denied to a training file: the link was made for another user", before: { linkMadeFor: link.userId },
    });
  }
  if (!link || link.userId !== userId) {
    return res.status(403).json({ code: "LINK_EXPIRED", message: "This link has expired. Open the file again." });
  }
  const { file: kept, fileName, session, item } = await openable(req, link);
  const file = await readTrainingFile(kept);
  if (!file) throw refusal(404, "File not found");
  if (session) await logOpening(req, session, [item!], { documentId: link.documentId, download: link.download });
  sendFile(res, file, fileName, link.download);
});
