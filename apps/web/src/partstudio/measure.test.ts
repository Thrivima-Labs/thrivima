import { describe, expect, it } from "vitest";
import { measureSelection, type MeasureReadout } from "./measure";
import type { RegenBody } from "./regen";

function body(partial: Partial<RegenBody> & Pick<RegenBody, "id">): RegenBody {
  return {
    kind: "solid",
    positions: new Float32Array(),
    indices: new Uint32Array(),
    faceInfo: [],
    ...partial,
  };
}

const text = (r: MeasureReadout | null) => r?.text ?? null;

describe("measureSelection", () => {
  const edge = body({
    id: "b1",
    edges: [{ ref: "edge:f1.side|f1.end", points: new Float32Array([0, 0, 0, 40, 0, 0]) }],
    faceInfo: [{ ref: "face:f1.end", start: 0, count: 3, type: "plane", area: 100, origin: [0, 0, 0], normal: [0, 0, 1] }],
  });

  it("reports the length of one edge and pins the label at its midpoint", () => {
    const r = measureSelection([edge], ["edge:f1.side|f1.end"]);
    expect(r?.text).toBe("Length 40.00 mm");
    expect(r?.anchor).toEqual([20, 0, 0]);
  });

  it("reports a diameter for a closed circular edge", () => {
    const n = 32;
    const pts: number[] = [];
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      pts.push(Math.cos(a) * 10, Math.sin(a) * 10, 0);
    }
    const round = body({
      id: "b1",
      edges: [{ ref: "edge:f1.cyl|f1.end", points: new Float32Array(pts) }],
      faceInfo: [{ ref: "face:f1.cyl", start: 0, count: 3, type: "cylinder", area: 100, radius: 10, origin: [0, 0, 5] }],
    });
    expect(text(measureSelection([round], ["edge:f1.cyl|f1.end"]))).toBe("Diameter 20.00 mm");
  });

  it("reports an arc's length and the face radius", () => {
    const pts: number[] = [];
    for (let i = 0; i <= 8; i++) {
      const a = (i / 8) * (Math.PI / 2);
      pts.push(Math.cos(a) * 10, Math.sin(a) * 10, 0);
    }
    const arc = body({
      id: "b1",
      edges: [{ ref: "edge:f1.cyl|f1.side", points: new Float32Array(pts) }],
      faceInfo: [{ ref: "face:f1.cyl", start: 0, count: 3, type: "cylinder", radius: 10, origin: [0, 0, 0] }],
    });
    expect(text(measureSelection([arc], ["edge:f1.cyl|f1.side"]))).toBe("Length 15.68 mm · Radius 10.00 mm");
  });

  it("reports the area of one face and the distance between two parallel faces", () => {
    const box = body({
      id: "b1",
      faceInfo: [
        { ref: "face:f1.a", start: 0, count: 3, type: "plane", area: 100, origin: [0, 0, 0], normal: [0, 0, 1] },
        { ref: "face:f1.b", start: 3, count: 3, type: "plane", area: 80, origin: [0, 0, 25], normal: [0, 0, -1] },
        { ref: "face:f1.c", start: 6, count: 3, type: "plane", area: 40, origin: [0, 0, 0], normal: [1, 0, 0] },
      ],
    });
    expect(text(measureSelection([box], ["face:f1.a"]))).toBe("Area 100.00 mm²");
    expect(text(measureSelection([box], ["face:f1.a", "face:f1.b"]))).toBe("Distance 25.00 mm");
    expect(text(measureSelection([box], ["face:f1.a", "face:f1.c"]))).toBe("Angle 90.00°");
  });

  it("adds a diameter when the face carries a radius", () => {
    const cyl = body({
      id: "b1",
      faceInfo: [{ ref: "face:f1.cyl", start: 0, count: 3, type: "cylinder", area: 100, radius: 10, origin: [0, 0, 0] }],
    });
    expect(text(measureSelection([cyl], ["face:f1.cyl"]))).toBe("Area 100.00 mm² · Diameter 20.00 mm");
  });

  it("measures parallel edges, and the angle between edges that are not", () => {
    const pair = body({
      id: "b1",
      edges: [
        { ref: "edge:a", points: new Float32Array([0, 0, 0, 10, 0, 0]) },
        { ref: "edge:b", points: new Float32Array([0, 5, 0, 10, 5, 0]) },
        { ref: "edge:c", points: new Float32Array([0, 0, 0, 0, 10, 0]) },
      ],
      faceInfo: [],
    });
    expect(text(measureSelection([pair], ["edge:a", "edge:b"]))).toBe("Distance 5.00 mm");
    expect(text(measureSelection([pair], ["edge:a", "edge:c"]))).toBe("Angle 90.00°");
    const skew = body({
      id: "b1",
      edges: [
        { ref: "edge:a", points: new Float32Array([0, 0, 0, 10, 0, 0]) },
        { ref: "edge:d", points: new Float32Array([0, 0, 5, 0, 10, 5]) },
      ],
      faceInfo: [],
    });
    expect(text(measureSelection([skew], ["edge:a", "edge:d"]))).toBe("Angle 90.00° · Distance 5.00 mm");
  });

  it("sums several edges and keeps a length correct under a placement", () => {
    const m = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 5, 1]);
    const moved = body({
      id: "b1",
      matrix: m,
      edges: [
        { ref: "edge:a", points: new Float32Array([0, 0, 0, 10, 0, 0]) },
        { ref: "edge:b", points: new Float32Array([0, 0, 0, 0, 10, 0]) },
        { ref: "edge:c", points: new Float32Array([0, 0, 0, 0, 0, 10]) },
      ],
      faceInfo: [],
    });
    const r = measureSelection([moved], ["edge:a"]);
    expect(r?.text).toBe("Length 10.00 mm");
    expect(r?.anchor?.[2]).toBeCloseTo(5);
    expect(text(measureSelection([moved], ["edge:a", "edge:b", "edge:c"]))).toBe("Length 30.00 mm");
  });

  it("reports a part's volume and nothing for a ref the model does not have", () => {
    const part = body({ id: "b1", mass: { volume: 2500, area: 1, com: [0, 0, 0] }, faceInfo: [] });
    expect(text(measureSelection([part], ["body:b1"]))).toBe("Volume 2.5000 cm³");
    expect(measureSelection([part], [])).toBeNull();
    expect(measureSelection([part], ["edge:nope"])).toBeNull();
  });

  describe("vertices", () => {
    // A 40 x 10 plate's top face at z = 5, with the edges between it and two sides.
    const plate = body({
      id: "b1",
      edges: [
        { ref: "edge:s1|top", points: new Float32Array([0, 0, 5, 40, 0, 5]) },
        { ref: "edge:s2|top", points: new Float32Array([40, 0, 5, 40, 10, 5]) },
        { ref: "edge:s1|s2", points: new Float32Array([40, 0, 5, 40, 0, 0]) },
      ],
      faceInfo: [
        { ref: "face:top", start: 0, count: 3, type: "plane", area: 400, origin: [20, 5, 5], normal: [0, 0, 1] },
        { ref: "face:base", start: 3, count: 3, type: "plane", area: 400, origin: [20, 5, 0], normal: [0, 0, -1] },
        { ref: "face:pin", start: 6, count: 3, type: "cylinder", area: 50, radius: 2, axis: { origin: [10, 5, 0], dir: [0, 0, 1] } },
      ],
    });

    it("says where one vertex is", () => {
      const r = measureSelection([plate], ["vertex:s1|s2|top"]);
      expect(r?.text).toBe("X 40.00 mm · Y 0.00 mm · Z 5.00 mm");
      expect(r?.anchor).toEqual([40, 0, 5]);
    });

    it("gives the distance between two vertices, with its parts when it runs across axes", () => {
      expect(text(measureSelection([plate], ["vertex:s1|top", "vertex:s1|s2|top"]))).toBe("Distance 40.00 mm");
      expect(text(measureSelection([plate], ["vertex:s1|top", "vertex:s2|top"]))).toBe("Distance 41.23 mm · ΔX 40.00 mm · ΔY 10.00 mm · ΔZ 0.00 mm");
    });

    it("measures from a vertex to a flat face along its normal, and to a round face's axis", () => {
      expect(text(measureSelection([plate], ["vertex:s1|s2", "face:base"]))).toBe("Distance 0.00 mm");
      expect(text(measureSelection([plate], ["face:base", "vertex:s1|s2|top"]))).toBe("Distance 5.00 mm");
      expect(text(measureSelection([plate], ["vertex:s1|top", "face:pin"]))).toBe("Distance 11.18 mm");
    });

    it("measures from a vertex to the nearest point of an edge", () => {
      expect(text(measureSelection([plate], ["vertex:s1|top", "edge:s2|top"]))).toBe("Distance 40.00 mm");
    });

    it("follows the body's placement", () => {
      const moved = { ...plate, matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 100, 1]) };
      expect(measureSelection([moved], ["vertex:s1|s2|top"])?.anchor).toEqual([40, 0, 105]);
    });
  });
});
