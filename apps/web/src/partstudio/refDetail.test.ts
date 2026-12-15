import { describe, expect, it } from "vitest";
import { edgeDetail, pointDetail } from "./refDetail";

describe("reference details", () => {
  it("names a straight edge by length and axis", () => {
    expect(edgeDetail([0, 0, 0, 42.3, 0, 0], "mm")).toBe("42.30 mm along X");
    expect(edgeDetail([1, 1, 0, 1, 1, 24], "mm")).toBe("24.00 mm along Z");
    expect(edgeDetail([0, 0, 0, 3, 4, 0], "mm")).toBe("5.00 mm");
  });
  it("names a full circle by its diameter", () => {
    const pts: number[] = [];
    for (let i = 0; i <= 64; i++) pts.push(4 * Math.cos((i / 64) * 2 * Math.PI), 4 * Math.sin((i / 64) * 2 * Math.PI), 0);
    expect(edgeDetail(pts, "mm")).toMatch(/^⌀7\.99|^⌀8\.00/);
  });
  it("gives a sketch point's coordinates", () => {
    expect(pointDetail(15.5, -15.5, "mm")).toBe("(15.50, −15.50)");
    expect(pointDetail(-1e-9, 0, "mm")).toBe("(0.00, 0.00)");
    expect(edgeDetail(undefined, "mm")).toBeNull();
  });
});
