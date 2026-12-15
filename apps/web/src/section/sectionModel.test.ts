import { describe, expect, it } from "vitest";
import { DEFAULT_SECTION, sectionPlane, type ActiveSection } from "@graphicad/ai-core";
import { isCutAway } from "../viewport/section";
import type { ViewBody } from "../viewport/types";
import { clipSketchReferences, faceSource, formatSectionOffset, offsetRange, offsetStep, slideSectionOffset, toViewSection } from "./sectionModel";

const on = (patch: Partial<ActiveSection> = {}): ActiveSection => ({ ...DEFAULT_SECTION, on: true, ...patch });

/** A 10 mm cube from the origin; face "top" is two triangles at z = 10, face "slant" is not flat. */
function cube(id: string, matrix?: number[]): ViewBody {
  const positions = new Float32Array([0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10, 0, 0, 0, 10, 0, 0, 10, 10, 5]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 2]);
  return { id, positions, indices, faces: [{ ref: "face:top", start: 0, count: 6 }, { ref: "face:slant", start: 6, count: 6 }], ...(matrix ? { matrix: new Float32Array(matrix) } : {}) };
}

describe("toViewSection", () => {
  it("is null while the section is off", () => {
    expect(toViewSection(null, ["a"])).toBeNull();
    expect(toViewSection(on({ on: false }), ["a"])).toBeNull();
  });

  it("carries the plane, cap and ghost the view draws", () => {
    const v = toViewSection(on({ offset: 5, cap: { on: true, hatch: true, opacity: 0.5, color: "body" }, ghost: { on: true, opacity: 0.15 } }), ["a"])!;
    expect(v.planes).toEqual([{ normal: [1, 0, 0], constant: 5 }]);
    expect(v.bodies).toBeNull();
    expect(v.cap).toEqual({ color: "body", hatch: true, opacity: 0.5 });
    expect(v.ghost).toBe(0.15);
    expect(isCutAway(v.planes, [6, 0, 0])).toBe(true);
    expect(isCutAway(v.planes, [4, 0, 0])).toBe(false);
  });

  it("scopes to the drawn bodies it names, and a hollow cut has no cap", () => {
    const v = toViewSection(on({ scope: { kind: "bodies", bodies: ["i1", "gone"] }, cap: { ...DEFAULT_SECTION.cap, on: false } }), ["i1", "i2", "i1/sub"])!;
    expect(v.bodies).toEqual(["i1", "i1/sub"]);
    expect(v.cap).toBeNull();
    expect(v.ghost).toBe(0);
  });
});

describe("faceSource", () => {
  it("takes a flat face's plane in world space and refuses a curved one", () => {
    const f = faceSource(cube("b"), "face:top")!;
    expect(f.normal).toEqual([0, 0, 1]);
    expect(f.origin[2]).toBeCloseTo(10);
    expect(faceSource(cube("b"), "face:slant")).toBeNull();
    expect(faceSource(cube("b"), "face:nope")).toBeNull();
    expect(faceSource(undefined, "face:top")).toBeNull();
  });

  it("places it by the body's matrix", () => {
    // Moved up 100 and turned 90° about X: +Z becomes -Y.
    const m = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 100, 1];
    const f = faceSource(cube("b", m), "face:top")!;
    expect(f.normal[1]).toBeCloseTo(-1);
    expect(f.origin[2]).toBeCloseTo(100 + 5);
    expect(f.origin[1]).toBeCloseTo(-10);
  });
});

describe("offsetRange", () => {
  it("spans the model along the normal from the source origin, and keeps the current offset reachable", () => {
    const r = offsetRange({ ...DEFAULT_SECTION, source: { kind: "axis", axis: "z" } }, [cube("a")]);
    expect(r.min).toBeLessThanOrEqual(0);
    expect(r.max).toBeGreaterThanOrEqual(10);
    expect(r.max).toBeLessThan(13);
    const far = offsetRange({ ...DEFAULT_SECTION, source: { kind: "axis", axis: "z" }, offset: 500 }, [cube("a")]);
    expect(far.max).toBeGreaterThanOrEqual(500);
    const flipped = offsetRange({ ...DEFAULT_SECTION, source: { kind: "axis", axis: "z" }, flip: true }, [cube("a")]);
    expect(flipped.min).toBeLessThanOrEqual(-10);
    expect(offsetStep({ min: 0, max: 400 })).toBe(1);
    expect(offsetStep({ min: 0, max: 4 })).toBe(0.01);
  });
});

describe("clipSketchReferences", () => {
  const refs = {
    edges: [{ ref: "edge:a", pts: [[0, 0], [10, 0]] as [number, number][] }, { ref: "edge:b", pts: [[0, 5], [4, 5]] as [number, number][] }],
    vertices: [{ ref: "vertex:1", at: [0, 0] as [number, number] }, { ref: "vertex:2", at: [10, 0] as [number, number] }],
  };
  it("drops cut corners and cuts edges at the plane (x > 6 is cut away)", () => {
    const out = clipSketchReferences(refs, (_r, x) => x - 6);
    expect(out.vertices.map((v) => v.ref)).toEqual(["vertex:1"]);
    expect(out.edges).toHaveLength(2);
    expect(out.edges[0].pts[1][0]).toBeCloseTo(6);
    expect(out.edges[1]).toBe(refs.edges[1]);
  });
  it("keeps a run that comes back into the kept half, and leaves refs the section does not cut", () => {
    const zig = { edges: [{ ref: "edge:z", pts: [[0, 0], [10, 0], [10, 2], [0, 2]] as [number, number][] }], vertices: [] };
    const out = clipSketchReferences(zig, (_r, x) => x - 5);
    expect(out.edges.map((e) => e.pts.map((p) => p.map((v) => Math.round(v))))).toEqual([[[0, 0], [5, 0]], [[5, 2], [0, 2]]]);
    expect(clipSketchReferences(refs, () => null)).toEqual(refs);
  });
});

describe("3D section arrow sliding", () => {
  it("carries the picked face anchor and offset readout in toViewSection", () => {
    const faceSec = on({
      source: { kind: "face", ref: "face:top", origin: [5, 5, 10], normal: [0, 0, 1] },
      offset: -3.5,
    });
    const v = toViewSection(faceSec, ["a"])!;
    expect(v.anchor).toEqual([5, 5, 6.5]);
    expect(v.offsetLabel).toBe("−3.5 mm");
    expect(formatSectionOffset(-0)).toBe("0 mm");
  });

  it("moves the cutting plane 1-to-1 with arrow drag across normal, flipped, and keep_other states", () => {
    for (const flip of [false, true]) {
      for (const keep_other of [false, true]) {
        const base = on({
          source: { kind: "face", ref: "face:top", origin: [5, 5, 10], normal: [0, 0, 1] },
          offset: 2,
          flip,
          keep_other,
        });
        const before = sectionPlane(base);
        // Drag +4 mm along the arrow (which always points along before.normal into the removed half)
        const nextOffset = slideSectionOffset(base, 4, 0.5, false);
        const after = sectionPlane({ ...base, offset: nextOffset });
        // The plane must advance by +4 mm along before.normal in world space!
        expect(after.constant - before.constant).toBeCloseTo(4, 3);
      }
    }
  });
});
