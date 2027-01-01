import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import { detectFileSignature, FileValidationError } from "../middleware/upload.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Base directory for local disk storage (backend/uploads)
export const UPLOADS_DIR = path.resolve(__dirname, "../uploads");

// Ensure directory exists
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

export interface StorageUploadResult {
  fileUrl: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  storedPath: string;
}

export interface UploadOptions {
  buffer: Buffer;
  contentType?: string;
  fileName: string;
  /** Folder under the storage root. */
  subfolder?: string;
}

export interface UploadResult {
  bucket: string;
  path: string;
  publicUrl: string;
  fileUrl: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
}

export interface IStorageService {
  uploadBuffer(buffer: Buffer, originalName: string, mimeType?: string, subfolder?: string): Promise<StorageUploadResult>;
  deleteFile(storedPath: string): Promise<void>;
  /** The stored bytes, or null when there is no such file. */
  readFile(storedPath: string): Promise<Buffer | null>;
  getPublicUrl(storedPath: string): string;
  /** Derive the stored key/path from a previously-returned public URL ("" if not derivable). */
  storedPathFromUrl(fileUrl: string): string;
  /** Delete the stored object addressed by a public URL. No-op for a URL that maps to no key. */
  deleteByUrl(fileUrl: string): Promise<void>;
}

/**
 * Local Disk Storage Provider
 * Implements IStorageService to store files locally under backend/uploads.
 * Designed so it can be swapped to AWS S3, Cloudflare R2, or Azure Blob Storage later.
 */
class LocalDiskStorageService implements IStorageService {
  private baseDir: string;
  private baseUrl: string;

  constructor() {
    this.baseDir = UPLOADS_DIR;
    // Base URL for serving uploaded files (configurable via CLIENT_URL or API base)
    const port = process.env.PORT || 5000;
    this.baseUrl = process.env.STORAGE_BASE_URL || `http://localhost:${port}/uploads`;
  }

  async uploadBuffer(
    buffer: Buffer,
    originalName: string,
    mimeType: string = "application/octet-stream",
    subfolder: string = ""
  ): Promise<StorageUploadResult> {
    const detected = detectFileSignature(buffer, originalName);
    if (!detected) {
      throw new FileValidationError("File content does not match allowed types (pdf, png, jpg, docx, xlsx, csv, txt) or contains prohibited content.");
    }

    // Strip any directory traversal components from subfolder (AUTH 14)
    const safeSubfolder = subfolder ? path.normalize(subfolder).replace(/^(\.\.[\/\\])+/, "").replace(/\.\./g, "") : "";
    const targetDir = safeSubfolder ? path.join(this.baseDir, safeSubfolder) : this.baseDir;
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    // Derive stored filename extension strictly from detected file signature (AUTH 14 / Review N2)
    const ext = detected.ext;
    // Random server-generated stored name (AUTH 14: never user-supplied name or path)
    const randomHex = crypto.randomBytes(16).toString("hex");
    const uniqueName = `${Date.now()}-${randomHex}${ext}`;
    const fullPath = path.join(targetDir, uniqueName);

    try {
      await fs.promises.writeFile(fullPath, buffer);
    } catch (err) {
      try {
        if (fs.existsSync(fullPath)) {
          await fs.promises.unlink(fullPath);
        }
      } catch (_) {}
      throw err;
    }

    const relativePath = safeSubfolder ? `${safeSubfolder}/${uniqueName}` : uniqueName;
    const fileUrl = `${this.baseUrl}/${relativePath.replace(/\\/g, "/")}`;

    return {
      fileUrl,
      fileName: uniqueName,
      mimeType: detected.mime,
      fileSize: buffer.length,
      storedPath: relativePath,
    };
  }

  async deleteFile(storedPath: string): Promise<void> {
    const fullPath = path.join(this.baseDir, storedPath);
    if (fs.existsSync(fullPath)) {
      await fs.promises.unlink(fullPath);
    }
  }

  async readFile(storedPath: string): Promise<Buffer | null> {
    const fullPath = path.resolve(this.baseDir, storedPath);
    if (!storedPath || !fullPath.startsWith(this.baseDir + path.sep)) return null;
    try {
      return await fs.promises.readFile(fullPath);
    } catch (err: any) {
      if (err.code === "ENOENT" || err.code === "EISDIR") return null;
      throw err;
    }
  }

  getPublicUrl(storedPath: string): string {
    return `${this.baseUrl}/${storedPath.replace(/\\/g, "/")}`;
  }

  /**
   * Recover the stored key/path from a public URL this service produced.
   * Matches the serving mount ("/uploads/") or the configured base URL.
   */
  storedPathFromUrl(fileUrl: string): string {
    if (!fileUrl || typeof fileUrl !== "string") return "";
    const marker = "/uploads/";
    const idx = fileUrl.lastIndexOf(marker);
    if (idx >= 0) return decodeURIComponent(fileUrl.slice(idx + marker.length));
    if (fileUrl.startsWith(this.baseUrl + "/")) {
      return decodeURIComponent(fileUrl.slice(this.baseUrl.length + 1));
    }
    return "";
  }

  async deleteByUrl(fileUrl: string): Promise<void> {
    const key = this.storedPathFromUrl(fileUrl);
    if (!key) return; // URL maps to no local key — nothing to delete
    await this.deleteFile(key);
  }
}

/**
 * Object-store provider (Vercel Blob by default, or S3) for serverless, where there is no
 * persistent local disk. Selected by STORAGE_DRIVER; the SDK is lazy-loaded so local/default
 * installs need neither the SDK nor its env. File-signature validation is preserved.
 *
 * What it stores is PUBLIC to whoever has the address. Files with personal data go to services/privateStorage.ts.
 *
 * NOTE (genuine limit): the serverless function body is ~4.5MB; our COMPLIANCE_MAX_FILE_MB=25.
 * Files above the body limit need a direct-to-blob (presigned/client) upload — see DEPLOYMENT.md.
 */
class ObjectStoreStorageService implements IStorageService {
  constructor(private driver: string) {}

  async uploadBuffer(buffer: Buffer, originalName: string, mimeType = "application/octet-stream", subfolder = ""): Promise<StorageUploadResult> {
    const detected = detectFileSignature(buffer, originalName);
    if (!detected) {
      throw new FileValidationError("File content does not match allowed types or contains prohibited content.");
    }
    const key = `${subfolder ? subfolder.replace(/^\/+|\/+$/g, "") + "/" : ""}${Date.now()}-${crypto.randomBytes(16).toString("hex")}${detected.ext}`;
    // @ts-ignore — optional dependency, present only when the blob driver is used on Vercel
    const { put } = await import("@vercel/blob");
    const res: any = await put(key, buffer, { access: "public", contentType: mimeType, addRandomSuffix: false });
    return { storedPath: res.url, fileUrl: res.url, fileName: path.basename(originalName), mimeType, fileSize: buffer.length } as StorageUploadResult;
  }
  async deleteFile(storedPath: string): Promise<void> {
    if (!storedPath) return;
    // @ts-ignore
    const { del } = await import("@vercel/blob");
    await del(storedPath);
  }
  async readFile(storedPath: string): Promise<Buffer | null> {
    if (!isInternallyStoredUrl(storedPath)) return null; // only ever fetch from our own store
    const res = await fetch(storedPath);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Object store answered ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
  getPublicUrl(storedPath: string): string { return storedPath; } // blob urls are absolute
  storedPathFromUrl(fileUrl: string): string { return fileUrl || ""; }
  async deleteByUrl(fileUrl: string): Promise<void> { if (fileUrl) await this.deleteFile(fileUrl); }
}

/** Pick the storage driver by env — object store on Vercel, local disk everywhere else. */
function createStorageService(): IStorageService {
  const driver = String(process.env.STORAGE_DRIVER || "local").toLowerCase();
  if (driver === "blob" || driver === "vercel-blob" || driver === "s3") {
    return new ObjectStoreStorageService(driver);
  }
  return new LocalDiskStorageService();
}

// Singleton storage service instance (driver selected by STORAGE_DRIVER; default = local disk)
export const storageService: IStorageService = createStorageService();

let ownDisk: IStorageService | null = null;
/** The server's own disk, whatever STORAGE_DRIVER says. */
export const localDiskStorage = (): IStorageService =>
  storageService instanceof LocalDiskStorageService ? storageService : (ownDisk ??= new LocalDiskStorageService());

// Drop-in replacement for legacy uploadBufferToStorage
export async function uploadBufferToStorage(
  optionsOrBuffer: UploadOptions | Buffer,
  fileName?: string,
  mimeType?: string
): Promise<UploadResult> {
  let buf: Buffer;
  let name: string;
  let type: string;
  let subfolder = "";

  if (Buffer.isBuffer(optionsOrBuffer)) {
    buf = optionsOrBuffer;
    name = fileName || "upload.bin";
    type = mimeType || "application/octet-stream";
  } else {
    buf = optionsOrBuffer.buffer;
    name = optionsOrBuffer.fileName || "upload.bin";
    type = optionsOrBuffer.contentType || "application/octet-stream";
    subfolder = optionsOrBuffer.subfolder || "";
  }

  const result = await storageService.uploadBuffer(buf, name, type, subfolder);
  return {
    bucket: "uploads",
    path: result.storedPath,
    publicUrl: result.fileUrl,
    fileUrl: result.fileUrl,
    fileName: result.fileName,
    mimeType: result.mimeType,
    fileSize: result.fileSize,
  };
}

/**
 * F3/F4 (review) — guard against an arbitrary external fileUrl being recorded as an
 * uploaded document. A recorded fileUrl is internal ONLY when it resolves under a base
 * we control:
 *  - local disk driver: our own /uploads mount (STORAGE_BASE_URL or http://localhost:PORT/uploads);
 *  - object-store driver: the explicitly CONFIGURED store base (BLOB_PUBLIC_BASE_URL / STORAGE_BASE_URL).
 *
 * F4 hardening:
 *  - Object store accepts ONLY the configured base. A bare host-suffix check
 *    (…amazonaws.com / …blob.vercel-storage.com) would accept an ATTACKER-controlled
 *    bucket, so with no configured base we cannot verify provenance and reject.
 *  - URLs are normalised with the WHATWG URL parser before the prefix check so a path
 *    traversal (…/uploads/../../etc/passwd) collapses and is rejected; any residual
 *    encoded ".." is rejected too.
 * Any other (arbitrary/external/traversal) URL returns false and must be rejected by callers.
 */
export function isInternallyStoredUrl(fileUrl: unknown): boolean {
  if (typeof fileUrl !== "string" || !fileUrl.trim()) return false;
  const url = fileUrl.trim();
  const driver = String(process.env.STORAGE_DRIVER || "local").toLowerCase();

  // True only when `candidate` resolves under `base` (origin + normalised path), with no traversal.
  const isUnderBase = (candidate: string, base: string): boolean => {
    const normBase = String(base || "").trim().replace(/\/+$/, "");
    if (!normBase) return false; // no configured base → provenance cannot be verified
    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      return false;
    }
    // origin + pathname drops query/hash and collapses ".." path segments (WHATWG normalisation).
    const canonical = parsed.origin + parsed.pathname;
    if (!canonical.startsWith(normBase + "/")) return false;
    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(parsed.pathname);
    } catch {
      return false;
    }
    if (decodedPath.includes("..")) return false; // defuse percent-encoded traversal
    return true;
  };

  if (driver === "blob" || driver === "vercel-blob" || driver === "s3") {
    const base = String(process.env.BLOB_PUBLIC_BASE_URL || process.env.STORAGE_BASE_URL || "");
    return isUnderBase(url, base);
  }

  // Local disk driver: accept ONLY our own uploads base, normalised (rejects path traversal).
  const port = process.env.PORT || 5000;
  const localBase = String(process.env.STORAGE_BASE_URL || `http://localhost:${port}/uploads`);
  return isUnderBase(url, localBase);
}

export default storageService;
