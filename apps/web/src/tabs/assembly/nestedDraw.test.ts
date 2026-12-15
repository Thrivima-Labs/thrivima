/**
 * The Assembly viewport draws a nested sub-assembly part by part, from the
 * same draw list as MCP's capture_view (ai-core drawList), so every part
 * keeps its own material however deep it sits. It used to merge the whole
 * sub-assembly into one body whose look was looked up on the sub-assembly
 * itself: no part there, so every part came out in one flat CAD satin.
 */
import { describe, expect, it } from "vitest";
import { drawList } from "@graphicad/ai-core/src/drawList";
import { asmDataIn, expandSubassembly, mulM, type InstanceLike } from "@graphicad/ai-core/src/subassembly";
import type { Document } from "../../doc/types";
import type { RegenBody } from "../../partstudio/regen";
import { leafDraws, mergeSubassembly, sourceLook, type LoadedLeaf } from "./subassembly";

const T = (x: number, y = 0, z = 0) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
const I = T(0);
const part = (id: string, name: string, tab: string, transform: number[], more: Partial<InstanceLike> = {}): InstanceLike => ({ id, name, kind: "part", source: { document: "d", tab, part: "p" }, transform, ...more });
const sub = (id: string, name: string, tab: string, transform: number[]): InstanceLike => ({ id, name, kind: "assembly", source: { document: "d", tab, part: "" }, transform });
const asm = (name: string, instances: InstanceLike[]) => ({ id: name, name, order: "a", kind: { type: "assembly", collections: { instances: Object.fromEntries(instances.map((i) => [i.id, i])) } } });

/** Rover › chassis › body: a green board (FR-4) and a blue bracket (PLA) two levels down, from two Components. */
const doc = {
  id: "d", name: "Rover",
  tabs: {
    board: { id: "board", name: "board", order: "a", kind: { type: "part_studio", collections: { parts: { p: { material: "FR-4 (PCB)" } } } } },
    bracket: { id: "bracket", name: "bracket", order: "b", kind: { type: "part_studio", collections: { parts: { p: { material: "PLA" } } } } },
    body: asm("Body", [part("pcb", "Board", "board", I), part("brk", "Bracket", "bracket", T(40)), part("off", "Spare", "board", T(9), { suppressed: true })]),
    chassis: asm("Chassis", [sub("bd", "body", "body", T(0, 50))]),
  },
} as unknown as Document;

function body(id: string): RegenBody {
  return {
    id, name: id, kind: "solid", positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]),
    faces: [{ ref: "face:f1", start: 0, count: 3 }], edges: [{ ref: "edge:e1", points: new Float32Array([0, 0, 0, 1, 0, 0]) }], faceInfo: [],
  } as unknown as RegenBody;
}

describe("a nested sub-assembly in the viewport", () => {
  it("is drawn part by part, two levels down, each part in its own material", async () => {
    const top = [sub("ch", "chassis", "chassis", T(100))];
    const exp = await expandSubassembly(top[0].source, (r) => asmDataIn(doc as never, r.tab));
    expect(exp.ok).toBe(true);
    if (!exp.ok) return;
    const loaded: LoadedLeaf[] = exp.leaves.map((leaf) => ({ leaf, body: body(leaf.source.tab) }));
    const list = drawList(top, () => exp);
    const draws = leafDraws("ch", list.leaves.filter((l) => l.owner === "ch"), loaded);
    expect(draws.map((d) => d.leaf.path)).toEqual(["bd/pcb", "bd/brk"]);

    const looks = draws.map((d) => sourceLook(doc, {}, d.leaf.source, d.body.color));
    expect(looks.map((a) => a.preset)).toEqual(["pcb-fr4", "pla"]);
    // What the merged body was drawn with: the look of the sub-assembly's own source, which has no part, so CAD satin for all.
    expect(sourceLook(doc, {}, top[0].source).preset).toBe("cad-satin");

    // Placed by the owner's pose times the leaf's place in it: the bracket at x 100 + 40, y 50.
    const m = mulM(top[0].transform, draws[1].leaf.local);
    expect([m[3], m[7], m[11]]).toEqual([140, 50, 0]);

    // The same refs the merged body gives (as the view prefixes them), so picks and mates do not change.
    const merged = mergeSubassembly("Body", loaded);
    expect(draws.flatMap((d) => d.faces.map((f) => f.ref)).sort()).toEqual(merged.faces!.map((f) => `ch/${f.ref}`).sort());
    expect(draws.flatMap((d) => d.edges.map((e) => e.ref)).sort()).toEqual(merged.edges!.map((e) => `ch/${e.ref}`).sort());
  });

  it("a BOM material wins over the Component's; a linked part has no look here; a file colour is kept", () => {
    expect(sourceLook(doc, { "board:p": { material: "Brass" } }, { tab: "board", part: "p" }).preset).toBe("brass");
    expect(sourceLook(doc, {}, { tab: "board", part: "p", version: "v1" }).preset).toBe("cad-satin");
    expect(sourceLook(doc, {}, { tab: "nope", part: "p" }, [1, 0, 0, 1])).toMatchObject({ preset: "scad-color", tint: [1, 0, 0] });
  });
});
