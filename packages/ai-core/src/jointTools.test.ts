/**
 * The joint tools end to end in ai-core with the real gc-assembly (core wasm
 * for solving, the interference module for cam setup and readouts): a cam on
 * a revolute pushing a rod on a slider, against r(θ) = e·cosθ + √(R² − e²·sin²θ);
 * a new profile; refusals with the angle; an as-built joint; a motion link;
 * reach_pose letting a coupled joint move; find_joint_limits stopping where
 * the rod's limit stops the cam.
 */
import { readFileSync } from "node:fs";
import * as gc from "@graphicad/wasm";
import * as gci from "@graphicad/wasm/pkg/gc_wasm_interference.js";
import { beforeAll, describe, expect, it } from "vitest";
import type { AssemblySolve, Instance, M16 } from "./assembly";
import { createDocEngine, type DocHost } from "./docEngine";
import { runTool, type ToolResult } from "./engine";
import { docApply, loadWasm } from "./testing/wasmHost";
import type { BodyView, Document, Feature, Op, RegenView } from "./types";
import { jointError } from "./jointTools";
import type { Mate } from "./assembly";

const R = 20, E = 5;
const harmonic = (deg: number) => {
  const t = (deg * Math.PI) / 180;
  return E * Math.cos(t) + Math.sqrt(R * R - E * E * Math.sin(t) ** 2);
};

/** A sketch feature on Top with the given points and curves. */
function sketch(id: string, name: string, points: { id: string; x: number; y: number }[], entities: unknown[]): Feature {
  return { id, name, order: id, kind: "sketch", suppressed: false, params: { plane: { t: "refs", v: ["plane:top"] }, geometry: { t: "json", v: { points, entities, constraints: [] } } } } as unknown as Feature;
}

function testDoc(): Document {
  const ps = (id: string, name: string, features: Record<string, Feature> = {}) => ({ id, name, order: id, kind: { type: "part_studio" as const, variables: {}, features } });
  const polar = (r: number, deg: number) => [r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180)];
  // A hook: the edge back from 90° to 45° makes rays between them cross three times.
  const hook = [[20, 0], [20, 90], [35, 45], [35, 180], [20, 270]].map(([r, d], i) => ({ id: `h${i}`, x: polar(r, d)[0], y: polar(r, d)[1] }));
  return {
    id: "d", name: "Cam", units: "mm", variables: {},
    tabs: {
      frame: ps("frame", "Frame"),
      cam: ps("cam", "Cam", {
        s1: sketch("s1", "Eccentric", [{ id: "c", x: E, y: 0 }], [{ type: "circle", id: "k", center: "c", r: R }]),
        s2: sketch("s2", "Bigger throw", [{ id: "c", x: 8, y: 0 }], [{ type: "circle", id: "k", center: "c", r: R }]),
        s3: sketch("s3", "Hook", hook, hook.map((p, i) => ({ type: "line", id: `l${i}`, p1: p.id, p2: hook[(i + 1) % hook.length].id }))),
      }),
      rod: ps("rod", "Rod"),
      pin: ps("pin", "Pin"),
    },
  };
}

const box = (min: [number, number, number], max: [number, number, number]): BodyView => ({ id: "body", name: "body", faces: [], edges: [], bbox: { min, max }, mesh: { positions: [], indices: [] } });

interface Host extends DocHost {
  working: Document;
}

function makeHost(): Host {
  let n = 0;
  const h: Host = {
    working: testDoc(),
    doc: () => h.working,
    async apply(op: Op) {
      h.working = docApply(h.working, op);
      return { ok: true };
    },
    async regenTab(tab): Promise<RegenView> {
      // The cam: a 6 mm plate under its sketch; the rod: a bar along +X starting at the cam's edge.
      const body = tab === "cam" ? box([-30, -30, -6], [30, 30, 0]) : tab === "rod" ? box([25, -2, -2], [80, 2, 2]) : box([-5, -5, -5], [5, 5, 5]);
      return { bodies: [{ ...body, id: "body" }], features: {} };
    },
    orderKeyBetween: (a, b) => gc.order_key_between(a ?? "", b ?? ""),
    newId: (p) => `${p}${++n}`,
    assembly: {
      solve: (asm) => JSON.parse(gc.assembly_solve(JSON.stringify(asm))) as AssemblySolve,
      animate: (asm, mate, value) => JSON.parse(gc.assembly_animate(JSON.stringify(asm), mate, value)) as AssemblySolve,
      drive: (asm, drives) => JSON.parse(gc.assembly_drive(JSON.stringify(asm), JSON.stringify(drives))) as AssemblySolve,
    },
    cams: async (asm, req) => JSON.parse(gci.assembly_cam(JSON.stringify(asm), JSON.stringify(req))),
  };
  return h;
}

const runner = (h: Host) => {
  const tools = createDocEngine(h).tools();
  return (name: string, args: unknown): Promise<ToolResult> => runTool(h, tools.find((t) => t.name === name)!, args);
};

const asm = (h: Host) => (Object.values(h.working.tabs).find((t) => t.kind.type === "assembly")!.kind as { collections: Record<string, Record<string, unknown>> }).collections;
const valueOf = async (run: ReturnType<typeof runner>, tab: string, joint: string) =>
  ((await run("list_poses", { tab })).joints as { name: string; value: number }[]).find((j) => j.name === joint)!.value;

beforeAll(() => {
  loadWasm();
  gci.initSync({ module: readFileSync(new URL("../../wasm/pkg/gc_wasm_interference_bg.wasm", import.meta.url)) });
});

/** Frame (fixed), a cam on "Drive" about Z, a rod on "Slide" along +X through the cam axis. */
async function mechanism(slideLimits?: { min?: number; max?: number }) {
  const h = makeHost();
  const run = runner(h);
  const tab = ((await run("create_tab", { type: "assembly", name: "Mechanism" })).tab as { id: string }).id;
  for (const [ps, name] of [["Frame", "Frame"], ["Cam", "Cam"], ["Rod", "Rod"]]) expect((await run("insert_instance", { tab, part_studio: ps, name })).ok).toBe(true);
  const z = { origin: [0, 0, 0], z_axis: [0, 0, 1], x_axis: [1, 0, 0] };
  const x = { origin: [0, 0, 0], z_axis: [1, 0, 0], x_axis: [0, 0, 1] };
  let r = await run("add_mate", { tab, kind: "revolute", name: "Drive", a: { instance: "Frame", ...z }, b: { instance: "Cam", ...z } });
  expect(r.ok, String(r.error)).toBe(true);
  r = await run("add_mate", { tab, kind: "slider", name: "Slide", a: { instance: "Frame", ...x, origin: [0, 0, -3] }, b: { instance: "Rod", ...x, origin: [0, 0, -3] }, ...(slideLimits ? { limits: slideLimits } : {}) });
  expect(r.ok, String(r.error)).toBe(true);
  return { h, run, tab };
}

describe("cam coupling", () => {
  it("adds a harmonic cam with a 10 mm stroke and drives the rod along r(θ) − r_base", async () => {
    const { run, tab } = await mechanism();
    const add = await run("add_cam_coupling", { tab, driver: "Drive", follower: "Slide", profile: "Eccentric" });
    expect(add.ok, String(add.error)).toBe(true);
    expect(add.stroke).toBe("10 mm");
    expect(add.radius_mm).toMatchObject({ min: 15, max: 25 });
    let worst = 0;
    for (let th = 45; th <= 360; th += 45) {
      const d = await run("drive_mate", { tab, mate: "Drive", value: th });
      expect(d.ok, String(d.error)).toBe(true);
      // The rod touched r(0) = 25 mm at joint value 0, so its value is r(θ) − 25.
      worst = Math.max(worst, Math.abs((await valueOf(run, tab, "Slide")) - (harmonic(th) - 25)));
    }
    expect(worst).toBeLessThan(0.01);
    const ins = await run("inspect_cam", { tab, cam: "Cam 1", at: 90 });
    expect(ins.ok, String(ins.error)).toBe(true);
    expect(Math.abs((ins.at as { follower_value: number }).follower_value - (harmonic(90) - 25))).toBeLessThan(0.01);
    expect((ins.at as { pressure_angle_deg: number }).pressure_angle_deg).toBeGreaterThan(10);
  });

  it("changes the profile and keeps the coupling; refuses a hooked profile with the angle", async () => {
    const { h, run, tab } = await mechanism();
    expect((await run("add_cam_coupling", { tab, driver: "Drive", follower: "Slide", profile: "Eccentric" })).ok).toBe(true);
    const set = await run("set_cam_profile", { tab, cam: "Cam 1", profile: { sketch: "Bigger throw" } });
    expect(set.ok, String(set.error)).toBe(true);
    expect(set.stroke).toBe("16 mm");
    // Same contact point on the rod: it moved out to the new r(0) = 28 mm.
    expect(Math.abs((await valueOf(run, tab, "Slide")) - 3)).toBeLessThan(1e-6);
    expect(Object.keys(asm(h).relations)).toHaveLength(1);
    const bad = await run("set_cam_profile", { tab, cam: "Cam 1", profile: "Hook" });
    expect(bad.ok).toBe(false);
    expect(String(bad.error)).toMatch(/star-shaped.*profile angle 4\d\.\d°/);
  });

  it("a rod limit stops the cam: drive_mate names the demand, find_joint_limits the angle", async () => {
    const { run, tab } = await mechanism({ min: -5, max: 5 });
    expect((await run("add_cam_coupling", { tab, driver: "Drive", follower: "Slide", profile: "Eccentric" })).ok).toBe(true);
    // r(θ) − 25 = −5 where r = 20.
    let lo = 0, hi = 180;
    for (let i = 0; i < 60; i++) {
      const m = (lo + hi) / 2;
      if (harmonic(m) - 25 > -5) lo = m;
      else hi = m;
    }
    const stop = (lo + hi) / 2;
    const d = await run("drive_mate", { tab, mate: "Drive", value: 150 });
    expect(d.ok).toBe(false);
    expect(String(d.error)).toMatch(/the cam demands Slide = -\d+\.\d mm, outside its limit -5…5 mm/);
    const f = await run("find_joint_limits", { tab, joint: "Drive", step: 1 });
    expect(f.ok, String(f.error)).toBe(true);
    const usable = f.usable as [number, number];
    expect(usable[1]).toBeLessThanOrEqual(stop);
    expect(usable[1]).toBeGreaterThan(stop - 1.0001);
    expect(usable[0]).toBeGreaterThanOrEqual(-stop);
    expect((f.first_jam as { instances: string[] }).instances).toEqual(expect.arrayContaining(["Rod"]));
  });

  it("reach_pose lets the cam's follower move where drive_mate holds unnamed joints", async () => {
    const { run, tab } = await mechanism();
    expect((await run("add_cam_coupling", { tab, driver: "Drive", follower: "Slide", profile: "Eccentric" })).ok).toBe(true);
    const r = await run("reach_pose", { tab, targets: { Drive: 120 } });
    expect(r.ok, String(r.error)).toBe(true);
    expect(r.reachable).toBe(true);
    expect((r.other_joints_moved as { joint: string }[]).map((m) => m.joint)).toContain("Slide");
    expect(Math.abs((await valueOf(run, tab, "Slide")) - (harmonic(120) - 25))).toBeLessThan(0.01);
    expect(typeof r.dof_left).toBe("number");
  });
});

describe("as-built joint and motion link", () => {
  it("joins two instances where they sit: nothing moves, the joint reads 0", async () => {
    const { h, run, tab } = await mechanism();
    expect((await run("insert_instance", { tab, part_studio: "Pin", name: "Pin", position: [12.5, -7.25, 30], rotate: [{ axis: "x", deg: 33 }, { axis: "z", deg: -71 }], fixed: false })).ok).toBe(true);
    const before = (Object.values(asm(h).instances) as Instance[]).find((i) => i.name === "Pin")!.transform;
    const r = await run("add_as_built_joint", { tab, a: "Rod", b: "Pin", kind: "revolute" });
    expect(r.ok, String(r.error)).toBe(true);
    const after = (Object.values(asm(h).instances) as Instance[]).find((i) => i.name === "Pin")!.transform;
    expect(Math.max(...after.map((v: number, k: number) => Math.abs(v - (before as M16)[k])))).toBeLessThan(1e-9);
    expect((r.values as { value: number }[])[0].value).toBe(0);
  });

  it("drives a slide from the crank along a recorded table", async () => {
    const { run, tab } = await mechanism();
    const samples = Array.from({ length: 36 }, (_, i) => [i * 10, harmonic(i * 10) - 25]);
    const add = await run("add_motion_link", { tab, driver: "Drive", follower: "Slide", samples });
    expect(add.ok, String(add.error)).toBe(true);
    expect(add.relation).toMatchObject({ period: 360, samples: 36 });
    expect((await run("drive_mate", { tab, mate: "Drive", value: 40 })).ok).toBe(true);
    expect(Math.abs((await valueOf(run, tab, "Slide")) - (harmonic(40) - 25))).toBeLessThan(1e-6);

    // Replacing a motion link by the same name updates it instead of adding a duplicate.
    const upd = await run("add_motion_link", { tab, name: "Motion link 1", driver: "Drive", follower: "Slide", samples, period: 360, cycle_step: 2 });
    expect(upd.ok, String(upd.error)).toBe(true);
    expect(upd.relation).toMatchObject({ cycle_step: 2 });
  });

  it("reach_pose accepts rotational targets beyond ±180° (wrapping −90° vs 270°)", async () => {
    const rev = { id: "m", name: "Drive", kind: "revolute" } as unknown as Mate;
    const lin = { id: "s", name: "Slide", kind: "slider" } as unknown as Mate;
    expect(jointError(rev, -90, 270)).toBeLessThan(1e-9);
    expect(jointError(rev, 180, -180)).toBeLessThan(1e-9);
    expect(jointError(rev, 89.5, -270)).toBeCloseTo(0.5, 9);
    expect(jointError(lin, -90, 270)).toBe(360);

    const h = makeHost();
    const run = runner(h);
    const mk = await run("create_tab", { type: "assembly", name: "RevoluteWrap" });
    expect(mk.ok).toBe(true);
    const tab = (mk.tab as { id: string }).id;
    expect((await run("insert_instance", { tab, part_studio: "Frame", name: "Frame", fixed: true })).ok).toBe(true);
    expect((await run("insert_instance", { tab, part_studio: "Pin", name: "Pin", fixed: false })).ok).toBe(true);
    const addM = await run("add_mate", {
      tab,
      name: "Crank Main Bearing",
      kind: "revolute",
      a: { instance: "Frame", origin: [0, 0, 0], z_axis: [0, 0, 1], x_axis: [1, 0, 0] },
      b: { instance: "Pin", origin: [0, 0, 0], z_axis: [0, 0, 1], x_axis: [1, 0, 0] },
    });
    expect(addM.ok, String(addM.error)).toBe(true);
    const res = await run("reach_pose", { tab, targets: { "Crank Main Bearing": 270 } });
    expect(res.ok, String(res.error)).toBe(true);
    expect(res.reachable).toBe(true);
    expect((res.targets as Record<string, { off: number }>)["Crank Main Bearing"].off).toBe(0);
  });
});
