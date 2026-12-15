/**
 * Path drives: the pure route math (the TypeScript twin of gc-assembly path.rs), the BOM line, the robot-export
 * couplings, and the MCP tools against the real solver (wasm): a conveyor carries a box at ω·r, a chain over
 * 44T and 11T sprockets turns the cog 4×.
 */
import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import type { AssemblySolve } from "./assembly";
import { bomRequest } from "./bomRows";
import { createDocEngine, type DocHost } from "./docEngine";
import { runTool, type ToolResult } from "./engine";
import {
  buildPath, closestS, frameAt, jointCouplings, linkCount, pathBomLine, pathCouplings, resolvePath, stationAt, wrapDeg,
  type Circle, type PathDrive, type PathNode,
} from "./pathDrive";
import { docApply, loadWasm } from "./testing/wasmHost";
import type { BodyView, Document, Op, RegenView } from "./types";

const c = (x: number, y: number, r: number, side = 1): Circle => ({ c: [x, y], r, side });

describe("path geometry", () => {
  it("two equal pulleys make a stadium; the station and nearest point agree", () => {
    const p = buildPath([c(0, 0, 10), c(100, 0, 10)], true);
    expect(p.length).toBeCloseTo(200 + 2 * Math.PI * 10, 9);
    expect(p.wraps.map((w) => (w * 180) / Math.PI)).toEqual([expect.closeTo(180, 9), expect.closeTo(180, 9)]);
    const top = stationAt(p, p.length / 2);
    expect(top.p[1]).toBeCloseTo(10, 9);
    expect(top.t[0]).toBeCloseTo(-1, 12);
    expect(top.n[1]).toBeCloseTo(1, 12);
    for (const s of [3, 50, 110, 150, 240]) {
      const q = stationAt(p, s);
      expect(closestS(p, [q.p[0] + q.n[0] * 4, q.p[1] + q.n[1] * 4])).toBeCloseTo(s, 6);
    }
  });

  it("unequal pulleys match the open-belt formula, either way round", () => {
    const [r1, r2, cd] = [10, 30, 120];
    const a = Math.asin((r2 - r1) / cd);
    const want = 2 * cd * Math.cos(a) + Math.PI * (r1 + r2) + 2 * a * (r2 - r1);
    expect(buildPath([c(0, 0, r1), c(cd, 0, r2)], true).length).toBeCloseTo(want, 9);
    expect(buildPath([c(0, 0, r1, -1), c(cd, 0, r2, -1)], true).length).toBeCloseTo(want, 9);
  });

  it("rounds chain up to whole, even links", () => {
    expect(linkCount(1270, 12.7, true)).toBe(100);
    expect(linkCount(1270.1, 12.7, true)).toBe(102);
    expect(linkCount(1257.3, 12.7, true)).toBe(100);
    expect(linkCount(1257.3, 12.7, false)).toBe(99);
  });

  const node = (id: string, kind: PathNode["kind"], x: number, y: number, extra: Partial<PathNode> = {}): PathNode => ({ id, kind, center: [x, y, 0], radius: 0, mate: `m${id}`, ...extra });
  const drive = (kind: PathDrive["kind"], nodes: PathNode[], extra: Partial<PathDrive> = {}): PathDrive => ({ id: "p", name: "P", kind, closed: true, nodes, pitch: 12.7, width: 20, thickness: 2, phase: 0, attached: [], ...extra });

  it("a tensioner closes a chain at whole links and reports the slack", () => {
    const d = drive("chain", [node("ring", "sprocket", 0, 0, { teeth: 44 }), node("cog", "sprocket", 400, 0, { teeth: 11 }), node("jockey", "tensioner", 300, -60, { radius: 15, mate: undefined })], { tensioner: "jockey" });
    const r = resolvePath(d, () => null, (i) => `node ${i}`);
    expect(r.radius[0]).toBeCloseTo((44 * 12.7) / (2 * Math.PI), 12);
    expect(r.links! % 2).toBe(0);
    expect(r.links).toBe(linkCount(r.pathLength, 12.7, true));
    expect(r.slack).toBeGreaterThanOrEqual(0);
    expect(r.path.length).toBeCloseTo(r.links! * 12.7, 6);
    expect(r.tensionerTravel).toBeGreaterThan(0);
    expect(pathBomLine(d, r)).toMatchObject({ name: `Roller chain ½" pitch × ${r.links} links`, links: r.links });
  });

  it("runs a chain along a rail segment as a straight run", () => {
    const R = (44 * 12.7) / (2 * Math.PI);
    const ring = node("a", "sprocket", 0, 0, { teeth: 44 }), ring2 = node("b", "sprocket", 400, 0, { teeth: 44 });
    // The rail carries the top run (travelling −x) from x = 300 to x = 100, exactly on the tangent: the length is the stadium's.
    const rail = node("r", "rail", 300, R, { end: [100, R, 0], mate: undefined });
    const r = resolvePath(drive("chain", [ring, ring2, rail]), () => null, (i) => `n${i}`);
    expect(r.pathLength).toBeCloseTo(800 + 2 * Math.PI * R, 9);
    expect(wrapDeg(r, 2)).toBeCloseTo(0, 9);
    // Lifted 5 mm, the rail bends the run over its ends: longer, and the rail's straight run is 200 mm of it.
    const lifted = resolvePath(drive("chain", [ring, ring2, { ...rail, center: [300, R + 5, 0], end: [100, R + 5, 0] }]), () => null, (i) => `n${i}`);
    expect(lifted.pathLength).toBeGreaterThan(r.pathLength);
    const mid = stationAt(lifted.path, closestS(lifted.path, [200, R + 5]));
    expect(mid.p[1]).toBeCloseTo(R + 5, 9);
  });

  it("warns when the driving pulley wraps less than 120°, naming it", () => {
    const d = drive("belt", [node("a", "pulley", 0, 0, { radius: 10 }), node("i", "idler", 0, -60, { radius: 5, mate: undefined }), node("b", "pulley", 300, 0, { radius: 40 })]);
    const names = ["Motor pulley", "Idler", "Drum"];
    const r = resolvePath(d, () => null, (i) => names[i]);
    expect(wrapDeg(r, 0)).toBeLessThan(120);
    expect(r.warnings.some((w) => w.startsWith("Motor pulley (driving) has") && w.includes("120°"))).toBe(true);
    // The belt's centre line runs half its thickness off the rim; a frame's y points away from the pulleys.
    expect(r.radius[0]).toBe(11);
    const f = frameAt(r, 1);
    expect(Math.hypot(f[1], f[5], f[9])).toBeCloseTo(1, 12);
  });

  it("couples each jointed node to the driving joint, for the joints panel and the robot export", () => {
    const d = drive("belt", [node("a", "pulley", 0, 0, { radius: 10 }), node("b", "pulley", 100, 0, { radius: 20 })]);
    expect(pathCouplings([d])).toEqual([["ma", "mb"]]);
    const k = jointCouplings(
      { mates: {}, relations: { g: { mate_a: "x", mate_b: "y", reverse: true, kind: { type: "gear", ratio: 2 } } }, path_drives: { p: d } },
      { mates: [{ id: "ma", values: [{ value: 90 }] }, { id: "mb", values: [{ value: 0 }] }], path_drives: [{ id: "p", nodes: [{ id: "a", radius: 11, wrap: 180, ratio: 1 }, { id: "b", radius: 21, wrap: 180, ratio: 11 / 21 }] } as never] },
    );
    expect(k).toEqual([
      { joint: "mb", leader: "ma", multiplier: 11 / 21, offset: expect.closeTo(-(11 / 21) * (Math.PI / 2), 12) },
      { joint: "y", leader: "x", multiplier: -2, offset: 0 },
    ]);
  });
});

// ------------------------------------------------------------------ MCP tools on the real solver

const I = (x: number, y: number, z: number) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
const boxBody = (id: string, h: [number, number, number], z0 = -h[2]): BodyView => ({ id, name: id, faces: [], edges: [], bbox: { min: [-h[0], -h[1], z0], max: [h[0], h[1], z0 + 2 * h[2]] } });

function conveyorDoc(): Document {
  const ps = (id: string, name: string) => ({ id, name, order: id, kind: { type: "part_studio" as const, variables: {}, features: {} } });
  const inst = (id: string, name: string, tab: string, t: number[], fixed = false) => ({ id, name, kind: "part", source: { document: "d", tab, part: tab }, transform: t, fixed, suppressed: false, hidden: false });
  const conn = (id: string, instance: string, origin: number[]) => ({ id, instance, origin, x_axis: [1, 0, 0], z_axis: [0, 0, 1] });
  const rev = (id: string, a: string, b: string) => ({ id, name: id, kind: "revolute", a, b, offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false });
  return {
    id: "d", name: "Line", units: "mm", variables: {},
    tabs: {
      frame: ps("frame", "Frame"), pulley: ps("pulley", "Pulley"), box: ps("box", "Box"),
      asm: {
        id: "asm", name: "Line", order: "z", kind: {
          type: "assembly", collections: {
            instances: {
              f: inst("f", "Frame", "frame", I(0, 0, 0), true), p1: inst("p1", "Drive pulley", "pulley", I(0, 0, 0)), p2: inst("p2", "Tail pulley", "pulley", I(200, 0, 0)),
              t: inst("t", "Jockey", "pulley", I(150, -45, 0)), box: inst("box", "Box", "box", I(50, 80, 0)),
            },
            connectors: { f1: conn("f1", "f", [0, 0, 0]), f2: conn("f2", "f", [200, 0, 0]), c1: conn("c1", "p1", [0, 0, 0]), c2: conn("c2", "p2", [0, 0, 0]) },
            mates: { J1: rev("J1", "f1", "c1"), J2: rev("J2", "f2", "c2") },
          },
        },
      } as never,
    },
  };
}

function makeHost(): DocHost & { working: Document } {
  let n = 0;
  const h: DocHost & { working: Document } = {
    working: conveyorDoc(),
    doc: () => h.working,
    async apply(op: Op) {
      h.working = docApply(h.working, op);
      return { ok: true };
    },
    async regenTab(tab): Promise<RegenView> {
      // Pulleys: Ø40 discs from z = 0 to 10; the box is 10 mm each way about its origin.
      const body = tab === "pulley" ? boxBody("pulley", [20, 20, 5], 0) : tab === "box" ? boxBody("box", [5, 5, 5]) : boxBody("frame", [10, 10, 10]);
      return { bodies: [body], features: {} };
    },
    orderKeyBetween: (a, b) => gc.order_key_between(a ?? "", b ?? ""),
    newId: (p) => `${p}${++n}`,
    assembly: {
      solve: (asm) => JSON.parse(gc.assembly_solve(JSON.stringify(asm))) as AssemblySolve,
      animate: (asm, mate, value) => JSON.parse(gc.assembly_animate(JSON.stringify(asm), mate, value)) as AssemblySolve,
      drive: (asm, drives) => JSON.parse(gc.assembly_drive(JSON.stringify(asm), JSON.stringify(drives))) as AssemblySolve,
    },
  } as DocHost & { working: Document };
  return h;
}

const runner = (h: DocHost) => {
  const tools = createDocEngine(h).tools();
  return (name: string, args: unknown): Promise<ToolResult> => runTool(h, tools.find((t) => t.name === name)!, args);
};
const boxAt = (h: { working: Document }) => ((h.working.tabs.asm.kind as unknown as { collections: { instances: Record<string, { transform: number[] }> } }).collections.instances.box.transform);

beforeAll(() => loadWasm());

describe("path drive tools (MCP)", () => {
  it("checks its arguments", async () => {
    const run = runner(makeHost());
    expect((await run("create_path_drive", { kind: "belt", nodes: [{ instance: "Nope" }, { instance: "Tail pulley" }] })).error).toMatch(/nodes\[0\]\.instance/);
    expect((await run("create_path_drive", { kind: "belt", nodes: [{ instance: "Drive pulley" }, { instance: "Drive pulley" }] })).error).toMatch(/cannot be made/);
    expect((await run("create_path_drive", { kind: "belt", nodes: [{ instance: "Drive pulley" }, { instance: "Tail pulley" }], tensioner: "Box" })).error).toMatch(/tensioner: "Box" is not one of the nodes/);
    expect((await run("create_path_drive", { kind: "belt", nodes: [{ from: [0, 0, 0] }, { instance: "Tail pulley" }] })).error).toMatch(/from and to/);
    expect((await run("set_phase", { advance_mm: 3 })).error).toMatch(/no path drive/);
    expect((await run("create_path_drive", { kind: "rope", nodes: [] })).ok).toBe(false);
  });

  it("builds a conveyor, carries a box at v = ω·r, reads its length and puts it in the BOM", async () => {
    const h = makeHost();
    const run = runner(h);
    const made = await run("create_path_drive", { kind: "belt", name: "Infeed", width: 40, thickness: 2, nodes: [{ instance: "Drive pulley" }, { instance: "Tail pulley" }], cleats: { spacing: 50, height: 4 } });
    expect(made.ok, String(made.error)).toBe(true);
    const drive = made.drive as { length_mm: number; nodes: { radius_mm: number; ratio?: number; driving?: boolean; joint?: string }[]; belt_speed: { driving_radius_mm: number } };
    // r = rim 20 (from the part's size) + half the 2 mm belt.
    expect(drive.nodes[0]).toMatchObject({ radius_mm: 21, driving: true, joint: "J1" });
    expect(drive.nodes[1].ratio).toBe(1);
    expect(drive.length_mm).toBeCloseTo(400 + 2 * Math.PI * 21, 3);

    // On the top run, half way (it starts after the tail pulley's half turn and travels −x), resting on the belt: 21 + 1 + 5.
    const att = await run("attach_to_path", { instances: ["Box"], at_mm: 200 + Math.PI * 21 + 100 });
    expect(att.ok, String(att.error)).toBe(true);
    const t0 = boxAt(h);
    expect([t0[3], t0[7], t0[11]].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([100, 27, 5]);

    // ω = 30°/s for 2 s: the box moves v·t = ω·r·t along the belt.
    const set = await run("set_joints", { joints: { J1: 60 } });
    expect(set.ok, String(set.error)).toBe(true);
    const t1 = boxAt(h);
    const vt = (30 * Math.PI) / 180 * 21 * 2;
    expect(t0[3] - t1[3]).toBeCloseTo(vt, 6);
    expect(t1[7]).toBeCloseTo(27, 9);
    const j2 = (await run("list_poses", {})).joints as { name: string; value: number }[];
    expect(j2.find((j) => j.name === "J2")!.value).toBeCloseTo(60, 6);

    const ph = await run("set_phase", { advance_mm: 10 });
    expect(ph.ok, String(ph.error)).toBe(true);
    expect(t1[3] - boxAt(h)[3]).toBeCloseTo(10, 6);

    const read = await run("read_path_length", {});
    const rd = (read.drives as Record<string, unknown>[])[0];
    expect(rd).toMatchObject({ name: "Infeed", kind: "belt", attached: ["Box"], bom: "Endless conveyor belt 40 × 2 mm, 531.9 mm long" });
    expect(rd.phase_mm as number).toBeCloseTo(vt + 10, 2);

    const bom = bomRequest(h.working)!;
    expect(bom.input.parts["path:pd1"]).toMatchObject({ name: "Endless conveyor belt 40 × 2 mm, 531.9 mm long", type: "Hardware", purchased: true, length_mm: 531.9 });
    expect(bom.input.parts["path:pd1"].description).toMatch(/cleats 4 mm every 50 mm/);
    expect(bom.input.assemblies.root.instances.some((i) => i.source === "path:pd1")).toBe(true);

    const det = await run("attach_to_path", { instances: ["Box"], detach: true });
    expect(det.attached).toEqual([]);
  });

  it("builds a chain over 44T and 11T with a tensioner: whole links, and the cog turns 4× the chainring", async () => {
    const h = makeHost();
    const run = runner(h);
    const made = await run("create_path_drive", {
      kind: "chain", name: "Drivetrain",
      nodes: [{ instance: "Drive pulley", teeth: 44 }, { instance: "Tail pulley", teeth: 11 }, { instance: "Jockey", radius: 15 }],
      tensioner: "Jockey",
    });
    expect(made.ok, String(made.error)).toBe(true);
    const d = made.drive as { links: number; length_mm: number; path_length_mm: number; slack_mm: number; nodes: { ratio?: number; kind: string; tensioner?: boolean }[] };
    expect(d.links % 2).toBe(0);
    expect(d.links).toBe(linkCount(d.path_length_mm, 12.7, true));
    expect(d.length_mm).toBeCloseTo(d.links * 12.7, 3);
    expect(d.nodes[1].ratio).toBe(4);
    expect(d.nodes[2]).toMatchObject({ kind: "tensioner", tensioner: true });
    expect((await run("set_joints", { joints: { J1: 10 } })).ok).toBe(true);
    const j = (await run("list_poses", {})).joints as { name: string; value: number }[];
    expect(j.find((x) => x.name === "J2")!.value).toBeCloseTo(40, 6);
    const asm = await run("get_assembly", {});
    expect(asm.path_drives).toEqual([{ id: "pd1", name: "Drivetrain", kind: "chain", nodes: ["Drive pulley", "Tail pulley", "Jockey"], length_mm: expect.any(Number), links: d.links, attached: 0 }]);
  });
});
