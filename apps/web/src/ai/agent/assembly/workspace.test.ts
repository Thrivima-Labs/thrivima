/**
 * The Assembly assistant through the real agent loop, the real document ops
 * and gc-assembly (wasm): it builds a two-joint arm, saves poses, makes an
 * animation and plays it, explodes the view, each request one undo step; view
 * actions wait for the save; Component tools are not offered; voice keeps to
 * its own tools; view-only refuses changes.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { Document, Op } from "../../../doc/types";
import { local } from "../../../kernel/local";
import type { RegenResult } from "../../../partstudio/regen";
import { onAdRequest, type AdRequest } from "../../ads/adRequest";
import { loadWasm } from "../fakeStudio";
import { runAgent } from "../loop";
import { scriptedModel, type ScriptTurn } from "../scripted";
import { asmFingerprint } from "./fingerprint";
import { regenView } from "../transaction";
import { assemblyContext, assemblyLayoutOf, assemblyVoiceTool, assemblyWorkspace, type AsmAgentHost } from "./workspace";

beforeAll(loadWasm);

type V3 = [number, number, number];

/** A bar along +X of `len` with a bore (axis Y) at each end, offset `y0` in Y, as the Component's rebuild gives it. */
function link(id: string, len: number, y0: number): RegenResult["bodies"][number] {
  const bore = (name: string, x: number) => ({ ref: `face:${id}.${name}`, type: "cylinder", area: 10, origin: [x, y0 + 5, 0] as V3, normal: [0, 1, 0] as V3, axis: { origin: [x, y0, 0] as V3, dir: [0, 1, 0] as V3 }, radius: 3 });
  return {
    id, name: id,
    positions: new Float32Array([-10, y0, -10, len + 10, y0 + 10, 10]),
    faceInfo: [bore("near", 0), bore("far", len)],
    edges: [],
  } as unknown as RegenResult["bodies"][number];
}

function doc(): Document {
  const ps = (id: string, name: string, order: string) => ({ id, name, order, kind: { type: "part_studio" as const, variables: {}, features: {} } });
  return {
    id: "d", name: "Arm", units: "mm",
    tabs: {
      base: ps("base", "Base", "a"), upper: ps("upper", "Upper", "b"), fore: ps("fore", "Fore", "c"),
      asm: { id: "asm", name: "Arm assembly", order: "d", kind: { type: "assembly", collections: {} } } as unknown as Document["tabs"][string],
    },
  };
}

function fakeAssembly(opts: { readOnly?: boolean } = {}) {
  let n = 0;
  const state = { doc: doc(), commits: [] as string[], log: [] as string[] };
  const host: AsmAgentHost = {
    tabId: "asm",
    tabName: () => "Arm assembly",
    doc: () => state.doc,
    apply: (op: Op, label?: string) => {
      state.doc = local.docApply<Document, Op>(state.doc, op).doc;
      state.commits.push(label ?? "");
      state.log.push(`commit ${label}`);
      return true;
    },
    readOnlyReason: () => (opts.readOnly ? "This document is view only." : null),
    regenFor: async (tab) => ({ bodies: [tab === "base" ? link("base", 50, 0) : tab === "upper" ? link("upper", 100, 10) : link("fore", 80, 20)], features: {} }) as unknown as RegenResult,
    selection: () => [],
    nextId: () => `n${++n}`,
    playAnimation: (id, loop) => state.log.push(`play ${id} ${loop}`),
    stopAnimation: () => state.log.push("stop"),
    showExploded: (f) => state.log.push(`explode ${f}`),
  };
  return { state, host };
}

const asm = (d: Document) => (d.tabs.asm.kind as unknown as { collections: Record<string, Record<string, { name?: string; values?: Record<string, number>; keyframes?: unknown[] }>> }).collections;
const run = (host: AsmAgentHost, turns: ScriptTurn[], prompt = "do it") =>
  runAgent({ workspace: (o) => assemblyWorkspace(host, o), model: scriptedModel(turns), history: [], prompt });
const settle = () => new Promise((r) => setTimeout(r, 200));

const BUILD: ScriptTurn = {
  calls: [
    { name: "insert_instance", args: { part_studio: "Base", name: "Base" } },
    { name: "insert_instance", args: { part_studio: "Upper", name: "Upper arm" } },
    { name: "insert_instance", args: { part_studio: "Fore", name: "Forearm" } },
    { name: "add_mate", args: { kind: "revolute", name: "Shoulder", a: { instance: "Base", ref: "face:base.far" }, b: { instance: "Upper arm", ref: "face:upper.near" }, limits: { min: -170, max: 170 } } },
    { name: "add_mate", args: { kind: "revolute", name: "Elbow", a: { instance: "Upper arm", ref: "face:upper.far" }, b: { instance: "Forearm", ref: "face:fore.near" }, limits: { min: -150, max: 150 } } },
  ],
};

describe("assembly assistant", () => {
  it("builds the arm with mates in one undo step", async () => {
    const { state, host } = fakeAssembly();
    const out = await run(host, [BUILD, { say: "Done." }]);
    expect(out.steps.map((s) => s.status)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
    expect(out.steps.map((s) => s.title)).toContain("Add a mate");
    expect(state.commits).toHaveLength(1);
    expect(Object.values(asm(state.doc).mates).map((m) => m.name)).toEqual(expect.arrayContaining(["Shoulder", "Elbow"]));
    expect(out.changes?.fingerprint).toBe(asmFingerprint(state.doc, "asm"));
  });

  it("makes poses and an animation, then plays it and explodes the view only after the save", async () => {
    const { state, host } = fakeAssembly();
    await run(host, [BUILD, { say: "Built." }]);
    state.log.length = 0;
    const out = await run(host, [
      {
        calls: [
          { name: "save_pose", args: { name: "Home", joints: { Shoulder: 0, Elbow: 0 } } },
          { name: "save_pose", args: { name: "Reach", joints: { Shoulder: 60, Elbow: -45 } } },
          { name: "create_animation", args: { name: "Wave", steps: [{ pose: "Home" }, { pose: "Reach", hold_s: 0.5 }, { pose: "Home" }] } },
          { name: "play_animation", args: { animation: "Wave", loop: true } },
          { name: "add_explode_step", args: { instances: ["Forearm"], translate: [0, 0, 40] } },
          { name: "show_exploded", args: { amount: 1 } },
        ],
      },
      { say: "Playing Wave." },
    ]);
    expect(out.steps.map((s) => [s.title, s.status])).toEqual([
      ["Save a pose", "ok"], ["Save a pose", "ok"], ["Make an animation", "ok"], ["Play the animation", "ok"], ["Add an explode step", "ok"], ["Show the exploded view", "ok"],
    ]);
    // Nothing plays before the save; then the animation just made, and the explode.
    expect(state.log).toHaveLength(1);
    await settle();
    const wave = Object.entries(asm(state.doc).trajectories).find(([, t]) => t.name === "Wave")!;
    expect(wave[1].keyframes).toHaveLength(3);
    expect(state.log).toEqual([state.log[0], `play ${wave[0]} true`, "explode 1"]);
    expect(state.log[0]).toMatch(/^commit Assistant:/);
    expect(Object.values(asm(state.doc).poses).map((p) => p.name)).toEqual(["Home", "Reach"]);
    expect(out.changes?.title).toBe("Assistant: saved 2 poses, made animation Wave, added an explode step");
    expect(out.changes?.items.map((i) => [i.verb, i.name, i.detail])).toEqual([["added", "Home", "pose"], ["added", "Reach", "pose"], ["added", "Wave", "animation"], ["added", "Explode step", "explode step"]]);
  });

  it("refuses play_animation without animations, Component tools, and changes in a view-only document", async () => {
    const { state, host } = fakeAssembly();
    await run(host, [BUILD, { say: "Built." }]);
    const out = await run(host, [{ calls: [{ name: "play_animation", args: {} }, { name: "add_extrude", args: { depth: 5 } }] }, { say: "No." }]);
    expect(out.steps[0].detail).toMatch(/no animations yet/);
    expect(out.steps[1].status).toBe("error");
    const ro = fakeAssembly({ readOnly: true });
    ro.state.doc = state.doc;
    const out2 = await run(ro.host, [{ calls: [{ name: "save_pose", args: { name: "Home" } }] }, { say: "Cannot." }]);
    expect(out2.steps[0].status).toBe("error");
    expect(ro.state.commits).toHaveLength(0);
  });

  it("asks for a picture after the pose is saved", async () => {
    const { host } = fakeAssembly();
    await run(host, [BUILD, { say: "Built." }]);
    const asked: AdRequest[] = [];
    const off = onAdRequest((r) => asked.push(r));
    await run(host, [{ calls: [{ name: "set_joints", args: { joints: { Shoulder: 30 } } }, { name: "generate_image", args: { prompt: "on a workbench" } }] }, { say: "Coming." }]);
    expect(asked).toHaveLength(0);
    await settle();
    off();
    expect(asked).toEqual([{ prompt: "on a workbench", from: "assistant" }]);
  });

  it("tells the model where each instance is, what it is mated to and how neighbours sit", async () => {
    const { state, host } = fakeAssembly();
    await run(host, [
      {
        calls: [
          { name: "insert_instance", args: { part_studio: "Base", name: "Base" } },
          { name: "insert_instance", args: { part_studio: "Upper", name: "Upper arm" } },
          { name: "add_mate", args: { kind: "revolute", name: "Shoulder", a: { instance: "Base", ref: "face:base.far" }, b: { instance: "Upper arm", ref: "face:upper.near" } } },
          // Placed by numbers, not mated: half a turn about Z, 200 mm along X.
          { name: "insert_instance", args: { part_studio: "Fore", name: "Forearm", position: [200, 0, 0], rotate: [{ axis: "z", deg: 180 }] } },
        ],
      },
      { say: "Built." },
    ]);
    const layout = (await assemblyLayoutOf(state.doc, "asm", async (tab, cfg) => regenView(await host.regenFor(tab, cfg))))!;
    const rows = layout.instances as Record<string, unknown>[];
    expect(rows.find((r) => r.name === "Base")).toMatchObject({ fixed: true, origin_mm: [0, 0, 0], bbox_mm: { min: [-10, 0, -10], max: [60, 10, 10] }, mated: ["Shoulder: revolute with Upper arm, face:base.far on face:upper.near"] });
    expect(rows.find((r) => r.name === "Upper arm")?.mated).toEqual(["Shoulder: revolute with Base, face:upper.near on face:base.far"]);
    expect(rows.find((r) => r.name === "Forearm")).toMatchObject({ origin_mm: [200, 0, 0], rotation: { axis: [0, 0, 1], deg: 180 } });
    expect(rows.find((r) => r.name === "Forearm")?.mated).toBeUndefined();
    const rel = layout.relative as Record<string, unknown>[];
    const shoulder = rel.find((r) => [r.a, r.b].includes("Base") && [r.a, r.b].includes("Upper arm"))!;
    // The revolute put the two bores on one axis.
    expect(shoulder.coaxial).toMatchObject({ coaxial: true, radius_a_mm: 3, radius_b_mm: 3 });
    const ctx = assemblyContext(state.doc, "asm", [], "put the forearm on the upper arm", layout);
    expect(ctx).toMatch(/Layout \(instances: origin_mm/);
    expect(ctx).toMatch(/"name":"Forearm"/);
    // The workspace sends it with the message.
    const ws = await assemblyWorkspace(host, { allowDestructive: () => false });
    expect(ws.context("hi")).toMatch(/"relative":\[/);
    expect(ws.toolset.functions.map((f) => f.function.name)).toContain("get_relations");
    ws.rollback();
  });

  it("tells the model what the assembly holds, and voice keeps the assembly tools", async () => {
    const { state, host } = fakeAssembly();
    await run(host, [BUILD, { say: "Built." }]);
    const ctx = assemblyContext(state.doc, "asm", [], "raise the arm");
    expect(ctx).toMatch(/Instances \(3\)/);
    expect(ctx).toMatch(/Joints that move: (Shoulder, Elbow|Elbow, Shoulder)/);
    expect(ctx.endsWith("raise the arm")).toBe(true);
    for (const name of ["add_mate", "edit_mate", "set_joints", "save_pose", "create_animation", "play_animation", "show_exploded", "add_explode_step", "generate_image"]) expect(assemblyVoiceTool(name)).toBe(true);
    expect(assemblyVoiceTool("repair_connectors")).toBe(false);
    const ws = await assemblyWorkspace(host, { allowDestructive: () => false });
    expect(ws.voice?.rules).toMatch(/assembly/);
    const names = ws.toolset.functions.map((f) => f.function.name);
    expect(names).toEqual(expect.arrayContaining(["get_assembly", "create_animation", "play_animation", "show_exploded", "generate_image"]));
    expect(names.some((n) => /^add_(extrude|fillet|hole)$|create_sketch/.test(n))).toBe(false);
    ws.rollback();
  });
});
