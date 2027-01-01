import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Opening a file of compliance or training: the page fetches it with its session, so that it also works when the API is on another site. */

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("./client", () => ({ default: { get, post, defaults: { baseURL: "http://api.test/api" } } }));
vi.mock("@vercel/blob/client", () => ({ put: vi.fn() }));

import { clinicianService } from "./clinicianService";
import { trainingService } from "./trainingService";

describe("openComplianceFile", () => {
  const tab = { opener: {} as unknown, location: { href: "" }, close: vi.fn() };
  const link = { href: "", download: "", click: vi.fn() };
  beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(tab, { opener: {}, location: { href: "" } });
    vi.stubGlobal("window", { open: vi.fn(() => tab) });
    vi.stubGlobal("document", { createElement: () => link });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:here");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    post.mockReset().mockResolvedValue({ data: { url: "/v1/compliance/files/token", fileName: "contract.docx" } });
    for (const spy of [tab.close, link.click, get]) spy.mockReset();
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("shows a PDF in the new tab without sending that tab to the API", async () => {
    get.mockResolvedValue({ data: new Blob(["%PDF"], { type: "application/pdf" }) });
    await clinicianService.openComplianceFile("c1", "d1");
    expect(post).toHaveBeenCalledWith("/v1/compliance/clinicians/c1/documents/d1/file-link", {});
    expect(get).toHaveBeenCalledWith("/v1/compliance/files/token", { responseType: "blob" });
    expect(tab).toMatchObject({ opener: null, location: { href: "blob:here" } });
    expect(link.click).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:here");
  });

  it.each(["application/msword", "text/html", ""])("saves what a browser should not show here: %s", async (type) => {
    get.mockResolvedValue({ data: new Blob(["x"], { type }) });
    await clinicianService.openComplianceFile("c1", "d1", "cert");
    expect(post.mock.calls[0][0]).toBe("/v1/compliance/clinicians/c1/documents/d1/certificates/cert/file-link");
    expect(tab.close).toHaveBeenCalled();
    expect(tab.location.href).toBe("");
    expect(link).toMatchObject({ href: "blob:here", download: "contract.docx" });
    expect(link.click).toHaveBeenCalledTimes(1);
  });

  it("opens the files of training in the same way", async () => {
    get.mockResolvedValue({ data: new Blob(["%PDF"], { type: "application/pdf" }) });
    post.mockResolvedValue({ data: { url: "/v1/training/files/token", fileName: "original.pdf" } });
    for (const [open, asked, which] of [
      [() => clinicianService.openSupervisionFile("s1", "d1"), "supervisions/s1/documents/d1", {}],
      [() => clinicianService.openSupervisionFile("s1"), "supervisions/s1/reflection", {}],
      [() => trainingService.openAlert("a1"), "mhra-alerts/a1", {}],
      [() => trainingService.openResource("r1", 2), "resources/r1", { version: 2 }],
    ] as const) {
      tab.location.href = "";
      await open();
      expect(post).toHaveBeenLastCalledWith(`/v1/training/${asked}/file-link`, which);
      expect(get).toHaveBeenLastCalledWith("/v1/training/files/token", { responseType: "blob" });
      expect(tab.location.href).toBe("blob:here");
    }
  });

  it("closes the tab and passes on what the server said", async () => {
    get.mockRejectedValue({ response: { status: 404, data: new Blob([JSON.stringify({ message: "File not found" })]) } });
    await expect(clinicianService.openComplianceFile("c1", "d1")).rejects.toMatchObject({ response: { data: { message: "File not found" } } });
    expect(tab.close).toHaveBeenCalled();
  });
});
