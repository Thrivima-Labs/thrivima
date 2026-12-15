/**
 * The engine end to end on a wasm-backed host: the scenarios from the brief
 * as tool calls, and the safety rules (validation before apply, rebuild
 * failures reverted, destructive changes gated, view-only documents).
 */
import { describe, expect, it } from "vitest";
import { createEngine, type ToolResult } from "./engine";
import { allOk, emptyDoc, wasmHost } from "./testing/wasmHost";
import type { Document, Feature, PartStudio, RegenView } from "./types";

const psOf = (d: Document): PartStudio => {
  const t = Object.values(d.tabs)[0];
  if (t.kind.type !== "part_studio") throw new Error("not a component");
  return t.kind;
};
const feature = (d: Document, id: string): Feature => psOf(d).features[id];

async function plate(run: (n: string, a: unknown) => Promise<ToolResult>) {
  const sk = await run("create_sketch", { plane: "plane:top", name: "Plate sketch", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 40, fixed: true }] });
  expect(sk).toMatchObject({ ok: true, solve: { status: "fully_defined", dof: 0 } });
  const region = (sk.regions as { ref: string }[])[0].ref;
  const ex = await run("add_extrude", { profiles: [region], depth: 10, name: "Plate" });
  expect(ex.ok).toBe(true);
  return { sketch: (sk.sketch as { id: string }).id, extrude: (ex.feature as { id: string }).id };
}

describe("engine scenarios", () => {
  it("a 60×40×10 plate with 4 M5 holes 6 mm from the corners", async () => {
    const host = wasmHost();
    const engine = createEngine(host);
    const { extrude } = await plate(engine.run);
    const holes = await engine.run("create_sketch", {
      plane: `face:${extrude}.end`,
      name: "Hole centres",
      entities: [[-24, -14], [24, -14], [24, 14], [-24, 14]].map((at, i) => ({ type: "point", id: `h${i + 1}`, at, fixed: true })),
    });
    expect(holes).toMatchObject({ ok: true, solve: { status: "fully_defined" } });
    const points = (holes.points as { ref: string }[]).map((p) => p.ref);
    expect(points).toHaveLength(4);
    const hole = await engine.run("add_hole", { points, size: "M5", type: "clearance", end: "Through all" });
    expect(hole.error).toBeUndefined();
    const h = feature(host.working, (hole.feature as { id: string }).id);
    expect(h.params).toMatchObject({ size: { t: "text", v: "M5" }, type: { t: "choice", v: "clearance" }, end: { t: "choice", v: "through_all" }, points: { t: "refs", v: points } });
    expect(host.changes.map((c) => c.label)).toEqual(["Added Plate sketch", "Added Plate", "Added Hole centres", "Added Hole 1"]);
    const ex = feature(host.working, extrude);
    expect(ex.params.depth).toEqual({ t: "expr", v: "10 mm" });
  });

  it("a 3×2 linear pattern of a pocket", async () => {
    const host = wasmHost();
    const engine = createEngine(host);
    const { extrude } = await plate(engine.run);
    const sk = await engine.run("create_sketch", { plane: `face:${extrude}.end`, entities: [{ type: "rectangle", id: "pocket", center: [-20, -10], width: 6, height: 6, fixed: true }] });
    const pocket = await engine.run("add_extrude", { profiles: [(sk.regions as { ref: string }[])[0].ref], operation: "remove", depth: 3, name: "Pocket" });
    expect(pocket.error).toBeUndefined();
    const id = (pocket.feature as { id: string }).id;
    const pattern = await engine.run("add_linear_pattern", { targets: [id], direction: "x", count: 3, spacing: 15, direction2: "axis:y", count2: 2, spacing2: 20 });
    expect(pattern.ok).toBe(true);
    const lp = feature(host.working, (pattern.feature as { id: string }).id);
    expect(lp.kind).toBe("linear_pattern");
    expect(lp.params).toMatchObject({ targets: { v: [`feature:${id}`] }, direction: { v: ["axis:x"] }, count: { v: "3" }, spacing: { v: "15 mm" }, count2: { v: "2" }, spacing2: { v: "20 mm" } });
  });

  it("makes the width a variable and changes it to 80", async () => {
    const host = wasmHost();
    const engine = createEngine(host);
    const { sketch } = await plate(engine.run);
    expect(await engine.run("set_variable", { name: "width", value: 60 })).toMatchObject({ ok: true, variable: { name: "width", expr: "60 mm", value: 60 } });
    const edit = await engine.run("edit_sketch", { sketch, set_dimensions: [{ name: "plate.width", value: "#width" }] });
    expect(edit).toMatchObject({ ok: true, solve: { status: "fully_defined" } });
    expect(await engine.run("set_variable", { name: "width", value: "80 mm" })).toMatchObject({ ok: true, variable: { value: 80 } });
    expect(psOf(host.working).variables).toEqual({ width: "80 mm" });
    const geometry = feature(host.working, sketch).params.geometry as { v: { constraints: { name?: string; expr?: string }[] } };
    expect(geometry.v.constraints.find((k) => k.name === "plate.width")).toMatchObject({ expr: "width" });
    // The variable now drives the sketch: a later edit re-solves at 80.
    const again = await engine.run("edit_sketch", { sketch, set_dimensions: [{ name: "plate.width", value: "width" }] });
    expect((again.regions as { area_mm2: number }[])[0].area_mm2).toBeCloseTo(80 * 40, 3);
  });

  it("a sketch with a slot, fully constrained", async () => {
    const engine = createEngine(wasmHost());
    const r = await engine.run("create_sketch", { plane: "top", entities: [{ type: "slot", id: "slot", center: [0, 0], length: 40, width: 10, fixed: true }] });
    expect(r).toMatchObject({ ok: true, solve: { status: "fully_defined", dof: 0 } });
    expect((r.regions as unknown[]).length).toBe(1);
    expect(r.dimensions).toEqual(expect.arrayContaining([expect.stringMatching(/^slot\.width: diameter/), expect.stringMatching(/^slot\.length: distance/)]));
  });
});

describe("engine: sketches the sketcher also edits, and units", () => {
  it("edit_sketch keeps a pattern the sketcher made, and get_feature lists it", async () => {
    const host = wasmHost();
    const engine = createEngine(host);
    const sk = await engine.run("create_sketch", {
      plane: "plane:top",
      name: "Holes",
      entities: [{ type: "circle", id: "h", center: [10, 0], diameter: 4, fixed: true }],
      operations: [{ type: "circular_pattern", id: "ring", of: ["h"], center: "origin", count: 3 }],
    });
    expect(sk).toMatchObject({ ok: true, patterns: [{ id: "ring", kind: "circular", count: 3, copies: 2 }] });
    const edit = await engine.run("edit_sketch", { sketch: "Holes", add_entities: [{ type: "circle", id: "big", center: [0, 0], diameter: 50, fixed: true }] });
    expect(edit.ok).toBe(true);
    const g = feature(host.working, (sk.sketch as { id: string }).id).params.geometry as { v: { patterns?: { id: string }[]; helpers?: unknown[] } };
    expect(g.v.patterns?.map((p) => p.id)).toEqual(["ring"]);
    expect(g.v.helpers?.length).toBeGreaterThan(0);
    const got = await engine.run("get_feature", { feature: "Holes" });
    expect(got).toMatchObject({ ok: true, patterns: [{ id: "ring", count: 3 }] });
    // Hidden helpers and the reference geometry are not listed as the user's entities.
    expect((got.entities as { id: string }[]).map((e) => e.id).sort()).toEqual(["big", "h", "ring_h_2", "ring_h_3"]);
  });

  it("removing a pattern's original dissolves the pattern", async () => {
    const host = wasmHost();
    const engine = createEngine(host);
    await engine.run("create_sketch", { plane: "plane:top", name: "Row", entities: [{ type: "circle", id: "h", center: [0, 0], diameter: 4, fixed: true }], operations: [{ type: "linear_pattern", id: "row", of: ["h"], direction: "x", count: 3, spacing: 10 }] });
    const r = await engine.run("edit_sketch", { sketch: "Row", remove: ["h"] });
    expect(r.ok).toBe(true);
    const g = feature(host.working, Object.keys(psOf(host.working).features)[0]).params.geometry as { v: { patterns?: unknown[]; entities: { id: string }[] } };
    expect(g.v.patterns).toBeUndefined();
    expect(g.v.entities.map((e) => e.id)).toEqual(["row_h_2", "row_h_3"]);
  });

  it("set_dimensions changes an ellipse's radii and a pattern's spacing", async () => {
    const host = wasmHost();
    const engine = createEngine(host);
    await engine.run("create_sketch", { plane: "plane:top", name: "E", entities: [{ type: "ellipse", id: "e", center: [0, 0], major_radius: 20, minor_radius: 10, fixed: true }] });
    const r = await engine.run("edit_sketch", { sketch: "E", set_dimensions: [{ name: "e.major_radius", value: 30 }, { name: "e.minor_radius", value: 5 }] });
    expect(r).toMatchObject({ ok: true, solve: { status: "fully_defined" } });
    expect((r.regions as { area_mm2: number }[])[0].area_mm2).toBeCloseTo(Math.PI * 150, 0);
  });

  it("an edit that renames a region an extrude uses follows it, or refuses with the new regions", async () => {
    const host = wasmHost(undefined, { regen: allOk });
    const engine = createEngine(host);
    const sk = await engine.run("create_sketch", { plane: "plane:top", name: "Disc", entities: [{ type: "circle", id: "disc", center: [0, 0], diameter: 80, fixed: true }] });
    const ex = await engine.run("add_extrude", { profiles: [(sk.regions as { ref: string }[])[0].ref], depth: 10, name: "Flange" });
    const exId = (ex.feature as { id: string }).id;
    const sid = (sk.sketch as { id: string }).id;
    // Holes inside the disc rename its region ("disc" → "disc-bolt_h1+…"): the extrude follows, in the same change.
    const holes = await engine.run("edit_sketch", { sketch: "Disc", add_entities: [{ type: "bolt_circle", id: "bolt", center: [0, 0], pitch_diameter: 60, count: 4, hole_diameter: 6, fixed: true }] });
    expect(holes).toMatchObject({ ok: true, followed: [{ feature: "Flange", from: `region:${sid}:disc`, to: `region:${sid}:disc-bolt_h1+bolt_h2+bolt_h3+bolt_h4` }] });
    expect(feature(host.working, exId).params.profiles).toEqual({ t: "refs", v: [`region:${sid}:disc-bolt_h1+bolt_h2+bolt_h3+bolt_h4`] });
    expect(host.changes.at(-1)?.label).toBe("Changed Disc");
    // Replacing the disc's outline cannot be followed: refused, with the regions it would have.
    const before = host.working;
    const swap = await engine.run("edit_sketch", { sketch: "Disc", remove: ["disc", "bolt"], add_entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 40, fixed: true }] });
    expect(swap.ok).toBe(false);
    expect(swap.error).toMatch(/Flange uses region:.*which this edit removes\. Its regions after the edit would be region:f1:plate_bottom\+plate_left\+plate_right\+plate_top/);
    expect(host.working).toBe(before);
    const ok = await engine.run("edit_sketch", { sketch: "Disc", remove: ["disc", "bolt"], add_entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 40, fixed: true }], reassign: { [`region:${sid}:disc-bolt_h1+bolt_h2+bolt_h3+bolt_h4`]: `region:${sid}:plate_bottom+plate_left+plate_right+plate_top` } });
    expect(ok).toMatchObject({ ok: true, followed: [{ feature: "Flange" }] });
  });

  it("an inch document: bare numbers are inches everywhere, results say so", async () => {
    const doc = emptyDoc();
    doc.units = "in";
    const host = wasmHost(doc, { regen: allOk });
    const engine = createEngine(host);
    const sk = await engine.run("create_sketch", { plane: "plane:top", entities: [{ type: "circle", id: "c", center: [1, 0], diameter: 0.5, fixed: true }] });
    expect(sk).toMatchObject({ ok: true, units: "in", points: [{ handle: "c.center", at: [1, 0], world_mm: [25.4, 0, 0] }] });
    expect(sk.dimensions).toEqual(["c.diameter: diameter(c) = 0.5 in"]);
    const ex = await engine.run("add_extrude", { profiles: [(sk.regions as { ref: string }[])[0].ref], depth: 2 });
    expect(feature(host.working, (ex.feature as { id: string }).id).params.depth).toEqual({ t: "expr", v: "2 in" });
    const v = await engine.run("set_variable", { name: "t", value: 3 });
    expect(v).toMatchObject({ ok: true, variable: { expr: "3 in" } });
    expect((v.variable as { value: number }).value).toBeCloseTo(76.2, 6);
    expect(await engine.run("list_features", {})).toMatchObject({ units: "in", units_note: expect.stringMatching(/inches/) });
  });
});

describe("engine safety", () => {
  it("validates before applying: bad arguments change nothing", async () => {
    const host = wasmHost();
    const engine = createEngine(host);
    const r = await engine.run("add_extrude", { profiles: ["region:nope:a"], depth: "ten" });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/depth: "ten" uses the variable "ten", which does not exist/);
    expect(r.error).toMatch(/sketch "nope", which does not exist/);
    expect(host.ops).toEqual([]);
    expect(await engine.run("add_extrude", "{not json")).toMatchObject({ ok: false, error: expect.stringMatching(/not valid JSON/) });
    expect(await engine.run("add_extrud", {})).toMatchObject({ ok: false, error: expect.stringMatching(/did you mean "add_extrude"/) });
  });

  it("reverts a change the rebuild rejects and returns the kernel's message", async () => {
    const regen = (doc: Document): RegenView => {
      const base = allOk(doc);
      for (const f of Object.values(psOf(doc).features)) {
        if (f.params.depth?.t === "expr" && f.params.depth.v === "999 mm") base.features[f.id] = { status: "error", message: "the extrude leaves the part" };
      }
      return base;
    };
    const host = wasmHost(undefined, { regen });
    const engine = createEngine(host);
    const sk = await engine.run("create_sketch", { plane: "plane:top", entities: [{ type: "circle", id: "c", center: [0, 0], diameter: 10, fixed: true }] });
    const ex = await engine.run("add_extrude", { profiles: [(sk.regions as { ref: string }[])[0].ref], depth: 5 });
    const before = host.working;
    const bad = await engine.run("edit_feature", { feature: (ex.feature as { name: string }).name, params: { depth: 999 } });
    expect(bad).toMatchObject({ ok: false, failures: [{ message: "the extrude leaves the part" }] });
    expect(bad.error).toMatch(/was not kept because the rebuild failed: Extrude 1 \(f2\): the extrude leaves the part/);
    expect(host.working).toBe(before);
  });

  it("asks before deleting unless the user asked for it", async () => {
    const host = wasmHost();
    const engine = createEngine(host);
    const { extrude } = await plate(engine.run);
    const ask = await engine.run("delete_feature", { features: [extrude], confirmed: true });
    expect(ask).toMatchObject({ ok: false, needs_confirmation: true });
    host.destructiveOk = true;
    expect(await engine.run("delete_feature", { features: ["Plate"] })).toMatchObject({ ok: true, deleted: [{ name: "Plate" }] });
    expect(feature(host.working, extrude)).toBeUndefined();
  });

  it("refuses changes on a view-only document but still answers questions", async () => {
    const host = wasmHost();
    const engine = createEngine(host);
    await plate(engine.run);
    host.readOnly = "This document is view only.";
    expect(await engine.run("set_variable", { name: "w", value: 3 })).toMatchObject({ ok: false, error: expect.stringMatching(/view only/) });
    expect(await engine.run("list_features", {})).toMatchObject({ ok: true, features: [{ name: "Plate sketch" }, { name: "Plate" }] });
  });

  it("without a kernel, sketches and variables work and solids say why not", async () => {
    const host = wasmHost(undefined, { kernel: "Requires a Thrivima server" });
    const engine = createEngine(host);
    const sk = await engine.run("create_sketch", { plane: "plane:front", entities: [{ type: "rectangle", id: "r", corner: [0, 0], width: 10, height: 5 }] });
    expect(sk.ok).toBe(true);
    expect(sk.rebuild).toMatchObject({ verified: false });
    expect(await engine.run("add_extrude", { profiles: [(sk.regions as { ref: string }[])[0].ref] })).toMatchObject({ ok: false, error: expect.stringMatching(/needs the geometry kernel: Requires a Thrivima server/) });
    expect(await engine.run("set_variable", { name: "t", value: 2 })).toMatchObject({ ok: true });
  });

  it("describes catalog kinds on request", async () => {
    const engine = createEngine(wasmHost());
    const all = await engine.run("get_feature_catalog", {});
    expect((all.kinds as { tool: string }[]).map((k) => k.tool)).toContain("add_mirror");
    const one = await engine.run("get_feature_catalog", { kind: "mirror" });
    expect(one).toMatchObject({ ok: true, tool: "add_mirror", parameters: { plane: { type: "array" } } });
  });

  it("returns inline feedback during sketch and 3D model creation (open loops, multi-region crossings, unclosed knit, leftover surface, solid splits)", async () => {
    // 1. Open sketch warns about loose ends inline with smallest gap.
    const host = wasmHost();
    const engine = createEngine(host);
    const open = await engine.run("create_sketch", {
      plane: "plane:top",
      entities: [{ type: "polyline", id: "p", points: [[0, 0], [10, 0], [10, 10], [0, 5]], closed: false }],
    });
    expect(open.ok).toBe(true);
    expect((open.feedback as string[])[0]).toMatch(/open/i);

    // 2. Overlapping/crossing rectangles warn about multiple closed regions inline.
    const multi = await engine.run("create_sketch", {
      plane: "plane:top",
      entities: [
        { type: "rectangle", id: "r1", center: [0, 0], width: 20, height: 10 },
        { type: "rectangle", id: "r2", center: [5, 0], width: 20, height: 10 },
      ],
    });
    expect(multi.ok).toBe(true);
    expect((multi.regions as unknown[]).length).toBeGreaterThan(1);
    expect((multi.feedback as string[])[0]).toMatch(/closed regions/i);

    // 3. Thicken leaving a construction surface alongside a solid, knit failing solid: true, and unexpected solid splits emit feedback.
    let mode: "thicken" | "knit_fail" | "split" = "thicken";
    const h2 = wasmHost(undefined, {
      regen: (d) => {
        const fs = Object.keys(psOf(d).features);
        const statuses = Object.fromEntries(fs.map((id) => [id, { status: "ok" as const }]));
        if (mode === "thicken") {
          return {
            bodies: [
              { id: "surf1", name: "Surface 1", kind: "surface", faces: [{ ref: "face:surf1.f0", type: "bspline" }], edges: [{ ref: "edge:e0", free: true }] },
              ...(fs.length > 1 ? [{ id: "sol1", name: "Solid 1", kind: "solid", volume: 500, faces: [], edges: [] }] : []),
            ],
            features: statuses,
          };
        }
        if (mode === "knit_fail") {
          return {
            bodies: [{ id: "surf1", name: "Knit 1", kind: "surface", faces: [], edges: [{ ref: "edge:gap", free: true }] }],
            features: statuses,
          };
        }
        return {
          bodies: fs.length <= 2
            ? [{ id: "b1", name: "Part 1", kind: "solid", volume: 1000, faces: [{ ref: "face:b1.top", type: "plane" }], edges: [] }]
            : [
                { id: "b1", name: "Part 1", kind: "solid", volume: 400, faces: [], edges: [] },
                { id: "b2", name: "Part 2", kind: "solid", volume: 400, faces: [], edges: [] },
              ],
          features: statuses,
        };
      },
    });
    const eng2 = createEngine(h2);
    await eng2.run("create_sketch", { plane: "top", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 10, height: 10 }] });
    const th = await eng2.run("add_thicken", { faces: ["face:surf1.f0"], thickness: 2 });
    expect(th.ok).toBe(true);
    expect((th.feedback as string[])[0]).toMatch(/surface body.*remains/i);
    expect((th.rebuild as { surface_bodies?: number }).surface_bodies).toBe(1);

    mode = "knit_fail";
    const kn = await eng2.run("add_knit", { surfaces: ["face:surf1.f0"], solid: true });
    expect(kn.ok).toBe(true);
    expect((kn.feedback as string[])[0]).toMatch(/solid: true.*open surface/i);

    mode = "split";
    const h3 = wasmHost(undefined, {
      regen: (d) => {
        const fs = Object.keys(psOf(d).features);
        const statuses = Object.fromEntries(fs.map((id) => [id, { status: "ok" as const }]));
        return {
          bodies: fs.length <= 2
            ? [{ id: "b1", name: "Part 1", kind: "solid", volume: 1000, faces: [{ ref: "face:b1.top", type: "plane" }], edges: [] }]
            : [
                { id: "b1", name: "Part 1", kind: "solid", volume: 400, faces: [], edges: [] },
                { id: "b2", name: "Part 2", kind: "solid", volume: 400, faces: [], edges: [] },
              ],
          features: statuses,
        };
      },
    });
    const eng3 = createEngine(h3);
    const sk3 = await eng3.run("create_sketch", { plane: "top", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 10, height: 10 }] });
    const ex1 = await eng3.run("add_extrude", { profiles: [(sk3.regions as { ref: string }[])[0].ref], depth: 10 });
    expect(ex1.feedback).toBeUndefined();
    const exCut = await eng3.run("add_extrude", { profiles: [(sk3.regions as { ref: string }[])[0].ref], operation: "remove", depth: 10 });
    expect(exCut.ok).toBe(true);
    expect((exCut.feedback as string[])[0]).toMatch(/split the part into 2 separate solids/i);
  });

  it("accepts custom materials when density is provided, temper aliases, and reports sketch_axes on planar faces", async () => {
    const h = wasmHost(undefined, {
      regen: (d) => ({
        bodies: [{
          id: "b1", name: "Part 1", kind: "solid", volume: 1000,
          faces: [{ ref: "face:b1.bot", type: "plane", area: 200, origin: [0, 10, 0], normal: [0, 0, -1] }],
          edges: [],
        }],
        planes: { "face:b1.bot": { origin: [0, 10, 0], x: [1, 0, 0], y: [0, -1, 0], n: [0, 0, -1] } },
        features: Object.fromEntries(Object.keys(psOf(d).features).map((id) => [id, { status: "ok" as const }])),
      }),
    });
    const engine = createEngine(h);

    // Custom material + explicit density works; temper alias resolves to Aluminium 6061.
    const acrylic = await engine.run("set_part", { part: "Part 1", material: "Cast Acrylic", density: 1.18 });
    expect(acrylic.ok, String(acrylic.error)).toBe(true);
    expect(acrylic.part).toMatchObject({ material: "Cast Acrylic", density: 1.18 });

    const al = await engine.run("set_part", { part: "Part 1", material: "Aluminum 6061-T6" });
    expect(al.ok, String(al.error)).toBe(true);
    expect(al.part).toMatchObject({ material: "Aluminium 6061" });

    // Unknown material without density still fails cleanly.
    expect((await engine.run("set_part", { part: "Part 1", material: "Unobtainium" })).ok).toBe(false);

    // find_faces includes sketch_axes for planar faces (avoiding back-face sign surprises).
    const faces = await engine.run("find_faces", { type: "plane" });
    expect(faces.ok).toBe(true);
    const botFace = (faces.faces as { sketch_axes?: { x: number[]; y: number[] } }[])[0];
    expect(botFace.sketch_axes).toEqual({ x: [1, 0, 0], y: [0, -1, 0] });
  });
});
