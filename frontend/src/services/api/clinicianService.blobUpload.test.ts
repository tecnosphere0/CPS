import { describe, it, expect, vi, beforeEach } from "vitest";

/** How a compliance file leaves the browser: straight to the private store when the server allows it, else in the request. */

const { post, patch, put } = vi.hoisted(() => ({ post: vi.fn(), patch: vi.fn(), put: vi.fn() }));

vi.mock("./client", () => ({
  default: { post, patch, defaults: { baseURL: "http://api.test/api" } },
}));
vi.mock("@vercel/blob/client", () => ({ put }));

import { clinicianService } from "./clinicianService";

const makeFile = () => new File([new Uint8Array(10)], "dbs.pdf", { type: "application/pdf" });

describe("uploadComplianceDocument", () => {
  const recorded = () => patch.mock.calls[0][1];
  beforeEach(() => {
    post.mockReset();
    patch.mockReset().mockResolvedValue({ data: { doc: {} } });
    put.mockReset();
  });

  it("sends the file to the path and with the token that the server gave, as a private file, and records that path", async () => {
    post.mockResolvedValue({ data: { mode: "blob", pathname: "compliance/c1/1.pdf", clientToken: "token" } });
    await clinicianService.uploadComplianceDocument("c1", null, makeFile(), { docName: "DBS" });
    expect(post).toHaveBeenCalledWith("/v1/compliance/clinicians/c1/documents/blob-upload-token", { contentType: "application/pdf", size: 10, fileName: "dbs.pdf" });
    expect(put).toHaveBeenCalledWith("compliance/c1/1.pdf", expect.any(File), { access: "private", token: "token", contentType: "application/pdf" });
    expect(recorded()).toEqual({ docName: "DBS", fileUrl: "compliance/c1/1.pdf", fileName: "dbs.pdf" });
  });

  it("sends the file in the request when the server says so (409), and when the store cannot be reached", async () => {
    post.mockRejectedValueOnce({ response: { status: 409 } });
    await clinicianService.uploadComplianceDocument("c1", null, makeFile(), { docName: "DBS" });
    expect(put).not.toHaveBeenCalled();
    expect(recorded()).toBeInstanceOf(FormData);

    patch.mockClear();
    post.mockResolvedValue({ data: { mode: "blob", pathname: "compliance/c1/1.pdf", clientToken: "token" } });
    put.mockRejectedValue(new Error("store down"));
    await clinicianService.uploadComplianceDocument("c1", null, makeFile(), { docName: "DBS" });
    expect((recorded() as FormData).get("file")).toBeInstanceOf(File);
  });
});

describe("saveBulkUpload (CMP 03)", () => {
  const draft = (name: string, clinicianId: string) =>
    ({ key: name, file: new File([name], name, { type: "application/pdf" }), clinicianId, catalogueId: "dbs", certificateName: "", expiryDate: "" });
  const saves = () => post.mock.calls.filter(([url]) => url === "/v1/compliance/bulk-upload").map(([, body]) => body);

  beforeEach(() => { post.mockReset(); put.mockReset(); });
  /** The server gives a path of its own for each file. */
  const withStore = () => post.mockImplementation(async (url: string, body: any) => url.endsWith("blob-upload-token")
    ? { data: { mode: "blob", pathname: `compliance/${url.split("/")[4]}/${body.fileName}`, clientToken: "token" } } : { data: {} });

  it("sends the files in the order of the rows, in one request", async () => {
    post.mockImplementation(async (url: string) => { if (url.endsWith("blob-upload-token")) throw new Error("409"); return { data: {} }; });
    await clinicianService.saveBulkUpload([draft("a.pdf", "c1"), draft("b.pdf", "c2")]);
    expect(saves()).toHaveLength(1);
    const body = saves()[0] as FormData;
    expect(body.getAll("files").map((f) => (f as File).name)).toEqual(["a.pdf", "b.pdf"]);
    expect(JSON.parse(body.get("documents") as string)).toMatchObject([{ clinicianId: "c1", fileName: "a.pdf", expiryDate: null }, { clinicianId: "c2", fileName: "b.pdf" }]);
  });

  it("with an object store sends addresses, and does not send a file again after a correction", async () => {
    withStore();
    const drafts = [draft("a.pdf", "c1"), draft("b.pdf", "c2")];
    await clinicianService.saveBulkUpload(drafts);
    await clinicianService.saveBulkUpload(drafts.map((d) => ({ ...d, expiryDate: "2027-01-01" })));
    expect(put).toHaveBeenCalledTimes(2);
    // A path is for one clinician: with another one, the file is sent again.
    await clinicianService.saveBulkUpload([{ ...drafts[0], clinicianId: "c3" }, drafts[1]]);
    expect(put).toHaveBeenCalledTimes(3);
    expect((saves()[1] as any).documents.map((d: any) => [d.fileUrl, d.expiryDate])).toEqual([["compliance/c1/a.pdf", "2027-01-01"], ["compliance/c2/b.pdf", "2027-01-01"]]);
  });

  it("sends all files in the request when one does not reach the object store", async () => {
    withStore();
    put.mockResolvedValueOnce({}).mockRejectedValue(new Error("network"));
    await clinicianService.saveBulkUpload([draft("a.pdf", "c1"), draft("b.pdf", "c2")]);
    expect((saves()[0] as FormData).getAll("files")).toHaveLength(2);
  });
});
