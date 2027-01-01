import apiClient from "./client";
import { AxiosResponse } from "axios";
import { put } from "@vercel/blob/client";
import type { BulkDraft } from "../../lib/complianceBulk";
import type { ComplianceFilters } from "../../lib/complianceOverview";

const base = "/clinicians";
/** Training and supervision have their own versioned API too (Module 07). */
const training = "/v1/training";
/** A clinician's compliance documents (Module 06). */
const complianceOf = (id: string | number): string => `/v1/compliance/clinicians/${id}`;

/**
 * Sends a compliance file straight to the private store when the server allows it, past the size limit of a request
 * on Vercel. The server chooses the path and gives a token for that one file. Returns the path, or null when the
 * file must go in the request itself.
 */
const sendToPrivateStore = async (id: string | number, file: File): Promise<string | null> => {
  try {
    const { data } = await apiClient.post(`${complianceOf(id)}/documents/blob-upload-token`, { contentType: file.type, size: file.size, fileName: file.name });
    if (data?.mode !== "blob") return null;
    await put(data.pathname, file, { access: "private", token: data.clientToken, contentType: file.type });
    return data.pathname;
  } catch {
    return null; // the request itself carries the file, and its answer says what is wrong
  }
};

/** Sends a compliance file, with its address or the file itself in the request that `send` makes to record it. */
const sendComplianceFile = async (
  id: string | number, file: File, meta: Record<string, unknown>,
  send: (body: FormData | Record<string, unknown>) => Promise<AxiosResponse>
): Promise<AxiosResponse> => {
  const fileUrl = await sendToPrivateStore(id, file);
  if (fileUrl) return send({ ...meta, fileUrl, fileName: file.name });

  // Default path (local/dev, small files, any fallback): existing multipart upload.
  const fd = new FormData();
  fd.append("file", file);
  Object.entries(meta).forEach(([k, v]) => { if (v !== undefined && v !== null) fd.append(k, String(v)); });
  return send(fd);
};

/** Files of a bulk upload that are in the store already, so that a corrected upload does not send them again. A path is for one clinician. */
const inPrivateStore = new WeakMap<File, { clinicianId: string; pathname: string }>();

const SHOWN_IN_BROWSER = ["application/pdf", "image/jpeg", "image/png"];

const bulkRows = (drafts: BulkDraft[]) => drafts.map(({ file, clinicianId, catalogueId, certificateName, expiryDate }) =>
  ({ clinicianId, catalogueId, certificateName, expiryDate: expiryDate || null, fileName: file.name, size: file.size }));

/**
 * Opens a file in a new tab, through a link that is made for this user and works for a short time. The page itself
 * fetches the file: a new tab that goes to the API would leave the session cookie behind when the API is on another
 * site. What a browser cannot show is saved instead.
 */
export async function openThroughLink(linkUrl: string, which: object = {}): Promise<void> {
  // The tab is opened by the click itself; after the request a browser would block it as a pop-up.
  const tab = window.open("", "_blank");
  if (tab) tab.opener = null;
  try {
    const { data } = await apiClient.post(linkUrl, which);
    const file: Blob = (await apiClient.get(data.url, { responseType: "blob" })).data;
    const url = URL.createObjectURL(file);
    if (tab && SHOWN_IN_BROWSER.includes(file.type)) {
      tab.location.href = url;
    } else {
      tab?.close();
      Object.assign(document.createElement("a"), { href: url, download: data.fileName || "document" }).click();
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err: any) {
    tab?.close();
    // The answer to a request for a file is a file as well, also when it says what went wrong.
    if (err?.response?.data instanceof Blob) {
      err.response.data = await new Response(err.response.data).json().catch(() => ({}));
    }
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

  uploadComplianceDocument: (
    id: string | number, docId: string | number | null, file: File, meta: Record<string, unknown> = {}
  ): Promise<AxiosResponse> =>
    sendComplianceFile(id, file, meta, (body) => clinicianService.upsertComplianceDoc(id, docId, body)),

  /** `version` is what the reviewer looked at; `expiryDate` confirms or corrects the date, null when there is none. */
  approveComplianceDoc: (id: string | number, docId: string | number, version: string, expiryDate: string | null): Promise<AxiosResponse> =>
    apiClient.post(`${complianceOf(id)}/documents/${docId}/approve`, { version, expiryDate }),

  rejectComplianceDoc: (id: string | number, docId: string | number, version: string, reason: string): Promise<AxiosResponse> =>
    apiClient.post(`${complianceOf(id)}/documents/${docId}/reject`, { version, reason }),

  /* ── Certificates under a document, such as Mandatory Training (CMP 04) ── */
  getCertificates: (id: string, docId: string): Promise<AxiosResponse> =>
    apiClient.get(`${complianceOf(id)}/documents/${docId}/certificates`),
  uploadCertificate: (id: string, docId: string, certificateId: string | null, file: File, meta: Record<string, unknown>): Promise<AxiosResponse> => {
    const url = `${complianceOf(id)}/documents/${docId}/certificates`;
    return sendComplianceFile(id, file, meta, (body) => {
      const config = body instanceof FormData ? { headers: { "Content-Type": "multipart/form-data" } } : undefined;
      return certificateId ? apiClient.patch(`${url}/${certificateId}`, body, config) : apiClient.post(url, body, config);
    });
  },
  approveCertificate: (id: string, docId: string, certificateId: string, version: string, expiryDate: string | null): Promise<AxiosResponse> =>
    apiClient.post(`${complianceOf(id)}/documents/${docId}/certificates/${certificateId}/approve`, { version, expiryDate }),
  rejectCertificate: (id: string, docId: string, certificateId: string, version: string, reason: string): Promise<AxiosResponse> =>
    apiClient.post(`${complianceOf(id)}/documents/${docId}/certificates/${certificateId}/reject`, { version, reason }),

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
      const sent = inPrivateStore.get(file);
      const pathname = sent?.clinicianId === clinicianId ? sent.pathname : await sendToPrivateStore(clinicianId, file);
      if (!pathname) break;
      inPrivateStore.set(file, { clinicianId, pathname });
      addresses.push(pathname);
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
  saveReflection:       (sessionId: string, { file, ...data }: { text: string; submit: boolean; file?: File | null }): Promise<AxiosResponse> => {
    if (!file) return apiClient.put(`${training}/supervisions/${sessionId}/reflection`, data);
    const body = new FormData();
    Object.entries(data).forEach(([name, value]) => body.append(name, String(value)));
    body.append("file", file);
    return apiClient.put(`${training}/supervisions/${sessionId}/reflection`, body);
  },
  deleteSupervision:    (sessionId: string): Promise<AxiosResponse> => apiClient.delete(`${training}/supervisions/${sessionId}`),
  /** Opens a version of the original or, without a document, the file of the reflection. */
  openSupervisionFile:  (sessionId: string, documentId?: string): Promise<void> =>
    openThroughLink(`${training}/supervisions/${sessionId}/${documentId ? `documents/${documentId}` : "reflection"}/file-link`),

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
