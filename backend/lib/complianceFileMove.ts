/**
 * lib/complianceFileMove.ts: moves compliance files that are still in the public store, or on the server's disk, to the
 * private store (CMP 11). Used by scripts/move-compliance-files.ts.
 */
import { query } from "../config/db.js";
import { storageService } from "../services/storageService.js";
import { privateStorage } from "../services/privateStorage.js";
import { COMPLIANCE_FOLDER, storedPathOf } from "./complianceFiles.js";

export interface MoveResult { moved: number; notFound: string[]; failed: string[]; left: string[] }

interface FileToMove { stored: string; fileName: string; records: Array<{ table: string; id: string }> }

/** The files outside the private store, each once, with every record that points at it. */
export async function filesToMove(): Promise<FileToMove[]> {
  const { rows } = await query(
    `SELECT 'clinician_compliance_docs' AS table, id, file_url, file_name, storage_path FROM clinician_compliance_docs WHERE COALESCE(file_url, '') <> '' AND COALESCE(bucket, '') NOT LIKE 'private-%'
     UNION ALL
     SELECT 'compliance_certificates', id, file_url, file_name, storage_path FROM compliance_certificates WHERE COALESCE(file_url, '') <> '' AND COALESCE(bucket, '') NOT LIKE 'private-%'
     ORDER BY 1, 2`);
  const files = new Map<string, FileToMove>();
  for (const r of rows) {
    const stored = storedPathOf({ storagePath: r.storage_path, fileUrl: r.file_url });
    const file: FileToMove = files.get(stored) ?? { stored, fileName: r.file_name || stored.split(/[?#]/)[0].split("/").pop()!, records: [] };
    file.records.push({ table: r.table, id: r.id });
    files.set(stored, file);
  }
  return [...files.values()];
}

/** Copies each file, points its records at the copy, and only then deletes the original. Can be run again. */
export async function moveFiles(): Promise<MoveResult> {
  const target = privateStorage();
  if (target.driver === "local") throw new Error("Set PRIVATE_STORAGE_DRIVER to blob or s3 first");
  const result: MoveResult = { moved: 0, notFound: [], failed: [], left: [] };
  for (const { stored, fileName, records } of await filesToMove()) {
    const name = records.map((r) => `${r.table} ${r.id}`).join(", "); // never the address: it opens the file
    try {
      const content = await storageService.readFile(stored);
      if (!content) { result.notFound.push(name); continue; }
      const copy = await target.uploadBuffer(content, fileName, undefined, COMPLIANCE_FOLDER);
      if (!(await target.readFile(copy.storedPath))?.equals(content)) throw new Error("the copy is not the same");
      for (const { table, id } of records) {
        await query(`UPDATE ${table} SET file_url = $2, storage_path = $3, bucket = $4, updated_at = now() WHERE id = $1`, [id, copy.fileUrl, copy.storedPath, target.bucket]);
      }
      result.moved++;
      await storageService.deleteFile(stored).catch(() => result.left.push(name));
    } catch (err: any) {
      console.error(`[compliance] ${name} could not be moved: ${err.message}`);
      result.failed.push(name);
    }
  }
  return result;
}
