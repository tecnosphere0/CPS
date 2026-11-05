import { apiClient } from "../services/api/client";

export interface UploadResult {
  publicUrl: string;
  path: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
}

/**
 * Upload a single file to local disk storage via Express backend
 */
export async function uploadFileToStorage(file: File): Promise<UploadResult> {
  if (!file) throw new Error("No file provided");

  const formData = new FormData();
  formData.append("file", file);

  const response = await apiClient.post("/upload", formData, {
    headers: { "Content-Type": "multipart/form-data" },
  });

  return response.data.data;
}

/**
 * Upload multiple files to local disk storage via Express backend
 */
export async function uploadFilesToStorage(files: File[]): Promise<UploadResult[]> {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error("No files provided");
  }

  const formData = new FormData();
  files.forEach((file) => formData.append("files", file));

  const response = await apiClient.post("/upload/multiple", formData, {
    headers: { "Content-Type": "multipart/form-data" },
  });

  return response.data.data;
}

// Drop-in replacement aliases
export const uploadFileToSupabase = uploadFileToStorage;
export const uploadFilesToSupabase = uploadFilesToStorage;

export default uploadFileToStorage;
