import { expect, it } from "vitest";
import { openTab, rotaTabs } from "./rotaTabs";

it("finance has no gap and cover tabs", () => {
  expect(rotaTabs("finance").map((t) => t.key)).toEqual(["monthly", "weekly", "confirm", "diary"]);
  expect(rotaTabs("director")).toHaveLength(7);
});

it("opens the tab of the URL only for a role that may see it", () => {
  expect(openTab("cover", "workforce")).toBe("cover");
  expect(openTab("cover", "finance")).toBe("monthly");
  expect(openTab("confirm", "finance")).toBe("confirm");
  expect(openTab("nothing", "super_admin")).toBe("monthly");
  expect(openTab(null, "super_admin")).toBe("monthly");
});
