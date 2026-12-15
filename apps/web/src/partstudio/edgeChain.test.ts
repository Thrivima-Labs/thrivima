import { describe, expect, it } from "vitest";
import { edgeFaces, edgeMidpoint, edgePosition, edgeReuse, faceDirection, tangentChain } from "./edgeChain";

const line = (ref: string, a: number[], b: number[]) => ({ ref, points: new Float32Array([...a, ...b]) });
/** A quarter arc of radius r about (cx, cy) at z = 0, from angle a0 to a1 (degrees). */
const arc = (ref: string, cx: number, cy: number, r: number, a0: number, a1: number, n = 8) => {
  const pts: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
    pts.push(cx + r * Math.cos(t), cy + r * Math.sin(t), 0);
  }
  return { ref, points: new Float32Array(pts) };
};

describe("tangentChain", () => {
  // A rounded corner: line a along +X to (10, 0), arc to (12, 2), line b up +Y. A kinked line c leaves (0, 0) along +Y.
  const edges = [line("a", [0, 0, 0], [10, 0, 0]), arc("r", 10, 2, 2, -90, 0), line("b", [12, 2, 0], [12, 20, 0]), line("c", [0, 0, 0], [0, 10, 0])];

  it("follows smooth joins and stops at a kink", () => {
    expect(tangentChain(edges, "a").sort()).toEqual(["a", "b", "r"]);
    expect(tangentChain(edges, "b").sort()).toEqual(["a", "b", "r"]);
  });

  it("an edge with only kinked neighbours is a chain of one", () => {
    expect(tangentChain(edges, "c")).toEqual(["c"]);
  });

  it("an unknown edge gives nothing", () => {
    expect(tangentChain(edges, "zz")).toEqual([]);
  });
});

describe("edge names", () => {
  it("midpoint halfway along the polyline", () => {
    expect(edgeMidpoint(new Float32Array([0, 0, 0, 10, 0, 0, 10, 10, 0]))).toEqual([10, 0, 0]);
  });

  it("position reads in the unit, with true minus signs", () => {
    expect(edgePosition(new Float32Array([-30, -20, 0, -30, -20, 20]))).toBe("at (−30.0, −20.0, 10.0)");
    expect(edgePosition(new Float32Array([0, 0, 0, 25.4, 0, 0]), 25.4)).toBe("at (0.5, 0, 0)");
  });

  it("face pair drops the shared owner", () => {
    const name = (f: string) => (f.endsWith(".end") ? "End face of Extrude 1" : "+Y face of Extrude 1");
    expect(edgeFaces("edge:f1.end|f1.side2", name)).toBe("End face × +Y face");
    expect(edgeFaces("edge:f1.end|f2.end#2", (f) => (f.includes("f1") ? "End face of Extrude 1" : "End face of Extrude 2"))).toBe("End face of Extrude 1 × End face of Extrude 2");
    expect(edgeFaces("face:f1.end", name)).toBeNull();
  });

  it("side faces are named by where they look", () => {
    const bodies = [{ faceInfo: [{ ref: "face:f.s1", type: "plane", normal: [0, -1, 0] }, { ref: "face:f.c", type: "cylinder" }, { ref: "face:f.s2", type: "plane", normal: [0.7, 0.7, 0] }] }];
    expect(faceDirection(bodies, "face:f.s1")).toBe("−Y face");
    expect(faceDirection(bodies, "face:f.c")).toBe("Round face");
    expect(faceDirection(bodies, "face:f.s2")).toBe("Slanted face");
    expect(faceDirection(bodies, "face:none")).toBeNull();
  });
});

describe("edgeReuse", () => {
  const features = [
    { id: "x", name: "Extrude 1", kind: "extrude", params: {} },
    { id: "f1", name: "Fillet 1", kind: "fillet", params: { edges: { t: "refs", v: ["edge:a|b", "edge:c|d"] } } },
    { id: "f2", name: "Fillet 2", kind: "fillet", suppressed: true, params: { edges: { t: "refs", v: ["edge:e|f"] } } },
    { id: "d", name: "Fillet 3", kind: "fillet", params: { edges: { t: "refs", v: ["edge:a|b"] } } },
  ];

  it("names the other fillet that already takes an edge", () => {
    expect([...edgeReuse(features, "d", ["edge:a|b", "edge:x|y"])]).toEqual([["edge:a|b", "Fillet 1"]]);
  });

  it("ignores the draft itself and suppressed features", () => {
    expect(edgeReuse(features, "f1", ["edge:c|d", "edge:e|f"]).size).toBe(0);
  });
});
