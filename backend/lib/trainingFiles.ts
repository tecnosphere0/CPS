/**
 * lib/trainingFiles.ts: the stored files of Module 07: originals, reflections, MHRA documents and resources.
 * The file types and the size limit are those of Module 06 (section 10 pt8). A file is opened through a link
 * (lib/fileLinks.ts), never through /uploads. They are in the private store of Module 06 (services/privateStorage.ts):
 * the address of a file opens nothing, and without that store an upload is refused.
 */
import { signLink, readLink } from "./fileLinks.js";
import { storeOf, uploadedPath } from "./complianceFiles.js";
import { refusal } from "./trainingStore.js";
import { privateStorage } from "../services/privateStorage.js";
import { complianceFileRefusal } from "../middleware/upload.js";
import { COMPLIANCE_FILE_LINK_SECONDS } from "../config/clinicianConfig.js";

/** Its own folder, which /uploads never serves. */
export const TRAINING_FOLDER = "training";
export const isTrainingFile = (fullPath: string): boolean => uploadedPath(fullPath).split("/")[0].toLowerCase() === TRAINING_FOLDER;

export type TrainingFileKind = "original" | "reflection" | "mhra" | "resource";
export interface TrainingFileLink {
  userId: string;
  kind: TrainingFileKind;
  /** The session, the MHRA alert or the resource. */
  id: string;
  documentId?: string;
  version?: number;
  download?: boolean;
}

const LINK = "training-file-link";
export const readTrainingLink = (token: string): TrainingFileLink | null => readLink<TrainingFileLink>(LINK, token);
export const trainingLink = (link: TrainingFileLink, fileName: string) =>
  ({ fileName, url: `/v1/training/files/${signLink(LINK, link, COMPLIANCE_FILE_LINK_SECONDS)}`, expiresInSeconds: COMPLIANCE_FILE_LINK_SECONDS });

export interface StoredFile { file_url: string; file_name: string; storage_path: string; bucket: string }

type Kept = Pick<StoredFile, "storage_path" | "bucket">;
export const readTrainingFile = (file: Kept): Promise<Buffer | null> => storeOf(file).readFile(file.storage_path);
/** The record is gone already, so a store that cannot be reached is only reported. */
export async function removeFile(file: { storage_path?: string | null; bucket?: string | null }): Promise<void> {
  try {
    if (file.storage_path) await storeOf(file).deleteFile(file.storage_path);
  } catch (err: any) {
    console.error("[training] a stored file could not be deleted:", err.message);
  }
}

/** Stores the uploaded file and saves its record; when the record is refused, the file goes again. */
export async function withStoredFile<T>(file: Express.Multer.File | undefined, save: (stored: StoredFile) => Promise<T>): Promise<T> {
  if (!file) throw refusal(400, "Choose a file");
  const refused = complianceFileRefusal(file.buffer, file.originalname);
  if (refused) throw refusal(400, refused);
  const store = privateStorage();
  const { fileUrl, storedPath } = await store.uploadBuffer(file.buffer, file.originalname, file.mimetype, TRAINING_FOLDER);
  const stored: StoredFile = { file_url: fileUrl, file_name: file.originalname, storage_path: storedPath, bucket: store.bucket };
  try {
    return await save(stored);
  } catch (err: any) {
    await removeFile(stored);
    if (err.code === "23505") throw refusal(409, "Another version was saved at the same moment. Try again.");
    throw err;
  }
}
