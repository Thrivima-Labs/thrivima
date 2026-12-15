import { describe, expect, it } from "vitest";
import type { RegenBody } from "../../partstudio/regen";
import { buildTree } from "./instanceTree";
import type { Instance } from "./model";
import { visibleLines } from "../bom/structure";
import {
  childSuffix, flattenMeshes, flattenPairs, foldClashes, hiddenBy, leavesFor, mergeSubassembly, splitChildRef, subassemblyInstance, type LoadedLeaf,
} from "./subassembly";

const T = (x: number, y: number, z: number) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];

/** A one-triangle part with one face and one edge, at the origin. */
function tri(id: string, volume = 10): RegenBody {
  return {
    id, name: id, kind: "solid",
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    faces: [{ ref: "face:f1", start: 0, count: 3 }],
    faceInfo: [{ ref: "face:f1", start: 0, count: 3, type: "plane", origin: [0.3, 0.3, 0], normal: [0, 0, 1] }],
    edges: [{ ref: "edge:e1", points: new Float32Array([0, 0, 0, 1, 0, 0]) }],
    mass: { volume, area: 0.5, com: [0.3, 0.3, 0] },
  } as RegenBody;
}

const leaf = (path: string, transform: number[], hidden = false): LoadedLeaf => ({
  leaf: { path, names: path.split("/"), source: { document: "d", tab: "ps", part: path }, transform, hidden },
  body: tri(path),
});

describe("mergeSubassembly", () => {
  const leaves = [leaf("a", T(0, 0, 0)), leaf("b/c", T(10, 0, 0))];

  it("puts every child's part in the sub-assembly's frame, as one body", () => {
    const m = mergeSubassembly("Leg", leaves);
    expect(m.id).toBe("");
    expect(m.indices.length).toBe(6);
    // The second child's vertices moved 10 along X; its indices point past the first child's vertices.
    expect(Array.from(m.positions.slice(9, 12))).toEqual([10, 0, 0]);
    expect(Array.from(m.indices.slice(3))).toEqual([3, 4, 5]);
    expect(m.mass?.volume).toBe(20);
    expect(m.mass?.com[0]).toBeCloseTo(5.3);
  });

  it("names faces and edges with the child they came from, so a mate on a child's face follows it", () => {
    const m = mergeSubassembly("Leg", leaves);
    expect(m.faces?.map((f) => f.ref)).toEqual(["face:f1~a", "face:f1~b.c"]);
    expect(m.faceInfo.map((f) => [f.ref, f.start, f.origin?.[0]])).toEqual([["face:f1~a", 0, 0.3], ["face:f1~b.c", 3, 10.3]]);
    expect(m.edges?.[1].ref).toBe("edge:e1~b.c");
    expect(Array.from(m.edges![1].points.slice(0, 3))).toEqual([10, 0, 0]);
    expect(splitChildRef("face:f1~b.c")).toEqual({ ref: "face:f1", path: "b/c" });
    expect(splitChildRef("face:f1")).toBeNull();
    expect(childSuffix("x/y")).toBe("~x.y");
  });

  it("leaves hidden children out of what is drawn only", () => {
    const hidden = leavesFor(leaves, ["b"]);
    expect(hiddenBy(["b"], "b/c")).toBe(true);
    expect(hiddenBy(["b"], "bc")).toBe(false);
    expect(mergeSubassembly("Leg", hidden, { drawn: true }).indices.length).toBe(3);
    expect(mergeSubassembly("Leg", hidden).indices.length).toBe(6);
  });

  it("skips children still loading", () => {
    expect(mergeSubassembly("Leg", [{ ...leaves[0], body: null }, leaves[1]]).indices.length).toBe(3);
  });
});

describe("the instance a sub-assembly insert writes", () => {
  it("is one entity: kind assembly, no part, linked only with a version", () => {
    const here = subassemblyInstance("i1", "Leg", { document: "d", tab: "leg" }, T(0, 0, 0), false);
    expect(here).toMatchObject({ id: "i1", kind: "assembly", source: { document: "d", tab: "leg", part: "" } });
    expect("version" in here.source).toBe(false);
    const linked = subassemblyInstance("i2", "Gripper", { document: "lib", tab: "g", version: "v3", document_name: "Library" }, T(0, 0, 0), true);
    expect(linked.source).toMatchObject({ version: "v3", document_name: "Library" });
  });
});

describe("interference with sub-assemblies flattened", () => {
  const sub: Instance = { ...subassemblyInstance("s", "Leg", { document: "d", tab: "leg" }, T(100, 0, 0), false) };
  const plate: Instance = { id: "p", name: "Plate", kind: "part", source: { document: "d", tab: "ps", part: "p" }, transform: T(0, 0, 0), fixed: true, suppressed: false, hidden: false };
  const leaves = [leaf("a", T(0, 0, 0)), leaf("b", T(0, 0, 5))];
  const meshes = flattenMeshes([sub, plate], (i) => i.transform, () => tri("p"), (i) => (i.id === "s" ? leaves : undefined), () => "g");

  it("checks each child part at the instance's pose times its place", () => {
    expect(meshes.map((m) => m.id)).toEqual(["s/a", "s/b", "p"]);
    expect(meshes[1].transform.filter((_, k) => k === 3 || k === 11)).toEqual([100, 5]);
  });

  it("pairs children with the other instance, never with each other", () => {
    expect(flattenPairs([["s", "p"]], meshes)).toEqual([["s/a", "p"], ["s/b", "p"]]);
  });

  it("reports a clash on the sub-assembly, naming the child, the biggest per pair", () => {
    const folded = foldClashes([
      { a: "s/a", b: "p", volume_estimate: 1 },
      { a: "s/b", b: "p", volume_estimate: 4 },
    ]);
    expect(folded).toEqual([{ a: "s", b: "p", volume_estimate: 4, detail: { a: "b" } }]);
  });
});

describe("the Instances list", () => {
  const sub = { ...subassemblyInstance("s", "Leg", { document: "d", tab: "leg" }, T(0, 0, 0), false), hidden_children: ["arm"] };
  const children = [
    { path: "arm", name: "Arm", depth: 0, kind: "assembly" as const },
    { path: "arm/servo", name: "Servo", depth: 1, kind: "part" as const },
    { path: "base", name: "Base", depth: 0, kind: "part" as const },
  ];
  const input = { instances: [sub], folders: {}, groups: [], view: "folders" as const, subChildren: () => children };

  it("shows a sub-assembly as one node that opens to its children", () => {
    const closed = buildTree({ ...input, expanded: new Set() });
    expect(closed.map((r) => r.kind)).toEqual(["instance"]);
    expect(closed[0].kind === "instance" && closed[0].sub).toEqual({ expanded: false });
    const open = buildTree({ ...input, expanded: new Set(["s:s"]) });
    expect(open.map((r) => r.key)).toEqual(["i:s", "c:s/arm", "c:s/arm/servo", "c:s/base"]);
    expect(open.map((r) => r.depth)).toEqual([0, 1, 2, 1]);
  });

  it("gives each child its own visibility in this use, a hidden sub-assembly hiding what is under it", () => {
    const open = buildTree({ ...input, expanded: new Set(["s:s"]) });
    const hidden = Object.fromEntries(open.filter((r) => r.kind === "subchild").map((r) => [r.key, r.kind === "subchild" && r.hidden]));
    expect(hidden).toEqual({ "c:s/arm": true, "c:s/arm/servo": true, "c:s/base": false });
  });
});

describe("BOM structure", () => {
  it("closing a sub-assembly line hides the lines under it", () => {
    const lines = [{ path: "asm:leg" }, { path: "asm:leg/ps:servo" }, { path: "asm:leg/asm:arm" }, { path: "asm:leg/asm:arm/ps:x" }, { path: "ps:plate" }];
    expect(visibleLines(lines, new Set(["asm:leg/asm:arm"])).map((l) => l.path)).toEqual(["asm:leg", "asm:leg/ps:servo", "asm:leg/asm:arm", "ps:plate"]);
    expect(visibleLines(lines, new Set(["asm:leg"])).map((l) => l.path)).toEqual(["asm:leg", "ps:plate"]);
  });
});
