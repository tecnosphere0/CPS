/**
 * controllers/resourceController.ts: the resources library (TRN 07): SOPs, clinical guides and training materials
 * in categories. Replacing a file adds a version; the earlier ones stay. A new resource is emailed to every clinician.
 */
import { query } from "../config/db.js";
import { userIdOf } from "../lib/trainingAccess.js";
import { auditChange, changeOne, deleteOne, handle, now, refusal, toApi } from "../lib/trainingStore.js";
import { removeFile, withStoredFile, type StoredFile } from "../lib/trainingFiles.js";
import { sendAtOnce } from "../lib/trainingNotices.js";

/** The resource with its versions, the current one first. */
const SELECT = `
  SELECT to_jsonb(r) || jsonb_build_object('versions', (
           SELECT COALESCE(jsonb_agg(jsonb_build_object('version', v.version, 'fileName', v.file_name, 'uploadedAt', v.uploaded_at, 'uploadedByName', u.full_name) ORDER BY v.version DESC), '[]')
             FROM resource_versions v LEFT JOIN users u ON u.id = v.uploaded_by WHERE v.resource_id = r.id)) AS row
    FROM resources r`;
const resourceReply = async (id: string) => toApi((await query(`${SELECT} WHERE r.id = $1`, [id])).rows[0].row);

export const listResources = handle(async (req, res) => {
  const { category, search } = req.query as Record<string, string | undefined>;
  const { rows } = await query(
    `${SELECT} WHERE ($1::text IS NULL OR lower(r.category) = lower($1)) AND ($2::text IS NULL OR strpos(lower(r.title), lower($2)) > 0)
      ORDER BY lower(r.category), lower(r.title), r.id`, [category || null, search || null]);
  res.json({ resources: rows.map((r: any) => toApi(r.row)) });
});

const fileValues = (file: StoredFile, req: any) => [file.file_url, file.file_name, file.storage_path, file.bucket, userIdOf(req.user)];

export const createResource = handle(async (req, res) => {
  const { title, category } = req.body;
  const row = await withStoredFile(req.file, async (file) => (await query(
    `WITH resource AS (INSERT INTO resources (title, category) VALUES ($1, $2) RETURNING *),
     file AS (INSERT INTO resource_versions (resource_id, file_url, file_name, storage_path, bucket, uploaded_by) SELECT resource.id, $3, $4, $5, $6, $7::uuid FROM resource RETURNING *)
     SELECT to_jsonb(resource) || jsonb_build_object('version', file.version, 'file_name', file.file_name) AS row FROM resource, file`,
    [title, category, ...fileValues(file, req)])).rows[0].row);
  await auditChange(req, "CREATE_RESOURCE", "Resource", { id: row.id, detail: `Resource "${title}" added`, after: row });
  res.status(201).json({ resource: await resourceReply(row.id), emailed: await sendAtOnce("new_resource") });
});

export const updateResource = handle(async (req, res) => {
  const { title, category } = req.body;
  const changed = await changeOne({
    table: "resources", where: "t.id = $1", params: [req.params.resourceId],
    set: { ...(title !== undefined && { title }), ...(category !== undefined && { category }), updated_at: now() },
  });
  if (!changed) throw refusal(404, "Resource not found");
  await auditChange(req, "UPDATE_RESOURCE", "Resource", { id: changed.after.id, detail: `Resource "${changed.after.title}" changed`, ...changed });
  res.json({ resource: await resourceReply(changed.after.id) });
});

/** POST /resources/:resourceId/versions */
export const addResourceVersion = handle(async (req, res) => {
  const id = String(req.params.resourceId);
  const { before, after } = await withStoredFile(req.file, async (file) => {
    const { rows } = await query(
      `WITH earlier AS (SELECT v.version, v.file_name FROM resource_versions v WHERE v.resource_id = $1 ORDER BY v.version DESC LIMIT 1),
       file AS (
         INSERT INTO resource_versions (resource_id, version, file_url, file_name, storage_path, bucket, uploaded_by)
         SELECT r.id, COALESCE((SELECT version FROM earlier), 0) + 1, $2, $3, $4, $5, $6::uuid FROM resources r WHERE r.id = $1 RETURNING *),
       touched AS (UPDATE resources r SET updated_at = now() FROM file WHERE r.id = file.resource_id)
       SELECT (SELECT to_jsonb(earlier) FROM earlier) AS before, to_jsonb(file) AS after FROM file`, [id, ...fileValues(file, req)]);
    if (!rows[0]) throw refusal(404, "Resource not found");
    return rows[0];
  });
  await auditChange(req, "ADD_RESOURCE_VERSION", "Resource", { id, detail: `Resource file replaced: version ${after.version}`, before, after });
  res.status(201).json({ resource: await resourceReply(id) });
});

export const deleteResource = handle(async (req, res) => {
  const id = String(req.params.resourceId);
  const { rows: versions } = await query(`SELECT to_jsonb(v) AS row FROM resource_versions v WHERE resource_id = $1 ORDER BY version`, [id]);
  const row = await deleteOne("resources", id);
  if (!row) throw refusal(404, "Resource not found");
  for (const version of versions) await removeFile(version.row.storage_path);
  await auditChange(req, "DELETE_RESOURCE", "Resource", { id, detail: `Resource "${row.title}" deleted`, before: { ...row, versions: versions.map((v: any) => toApi(v.row)) } });
  res.json({ ok: true });
});
