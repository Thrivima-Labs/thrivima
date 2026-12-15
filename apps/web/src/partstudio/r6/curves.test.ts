import { describe, expect, it } from "vitest";
import { CURVES_BODY, curvesBody, describeCurve, parseCurveRef, polylineLength } from "./curves";

const pts = (...p: number[]) => new Float32Array(p);

describe("curves in the view", () => {
  it("draws every curve as an edge of one body that is never a part, leaving hidden features out", () => {
    const result = {
      curves: [
        { ref: "curve:s3:l1", feature: "s3", points: pts(0, 0, 0, 0, 0, 10) },
        { ref: "curve:hx:helix", feature: "hx", points: pts(1, 0, 0, 0, 1, 1) },
      ],
    };
    const b = curvesBody(result)!;
    expect(b.id).toBe(CURVES_BODY);
    expect(b.indices.length).toBe(0);
    expect(b.edges!.map((e) => e.ref)).toEqual(["curve:s3:l1", "curve:hx:helix"]);
    expect(curvesBody(result, new Set(["s3", "hx"]))).toBeNull();
    expect(curvesBody({})).toBeNull();
  });

  it("names curves after their feature", () => {
    const name = (id: string) => ({ s3: "3D sketch 1", hx: "Helix 1" })[id];
    expect(parseCurveRef("curve:s3:l1")).toEqual({ feature: "s3", entity: "l1" });
    expect(parseCurveRef("curve:hx")).toEqual({ feature: "hx", entity: null });
    expect(parseCurveRef("edge:x")).toBeNull();
    expect(describeCurve("curve:hx:helix", name)).toBe("Helix 1");
    expect(describeCurve("curve:s3:l1", name)).toBe("3D sketch 1 · l1");
    expect(describeCurve("curve:s3:l1~l2", name)).toBe("3D sketch 1 · bend l1–l2");
    expect(describeCurve("face:x", name)).toBeNull();
  });

  it("measures a polyline", () => {
    expect(polylineLength(pts(0, 0, 0, 3, 4, 0, 3, 4, 12))).toBeCloseTo(17);
  });
});
