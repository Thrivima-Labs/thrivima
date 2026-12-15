/**
 * The draw list both renderers build from an assembly (MCP capture_view and
 * the app's Assembly viewport): sub-assemblies expanded at every depth to
 * their parts, transforms composed down the tree, suppressed and hidden
 * instances left out, cycles and over-deep trees refused, and every part
 * keeping its own source, so its own material, however deep it sits.
 */
import { describe, expect, it } from "vitest";
import { drawList, expandDrawList, focusLeaves, placeNormals, placePositions } from "./drawList";
import { asmDataIn, MAX_DEPTH, type DocLike, type InstanceLike, type M16 } from "./subassembly";
import { lookIn, renderView, type RenderMesh } from "./viewRender";

const T = (x: number, y = 0, z = 0): M16 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
const I = T(0);
const part = (id: string, name: string, tab: string, transform: M16, more: Partial<InstanceLike> = {}): InstanceLike => ({ id, name, kind: "part", source: { document: "d", tab, part: "p" }, transform, ...more });
const sub = (id: string, name: string, tab: string, transform: M16, more: Partial<InstanceLike> = {}): InstanceLike => ({ id, name, kind: "assembly", source: { document: "d", tab, part: "" }, transform, ...more });
const asm = (name: string, instances: InstanceLike[]) => ({ name, kind: { type: "assembly", collections: { instances: Object.fromEntries(instances.map((i) => [i.id, i])) } } });

/**
 * Rover › Chassis › Body: two levels of sub-assembly under the top. Body holds
 * a green board (FR-4, from one Component) and a blue bracket (PLA, from
 * another), plus a suppressed and a hidden part that must not be drawn.
 */
function rover(): DocLike & { name: string } {
  return {
    id: "d", name: "Rover",
    tabs: {
      board: { name: "board", kind: { type: "part_studio", collections: { parts: { p: { material: "FR-4 (PCB)" } } } } },
      bracket: { name: "bracket", kind: { type: "part_studio", collections: { parts: { p: { material: "PLA" } } } } },
      body: asm("Body", [
        part("pcb", "Board", "board", I),
        part("brk", "Bracket", "bracket", T(40)),
        part("off", "Spare", "board", T(500), { suppressed: true }),
        part("ghost", "Ghost", "board", T(-500), { hidden: true }),
      ]),
      chassis: asm("Chassis", [sub("bd", "body", "body", T(0, 50))]),
      top: asm("Rover", [sub("ch", "chassis", "chassis", T(100)), part("lid", "Lid", "board", T(0, 0, 200), { hidden: true })]),
    },
  };
}

const read = (doc: DocLike & { name?: string }) => (ref: { tab: string }) => asmDataIn(doc, ref.tab);
const topOf = (doc: DocLike & { name?: string }, tab = "top") => asmDataIn(doc, tab)!.instances;

/** A box mesh 30 × 30 × 30 at the origin, in its own frame. */
function cube(): { positions: number[]; indices: number[]; normals: number[] } {
  const P: number[] = [], N: number[] = [], Ix: number[] = [];
  const quad = (q: number[][], n: number[]) => {
    const k = P.length / 3;
    for (const v of q) P.push(...v), N.push(...n);
    Ix.push(k, k + 1, k + 2, k, k + 2, k + 3);
  };
  const s = 30;
  quad([[0, 0, s], [s, 0, s], [s, s, s], [0, s, s]], [0, 0, 1]);
  quad([[0, s, 0], [s, s, 0], [s, 0, 0], [0, 0, 0]], [0, 0, -1]);
  quad([[0, 0, 0], [s, 0, 0], [s, 0, s], [0, 0, s]], [0, -1, 0]);
  quad([[s, s, 0], [0, s, 0], [0, s, s], [s, s, s]], [0, 1, 0]);
  quad([[s, 0, 0], [s, s, 0], [s, s, s], [s, 0, s]], [1, 0, 0]);
  quad([[0, s, 0], [0, 0, 0], [0, 0, s], [0, s, s]], [-1, 0, 0]);
  return { positions: P, indices: Ix, normals: N };
}

describe("drawList", () => {
  it("expands two levels of sub-assembly to their parts, transforms composed, suppressed and hidden left out", async () => {
    const doc = rover();
    const list = await expandDrawList(topOf(doc), read(doc));
    expect(list.skipped).toEqual([]);
    expect(list.leaves.map((l) => l.id)).toEqual(["ch/bd/pcb", "ch/bd/brk"]);
    const [pcb, brk] = list.leaves;
    expect(pcb).toMatchObject({ owner: "ch", path: "bd/pcb", names: ["chassis", "body", "Board"], source: { tab: "board", part: "p" }, depth: 2 });
    expect(brk.source.tab).toBe("bracket");
    // Part → owner frame: Body sits at y 50 in Chassis, the bracket at x 40 in Body.
    expect([brk.local[3], brk.local[7], brk.local[11]]).toEqual([40, 50, 0]);
    expect([pcb.local[3], pcb.local[7], pcb.local[11]]).toEqual([0, 50, 0]);
  });

  it("a part instance is its own leaf; children hidden in this use, at any depth, are not drawn", async () => {
    const doc = rover();
    const top = [...topOf(doc), part("w", "Wheel", "board", T(7)), sub("ch2", "chassis 2", "chassis", I, { hidden_children: ["bd/brk"] })];
    const list = await expandDrawList(top, read(doc));
    expect(list.leaves.map((l) => l.id)).toEqual(["ch/bd/pcb", "ch/bd/brk", "w", "ch2/bd/pcb"]);
    expect(list.leaves[2]).toMatchObject({ owner: "w", path: "", names: ["Wheel"], local: I, depth: 0 });
    // A sub-assembly that hides a child of its own sub-assembly: Chassis hides Body's bracket.
    (doc.tabs.chassis.kind.collections!.instances as Record<string, InstanceLike>).bd.hidden_children = ["brk"];
    const again = await expandDrawList(topOf(doc), read(doc));
    expect(again.leaves.map((l) => l.id)).toEqual(["ch/bd/pcb"]);
  });

  it("refuses a cycle and a tree deeper than the limit, and says why, without walking for ever", async () => {
    const doc = rover();
    (doc.tabs.body.kind.collections!.instances as Record<string, InstanceLike>).loop = sub("loop", "back up", "chassis", I);
    const cyc = await expandDrawList(topOf(doc), read(doc), { host: { key: "d@workspace/top", name: "Rover" } });
    expect(cyc.leaves).toEqual([]);
    expect(cyc.skipped).toEqual([{ owner: "ch", name: "chassis", reason: expect.stringMatching(/Chassis → Body → Chassis: an assembly can't contain itself/) }]);
    // A chain deeper than MAX_DEPTH.
    const deep: DocLike = { id: "d", tabs: { leaf: { name: "leaf", kind: { type: "part_studio" } } } };
    for (let k = 0; k <= MAX_DEPTH + 2; k++) deep.tabs[`a${k}`] = asm(`A${k}`, [k ? sub(`s${k}`, `s${k}`, `a${k - 1}`, I) : part("p", "P", "leaf", I)]);
    const tooDeep = await expandDrawList([sub("t", "top", `a${MAX_DEPTH + 2}`, I)], read(deep));
    expect(tooDeep.leaves).toEqual([]);
    expect(tooDeep.skipped[0].reason).toMatch(/nested more than 12 deep/);
    const ok = await expandDrawList([sub("t", "top", `a${MAX_DEPTH - 1}`, I)], read(deep));
    expect(ok.leaves).toHaveLength(1);
  });

  it("is synchronous over expansions already made: one not made yet is pending, not drawn", async () => {
    const doc = rover();
    const top = topOf(doc);
    expect(drawList(top, () => undefined)).toEqual({ leaves: [], skipped: [], pending: ["ch"] });
  });

  it("a part two levels down keeps its own material: two leaves, two materials, two colours", async () => {
    const doc = rover();
    const list = await expandDrawList(topOf(doc), read(doc));
    const look = lookIn(doc);
    const pose = (id: string) => topOf(doc).find((i) => i.id === id)!.transform;
    const c = cube();
    const meshes: RenderMesh[] = list.leaves.map((l) => {
      const m = mulPose(pose(l.owner), l.local);
      return { positions: placePositions(c.positions, m), indices: c.indices, normals: placeNormals(c.normals, m), appearance: look(l.source) };
    });
    expect(meshes.map((m) => m.appearance)).toEqual([{ preset: "FR-4 (PCB)" }, { preset: "PLA" }]);
    // From the top: the board at x 100…130, the bracket at x 140…170, both y 50…80.
    const pic = renderView(meshes, { width: 200, height: 120, view: "top", quality: "draft", shadow: false, outlines: false });
    const px = (wx: number) => {
      const s = (0.85 * 120) / (2 * Math.hypot(70, 30, 30) / 2);
      const x = Math.round(100 + (wx - 135) * s), y = 60;
      const k = (y * 200 + x) * 4;
      return [pic.rgba[k], pic.rgba[k + 1], pic.rgba[k + 2]];
    };
    const green = px(115), blue = px(155);
    expect(green[1]).toBeGreaterThan(green[0] + 30);
    expect(green[1]).toBeGreaterThan(green[2] + 10);
    expect(blue[2]).toBeGreaterThan(blue[0] + 40);
    expect(blue[2]).toBeGreaterThan(blue[1] + 10);
  });
});

function mulPose(a: M16, b: M16): M16 {
  const o = new Array<number>(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) o[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
  return o;
}

describe("focusLeaves", () => {
  const L = (...names: string[]) => ({ names });
  const leaves = [L("rover", "chassis", "body", "Board"), L("rover", "chassis", "rocker_L"), L("rover", "mast", "tube"), L("rover", "arm", "servo_1"), L("ground")];
  const pick = (f: string[]) => {
    const r = focusLeaves(leaves, f);
    return { names: leaves.filter((l) => r.picked.has(l)).map((l) => l.names.at(-1)), unmatched: r.unmatched };
  };
  it("matches a name anywhere on the path, a path from the top, and a prefix with *", () => {
    expect(pick(["chassis"])).toEqual({ names: ["Board", "rocker_L"], unmatched: [] });
    expect(pick(["rover/arm"])).toEqual({ names: ["servo_1"], unmatched: [] });
    expect(pick(["SERVO_*", "nope"])).toEqual({ names: ["servo_1"], unmatched: ["nope"] });
  });
  it("! takes matches out; with only exclusions the rest is kept", () => {
    expect(pick(["rover", "!mast"])).toEqual({ names: ["Board", "rocker_L", "servo_1"], unmatched: [] });
    expect(pick(["!mast", "!ground"])).toEqual({ names: ["Board", "rocker_L", "servo_1"], unmatched: [] });
    expect(pick(["!wings"]).unmatched).toEqual(["!wings"]);
  });
});
