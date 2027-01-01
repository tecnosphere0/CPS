/**
 * services/privateStorage.ts: where files with personal data are kept (CMP 11, section 10 pt9). Nobody can read such
 * a file by its address: the server reads it with its own credentials, after the checks in openFile.
 *
 * PRIVATE_STORAGE_DRIVER chooses the store; without it STORAGE_DRIVER does.
 *   local  backend/uploads on a server with a disk of its own; /uploads never serves these files
 *   blob   a Vercel Blob store with private access: PRIVATE_BLOB_READ_WRITE_TOKEN
 *   s3     a private S3 bucket: PRIVATE_S3_BUCKET and AWS_REGION; the credentials come from the AWS default chain
 *
 * A store that is not set up is refused with 503. There is no way from here to a public one.
 */
import crypto from "crypto";
import path from "path";
import { detectFileSignature, FileValidationError } from "../middleware/upload.js";
import { localDiskStorage, type StorageUploadResult } from "./storageService.js";

export interface PrivateStorage {
  driver: "local" | "blob" | "s3";
  /** What a record says about its file, so that one of an earlier store is still read from there. */
  bucket: string;
  uploadBuffer(buffer: Buffer, originalName: string, mimeType?: string, subfolder?: string): Promise<StorageUploadResult>;
  /** The stored bytes, or null when there is no such file. */
  readFile(key: string): Promise<Buffer | null>;
  deleteFile(key: string): Promise<void>;
}

/** Tells the user what is wrong without saying what is missing; the log has the details. */
export class StorageNotConfiguredError extends Error {
  statusCode = 503;
  code = "PRIVATE_STORAGE_NOT_CONFIGURED";
  expose = true;
  constructor(readonly reason: string) {
    super("Files cannot be stored or opened: secure file storage is not set up on this server. Please contact support.");
  }
}

const setting = (name: string): string => String(process.env[name] ?? "").trim();

/** Names come from the server, never from the user; the ending is that of the content. */
function newKey(buffer: Buffer, originalName: string, subfolder: string): { key: string; mime: string } {
  const detected = detectFileSignature(buffer, originalName);
  if (!detected) throw new FileValidationError("File content does not match allowed types or contains prohibited content.");
  const folder = subfolder.split("/").filter((part) => part && part !== "." && part !== "..").join("/");
  return { key: `${folder ? `${folder}/` : ""}${crypto.randomUUID()}${detected.ext}`, mime: detected.mime };
}

const stored = (key: string, originalName: string, mimeType: string, buffer: Buffer): StorageUploadResult =>
  ({ storedPath: key, fileUrl: `private:${key}`, fileName: path.basename(originalName), mimeType, fileSize: buffer.length });

const localStorage: PrivateStorage = {
  driver: "local",
  bucket: "uploads",
  uploadBuffer: (...args) => localDiskStorage().uploadBuffer(...args),
  readFile: (key) => localDiskStorage().readFile(key),
  deleteFile: (key) => localDiskStorage().deleteFile(key),
};

function blobStorage(token: string): PrivateStorage {
  return {
    driver: "blob",
    bucket: "private-blob",
    async uploadBuffer(buffer, originalName, _mimeType, subfolder = "") {
      const { key, mime } = newKey(buffer, originalName, subfolder);
      const { put } = await import("@vercel/blob");
      await put(key, buffer, { access: "private", contentType: mime, addRandomSuffix: false, token });
      return stored(key, originalName, mime, buffer);
    },
    async readFile(key) {
      const { get } = await import("@vercel/blob");
      const found = await get(key, { access: "private", useCache: false, token });
      return found?.stream ? Buffer.from(await new Response(found.stream).arrayBuffer()) : null;
    },
    async deleteFile(key) {
      const { del } = await import("@vercel/blob");
      await del(key, { token });
    },
  };
}

function s3Storage(bucket: string): PrivateStorage {
  const client = async () => {
    const sdk = await import("@aws-sdk/client-s3");
    const endpoint = setting("PRIVATE_S3_ENDPOINT"); // only for a store that speaks S3 and is not AWS
    return { sdk, s3: new sdk.S3Client({ region: setting("AWS_REGION"), ...(endpoint && { endpoint, forcePathStyle: true }) }) };
  };
  return {
    driver: "s3",
    bucket: "private-s3",
    async uploadBuffer(buffer, originalName, _mimeType, subfolder = "") {
      const { key, mime } = newKey(buffer, originalName, subfolder);
      const { sdk, s3 } = await client();
      await s3.send(new sdk.PutObjectCommand({ Bucket: bucket, Key: key, Body: buffer, ContentType: mime, ServerSideEncryption: "AES256" }));
      return stored(key, originalName, mime, buffer);
    },
    async readFile(key) {
      const { sdk, s3 } = await client();
      try {
        const { Body } = await s3.send(new sdk.GetObjectCommand({ Bucket: bucket, Key: key }));
        return Body ? Buffer.from(await Body.transformToByteArray()) : null;
      } catch (err: any) {
        if (err?.name === "NoSuchKey") return null;
        throw err;
      }
    },
    async deleteFile(key) {
      const { sdk, s3 } = await client();
      await s3.send(new sdk.DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
  };
}

/** The store that is set up now. Throws StorageNotConfiguredError when there is none. */
export function privateStorage(): PrivateStorage {
  const driver = (setting("PRIVATE_STORAGE_DRIVER") || setting("STORAGE_DRIVER") || "local").toLowerCase();
  const missing = (reason: string): never => {
    console.error(`[storage] private files are refused: ${reason}`);
    throw new StorageNotConfiguredError(reason);
  };
  switch (driver) {
    case "local":
      return process.env.VERCEL ? missing("Vercel has no disk; set PRIVATE_STORAGE_DRIVER to blob or s3") : localStorage;
    case "blob":
    case "vercel-blob": {
      const token = setting("PRIVATE_BLOB_READ_WRITE_TOKEN");
      // The general store is a public one: its token must never be taken for this.
      if (!token) return missing("PRIVATE_BLOB_READ_WRITE_TOKEN is not set");
      return token === setting("BLOB_READ_WRITE_TOKEN") ? missing("PRIVATE_BLOB_READ_WRITE_TOKEN is the token of the public store") : blobStorage(token);
    }
    case "s3": {
      const bucket = setting("PRIVATE_S3_BUCKET");
      return bucket && setting("AWS_REGION") ? s3Storage(bucket) : missing("PRIVATE_S3_BUCKET or AWS_REGION is not set");
    }
    default:
      return missing(`PRIVATE_STORAGE_DRIVER "${driver}" is not known`);
  }
}

/**
 * What a browser needs to send one file straight to the private store, past the size limit of a request on Vercel:
 * a path chosen here and a token that writes that one file, once. Null when the store takes files only through the API.
 */
export async function directUpload(folder: string, fileName: string, limits: { contentTypes: string[]; maxBytes: number }): Promise<{ pathname: string; clientToken: string } | null> {
  if (privateStorage().driver !== "blob") return null;
  const { generateClientTokenFromReadWriteToken } = await import("@vercel/blob/client");
  const pathname = `${folder}/${crypto.randomUUID()}${path.extname(fileName).toLowerCase()}`;
  const clientToken = await generateClientTokenFromReadWriteToken({
    token: setting("PRIVATE_BLOB_READ_WRITE_TOKEN"), pathname, allowedContentTypes: limits.contentTypes, maximumSizeInBytes: limits.maxBytes,
    addRandomSuffix: false, allowOverwrite: false, validUntil: Date.now() + 10 * 60_000,
  });
  return { pathname, clientToken };
}
