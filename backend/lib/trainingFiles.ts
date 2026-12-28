/**
 * lib/trainingFiles.ts: the stored files of Module 07: originals, reflections, MHRA documents and resources.
 * The file types and the size limit are those of Module 06 (section 10 pt8). A file is opened through a link
 * (lib/fileLinks.ts), never through /uploads.
 */
import { signLink, readLink } from "./fileLinks.js";
import { uploadedPath } from "./complianceFiles.js";
import { refusal } from "./trainingStore.js";
import { storageService, uploadBufferToStorage } from "../services/storageService.js";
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
export const trainingLink = (link: TrainingFileLink) =>
  ({ url: `/v1/training/files/${signLink(LINK, link, COMPLIANCE_FILE_LINK_SECONDS)}`, expiresInSeconds: COMPLIANCE_FILE_LINK_SECONDS });

export interface StoredFile { file_url: string; file_name: string; storage_path: string; bucket: string }

export const removeFile = (storagePath: string | null | undefined): Promise<void> =>
  storagePath ? storageService.deleteFile(storagePath).catch(() => {}) : Promise.resolve();

/** Stores the uploaded file and saves its record; when the record is refused, the file goes again. */
export async function withStoredFile<T>(file: Express.Multer.File | undefined, save: (stored: StoredFile) => Promise<T>): Promise<T> {
  if (!file) throw refusal(400, "Choose a file");
  const refused = complianceFileRefusal(file.buffer, file.originalname);
  if (refused) throw refusal(400, refused);
  const stored = await uploadBufferToStorage({ buffer: file.buffer, contentType: file.mimetype, fileName: file.originalname, subfolder: TRAINING_FOLDER });
  try {
    return await save({ file_url: stored.fileUrl, file_name: file.originalname, storage_path: stored.path, bucket: stored.bucket });
  } catch (err: any) {
    await removeFile(stored.path);
    if (err.code === "23505") throw refusal(409, "Another version was saved at the same moment. Try again.");
    throw err;
  }
}
