import { describe, expect, it } from "vitest";
import { fitIssues, meshChecksOf, overhangIssues, runMeshChecks, type MeshBody, type MeshIssue } from "./meshChecks";
import { markGeometry } from "./dfmLayer";
import { markOf } from "./DfmPanel";

/** An axis-aligned box as 12 outward-wound triangles. */
function box(id: string, min: [number, number, number], max: [number, number, number]): MeshBody {
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  const p = [x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1];
  const quads = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const idx = quads.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]);
  return { id, name: id, positions: new Float32Array(p), indices: new Uint32Array(idx) };
}

function merge(id: string, ...bs: MeshBody[]): MeshBody {
  const positions: number[] = [], indices: number[] = [];
  for (const b of bs) {
    const base = positions.length / 3;
    positions.push(...b.positions);
    indices.push(...[...b.indices].map((i) => i + base));
  }
  return { id, name: id, positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}

describe("mesh checks (no server)", () => {
  it("reads the limits from the rule packs", () => {
    expect(meshChecksOf("fdm").map((c) => c.id)).toEqual(["fdm.fit", "fdm.overhang"]);
    expect(meshChecksOf("sls").map((c) => c.id)).toEqual(["sls.fit"]);
    expect(meshChecksOf("injection_molding")).toEqual([]);
  });

  it("build volume: fits, fits only turned (warning), too big (error)", () => {
    expect(fitIssues(box("a", [0, 0, 0], [100, 100, 100]), "fdm")).toEqual([]);
    const turned = fitIssues(box("b", [0, 0, 0], [100, 100, 240]), "fdm");
    expect(turned[0].severity).toBe("warning");
    expect(turned[0].title).toBe("Fits only turned: Z 240 > 220 mm");
    const big = fitIssues(box("c", [0, 0, 0], [300, 20, 20]), "fdm");
    expect(big[0].severity).toBe("error");
    expect(big[0].title).toBe("Too big: X 300 > 250 mm");
    expect(big[0].measured).toBe(300);
    expect(big[0].limit).toBe(250);
    expect(big[0].source.publisher).toBeTruthy();
  });

  it("overhang: a shelf's underside is 90° from vertical; the bed and walls are not", () => {
    expect(overhangIssues(box("a", [0, 0, 0], [20, 20, 20]), "fdm")).toEqual([]);
    const shelf = merge("s", box("post", [0, 0, 0], [20, 20, 30]), box("arm", [0, 0, 20], [20, 40, 30]));
    const o = overhangIssues(shelf, "fdm");
    expect(o).toHaveLength(1);
    expect(o[0].measured).toBe(90);
    expect(o[0].title).toBe("Overhang 90° > 45°");
    expect(o[0].triangles!.length).toBeGreaterThan(0);
    expect(/over 800\.0 mm²/.test(o[0].message)).toBe(true);
  });

  it("runs every check per part and process with check rows", () => {
    const r = runMeshChecks([box("bar", [0, 0, 0], [300, 20, 20])], ["fdm", "sla"]);
    expect(r.checks.map((c) => `${c.check}:${c.status}`)).toEqual(["fdm.fit:fail", "fdm.overhang:pass", "sla.fit:fail", "sla.overhang:pass"]);
    expect(r.issues.map((i) => i.process)).toEqual(["fdm", "sla"]);
  });

  it("markOf unions triangles across all grouped mesh issues", () => {
    const b = box("p1", [0, 0, 0], [20, 20, 20]);
    const mk = (id: string, triangles: number[]): MeshIssue => ({
      id, check: "fdm.overhang", check_label: "Overhang", process: "fdm", part: "p1", part_name: "p1",
      severity: "warning", title: "Overhang", message: "Overhang", measured: 60, limit: 45, unit: "deg",
      bound: "max", faces: [], edges: [], at: null, features: [], rule: "overhang_max_deg", rule_label: "Overhang",
      rule_pack: "fdm@1", material: "any", guideline: "", source: { id: "test", publisher: "test", title: "test" }, fix: null, waived: false,
      body: "p1", triangles,
    });
    const m = markOf([mk("i1", [0, 1]), mk("i2", [1, 2, 3])]);
    expect(m.body).toBe("p1");
    expect(m.triangles).toEqual([0, 1, 2, 3]);
    expect(markGeometry([b], m).tris.length).toBe(4 * 9);
  });
});
