import { describe, expect, it } from "vitest";
import type { RegenBody } from "./regen";
import { faceInfoOf, frameRef, isPlanarFace, isSketchableRef, sketchFeatureFrame, sketchFrameOf } from "./sketchPlane";
import { PRINCIPAL_PLANES } from "./sketch/sketchModel";

const body = (faces: RegenBody["faceInfo"]): RegenBody => ({
  id: "b1",
  kind: "solid",
  positions: new Float32Array(),
  indices: new Uint32Array(),
  faceInfo: faces,
});

const planar: RegenBody["faceInfo"][number] = {
  ref: "face:ex.end",
  start: 0,
  count: 3,
  type: "plane",
  origin: [0, 0, 10],
  normal: [0, 0, 1],
};

describe("isPlanarFace", () => {
  it("accepts a kernel plane and rejects a cylinder", () => {
    expect(isPlanarFace(planar)).toBe(true);
    expect(isPlanarFace({ ...planar, type: "Plane" })).toBe(true);
    expect(isPlanarFace({
      ref: "face:ex.cyl",
      start: 0,
      count: 3,
      type: "cylinder",
      origin: [0, 0, 0],
      normal: [1, 0, 0],
      radius: 10,
      axis: { origin: [0, 0, 0], dir: [0, 0, 1] },
    })).toBe(false);
  });
});

describe("sketchFrameOf", () => {
  it("uses the origin planes, then published frames, then FaceInfo", () => {
    expect(sketchFrameOf("plane:top", {})).toEqual(PRINCIPAL_PLANES["plane:top"]);
    const published = { origin: [1, 2, 3] as [number, number, number], x: [1, 0, 0] as [number, number, number], y: [0, 1, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number] };
    expect(sketchFrameOf("face:ex.end", { "face:ex.end": published })).toEqual(published);
    const fromFace = sketchFrameOf("face:ex.end", {}, [body([planar])]);
    expect(fromFace?.origin).toEqual([0, 0, 10]);
    expect(fromFace?.n[2]).toBeCloseTo(1);
  });

  it("does not invent a frame for a curved face", () => {
    expect(sketchFrameOf("face:ex.cyl", {}, [body([{
      ref: "face:ex.cyl", start: 0, count: 3, type: "cylinder", origin: [0, 0, 0], normal: [1, 0, 0], radius: 5,
      axis: { origin: [0, 0, 0], dir: [0, 0, 1] },
    }])])).toBeNull();
  });
});

describe("isSketchableRef", () => {
  it("treats origin planes and planar faces as sketch bases", () => {
    expect(isSketchableRef("plane:front", {})).toBe(true);
    expect(isSketchableRef("face:ex.end", {}, [body([planar])])).toBe(true);
    expect(isSketchableRef("face:ex.end", { "face:ex.end": PRINCIPAL_PLANES["plane:top"] })).toBe(true);
    expect(isSketchableRef("edge:a|b", {}, [body([planar])])).toBe(false);
    expect(faceInfoOf([body([planar])], "face:ex.end")?.type).toBe("plane");
  });
});

describe("frame references", () => {
  it("reads origin, normal and x, and squares x to the normal like the kernel", () => {
    expect(frameRef("frame:1,2,3;0,0,2;1,0,0.5")).toEqual({ origin: [1, 2, 3], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] });
    expect(sketchFrameOf("frame:0,3,0;0,1,0;1,0,0", {})?.y).toEqual([0, 0, -1]);
    expect(isSketchableRef("frame:0,0,0;0,0,1", {})).toBe(true);
    expect(isSketchableRef("frame:0,0;0,0,1", {})).toBe(false);
    expect(isSketchableRef("frame:0,0,0;0,0,0", {})).toBe(false);
    expect(frameRef("frame:0,,0;0,0,1")).toBeNull();
  });
  it("keeps its own origin under the projected-origin rule", () => {
    const f = { id: "sk", params: { plane: { t: "refs", v: ["frame:5,0,7;0,0,1;1,0,0"] }, origin: { t: "choice", v: "projected" } } } as never;
    expect(sketchFeatureFrame(f, {})?.origin).toEqual([5, 0, 7]);
  });
});
