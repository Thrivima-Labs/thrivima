import { describe, expect, it } from "vitest";
import type { Feature } from "../doc/types";
import { acceptsRef, consumedSketches, describeRef, facesOfFeature, missingRefs, pickFilterFor, refCount, refPrompt, sketchOfRef, sketchPickOf, type RefNames } from "./references";

const names: RefNames = {
  feature: (id) => ({ sk1: "Sketch 1", ex1: "Extrude 1", fi1: "Fillet 1" })[id],
  order: (id) => ["sk1", "ex1", "fi1"].indexOf(id),
  region: (_s, r) => (r === "r7" ? 2 : undefined),
  body: (id) => (id === "b1" ? "Part 1" : undefined),
};

const feature = (id: string, kind: string, refs: string[], suppressed = false): Feature => ({
  id, name: id, order: id, kind, suppressed, params: { entities: { t: "refs", v: refs } },
});

describe("describeRef", () => {
  it("reads like the copy rules: names, never ids", () => {
    expect(describeRef("plane:top", names)).toBe("Top plane");
    expect(describeRef("axis:z", names)).toBe("Z axis");
    expect(describeRef("region:sk1:r7", names)).toBe("Sketch 1 · region 2");
    expect(describeRef("region:sk1:r9", names)).toBe("Sketch 1 · region");
    expect(describeRef("spoint:sk1:p3", names)).toBe("Sketch 1 · point");
    expect(describeRef("face:ex1.end", names)).toBe("End face of Extrude 1");
    expect(describeRef("face:ex1.start", names)).toBe("Start face of Extrude 1");
    expect(describeRef("face:ex1.side.sk1line", names)).toBe("Face of Extrude 1");
    expect(describeRef("body:b1", names)).toBe("Part 1");
    expect(describeRef("face:zz.end", names)).toBe("Face");
  });
  it("gives an edge to the newest feature among its faces", () => {
    expect(describeRef("edge:ex1.end|fi1.fillet.ex1.side", names)).toBe("Edge of Fillet 1");
    expect(describeRef("edge:ex1.end|ex1.side.a", names)).toBe("Edge of Extrude 1");
    expect(describeRef("edge:", names)).toBe("Edge");
  });
  it("gives a vertex to the newest feature among its faces, numbered or not", () => {
    expect(describeRef("vertex:ex1.end|ex1.side.a|fi1.fillet.ex1.side", names)).toBe("Vertex of Fillet 1");
    expect(describeRef("vertex:ex1.end|ex1.side.a#2", names)).toBe("Vertex of Extrude 1");
    expect(describeRef("vertex:zz.end", names)).toBe("Vertex");
  });
});

describe("selection rules", () => {
  it("sketch fields pick on sketch planes and keep faces for depth", () => {
    expect(sketchPickOf("sketch_regions")).toBe("region");
    expect(sketchPickOf("axis")).toBe("line");
    expect(sketchPickOf("edges")).toBeNull();
    expect([...pickFilterFor("sketch_regions")]).toEqual(["face", "sketch-region"]);
    expect([...pickFilterFor("edges")]).toEqual(["edge", "face"]);
    expect([...pickFilterFor(null)]).toEqual(["face", "edge", "plane"]);
    expect(acceptsRef("sketch_regions", "face:ex1.end")).toBe(true);
    expect(acceptsRef("edges", "face:ex1.end")).toBe(true);
    expect(acceptsRef("edges", "region:sk1:r1")).toBe(false);
    expect(acceptsRef("plane", "plane:top")).toBe(true);
    expect(acceptsRef("plane", "face:ex1.end")).toBe(true);
    expect(acceptsRef("plane", "feature:pl1")).toBe(true);
  });
  it("knows which sketch a ref lives on and which sketches are used", () => {
    expect(sketchOfRef("region:sk1:r7")).toBe("sk1");
    expect(sketchOfRef("face:ex1.end")).toBeNull();
    const used = consumedSketches([feature("ex1", "extrude", ["region:sk1:r7"]), feature("ex2", "extrude", ["region:sk2:r1"], true), feature("sk3", "sketch", ["region:sk4:r1"])]);
    expect([...used]).toEqual(["sk1"]);
  });
  it("finds the faces a feature made", () => {
    const bodies = [{ faces: [{ ref: "face:ex1.end" }, { ref: "face:fi1.x" }, { ref: "face:ex10.end" }] }];
    expect(facesOfFeature(bodies, "ex1")).toEqual(["face:ex1.end"]);
  });
  it("says what is missing", () => {
    expect(missingRefs("sketch_regions", 1, null)).toBe("Select at least one region or face.");
    expect(missingRefs("plane", 1, 1)).toBe("Select a plane.");
    expect(missingRefs("edges", 1, null)).toBe("Select at least one edge or face.");
    expect(missingRefs("axis", 1, 1)).toBe("Select an axis.");
  });
  it("offers placing a hole location on a face", () => {
    expect(refPrompt("sketch_points")).toBe("Select sketch points, click a face to place one, or drag a placed point");
  });
});

describe("refCount", () => {
  const plural = (n: number, one: string, other: string) => `${n} ${n === 1 ? one : other}`;
  it("counts edges and faces of a fillet on their own", () => {
    expect(refCount(["edge:a|b", "edge:b|c"], "edges", plural)).toBe("2 edges");
    expect(refCount(["edge:a|b", "face:ex1.end"], "edges", plural)).toBe("1 edge, 1 face");
    expect(refCount(["region:s:1", "region:s:2"], "sketch_regions", plural)).toBe("2 regions");
  });
});

describe("sketch curves in lists", () => {
  it("say what they are and their size, not always line", async () => {
    const { sketchEntityNoun } = await import("./references");
    const s = {
      points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 40, y: 0 }, { id: "c", x: 50, y: 0 }, { id: "d", x: 55, y: 0 }],
      entities: [
        { type: "line" as const, id: "l1", p1: "a", p2: "b" },
        { type: "circle" as const, id: "k1", center: "a", r: 10 },
        { type: "arc" as const, id: "r1", center: "c", start: "d", end: "d" },
      ],
      constraints: [],
    };
    expect(sketchEntityNoun(s, "l1")).toBe("line 40 mm");
    expect(sketchEntityNoun(s, "k1")).toBe("circle Ø20 mm");
    expect(sketchEntityNoun(s, "r1")).toBe("arc R5 mm");
    expect(sketchEntityNoun(s, "gone")).toBeUndefined();
    expect(describeRef("sline:s1:k1", { feature: () => "Sketch 1", order: () => 0, entity: (_, id) => sketchEntityNoun(s, id) })).toBe("Sketch 1 · circle Ø20 mm");
  });
});
