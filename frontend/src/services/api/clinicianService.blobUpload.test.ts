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

describe("saveBulkUpload (CMP 03)", () => {
  const draft = (name: string, clinicianId: string) =>
    ({ key: name, file: new File([name], name, { type: "application/pdf" }), clinicianId, catalogueId: "dbs", certificateName: "", expiryDate: "" });
  const saves = () => post.mock.calls.filter(([url]) => url === "/v1/compliance/bulk-upload").map(([, body]) => body);

  beforeEach(() => { post.mockReset(); setBlobUploader(null); });

  it("sends the files in the order of the rows, in one request", async () => {
    post.mockImplementation(async (url: string) => { if (url.endsWith("blob-upload-token")) throw new Error("409"); return { data: {} }; });
    await clinicianService.saveBulkUpload([draft("a.pdf", "c1"), draft("b.pdf", "c2")]);
    expect(saves()).toHaveLength(1);
    const body = saves()[0] as FormData;
    expect(body.getAll("files").map((f) => (f as File).name)).toEqual(["a.pdf", "b.pdf"]);
    expect(JSON.parse(body.get("documents") as string)).toMatchObject([{ clinicianId: "c1", fileName: "a.pdf", expiryDate: null }, { clinicianId: "c2", fileName: "b.pdf" }]);
  });

  it("with an object store sends addresses, and does not send a file again after a correction", async () => {
    post.mockResolvedValue({ data: { mode: "blob" } });
    const upload = vi.fn(async (name: string) => ({ url: `https://store.test/${name}` }));
    setBlobUploader(upload);
    const drafts = [draft("a.pdf", "c1"), draft("b.pdf", "c2")];
    await clinicianService.saveBulkUpload(drafts);
    await clinicianService.saveBulkUpload(drafts.map((d) => ({ ...d, expiryDate: "2027-01-01" })));
    expect(upload).toHaveBeenCalledTimes(2);
    expect((saves()[1] as any).documents.map((d: any) => [d.fileUrl, d.expiryDate])).toEqual([["https://store.test/a.pdf", "2027-01-01"], ["https://store.test/b.pdf", "2027-01-01"]]);
  });

  it("sends all files in the request when one does not reach the object store", async () => {
    post.mockResolvedValue({ data: { mode: "blob" } });
    setBlobUploader(vi.fn().mockResolvedValueOnce({ url: "https://store.test/a.pdf" }).mockRejectedValue(new Error("network")));
    await clinicianService.saveBulkUpload([draft("a.pdf", "c1"), draft("b.pdf", "c2")]);
    expect((saves()[0] as FormData).getAll("files")).toHaveLength(2);
  });
});
