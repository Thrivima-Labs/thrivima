import { describe, expect, it } from "vitest";
import { boxFaceRefs, boxOps, cutoutOps, extrudeProfileOps, holeSketch, HOLE_POINT_ID, RECT_REGION_ID, SQUARE_REGION_ID, parsePolygon, polygonArea, polygonRegionId, polygonSketch, squareSketch, rectSketch } from "./primitives";

describe("squareSketch", () => {
  it("is a closed 20 mm square whose region id is the four lines", () => {
    const s = squareSketch(20);
    expect(s.points).toHaveLength(4);
    expect(s.entities.map((e) => e.id).sort()).toEqual(["l1", "l2", "l3", "l4"]);
    expect(SQUARE_REGION_ID).toBe("l1+l2+l3+l4");
    const xs = s.points.map((p) => p.x).sort((a, b) => a - b);
    expect(xs[0]).toBe(-10);
    expect(xs[3]).toBe(10);
  });
});

describe("boxOps", () => {
  it("adds a sketch and an extrude of that square, and a chamfer on the predicted faces", () => {
    const ops = boxOps({
      tabId: "t",
      sketchId: "sk",
      extrudeId: "ex",
      chamferId: "ch",
      sketchName: "Sketch 1",
      extrudeName: "Cube",
      chamferName: "Chamfer 1",
      sketchOrder: "a",
      extrudeOrder: "b",
      chamferOrder: "c",
      sizeMm: 20,
      chamferMm: 1,
    });
    expect(ops.map((o) => o.op)).toEqual(["add_feature", "add_feature", "add_feature"]);
    const sketch = ops[0] as unknown as { feature: { params: { geometry: { v: { entities: { id: string }[] } }; plane: { v: string[] } } } };
    expect(sketch.feature.params.plane.v).toEqual(["plane:top"]);
    const extrude = ops[1] as unknown as { feature: { kind: string; params: { profiles: { v: string[] }; depth: { v: string } } } };
    expect(extrude.feature.kind).toBe("extrude");
    expect(extrude.feature.params.profiles.v).toEqual([`region:sk:${SQUARE_REGION_ID}`]);
    expect(extrude.feature.params.depth.v).toBe("20 mm");
    const chamfer = ops[2] as unknown as { feature: { kind: string; params: { edges: { v: string[] }; distance: { v: string } } } };
    expect(chamfer.feature.kind).toBe("chamfer");
    expect(chamfer.feature.params.edges.v).toEqual(boxFaceRefs("ex"));
    expect(chamfer.feature.params.distance.v).toBe("1 mm");
  });
});

describe("rectSketch", () => {
  it("is a closed rectangle centred on (cx, cy) whose region id is the four lines", () => {
    const s = rectSketch(16, 13.5, 2, -1);
    expect(s.points.map((p) => [p.x, p.y])).toEqual([
      [-6, -7.75],
      [10, -7.75],
      [10, 5.75],
      [-6, 5.75],
    ]);
    expect(s.entities.map((e) => e.id)).toEqual(["l1", "l2", "l3", "l4"]);
    expect(RECT_REGION_ID).toBe(SQUARE_REGION_ID);
  });
});

describe("cutoutOps", () => {
  it("sketches a rectangle on the face and extrudes it as a through-all remove", () => {
    const ops = cutoutOps({
      tabId: "t",
      sketchId: "sk",
      extrudeId: "ex",
      sketchName: "Sketch 1",
      extrudeName: "Ethernet Port",
      sketchOrder: "a",
      extrudeOrder: "b",
      face: "face:case.script.19",
      widthMm: 16,
      heightMm: 13.5,
      xMm: 0,
      yMm: 0,
      end: "through_all",
    });
    expect(ops).toHaveLength(2);
    const sketch = ops[0] as unknown as { feature: { params: { plane: { v: string[] }; geometry: { v: { points: unknown[] } } } } };
    expect(sketch.feature.params.plane.v).toEqual(["face:case.script.19"]);
    expect(sketch.feature.params.geometry.v.points).toHaveLength(4);
    const extrude = ops[1] as unknown as { feature: { kind: string; params: { profiles: { v: string[] }; operation: { v: string }; end: { v: string } } } };
    expect(extrude.feature.kind).toBe("extrude");
    expect(extrude.feature.params.operation.v).toBe("remove");
    expect(extrude.feature.params.end.v).toBe("through_all");
    expect(extrude.feature.params.profiles.v).toEqual([`region:sk:${RECT_REGION_ID}`]);
  });
});

describe("polygonSketch", () => {
  it("closes a triangle, fixes every vertex, and names the region from sorted line ids", () => {
    const pts: [number, number][] = [[-20, -40], [20, -40], [0, 40]];
    expect(parsePolygon([...pts, pts[0]])).toEqual(pts);
    expect(parsePolygon(pts.map(([x, y]) => ({ x, y })))).toEqual(pts);
    expect(Math.abs(polygonArea(pts))).toBeGreaterThan(1000);
    const s = polygonSketch(pts);
    expect(s.points).toHaveLength(3);
    expect(s.entities.map((e) => e.id)).toEqual(["l1", "l2", "l3"]);
    expect(s.constraints).toHaveLength(3);
    expect(polygonRegionId(3)).toBe("l1+l2+l3");
  });
});

describe("extrudeProfileOps", () => {
  it("extrudes a hull outline on Top with draft", () => {
    const ops = extrudeProfileOps({
      tabId: "t",
      sketchId: "sk",
      extrudeId: "ex",
      sketchName: "Sketch 1",
      extrudeName: "Hull",
      sketchOrder: "a",
      extrudeOrder: "b",
      plane: "plane:top",
      points: [[-15, -40], [15, -40], [12, 10], [0, 45], [-12, 10]],
      depthMm: 20,
      draftDeg: 8,
    });
    expect(ops).toHaveLength(2);
    const extrude = ops[1] as unknown as { feature: { name: string; params: { profiles: { v: string[] }; draft: { v: string }; depth: { v: string } } } };
    expect(extrude.feature.name).toBe("Hull");
    expect(extrude.feature.params.profiles.v).toEqual(["region:sk:l1+l2+l3+l4+l5"]);
    expect(extrude.feature.params.draft.v).toBe("8 deg");
    expect(extrude.feature.params.depth.v).toBe("20 mm");
  });
});

describe("holeSketch", () => {
  it("is a fixed point the Hole feature can reference as spoint:<sketch>:h", () => {
    const s = holeSketch(3, -2);
    expect(s.points).toEqual([{ id: HOLE_POINT_ID, x: 3, y: -2 }]);
    expect(s.constraints).toEqual([{ type: "fix", p: "h", x: 3, y: -2 }]);
  });
});
