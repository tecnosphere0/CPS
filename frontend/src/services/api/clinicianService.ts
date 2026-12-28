import apiClient from "./client";
import { AxiosResponse } from "axios";
import { upload as vercelBlobUpload } from "@vercel/blob/client";
import type { BulkDraft } from "../../lib/complianceBulk";
import type { ComplianceFilters } from "../../lib/complianceOverview";

const base = "/clinicians";
/** A clinician's compliance documents (Module 06). */
/** Training and supervision have their own versioned API too (Module 07). */
const training = "/v1/training";
const complianceOf = (id: string | number): string => `/v1/compliance/clinicians/${id}`;

/**
 * Direct-to-Blob uploader injection point.
 *
 * The large-file (serverless > ~4.5MB) path uploads straight to Vercel Blob. The browser
 * SDK (`@vercel/blob/client` `upload`) is only wired once the frontend bundles `@vercel/blob`
 * on Vercel — until then this stays null and every upload uses the multipart path, so local/dev
 * is completely unchanged. See backend/DEPLOYMENT.md ("Frontend remainder").
 */
type BlobUploadFn = (pathname: string, file: File, opts: Record<string, unknown>) => Promise<{ url: string }>;
let _blobUpload: BlobUploadFn | null = null;
export const setBlobUploader = (fn: BlobUploadFn | null): void => { _blobUpload = fn; };

/**
 * Bind the real Vercel Blob browser client-upload as the default uploader.
 * `upload()` runs the client→Blob handshake against the backend token endpoint
 * (handleUploadUrl) and returns the public blob URL. Bound at module load; unit tests
 * override it via setBlobUploader().
 *
 * DATA-PROTECTION: Vercel Blob client-upload issues PUBLIC (unguessable) URLs. Compliance
 * docs hold sensitive PII (passport, DBS) — public-blob access needs CPS confirmation
 * (§10 pt15 / AUTH 13). If signed/private access is required, use the S3 driver instead.
 * See backend/DEPLOYMENT.md.
 */
export const bindDefaultBlobUploader = (): void => {
  setBlobUploader(async (pathname, file, opts) => {
    const res = await vercelBlobUpload(pathname, file, { access: "public", ...(opts as any) });
    return { url: (res as { url: string }).url };
  });
};
bindDefaultBlobUploader();

/**
 * Sends a compliance file straight to the object store when the backend has one. Returns its address, or null
 * when the file must go in the request itself.
 */
const sendToObjectStore = async (id: string | number, docId: string | number | null, file: File): Promise<string | null> => {
  // 1) Ask the backend whether direct-to-blob is enabled (also validates type/size).
  let blobMode = false;
  try {
    const pre = await apiClient.post(`${complianceOf(id)}/documents/blob-upload-token`, {
      contentType: file.type, size: file.size, pathname: file.name,
    });
    blobMode = (pre as AxiosResponse)?.data?.mode === "blob";
  } catch {
    blobMode = false; // 409 (not enabled) or any precheck error → multipart fallback
  }
  if (!blobMode || !_blobUpload) return null;

  // 2) Blob mode + a wired uploader → upload straight to Blob.
  try {
    const result = await _blobUpload(file.name, file, {
      access: "public",
      contentType: file.type,
      handleUploadUrl: `${apiClient.defaults.baseURL || ""}${complianceOf(id)}/documents/blob-upload-token`,
      clientPayload: JSON.stringify({ docId: docId ?? null }),
    });
    return result.url;
  } catch {
    return null; // multipart, so an upload never silently breaks
  }
};

/** Sends a compliance file, with its address or the file itself in the request that `send` makes to record it. */
const sendComplianceFile = async (
  id: string | number, docId: string | number | null, file: File, meta: Record<string, unknown>,
  send: (body: FormData | Record<string, unknown>) => Promise<AxiosResponse>
): Promise<AxiosResponse> => {
  const fileUrl = await sendToObjectStore(id, docId, file);
  if (fileUrl) return send({ ...meta, fileUrl, fileName: file.name });

  // Default path (local/dev, small files, any fallback): existing multipart upload.
  const fd = new FormData();
  fd.append("file", file);
  Object.entries(meta).forEach(([k, v]) => { if (v !== undefined && v !== null) fd.append(k, String(v)); });
  return send(fd);
};

/** Files of a bulk upload that are in the object store already, so that a corrected upload does not send them again. */
const inObjectStore = new WeakMap<File, string>();

const bulkRows = (drafts: BulkDraft[]) => drafts.map(({ file, clinicianId, catalogueId, certificateName, expiryDate }) =>
  ({ clinicianId, catalogueId, certificateName, expiryDate: expiryDate || null, fileName: file.name, size: file.size }));

/** Opens a file in a new tab, through a link that is made for this user and works for a short time. */
async function openThroughLink(linkUrl: string): Promise<void> {
  // The tab is opened by the click itself; after the request a browser would block it as a pop-up.
  const tab = window.open("", "_blank");
  if (tab) tab.opener = null;
  try {
    const { data } = await apiClient.post(linkUrl, {});
    const url = `${apiClient.defaults.baseURL || ""}${data.url}`;
    if (tab) tab.location.href = url;
    else window.location.assign(url);
  } catch (err) {
    tab?.close();
    throw err;
  }
}

export const clinicianService = {
  /* ── Step 5: availability / cover search / access / combined leave ── */
  setAvailability: (id: string | number, availability: Record<string, unknown>): Promise<AxiosResponse> =>
    apiClient.put(`${base}/${id}/availability`, { availability }),
  coverSearch: (params: Record<string, unknown> = {}): Promise<AxiosResponse> =>
    apiClient.get(`${base}/cover-search`, { params }),
  getEntityAccess: (entityType: string, entityId: string): Promise<AxiosResponse> =>
    apiClient.get(`${base}/access/${entityType}/${entityId}`),
  getCombinedLeaveBalance: (entityType: string, entityId: string): Promise<AxiosResponse> =>
    apiClient.get(`${base}/leave-balance/combined/${entityType}/${entityId}`),

  /* ── Clinicians ─────────────────────────────────────── */
  getAll:    (params: Record<string, unknown> = {}): Promise<AxiosResponse> => apiClient.get(base, { params }),
  getById:   (id: string | number): Promise<AxiosResponse>          => apiClient.get(`${base}/${id}`),
  create:    (data: Record<string, unknown>): Promise<AxiosResponse>        => apiClient.post(base, data),
  update:    (id: string | number, data: Record<string, unknown>): Promise<AxiosResponse>    => apiClient.put(`${base}/${id}`, data),
  linkUser:  (id: string | number, userId?: string | number | null): Promise<AxiosResponse>  => apiClient.patch(`${base}/${id}/link-user`, { userId: userId || null }),
  delete:    (id: string | number): Promise<AxiosResponse>          => apiClient.delete(`${base}/${id}`),

  /* ── Global restrict flag ───────────────────────────── */
  restrict:   (id: string | number, reason: string): Promise<AxiosResponse> => apiClient.patch(`${base}/${id}/restrict`,   { reason }),
  unrestrict: (id: string | number): Promise<AxiosResponse>         => apiClient.patch(`${base}/${id}/unrestrict`),

  /* ── Tab 3 — Compliance docs (legacy flat list) ─────── */
  getCompliance: (id: string | number): Promise<AxiosResponse> => apiClient.get(`${complianceOf(id)}/documents`),

  upsertComplianceDoc: (id: string | number, docId: string | number | null, formData: FormData | Record<string, unknown>): Promise<AxiosResponse> => {
    const isForm = typeof FormData !== "undefined" && formData instanceof FormData;
    return apiClient.patch(
      `${complianceOf(id)}/documents/${docId || "new"}`,
      formData,
      isForm ? { headers: { "Content-Type": "multipart/form-data" } } : undefined
    );
  },

  /* ── Tab 3 — Direct-to-Blob large-file upload (serverless body limit) ──
     Keeps the multipart path for local/dev + small files; uploads straight to
     Blob only when the backend reports blob mode AND a blob uploader is wired. */
  getBlobUploadToken: (id: string | number, payload: Record<string, unknown>): Promise<AxiosResponse> =>
    apiClient.post(`${complianceOf(id)}/documents/blob-upload-token`, payload),

  uploadComplianceDocument: (
    id: string | number, docId: string | number | null, file: File, meta: Record<string, unknown> = {}
  ): Promise<AxiosResponse> =>
    sendComplianceFile(id, docId, file, meta, (body) => clinicianService.upsertComplianceDoc(id, docId, body)),

  /** `expiryDate` confirms or corrects the date; null when the document has none. */
  approveComplianceDoc: (id: string | number, docId: string | number, expiryDate: string | null): Promise<AxiosResponse> =>
    apiClient.post(`${complianceOf(id)}/documents/${docId}/approve`, { expiryDate }),

  rejectComplianceDoc: (id: string | number, docId: string | number, reason: string): Promise<AxiosResponse> =>
    apiClient.post(`${complianceOf(id)}/documents/${docId}/reject`, { reason }),

  /* ── Certificates under a document, such as Mandatory Training (CMP 04) ── */
  getCertificates: (id: string, docId: string): Promise<AxiosResponse> =>
    apiClient.get(`${complianceOf(id)}/documents/${docId}/certificates`),
  uploadCertificate: (id: string, docId: string, certificateId: string | null, file: File, meta: Record<string, unknown>): Promise<AxiosResponse> => {
    const url = `${complianceOf(id)}/documents/${docId}/certificates`;
    return sendComplianceFile(id, docId, file, meta, (body) => {
      const config = body instanceof FormData ? { headers: { "Content-Type": "multipart/form-data" } } : undefined;
      return certificateId ? apiClient.patch(`${url}/${certificateId}`, body, config) : apiClient.post(url, body, config);
    });
  },
  approveCertificate: (id: string, docId: string, certificateId: string, expiryDate: string | null): Promise<AxiosResponse> =>
    apiClient.post(`${complianceOf(id)}/documents/${docId}/certificates/${certificateId}/approve`, { expiryDate }),
  rejectCertificate: (id: string, docId: string, certificateId: string, reason: string): Promise<AxiosResponse> =>
    apiClient.post(`${complianceOf(id)}/documents/${docId}/certificates/${certificateId}/reject`, { reason }),

  /* ── Overview, expiry view and report (CMP 09), and the uploads to review ── */
  getComplianceFilters: (): Promise<AxiosResponse> => apiClient.get("/v1/compliance/filters"),
  getComplianceList: (params: Partial<ComplianceFilters>): Promise<AxiosResponse> => apiClient.get("/v1/compliance/clinicians", { params }),
  getComplianceExpiry: (params: Partial<ComplianceFilters>): Promise<AxiosResponse> => apiClient.get("/v1/compliance/expiry", { params }),
  getComplianceReport: (params: Partial<ComplianceFilters>): Promise<AxiosResponse> => apiClient.get("/v1/compliance/report", { params }),
  getReviewQueue: (params: Partial<ComplianceFilters>): Promise<AxiosResponse> => apiClient.get("/v1/compliance/review-queue", { params }),
  downloadComplianceReport: async (format: "csv" | "pdf", params: Partial<ComplianceFilters>): Promise<void> => {
    const { data } = await apiClient.get("/v1/compliance/report/export", { params: { ...params, format }, responseType: "blob" });
    const url = URL.createObjectURL(data);
    const link = Object.assign(document.createElement("a"), { href: url, download: `compliance-report.${format}` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  /* ── Bulk upload (CMP 03) and the chase list (CMP 12) ── */
  getComplianceChaseList: (): Promise<AxiosResponse> => apiClient.get("/v1/compliance/chase-list"),
  previewBulkUpload: (drafts: BulkDraft[]): Promise<AxiosResponse> =>
    apiClient.post("/v1/compliance/bulk-upload/preview", { documents: bulkRows(drafts) }),
  /** One request saves all rows. The files go with it in the order of the rows, unless all are in the object store. */
  saveBulkUpload: async (drafts: BulkDraft[]): Promise<AxiosResponse> => {
    const url = "/v1/compliance/bulk-upload";
    const documents = bulkRows(drafts);
    const addresses: string[] = [];
    for (const { file, clinicianId } of drafts) {
      const address = inObjectStore.get(file) ?? await sendToObjectStore(clinicianId, null, file);
      if (!address) break;
      inObjectStore.set(file, address);
      addresses.push(address);
    }
    if (addresses.length === drafts.length) return apiClient.post(url, { documents: documents.map((d, i) => ({ ...d, fileUrl: addresses[i] })) });
    const fd = new FormData();
    fd.append("documents", JSON.stringify(documents));
    drafts.forEach(({ file }) => fd.append("files", file));
    return apiClient.post(url, fd, { headers: { "Content-Type": "multipart/form-data" } });
  },

  /** Opens the file of a compliance document or certificate. */
  openComplianceFile: (id: string | number, docId: string | number, certificateId?: string): Promise<void> =>
    openThroughLink(`${complianceOf(id)}/documents/${docId}${certificateId ? `/certificates/${certificateId}` : ""}/file-link`),

  /* ── Tab 3 — Compliance Groups ──────────────────────── */
  getClinicianComplianceGroups: (id: string | number): Promise<AxiosResponse> =>
    apiClient.get(`${complianceOf(id)}/groups`),

  assignComplianceGroups: (id: string | number, groupIds: (string | number)[]): Promise<AxiosResponse> =>
    apiClient.put(`${complianceOf(id)}/groups`, { groupIds }),

  /* ── Tab 4 — Client history ─────────────────────────── */
  getClientHistory: (id: string | number): Promise<AxiosResponse> => apiClient.get(`${base}/${id}/client-history`),
  addClientAssignment: (id: string | number, data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.post(`${base}/${id}/client-history`, data),
  endClientAssignment: (id: string | number, recordId: string | number, data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.put(`${base}/${id}/client-history/${recordId}`, data),

  /* ── Tab 5 — Leave ──────────────────────────────────── */
  getMyLeave:  (): Promise<AxiosResponse>                => apiClient.get(`${base}/me/leave`),
  getLeave:    (id: string | number): Promise<AxiosResponse>              => apiClient.get(`${base}/${id}/leave`),
  updateUserLogin: (id: string | number, email: string): Promise<AxiosResponse>   => apiClient.patch(`${base}/${id}/user-login`, { email }),
  resetUserPassword: (id: string | number): Promise<AxiosResponse>        => apiClient.post(`${base}/${id}/reset-login-password`),
  getProjectMappings: (id: string | number): Promise<AxiosResponse>       => apiClient.get(`${base}/${id}/project-mappings`),
  createProjectMapping: (id: string | number, data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.post(`${base}/${id}/project-mappings`, data),
  updateProjectMapping: (id: string | number, mappingId: string | number, data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.put(`${base}/${id}/project-mappings/${mappingId}`, data),
  deleteProjectMapping: (id: string | number, mappingId: string | number): Promise<AxiosResponse> =>
    apiClient.delete(`${base}/${id}/project-mappings/${mappingId}`),
  addLeave:    (id: string | number, data: Record<string, unknown>): Promise<AxiosResponse>        => apiClient.post(`${base}/${id}/leave`, data),
  updateLeave: (id: string | number, entryId: string | number, d: Record<string, unknown>): Promise<AxiosResponse>  => apiClient.put(`${base}/${id}/leave/${entryId}`, d),
  deleteLeave: (id: string | number, entryId: string | number): Promise<AxiosResponse>     => apiClient.delete(`${base}/${id}/leave/${entryId}`),

  /* ── Tab 6: supervision (Module 07). A session's own address is enough to change it. ── */
  getSupervisions:      (id: string | number): Promise<AxiosResponse> => apiClient.get(`${training}/clinicians/${id}/supervisions`),
  getSupervision:       (sessionId: string): Promise<AxiosResponse> => apiClient.get(`${training}/supervisions/${sessionId}`),
  getSupervisors:       (): Promise<AxiosResponse> => apiClient.get(`${training}/supervisors`),
  addSupervision:       (id: string | number, data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.post(`${training}/clinicians/${id}/supervisions`, data),
  updateSupervision:    (sessionId: string, data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.put(`${training}/supervisions/${sessionId}`, data),
  setSupervisionStatus: (sessionId: string, data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.patch(`${training}/supervisions/${sessionId}/status`, data),
  setSupervisionRag:    (sessionId: string, data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.patch(`${training}/supervisions/${sessionId}/rag`, data),
  saveReflection:       (sessionId: string, data: { text: string; submit: boolean }): Promise<AxiosResponse> => apiClient.put(`${training}/supervisions/${sessionId}/reflection`, data),
  deleteSupervision:    (sessionId: string): Promise<AxiosResponse> => apiClient.delete(`${training}/supervisions/${sessionId}`),
  /** Opens a version of the original or, without a document, the file of the reflection. */
  openSupervisionFile:  (sessionId: string, documentId?: string): Promise<void> =>
    openThroughLink(`${training}/supervisions/${sessionId}/${documentId ? `documents/${documentId}` : "reflection"}/file-link`),

  /* ── The training dashboard (Module 07) ── */
  countSupervisions: (filter: Record<string, string>): Promise<number> =>
    apiClient.get(`${training}/supervisions`, { params: { ...filter, limit: 1 } }).then((r) => r.data.total),
  getMhraAlerts:  (): Promise<AxiosResponse> => apiClient.get(`${training}/mhra-alerts`),
  getCppeSummary: (): Promise<AxiosResponse> => apiClient.get(`${training}/cppe`),

  /* ── Tab 7: CPPE (Module 07) ── */
  getCPPE:    (id: string | number): Promise<AxiosResponse> => apiClient.get(`${training}/clinicians/${id}/cppe`),
  updateCPPE: (id: string | number, data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.put(`${training}/clinicians/${id}/cppe`, data),

  /* ── Tab 8 — Onboarding ─────────────────────────────── */
  updateOnboarding: (id: string | number, data: Record<string, unknown>): Promise<AxiosResponse> => apiClient.put(`${base}/${id}/onboarding`, data),
  sendWelcomePack:  (id: string | number, data?: Record<string, unknown>): Promise<AxiosResponse> => apiClient.post(`${base}/${id}/onboarding/welcome`, data || {}),
  
  /* ── Tab 9 — Scope of practice ──────────────────────── */
  getScope:    (id: string | number): Promise<AxiosResponse>        => apiClient.get(`${base}/${id}/scope`),
  updateScope: (id: string | number, data: Record<string, unknown>): Promise<AxiosResponse>  => apiClient.put(`${base}/${id}/scope`, data),

  /* ── Tab 9 — Per-client restrictions ────────────────── */
  getRestrictedClients:   (id: string | number): Promise<AxiosResponse>           => apiClient.get(`${base}/${id}/restricted-clients`),
  addRestrictedClient:    (id: string | number, data: Record<string, unknown>): Promise<AxiosResponse>     => apiClient.post(`${base}/${id}/restricted-clients`, data),
  removeRestrictedClient: (id: string | number, recordId: string | number): Promise<AxiosResponse> => apiClient.delete(`${base}/${id}/restricted-clients/${recordId}`),
};

export default clinicianService;
