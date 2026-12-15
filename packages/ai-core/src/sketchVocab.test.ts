/**
 * feat/sketch-depth: the sketch vocabulary through the real engine and the
 * real gc-sketch solver (WASM): every sketch_vocabulary worked example runs
 * as it is, and the shapes and operations keep their promises (handles,
 * named dimensions, measured numbers, DOF).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { createEngine, type ToolResult } from "./engine";
import { VOCAB_ENTITY_TYPES, VOCAB_HELP, VOCAB_OPERATION_TYPES } from "./sketchVocab";
import { loadWasm, wasmHost } from "./testing/wasmHost";
import type { Feature, PartStudio, RegenView, Sketch } from "./types";

beforeAll(loadWasm);

const fresh = () => {
  const host = wasmHost();
  return { host, engine: createEngine(host) };
};
const sketchIn = (host: ReturnType<typeof wasmHost>, name: string): Sketch => {
  const ps = Object.values(host.working.tabs)[0].kind as PartStudio;
  const f = Object.values(ps.features).find((x: Feature) => x.name === name)!;
  return f.params.geometry!.v as Sketch;
};
const measured = (r: ToolResult) => (r.measured ?? []) as Record<string, unknown>[];

describe("sketch_vocabulary", () => {
  it("lists every new shape and operation, and each has a topic", async () => {
    const { engine } = fresh();
    const r = await engine.run("sketch_vocabulary", {});
    expect(r.ok).toBe(true);
    for (const t of [...VOCAB_ENTITY_TYPES, ...VOCAB_OPERATION_TYPES]) expect(Object.keys(VOCAB_HELP), t).toContain(t);
    const one = await engine.run("sketch_vocabulary", { topic: "airfoil" });
    expect(one).toMatchObject({ ok: true, topic: "airfoil", example: { tool: "create_sketch" } });
    expect(await engine.run("sketch_vocabulary", { topic: "airfoli" })).toMatchObject({ ok: false, error: expect.stringMatching(/did you mean "airfoil"/) });
  });

  for (const [topic, h] of Object.entries(VOCAB_HELP)) {
    if (h.example.tool !== "create_sketch") continue;
    it(`worked example: ${topic}`, async () => {
      const { engine } = fresh();
      const r = await engine.run("create_sketch", h.example.arguments);
      expect(r.error, topic).toBeUndefined();
      expect(r.ok).toBe(true);
      expect((r.solve as { status: string }).status).not.toBe("conflicting");
    });
  }
});

describe("new shapes", () => {
  it("rounded_rectangle: named handles and dimensions, fully defined when fixed, the right area", async () => {
    const { engine } = fresh();
    const r = await engine.run("create_sketch", { plane: "plane:top", name: "Plate", entities: [{ type: "rounded_rectangle", id: "plate", center: [0, 0], width: 80, height: 50, radius: "6 mm", fixed: true }] });
    expect(r).toMatchObject({ ok: true, solve: { status: "fully_defined", dof: 0 } });
    expect(r.dimensions).toEqual(expect.arrayContaining([expect.stringMatching(/^plate\.radius: radius/), expect.stringMatching(/^plate\.width/), expect.stringMatching(/^plate\.height/)]));
    expect((r.regions as { area_mm2: number }[])[0].area_mm2).toBeCloseTo(80 * 50 - (4 - Math.PI) * 36, 1);
    const changed = await engine.run("edit_sketch", { sketch: "Plate", set_dimensions: [{ name: "plate.radius", value: 10 }] });
    expect(changed).toMatchObject({ ok: true, solve: { status: "fully_defined" } });
    expect((changed.regions as { area_mm2: number }[])[0].area_mm2).toBeCloseTo(80 * 50 - (4 - Math.PI) * 100, 1);
  });

  it("tangent_circle inside a rounded rectangle's sides: fully set by three tangencies", async () => {
    const { engine } = fresh();
    const r = await engine.run("create_sketch", {
      plane: "plane:top",
      entities: [
        { type: "rounded_rectangle", id: "plate", center: [0, 0], width: 80, height: 50, radius: 6, fixed: true },
        { type: "tangent_circle", id: "boss", to: ["plate.left", "plate.top", "plate.bottom"], near: [-25, 0] },
      ],
    });
    expect(r).toMatchObject({ ok: true, solve: { status: "fully_defined", dof: 0 } });
  });

  it("conic, equation curve and airfoil report their deviation in measured", async () => {
    const { engine } = fresh();
    const r = await engine.run("create_sketch", {
      plane: "plane:top",
      entities: [
        { type: "conic", id: "k", start: [0, 0], apex: [20, 15], end: [40, 0], rho: 0.7, tolerance: 0.005 },
        { type: "equation_curve", id: "eq", x: "60 + 10*cos(t)", y: "10*sin(t)", t_start: 0, t_end: 6.283185307179586 },
        { type: "airfoil", id: "wing", naca: "0012", chord: 50, origin: [0, 30] },
      ],
    });
    expect(r.ok).toBe(true);
    const m = measured(r);
    const by = (k: string) => m.find((x) => x.entity === k)!;
    expect(by("k").deviation_mm as number).toBeLessThanOrEqual(0.005);
    expect(by("eq").deviation_mm as number).toBeLessThanOrEqual(0.01);
    expect(by("wing")).toMatchObject({ kind: "airfoil", code: "NACA 0012" });
    expect(by("wing").max_thickness_mm as number).toBeCloseTo(6, 1);
    // The equation circle and the airfoil are closed: two regions besides the open conic.
    expect((r.regions as unknown[]).length).toBe(2);
  });

  it("text and SVG are pinned placed geometry", async () => {
    const { engine } = fresh();
    const r = await engine.run("create_sketch", {
      plane: "plane:top",
      entities: [
        { type: "text", id: "t", text: "GC-1", at: [0, 0], height: 5 },
        { type: "svg", id: "logo", svg: '<svg width="10mm" height="10mm" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/><rect x="2" y="2" width="6" height="6" rx="1"/></svg>', at: [40, 0] },
      ],
    });
    expect(r).toMatchObject({ ok: true, solve: { status: "fully_defined", dof: 0 } });
    expect(measured(r).find((x) => x.kind === "svg")).toMatchObject({ entities: { circle: 1, line: 4, arc: 4 } });
    expect(measured(r).find((x) => x.kind === "text")).toMatchObject({ font: "Stroke Sans", style: "single-stroke (not filled)" });
  });

  it("refuses with the reason", async () => {
    const { engine } = fresh();
    const r = await engine.run("create_sketch", { plane: "plane:top", entities: [{ type: "rounded_rectangle", id: "p", center: [0, 0], width: 20, height: 10, radius: 6 }] });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/under half the shorter side/) });
    const e = await engine.run("create_sketch", { plane: "plane:top", entities: [{ type: "equation_curve", id: "q", x: "t", y: "ln(t)", t_start: 0, t_end: 1 }] });
    expect(e).toMatchObject({ ok: false, error: expect.stringMatching(/undefined at t = 0/) });
  });
});

describe("new operations", () => {
  it("offset then break_offset: the copy no longer follows; auto_constrain and dimension_display after the constraints", async () => {
    const { engine, host } = fresh();
    const r = await engine.run("create_sketch", {
      plane: "plane:top",
      name: "S",
      entities: [
        { type: "rounded_rectangle", id: "plate", center: [0, 0], width: 60, height: 40, radius: 5, fixed: true },
        { type: "circle", id: "hole", center: [0, 0], radius: 5, fixed: true },
      ],
      operations: [
        { type: "offset", id: "lip", of: ["plate"], distance: 3, side: "inside" },
        { type: "break_offset", of: "lip" },
        { type: "dimension_display", dimension: "hole.radius", show: "diameter", prefix: "2× " },
      ],
    });
    expect(r.error).toBeUndefined();
    const ops = measured(r).map((m) => m.operation);
    expect(ops).toEqual(expect.arrayContaining(["break_offset", "dimension_display"]));
    const s = sketchIn(host, "S");
    const hole = s.constraints.find((k) => (k as { name?: string }).name === "hole.radius")!;
    expect(hole).toMatchObject({ type: "diameter", d: 10, display: { prefix: "2× " } });
    // The broken copy is free of its original: the sketch is no longer fully defined.
    expect((r.solve as { dof: number }).dof).toBeGreaterThan(0);
  });

  it("trim_path, intersect, divide and copy", async () => {
    const { engine } = fresh();
    const r = await engine.run("create_sketch", {
      plane: "plane:top",
      entities: [
        { type: "line", id: "a", from: [0, 0], to: [8, 0] },
        { type: "line", id: "b", from: [10, 2], to: [10, 10] },
        { type: "line", id: "rail", from: [0, -10], to: [40, -10], fixed: true },
        { type: "rectangle", id: "box", center: [30, 10], width: 10, height: 6 },
        { type: "line", id: "cut", from: [30, 0], to: [30, 20] },
      ],
      operations: [
        { type: "intersect", a: "a", a_keep: [2, 0], b: "b", b_keep: [10, 8] },
        { type: "divide", id: "tick", curve: "rail", count: 4 },
        { type: "trim_path", path: [[29, 18], [31, 18]] },
        { type: "copy", id: "dup", of: ["box"], offset: [0, 20] },
      ],
    });
    expect(r.error).toBeUndefined();
    const m = measured(r);
    expect(m.find((x) => x.operation === "intersect")).toMatchObject({ x: 10, y: 0 });
    expect(m.find((x) => x.operation === "divide")).toMatchObject({ points: 3 });
    // The stroke crosses the cut line above the box: that piece goes, the line ends at the box's top.
    expect(m.find((x) => x.operation === "trim_path")).toMatchObject({ removed: 0, shortened: 1 });
    expect(m.find((x) => x.operation === "copy")).toMatchObject({ copies: 5 });
  });

  it("auto_constrain on a sloppy polyline: reports what it added and the DOF drop", async () => {
    const { engine } = fresh();
    const r = await engine.run("create_sketch", { plane: "plane:top", entities: [{ type: "polyline", id: "p", points: [[0, 0], [30, 0.1], [30.1, 20], [0, 20]] }], operations: [{ type: "auto_constrain", angle_tolerance: 0.5 }] });
    expect(r.error).toBeUndefined();
    const a = measured(r).find((x) => x.operation === "auto_constrain")!;
    expect((a.added as Record<string, number>).horizontal + (a.added as Record<string, number>).vertical).toBe(4);
    expect(a.dof_after).toBe(4);
  });
});

describe("sketch_section and sketch_loose_ends", () => {
  it("cuts a body's mesh by the sketch plane into the sketch, and lists loose ends", async () => {
    // A host whose rebuild returns one body: a 20×10×10 box from z=0 to 10 (sides only; a z-cut sees no caps).
    const box = (() => {
      const c: [number, number][] = [[0, 0], [20, 0], [20, 10], [0, 10]];
      const positions: number[] = [], indices: number[] = [];
      c.forEach((p, i) => {
        const q = c[(i + 1) % 4];
        const base = positions.length / 3;
        positions.push(p[0], p[1], -5, q[0], q[1], -5, q[0], q[1], 5, p[0], p[1], 5);
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      });
      return { positions, indices };
    })();
    const host = wasmHost(undefined, {
      regen: (doc) => ({
        bodies: [{ id: "b1", name: "Box", faces: [], edges: [], mesh: box }],
        features: Object.fromEntries(Object.keys((Object.values(doc.tabs)[0].kind as PartStudio).features).map((id) => [id, { status: "ok" }])),
        planes: {},
      }) as unknown as RegenView,
    });
    const engine = createEngine(host);
    const made = await engine.run("create_sketch", { plane: "plane:top", name: "Cut", entities: [{ type: "line", id: "l", from: [-5, -5], to: [-1, -5] }, { type: "line", id: "m", from: [-0.98, -5.01], to: [-1, 3] }] });
    expect(made.ok).toBe(true);
    const ends = await engine.run("sketch_loose_ends", { sketch: "Cut" });
    expect(ends).toMatchObject({ ok: true, count: 4 });
    const r = await engine.run("sketch_section", { sketch: "Cut", mode: "curves", tolerance: 0.01 });
    expect(r.error).toBeUndefined();
    expect(measured(r)[0]).toMatchObject({ operation: "sketch_section", mode: "curves", entities: { line: 4 } });
    expect((r.regions as { area_mm2: number }[]).some((g) => Math.abs(g.area_mm2 - 200) < 1e-6)).toBe(true);
  });
});

describe("an almost-closed profile", () => {
  it("names the gap that keeps it open and a tolerance that closes it", async () => {
    const { engine } = fresh();
    // The arc ends 0.0026 mm short of the polyline; its other end meets it exactly.
    const r = await engine.run("create_sketch", {
      plane: "plane:front", name: "Lug",
      entities: [
        { type: "polyline", id: "l", points: [[10, 49.35], [10, 10], [45, 10], [45, 65]], closed: false, fixed: true },
        { type: "arc", id: "a", center: [24, 65], radius: 21, start_angle: 0, end_angle: 228.18, fixed: true },
      ],
    });
    expect(r.regions).toEqual([]);
    const note = (r.feedback as string[]).find((t) => t.startsWith("Profile is open"))!;
    expect(note).toMatch(/widest gap 0\.0026 mm/);
    const tol = Number(/"tolerance": ([\d.]+)/.exec(note)![1]);
    expect(tol).toBeGreaterThan(0.0026);
    const tied = await engine.run("edit_sketch", { sketch: "Lug", add_operations: [{ type: "tie_loose_ends", tolerance: tol }] });
    expect((tied.regions as unknown[]).length).toBe(1);
  });
});

describe("operations keep the sketcher's metadata", () => {
  it("trim_path before an offset of a rounded rectangle: its hidden helpers stay hidden (no false fork)", async () => {
    const { engine } = fresh();
    const r = await engine.run("create_sketch", {
      plane: "plane:top",
      entities: [
        { type: "rounded_rectangle", id: "plate", center: [0, 0], width: 140, height: 80, radius: 10, fixed: true },
        { type: "circle", id: "keyc", center: [45, -16], diameter: 12, fixed: true },
        { type: "polyline", id: "keyr", points: [[42, -32], [48, -32], [48, -14], [42, -14]], closed: true },
      ],
      operations: [
        { type: "trim_path", path: [[45, -13], [41, -17], [49, -17], [45, -23]] },
        { type: "offset", id: "rim", of: ["plate"], distance: 5, side: "inside" },
      ],
    });
    expect(r.error).toBeUndefined();
    expect(measured(r).find((x) => x.operation === "trim_path")).toMatchObject({ removed: 1 });
  });
});
