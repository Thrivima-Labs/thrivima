import { describe, expect, it } from "vitest";
import { bodyLook, faceColorAttribute } from "./materials";
import type { ViewBody } from "./types";

// Two faces of two triangles each, every face with its own vertices (as kernel meshes are).
const body = (faceColor: [number, number, number] | null, extra: Partial<ViewBody> = {}): ViewBody => ({
  id: "b",
  positions: new Float32Array(8 * 3),
  normals: new Float32Array(8 * 3),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]),
  color: [0.5, 0.5, 0.5, 1],
  faces: [{ ref: "face:a", start: 0, count: 6 }, { ref: "face:b", start: 6, count: 6, color: faceColor }],
  ...extra,
});

describe("STEP face colours", () => {
  it("leave uncoloured faces at the body's colour and give coloured faces theirs", () => {
    const c = faceColorAttribute(body([0.5, 0.5, 0.5]))!;
    expect([...c]).toEqual(new Array(24).fill(1));
    const red = faceColorAttribute(body([1, 0, 0]))!;
    expect([...red.slice(0, 12)]).toEqual(new Array(12).fill(1));
    // Linear red over linear 50 % grey (0.214).
    expect(red[12]).toBeCloseTo(1 / 0.214, 2);
    expect(red[13]).toBe(0);
  });
  it("are drawn only when the body shows its own colour", () => {
    expect(faceColorAttribute(body(null))).toBeNull();
    expect(bodyLook(body([1, 0, 0]), { transmission: false }).faceColors).toBe(true);
    expect(bodyLook(body([1, 0, 0], { appearance: { preset: "cad-satin", tint: [0.2, 0.6, 0.6] } }), { transmission: false }).faceColors).toBeFalsy();
    expect(bodyLook(body([1, 0, 0], { ghost: true }), { transmission: false }).faceColors).toBeFalsy();
    expect(bodyLook(body([1, 0, 0], { role: "preview-add" }), { transmission: false }).faceColors).toBeFalsy();
  });
});
