import { describe, expect, it } from "vitest";
import { buildDeformParams, checkDeformArgs, deformReport, deformVerdict } from "./deformTools";

describe("deform arguments", () => {
  it("checks what the schema cannot", () => {
    expect(checkDeformArgs({ faces: [] })).toMatch(/faces is empty/);
    expect(checkDeformArgs({ faces: ["face:a"], moves: [{ u: 0, v: 0 }] })).toMatch(/exactly one of dn/);
    expect(checkDeformArgs({ faces: ["face:a"], moves: [{ u: 0, v: 0, dn: 1, xyz: [0, 0, 1] }] })).toMatch(/exactly one of dn/);
    expect(checkDeformArgs({ faces: ["face:a"], grid: [3, 5], moves: [{ u: 1, v: 4, dn: 1 }] })).toBeNull();
    expect(checkDeformArgs({ faces: ["face:a"], grid: [3, 5], moves: [{ u: 3, v: 1, dn: 1 }] })).toMatch(/outside the 3 × 5 grid/);
    expect(checkDeformArgs({ faces: ["face:a"], moves: [{ face: 1, u: 1, v: 1, dn: 1 }] })).toMatch(/only 1 face/);
    expect(checkDeformArgs({ mode: "body_cage", lattice: [2, 2, 2], lattice_moves: [{ i: 2, j: 0, k: 0, xyz: [1, 0, 0] }] })).toMatch(/outside the 2 × 2 × 2 lattice/);
    expect(checkDeformArgs({ mode: "body_cage", lattice_moves: [{ i: 2, j: 0, k: 0, xyz: [1, 0, 0] }] })).toBeNull();
  });

  it("builds the catalogue's parameters", () => {
    const p = buildDeformParams({ faces: ["face:a"], moves: [{ u: 1, v: 2, dn: 5 }, { face: 0, u: 0, v: 1, xyz: [0, 0, 1] }], symmetry: "plane:right", falloff_mm: 3 });
    expect(p).toEqual({
      mode: { t: "choice", v: "face_cage" },
      faces: { t: "refs", v: ["face:a"] },
      symmetry: { t: "refs", v: ["plane:right"] },
      refit_tolerance_mm: { t: "expr", v: "0.05 mm" },
      grid: { t: "json", v: [4, 4] },
      moves: { t: "json", v: [{ u: 1, v: 2, dn: 5 }, { u: 0, v: 1, xyz: [0, 0, 1] }] },
      falloff_mm: { t: "expr", v: "3 mm" },
      falloff_profile: { t: "choice", v: "cosine" },
      continuity: { t: "choice", v: "g1" },
      lock_border: { t: "bool", v: true },
    });
    const b = buildDeformParams({ mode: "body_cage", lattice: [3, 3, 4], lattice_moves: [{ i: 0, j: 0, k: 1, xyz: [1, 1, 0] }], symmetry: { plane: "plane:front" } });
    expect(b.lattice).toEqual({ t: "json", v: [3, 3, 4] });
    expect(b.symmetry).toEqual({ t: "refs", v: ["plane:front"] });
    expect(b.moves).toBeUndefined();
  });

  it("grades a report green, amber or red with the numbers", () => {
    expect(deformVerdict({ max_deviation_mm: 0.001, refit_tolerance_mm: 0.05, refit_ok: true, worst_border_gap_deg: 0.1, warnings: [] })).toEqual({ level: "good", text: "Deviation 0.001 mm · border gap 0.10°" });
    expect(deformVerdict({ max_deviation_mm: 0.001, refit_tolerance_mm: 0.05, refit_ok: true, worst_border_gap_deg: 0, warnings: ["G2 → G1"] }).level).toBe("warn");
    expect(deformVerdict({ max_deviation_mm: 0.2, refit_tolerance_mm: 0.05, refit_ok: false }).level).toBe("bad");
    expect(deformReport({ cages: [{ face: "face:a", grid: [2, 2], offsets: [[0, 0, 0], [0, 0, 1], [0, 0, 0], [0, 0, 0]], samples: {} }], faces_changed: 1 })).toEqual({
      faces_changed: 1,
      cages: [{ face: "face:a", grid: [2, 2], closed: undefined, surface: undefined, moved_points: [{ u: 1, v: 0, offset_mm: [0, 0, 1] }] }],
    });
  });
});
