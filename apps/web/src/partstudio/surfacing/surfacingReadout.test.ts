import { describe, expect, it } from "vitest";
import { readoutRows } from "./surfacingReadoutRows";

describe("surfacing readout", () => {
  it("shows a G2 match seam and flags a miss", () => {
    const ok = readoutRows("match_surface", { continuity: "G2", seam: { gap_mm: 1e-14, tangent_deg: 0, curvature_ratio_min: 1, curvature_ratio_max: 1, curvature_deviation_pct: 0 }, moved_mm: 3.6, limits: { gap_mm: 0.01, tangent_deg: 0.1, curvature_pct: 5 } });
    expect(ok.map((r) => r.label)).toEqual(["Continuity", "Seam gap", "Seam tangent", "Seam curvature ratio", "Edge moved"]);
    expect(ok.some((r) => r.miss)).toBe(false);
    const bad = readoutRows("match_surface", { continuity: "G2", seam: { gap_mm: 0, tangent_deg: 1.75, curvature_ratio_min: -1.7, curvature_ratio_max: 3.48, curvature_deviation_pct: 271 }, limits: {} });
    expect(bad.filter((r) => r.miss).map((r) => r.label)).toEqual(["Seam tangent", "Seam curvature ratio"]);
    expect(bad.find((r) => r.label === "Seam curvature ratio")!.value).toContain("271 % off");
  });

  it("counts stitched seams and fair's curvature drop", () => {
    const k = readoutRows("knit", { open_edges_before: 12, open_edges_after: 6, seams_stitched: 3, largest_gap_mm: 0, closed: false });
    expect(k[0].value).toBe("12 → 6");
    expect(k[1].value).toBe("3");
    const f = readoutRows("fair_surface", { budget_mm: 0.1, faces: [{ peak_curvature_before: 0.141, peak_curvature_after: 0.0872, peak_reduction_pct: 38.2, max_deviation_mm: 0.099, avg_deviation_mm: 0.0014 }] });
    expect(f[0].value).toContain("38.2 % lower");
    expect(f[1].miss).toBe(false);
  });

  it("says nothing for kinds without numbers", () => {
    expect(readoutRows("extrude", { x: 1 })).toEqual([]);
    expect(readoutRows("match_surface", undefined)).toEqual([]);
  });
});
