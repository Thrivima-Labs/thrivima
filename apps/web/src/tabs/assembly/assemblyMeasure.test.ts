import { describe, expect, it } from "vitest";
import type { RegenBody } from "../../partstudio/regen";
import { IDENT, type Instance, type M16 } from "./model";
import {
  describeAssemblyMeasureRef,
  highlightRefOf,
  measureAssemblyPair,
  measureAssemblySingle,
  normalizeAssemblyPick,
  parseAssemblyMeasureRef,
  type AssemblyMeasureContext,
} from "./assemblyMeasure";
import type { LeafDraw } from "./subassembly";

/** A 20×10×10 mm box centred on X:[0,20], Y:[0,10], Z:[0,10] with named planar faces and edges. */
function makeBoxBody(id = "p1"): RegenBody {
  // 8 corners of [0,20] × [0,10] × [0,10]
  const pts = [
    0, 0, 0, // 0
    20, 0, 0, // 1
    20, 10, 0, // 2
    0, 10, 0, // 3
    0, 0, 10, // 4
    20, 0, 10, // 5
    20, 10, 10, // 6
    0, 10, 10, // 7
  ];
  const indices = new Uint32Array([
    // bottom (z=0): 0-5
    0, 2, 1, 0, 3, 2,
    // top (z=10): 6-11
    4, 5, 6, 4, 6, 7,
    // left (x=0): 12-17
    0, 4, 7, 0, 7, 3,
    // right (x=20): 18-23
    1, 2, 6, 1, 6, 5,
    // front (y=0): 24-29
    0, 1, 5, 0, 5, 4,
    // back (y=10): 30-35
    3, 7, 6, 3, 6, 2,
  ]);
  return {
    id,
    name: "Block",
    kind: "solid",
    positions: new Float32Array(pts),
    normals: new Float32Array(pts.length),
    indices,
    faces: [
      { ref: "face:bottom", start: 0, count: 6 },
      { ref: "face:top", start: 6, count: 6 },
      { ref: "face:left", start: 12, count: 6 },
      { ref: "face:right", start: 18, count: 6 },
      { ref: "face:front", start: 24, count: 6 },
      { ref: "face:back", start: 30, count: 6 },
    ],
    faceInfo: [
      { ref: "face:bottom", type: "plane", area: 200, origin: [10, 5, 0], normal: [0, 0, -1], start: 0, count: 6 },
      { ref: "face:top", type: "plane", area: 200, origin: [10, 5, 10], normal: [0, 0, 1], start: 6, count: 6 },
      { ref: "face:left", type: "plane", area: 100, origin: [0, 5, 5], normal: [-1, 0, 0], start: 12, count: 6 },
      { ref: "face:right", type: "plane", area: 100, origin: [20, 5, 5], normal: [1, 0, 0], start: 18, count: 6 },
      { ref: "face:front", type: "plane", area: 200, origin: [10, 0, 5], normal: [0, -1, 0], start: 24, count: 6 },
      { ref: "face:back", type: "plane", area: 200, origin: [10, 10, 5], normal: [0, 1, 0], start: 30, count: 6 },
    ],
    edges: [
      { ref: "edge:front|top", points: new Float32Array([0, 0, 10, 20, 0, 10]) },
      { ref: "edge:right|top", points: new Float32Array([20, 0, 10, 20, 10, 10]) },
      { ref: "edge:back|top", points: new Float32Array([20, 10, 10, 0, 10, 10]) },
      { ref: "edge:left|top", points: new Float32Array([0, 10, 10, 0, 0, 10]) },
      { ref: "edge:front|right", points: new Float32Array([20, 0, 0, 20, 0, 10]) },
    ],
    mass: { volume: 2000, area: 1000, com: [10, 5, 5] },
  };
}

function translateM(tx: number, ty: number, tz: number): M16 {
  return [
    1, 0, 0, tx,
    0, 1, 0, ty,
    0, 0, 1, tz,
    0, 0, 0, 1,
  ];
}

function rotZM(deg: number, tx = 0, ty = 0, tz = 0): M16 {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [
    c, -s, 0, tx,
    s, c, 0, ty,
    0, 0, 1, tz,
    0, 0, 0, 1,
  ];
}

function makeInst(id: string, name: string, transform: M16): Instance {
  return {
    id,
    name,
    kind: "part",
    source: { document: "doc1", tab: "ps1", part: "p1" },
    transform,
    fixed: false,
    suppressed: false,
    hidden: false,
  };
}

describe("assemblyMeasure", () => {
  const sharedBox = makeBoxBody("p1");
  const i1 = makeInst("i1", "Plate 1", IDENT);
  // Placed 35 mm along X => gap between i1's right face (x=20) and i2's left face (x=35) is 15 mm.
  const i2 = makeInst("i2", "Plate 2", translateM(35, 0, 0));
  // Placed at x=0, y=30 rotated 45° about Z for angle tests.
  const i3 = makeInst("i3", "Bracket 3", rotZM(45, 0, 30, 0));

  const ctx: AssemblyMeasureContext = {
    instById: new Map([
      [i1.id, i1],
      [i2.id, i2],
      [i3.id, i3],
    ]),
    poseOf: (inst) => inst.transform,
    bodyOf: () => sharedBox,
  };

  it("parses instance, face, edge, vertex, and sub-assembly refs cleanly", () => {
    expect(parseAssemblyMeasureRef("body:i1")).toEqual({ kind: "body", instanceId: "i1", localRef: "body:i1", subPath: null });
    expect(parseAssemblyMeasureRef("i1/face:top")).toEqual({ kind: "face", instanceId: "i1", localRef: "face:top", subPath: null });
    expect(parseAssemblyMeasureRef("i1/edge:front|top")).toEqual({ kind: "edge", instanceId: "i1", localRef: "edge:front|top", subPath: null });
    expect(parseAssemblyMeasureRef("i1/vertex:front|right|top")).toEqual({ kind: "vertex", instanceId: "i1", localRef: "vertex:front|right|top", subPath: null });
    expect(parseAssemblyMeasureRef("asm1/face:top~arm.bolt")).toEqual({ kind: "face", instanceId: "asm1", localRef: "face:top", subPath: "arm/bolt" });
    expect(highlightRefOf("i1")).toBe("body:i1");
    expect(highlightRefOf("i1/face:top")).toBe("i1/face:top");
    expect(normalizeAssemblyPick({ ref: "i1/edge:front|top", kind: "edge", body: "i1", point: [0, 0, 0], depth: 1 })).toBe("i1/edge:front|top");
    expect(normalizeAssemblyPick({ ref: "", kind: "face", body: "i1", point: [0, 0, 0], depth: 1 })).toBe("body:i1");
  });

  it("measures face-to-face clearance between two instances of the exact same part without ref collisions", () => {
    // Identical local face ref ("face:right") on two different instances: 35 mm apart along X!
    const sameFace = measureAssemblyPair("i1/face:right", "i2/face:right", ctx);
    expect(sameFace).not.toBeNull();
    expect(sameFace!.min.d).toBeCloseTo(35, 3);
    expect(sameFace!.angle).toBeCloseTo(0, 3);

    // Gap between i1 right face (x=20) and i2 left face (x=35): 15 mm.
    const gap = measureAssemblyPair("i1/face:right", "i2/face:left", ctx);
    expect(gap).not.toBeNull();
    expect(gap!.min.d).toBeCloseTo(15, 3);
    expect(gap!.center!.d).toBeCloseTo(15, 3);
    expect(gap!.angle).toBeCloseTo(0, 3);
  });

  it("measures angles between rotated instances accurately", () => {
    const angled = measureAssemblyPair("i1/face:right", "i3/face:right", ctx);
    expect(angled).not.toBeNull();
    expect(angled!.angle).toBeCloseTo(45, 2);
  });

  it("measures vertex-to-vertex and whole-part distances in world coordinates", () => {
    // Vertex (20, 0, 10) on i1 to vertex (55, 0, 10) on i2 = 35 mm.
    const vv = measureAssemblyPair("i1/vertex:front|right|top", "i2/vertex:front|right|top", ctx);
    expect(vv).not.toBeNull();
    expect(vv!.min.d).toBeCloseTo(35, 3);

    // Whole part i1 [0..20] to whole part i2 [35..55]: min = 15 mm, centre-to-centre = 35 mm.
    const pp = measureAssemblyPair("body:i1", "body:i2", ctx);
    expect(pp).not.toBeNull();
    expect(pp!.min.d).toBeCloseTo(15, 3);
    expect(pp!.center!.d).toBeCloseTo(35, 3);
  });

  it("measures single entities in world space and formats readable labels", () => {
    const face = measureAssemblySingle("i1/face:top", ctx, "mm");
    expect(face?.text).toContain("200");
    expect(describeAssemblyMeasureRef("i1/face:top", ctx)).toBe("Planar face · Plate 1");

    const edge = measureAssemblySingle("i1/edge:front|top", ctx, "mm");
    expect(edge?.text).toContain("20");
    expect(describeAssemblyMeasureRef("i1/edge:front|top", ctx)).toBe("Edge · Plate 1");

    // Vertex on translated instance i2 should report world X = 55 mm!
    const vert = measureAssemblySingle("i2/vertex:front|right|top", ctx, "mm");
    expect(vert?.readouts.find((r) => r.label === "X")?.value).toBe("55.00 mm");
    expect(describeAssemblyMeasureRef("i2/vertex:front|right|top", ctx)).toBe("Vertex · Plate 2");
    expect(describeAssemblyMeasureRef("body:i2", ctx)).toBe("Plate 2");
  });

  it("measures sub-assembly child faces with compounded world transforms", () => {
    const subInst = makeInst("asm1", "Arm Subassembly", translateM(100, 0, 0));
    const leafDraw: LeafDraw = {
      leaf: {
        id: "asm1/sub/block",
        path: "sub/block",
        names: ["Arm Subassembly", "Sub", "Block"],
        source: { document: "doc1", tab: "ps1", part: "p1" },
        local: translateM(10, 0, 0),
        owner: "asm1",
      } as LeafDraw["leaf"],
      body: sharedBox,
      faces: [],
      edges: [],
    };
    const subCtx: AssemblyMeasureContext = {
      instById: new Map([
        [i1.id, i1],
        [subInst.id, subInst],
      ]),
      poseOf: (inst) => inst.transform,
      bodyOf: (inst) => (inst.id === i1.id ? sharedBox : undefined),
      subLeavesOf: (id) => (id === subInst.id ? [leafDraw] : undefined),
    };
    // i1 right face is at x=20; sub-assembly child left face is at x = 100 + 10 = 110 => gap = 90 mm.
    const pair = measureAssemblyPair("i1/face:right", "asm1/face:left~sub.block", subCtx);
    expect(pair).not.toBeNull();
    expect(pair!.min.d).toBeCloseTo(90, 3);
    expect(describeAssemblyMeasureRef("asm1/face:left~sub.block", subCtx)).toBe("Planar face · Arm Subassembly / Block");
  });
});
