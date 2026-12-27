import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Review F2 — the PCN/Practice "Restricted" tab must hit the restricted endpoint that runs
 * syncEntityRestrictionsToM03. That endpoint is PATCH-only; the service previously issued PUT
 * (405/no-sync → isRestricted stayed false). These assert the restricted endpoint is called
 * with PATCH and that the general PUT is NOT used for restrictions.
 */
const { put, patch } = vi.hoisted(() => ({ put: vi.fn(), patch: vi.fn() }));
vi.mock("./client", () => ({ default: { put, patch } }));

import { pcnService, practiceService } from "./clientManagement.service";

describe("Review F2: Restricted-tab service calls the PATCH restricted endpoint (not PUT)", () => {
  beforeEach(() => {
    put.mockReset();
    patch.mockReset();
    patch.mockResolvedValue({ data: {} });
  });

  it("pcnService.updateRestricted → PATCH /clients/pcn/:id/restricted with clinicianIds", async () => {
    await pcnService.updateRestricted("pcn1", ["u1", "u2"]);
    expect(patch).toHaveBeenCalledWith("/clients/pcn/pcn1/restricted", { clinicianIds: ["u1", "u2"] });
    expect(put).not.toHaveBeenCalled();
  });

  it("practiceService.updateRestricted → PATCH /clients/practice/:id/restricted with clinicianIds", async () => {
    await practiceService.updateRestricted("pr1", ["u3"]);
    expect(patch).toHaveBeenCalledWith("/clients/practice/pr1/restricted", { clinicianIds: ["u3"] });
    expect(put).not.toHaveBeenCalled();
  });

  it("both send the reason when someone is added", async () => {
    await pcnService.updateRestricted("pcn1", ["c1"], "Complaint");
    await practiceService.updateRestricted("pr1", ["c1"], "Complaint");
    expect(patch.mock.calls.map((call) => call[1])).toEqual([
      { clinicianIds: ["c1"], reason: "Complaint" }, { clinicianIds: ["c1"], reason: "Complaint" },
    ]);
  });
});
