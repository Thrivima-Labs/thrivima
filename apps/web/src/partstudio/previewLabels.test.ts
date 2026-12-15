import { describe, expect, it } from "vitest";
import type { ParamValue } from "../doc/types";
import { axisWord, previewLabels, type LabelSources } from "./previewLabels";

// A sketch on a plane facing −Y (Front offset), as in the robot dog's knee pocket.
const sources = {
  bodies: [],
  frameOf: () => ({ origin: [0, 57.5, 0], x: [1, 0, 0], y: [0, 0, 1], n: [0, -1, 0] }),
  regionsOf: () => [{ id: "c", inside: [0, 20] }],
  sketchOf: () => null,
  length: (t: string) => parseFloat(t),
  units: "mm",
} as unknown as LabelSources;

function arrowY(params: Record<string, ParamValue>): number {
  const all: Record<string, ParamValue> = { profiles: { t: "refs", v: ["region:cs:c"] }, depth: { t: "expr", v: "20 mm" }, ...params };
  const label = previewLabels({ kind: "extrude", params: all }, sources)[0];
  return label.drag!.dir![1];
}

const op = (v: string): ParamValue => ({ t: "choice", v });
const flip = (v: boolean): ParamValue => ({ t: "bool", v });
const rule2: ParamValue = { t: "json", v: 2 };

describe("extrude depth arrow", () => {
  it("points the way the kernel extrudes: flip is against the normal for every operation", () => {
    for (const o of ["new", "add", "remove", "intersect"]) {
      expect(arrowY({ operation: op(o), flip: flip(false), flip_rule: rule2 })).toBe(-1);
      expect(arrowY({ operation: op(o), flip: flip(true), flip_rule: rule2 })).toBe(1);
    }
  });

  it("keeps a Remove saved before flip_rule on the old rule (flip meant along the normal)", () => {
    expect(arrowY({ operation: op("remove"), flip: flip(true) })).toBe(-1);
    expect(arrowY({ operation: op("remove"), flip: flip(false) })).toBe(1);
    expect(arrowY({ operation: op("new"), flip: flip(true) })).toBe(1);
  });
});

describe("extrude arrow names its world axis (usability run: typed X came out mirrored on a back face)", () => {
  const label = (params: Record<string, ParamValue>) =>
    previewLabels({ kind: "extrude", params: { profiles: { t: "refs", v: ["region:cs:c"] }, depth: { t: "expr", v: "20 mm" }, flip_rule: rule2, ...params } }, sources)[0];
  it("says +/− and the axis", () => {
    expect(label({}).text).toBe("20.00 mm · \u2212Y");
    expect(label({ flip: flip(true) }).text).toBe("20.00 mm · +Y");
    expect(label({ end: op("symmetric") }).text).toBe("20.00 mm symmetric · ±Y");
    expect(label({ end: op("through_all") }).text).toBe("Through all · \u2212Y");
    expect(label({ end: op("through_all_both") }).text).toBe("Through all, both sides · ±Y");
    expect(axisWord([0.6, 0.8, 0])).toBe("");
  });
  it("starts the arrow at the start offset", () => {
    const l = label({ start_offset: { t: "expr", v: "5 mm" } });
    expect(l.from).toEqual([0, 52.5, 20]);
    expect(l.at).toEqual([0, 32.5, 20]);
  });
});

describe("thin extrude from open curves keeps its drag arrow", () => {
  const withSketch = {
    ...sources,
    sketchOf: () => ({ points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 30, y: 0 }], entities: [{ type: "line", id: "l1", p1: "a", p2: "b" }], constraints: [] }),
  } as unknown as LabelSources;
  const params = (thin: string): Record<string, ParamValue> => ({
    profiles: { t: "refs", v: [] },
    thin: op(thin),
    thin_curves: { t: "refs", v: ["sline:cs:l1"] },
    depth: { t: "expr", v: "20 mm" },
    flip_rule: rule2,
  });
  it("anchors at the first curve's middle", () => {
    const l = previewLabels({ kind: "extrude", params: params("midplane") }, withSketch)[0];
    expect(l.from).toEqual([15, 57.5, 0]);
    expect(l.drag?.key).toBe("depth");
  });
  it("has no arrow with Thin off and no region", () => {
    expect(previewLabels({ kind: "extrude", params: params("off") }, withSketch)).toEqual([]);
  });
});

describe("fillet and chamfer labels say how they are sized", () => {
  // An edge from (0,0,0) to (10,0,0).
  const edgeSources = {
    ...sources,
    bodies: [{ id: "b", faces: [], faceInfo: [], edges: [{ ref: "edge:e1", points: [0, 0, 0, 5, 0, 0, 10, 0, 0] }] }],
  } as unknown as LabelSources;
  const e = (v: string): ParamValue => ({ t: "expr", v });
  const label = (kind: string, params: Record<string, ParamValue>, status?: unknown) =>
    previewLabels({ kind, params: { edges: { t: "refs", v: ["edge:e1"] }, ...params }, status: status as never }, edgeSources);
  it("labels a two-distance and a distance-angle chamfer", () => {
    const at = label("chamfer", { distance: e("2 mm") });
    expect(at[0].text).toBe("2.00 mm");
    expect(label("chamfer", { type: op("two"), distance: e("2 mm"), distance2: e("5 mm") })[0].text).toBe("2.00 mm × 5.00 mm");
    expect(label("chamfer", { type: op("angle"), distance: e("2 mm"), angle: e("30 deg") })[0].text).toBe("2.00 mm × 30 deg");
  });
  it("puts a variable fillet's two radii at the ends the rebuild reports", () => {
    const params = { type: op("variable"), radius: e("1 mm"), radius2: e("3 mm") };
    const before = label("fillet", params);
    expect(before[0].text).toBe("R1.00 mm → R3.00 mm");
    const after = label("fillet", params, { status: "ok", data: { ends: [{ start: [10, 0, 0], end: [0, 0, 0] }] } });
    expect(after.map((l) => [l.text, l.at, l.drag?.key])).toEqual([
      ["R1.00 mm", [10, 0, 0], "radius"],
      ["R3.00 mm", [0, 0, 0], "radius2"],
    ]);
  });
});
