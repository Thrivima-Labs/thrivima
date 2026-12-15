import { describe, expect, it } from "vitest";
import type { Feature, PartStudio } from "../doc/types";
import { studioContext, type StudioSnapshot } from "../ai/context";
import { bodyLook, faceTintAttribute } from "../viewport/materials";
import type { ViewBody } from "../viewport/types";
import { FEATURE_COLORS, faceTints, featureColorOp, parseFeatureColors, withFaceTints, type Rgb3 } from "./featureColors";

const RED: Rgb3 = [1, 0, 0];
const BLUE: Rgb3 = [0, 0, 1];

// Four faces of two triangles each: a boss (ex2) on a block (ex1), as one part.
const faces = [
  { ref: "face:ex1.end", start: 0, count: 6 },
  { ref: "face:ex2.side.l1", start: 6, count: 6 },
  { ref: "face:ex2.end", start: 12, count: 6 },
  { ref: "face:ex1.start", start: 18, count: 6 },
];
const body = (extra: Partial<ViewBody> = {}): ViewBody => ({
  id: "ex1",
  positions: new Float32Array(16 * 3),
  normals: new Float32Array(16 * 3),
  indices: new Uint32Array(Array.from({ length: 4 }, (_, f) => [0, 1, 2, 0, 2, 3].map((i) => f * 4 + i)).flat()),
  faces,
  ...extra,
});

describe("feature colours → face ranges", () => {
  it("covers exactly the faces the coloured feature made, touching ranges merged", () => {
    expect(faceTints(faces, { ex2: RED })).toEqual([{ start: 6, count: 12, color: RED }]);
    expect(faceTints(faces, { ex1: BLUE })).toEqual([{ start: 0, count: 6, color: BLUE }, { start: 18, count: 6, color: BLUE }]);
    // Two features of one colour still merge where they touch; different colours do not.
    expect(faceTints(faces, { ex1: [0, 0, 1], ex2: [0, 0, 1] })).toEqual([{ start: 0, count: 24, color: BLUE }]);
    expect(faceTints(faces, { ex1: BLUE, ex2: RED })).toHaveLength(3);
  });

  it("ignores colours of features that made no face (deleted, sketches) and bodies without faces", () => {
    expect(faceTints(faces, { gone: RED })).toBeUndefined();
    expect(faceTints(undefined, { ex1: RED })).toBeUndefined();
    const plain = body();
    const out = withFaceTints([plain], { gone: RED });
    expect(out[0]).toBe(plain);
    // No colours at all: the very same array, so nothing downstream rebuilds.
    const list = [plain];
    expect(withFaceTints(list, {})).toBe(list);
    expect(withFaceTints(list, { ex2: RED })[0].faceTints).toEqual([{ start: 6, count: 12, color: RED }]);
  });

  it("stays fast on thousands of faces", () => {
    const many = Array.from({ length: 20000 }, (_, i) => ({ ref: `face:f${i % 50}.s${i}`, start: i * 6, count: 6 }));
    const t = performance.now();
    const runs = faceTints(many, { f7: RED })!;
    expect(runs).toHaveLength(400);
    expect(performance.now() - t).toBeLessThan(50);
  });

  it("is one set_entry, cleared with null", () => {
    expect(featureColorOp("t", "ex2", [0.12345, 0.5, 1])).toEqual({ op: "set_entry", tab: "t", collection: FEATURE_COLORS, id: "ex2", value: { color: [0.123, 0.5, 1] } });
    expect(featureColorOp("t", "ex2", null)).toMatchObject({ value: null });
    expect(parseFeatureColors({ ex2: { color: [0.123, 0.5, 1] }, bad: { color: "red" } })).toEqual({ ex2: [0.123, 0.5, 1] });
  });
});

describe("drawing them", () => {
  it("paints tinted faces their colour and the rest the body's base (linear)", () => {
    const b = body({ faceTints: [{ start: 6, count: 12, color: RED }] });
    const c = faceTintAttribute(b, [0.2, 0.3, 0.4], false);
    expect([...c.slice(0, 3)].map((v) => +v.toFixed(3))).toEqual([0.2, 0.3, 0.4]);
    expect([...c.slice(4 * 3, 4 * 3 + 3)]).toEqual([1, 0, 0]);
    expect([...c.slice(11 * 3, 11 * 3 + 3)]).toEqual([1, 0, 0]);
    expect([...c.slice(12 * 3, 12 * 3 + 3)].map((v) => +v.toFixed(3))).toEqual([0.2, 0.3, 0.4]);
  });

  it("win over a part colour, but not on previews, ghosts or meshes without normals", () => {
    const tinted = { faceTints: [{ start: 0, count: 6, color: RED }] as ViewBody["faceTints"] };
    expect(bodyLook(body({ ...tinted, appearance: { preset: "scad-color", tint: [0.2, 0.6, 0.6] } }), { transmission: false }).faceTints).toBe(true);
    expect(bodyLook(body(tinted), { transmission: false }).faceTints).toBe(true);
    expect(bodyLook(body(), { transmission: false }).faceTints).toBeFalsy();
    expect(bodyLook(body({ ...tinted, ghost: true }), { transmission: false }).faceTints).toBeFalsy();
    expect(bodyLook(body({ ...tinted, role: "preview-add" }), { transmission: false }).faceTints).toBeFalsy();
    expect(bodyLook(body({ ...tinted, normals: undefined }), { transmission: false }).faceTints).toBeFalsy();
    // Opacity is the body's, so a see-through part stays see-through.
    expect(bodyLook(body({ ...tinted, appearance: { preset: "cad-satin", opacity: 0.4 } }), { transmission: false }).opacity).toBe(0.4);
  });
});

describe("the Assistant's context", () => {
  it("lists a coloured feature's colour and name", () => {
    const ex: Feature = { id: "ex2", name: "Boss", order: "b", kind: "extrude", suppressed: false, params: {} };
    const ps: PartStudio = { variables: {}, features: { ex2: ex }, collections: { [FEATURE_COLORS]: { ex2: { color: [0.82, 0.24, 0.24] } } } };
    const snap: StudioSnapshot = {
      tabId: "t", tabName: "Component 1", units: "mm", features: [ex], ps, selection: [],
      names: { feature: () => "Boss", order: () => 0 },
      result: { bodies: [], features: { ex2: { status: "ok" } }, planes: {} },
    };
    expect((studioContext(snap).features as Record<string, unknown>[])[0]).toMatchObject({ id: "ex2", color: "#d13d3d", color_name: "red" });
    expect((studioContext({ ...snap, ps: { ...ps, collections: {} } }).features as Record<string, unknown>[])[0].color).toBeUndefined();
  });
});
