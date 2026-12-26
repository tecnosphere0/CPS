import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * CLN 04 — direct-to-Blob large-file upload orchestrator.
 * The multipart path must stay the default (local/dev + small files + any fallback);
 * the blob path is used only when the backend reports blob mode AND an uploader is wired.
 */

const { post, patch } = vi.hoisted(() => ({ post: vi.fn(), patch: vi.fn() }));
const { blobUpload } = vi.hoisted(() => ({ blobUpload: vi.fn() }));

vi.mock("./client", () => ({
  default: { post, patch, defaults: { baseURL: "http://api.test/api" } },
}));
vi.mock("@vercel/blob/client", () => ({ upload: blobUpload }));

import { clinicianService, setBlobUploader, bindDefaultBlobUploader } from "./clinicianService";

const makeFile = () => new File([new Uint8Array(10)], "dbs.pdf", { type: "application/pdf" });

describe("uploadComplianceDocument — blob vs multipart branch", () => {
  beforeEach(() => {
    post.mockReset();
    patch.mockReset();
    blobUpload.mockReset();
    patch.mockResolvedValue({ data: { doc: {} } });
    setBlobUploader(null);
  });

  it("blob mode + wired uploader → uploads to Blob then records the URL as metadata (not FormData)", async () => {
    post.mockResolvedValue({ data: { mode: "blob" } });
    const upload = vi.fn().mockResolvedValue({ url: "https://x.public.blob.vercel-storage.com/dbs.pdf" });
    setBlobUploader(upload);

    await clinicianService.uploadComplianceDocument("c1", null, makeFile(), { docName: "DBS" });

    expect(upload).toHaveBeenCalledOnce();
    const body = patch.mock.calls[0][1];
    expect(body instanceof FormData).toBe(false);
    expect(body.fileUrl).toBe("https://x.public.blob.vercel-storage.com/dbs.pdf");
    expect(body.fileName).toBe("dbs.pdf");
  });

  it("precheck 409 (blob not enabled) → multipart FormData upload", async () => {
    post.mockRejectedValue({ response: { status: 409 } });

    await clinicianService.uploadComplianceDocument("c1", null, makeFile(), { docName: "DBS" });

    const body = patch.mock.calls[0][1];
    expect(body instanceof FormData).toBe(true);
  });

  it("blob mode but NO uploader wired → multipart FormData upload (local/dev unchanged)", async () => {
    post.mockResolvedValue({ data: { mode: "blob" } });
    setBlobUploader(null);

    await clinicianService.uploadComplianceDocument("c1", null, makeFile(), { docName: "DBS" });

    const body = patch.mock.calls[0][1];
    expect(body instanceof FormData).toBe(true);
  });

  it("the orchestrator passes handleUploadUrl = the backend token endpoint to the uploader", async () => {
    post.mockResolvedValue({ data: { mode: "blob" } });
    const upload = vi.fn().mockResolvedValue({ url: "https://x.public.blob.vercel-storage.com/dbs.pdf" });
    setBlobUploader(upload);

    await clinicianService.uploadComplianceDocument("c1", "doc9", makeFile(), { docName: "DBS" });

    const [pathname, file, opts] = upload.mock.calls[0];
    expect(pathname).toBe("dbs.pdf");
    expect(file instanceof File).toBe(true);
    expect(opts.handleUploadUrl).toBe("http://api.test/api/v1/compliance/clinicians/c1/documents/blob-upload-token");
  });

  it("FALLBACK: a blob-upload failure falls back to multipart without data loss", async () => {
    post.mockResolvedValue({ data: { mode: "blob" } });
    setBlobUploader(vi.fn().mockRejectedValue(new Error("blob down")));

    await clinicianService.uploadComplianceDocument("c1", null, makeFile(), { docName: "DBS" });

    const body = patch.mock.calls[0][1];
    expect(body instanceof FormData).toBe(true); // recorded via the multipart path, not lost
  });

  it("REAL binding: bindDefaultBlobUploader uses @vercel/blob/client upload() then records metadata", async () => {
    post.mockResolvedValue({ data: { mode: "blob" } });
    blobUpload.mockResolvedValue({ url: "https://x.public.blob.vercel-storage.com/real.pdf" });
    bindDefaultBlobUploader(); // restore the SDK-backed default (overrides the beforeEach null)

    await clinicianService.uploadComplianceDocument("c1", null, makeFile(), { docName: "DBS" });

    expect(blobUpload).toHaveBeenCalledOnce();
    const [, , opts] = blobUpload.mock.calls[0];
    expect(opts.access).toBe("public");
    expect(opts.handleUploadUrl).toContain("/v1/compliance/clinicians/c1/documents/blob-upload-token");
    const body = patch.mock.calls[0][1];
    expect(body.fileUrl).toBe("https://x.public.blob.vercel-storage.com/real.pdf");
  });
});
