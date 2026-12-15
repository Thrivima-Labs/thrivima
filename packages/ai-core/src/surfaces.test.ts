/**
 * R7-A surface tools, headless through the engine on the real gc-wasm
 * catalogue with a toy rebuild: every surface feature is addressable by
 * name, its arguments are typed and checked, references are surface parts or
 * faces, the rebuild's report comes back in the result, and surface_info /
 * find_edges free give an agent the open loops to fill without clicking.
 * The MCP e2e (apps/web/e2e/surfaces-mcp.mjs) runs the same tools on OCCT.
 */
import { describe, expect, it } from "vitest";
import { createEngine } from "./engine";
import { freeLoops } from "./surfaces";
import { wasmHost } from "./testing/wasmHost";
import type { BodyView, Document, FeatureStatus, PartStudio, RegenView, Vec3 } from "./types";
import { orderedFeatures } from "./types";

const psOf = (d: Document): PartStudio => {
  const t = Object.values(d.tabs)[0];
  if (t.kind.type !== "part_studio") throw new Error("not a component");
  return t.kind;
};

/** A square edge loop at height z: four free edges with polylines. */
function square(id: string, z: number, free = true): BodyView["edges"] {
  const c: Vec3[] = [[0, 0, z], [10, 0, z], [10, 10, z], [0, 10, z]];
  return c.map((a, i) => {
    const b = c[(i + 1) % 4];
    return { ref: `edge:${id}.surf.0${i ? `#${i + 1}` : ""}`, points: new Float32Array([...a, ...b]), free };
  });
}

/**
 * Toy rebuild: a boundary surface is an open 10 × 10 square surface (four
 * free edges); a fill is a patch; a knit of both reports closed and becomes
 * a solid; a trim reports two pieces; an offset with distance "99 mm" fails
 * the way the kernel does.
 */
function toyRegen(doc: Document): RegenView {
  const bodies: BodyView[] = [];
  const features: Record<string, FeatureStatus> = {};
  for (const f of orderedFeatures(psOf(doc))) {
    const p = f.params as Record<string, { t: string; v: unknown }>;
    switch (f.kind) {
      case "boundary_surface":
        bodies.push({ id: f.id, name: "Surface 1", kind: "surface", faces: [{ ref: `face:${f.id}.surf.0`, type: "plane", area: 100 }], edges: square(f.id, 0), bbox: { min: [0, 0, 0], max: [10, 10, 0] } });
        features[f.id] = { status: "ok", data: { body: f.id, deviation_mm: 0 } };
        break;
      case "fill":
        bodies.push({ id: f.id, name: "Surface 2", kind: "surface", faces: [{ ref: `face:${f.id}.patch`, type: "plane", area: 100 }], edges: square(f.id, 0), bbox: { min: [0, 0, 0], max: [10, 10, 0] } });
        features[f.id] = { status: "ok", data: { body: f.id, deviation_mm: 0.0001, tangent_deviation_deg: 0.2 } };
        break;
      case "knit": {
        const solid = p.solid?.v === true;
        bodies.splice(0, bodies.length, { id: bodies[0]?.id ?? f.id, kind: solid ? "solid" : "surface", faces: [], edges: square(f.id, 0, false), volume: solid ? 0 : undefined });
        features[f.id] = { status: "ok", data: { closed: true, solid, free_edges: [] } };
        break;
      }
      case "trim":
        features[f.id] = { status: "ok", data: { pieces: [{ surface: "s", piece: 0, area_mm2: 60, point_mm: [3, 5, 0], side: "front", kept: true }, { surface: "s", piece: 1, area_mm2: 40, point_mm: [8, 5, 0], side: "back", kept: false }] } };
        break;
      case "offset_surface":
        features[f.id] = p.distance?.v === "99 mm"
          ? { status: "error", message: "offsetting 99.0000 mm self-intersects: the surface curves with a radius of 10.0000 mm on that side. Use a distance under 10.0000 mm, or offset the other way (a negative distance)" }
          : { status: "ok", data: { body: f.id, distance_mm: 2, max_distance_mm: 10 } };
        break;
      default:
        features[f.id] = { status: "ok" };
    }
  }
  return { bodies, features };
}

const SKETCH = { type: "polyline", id: "q", points: [[0, 0], [10, 0], [10, 10], [0, 10]], closed: true, fixed: true };

async function withSurface() {
  const host = wasmHost(undefined, { regen: toyRegen });
  const e = createEngine(host);
  const sk = await e.run("create_sketch", { plane: "top", name: "Outline", entities: [SKETCH] });
  expect(sk.ok).toBe(true);
  const sid = (sk.feature as { id: string }).id;
  const geom = psOf(host.working).features[sid].params.geometry as { v: { entities: { id: string; type: string }[] } };
  const lines = geom.v.entities.filter((x) => x.type === "line").map((x) => `sline:${sid}:${x.id}`);
  const b = await e.run("add_boundary_surface", { direction1: [lines[0], lines[2]], direction2: [lines[1], lines[3]], name: "Patch" });
  expect(b).toMatchObject({ ok: true, feature: { kind: "boundary_surface", status: "ok", report: { deviation_mm: 0 } } });
  return { host, e, surface: (b.feature as { id: string }).id };
}

describe("surface feature tools (R7-A)", () => {
  it("every surface kind is an add_ tool with typed, unit-carrying arguments", async () => {
    const host = wasmHost(undefined, { regen: toyRegen });
    const e = createEngine(host);
    const names = e.tools().map((t) => t.name);
    for (const k of ["knit", "trim", "offset_surface", "surface_fillet", "boundary_surface", "fill", "extend_surface"]) expect(names).toContain(`add_${k}`);
    expect(names).toContain("surface_info");
    const trim = await e.run("get_feature_catalog", { kind: "trim" });
    const params = trim.parameters as Record<string, { enum?: string[]; type?: unknown; description: string; items?: unknown }>;
    expect(params.keep.enum).toEqual(["front", "back", "inside", "outside", "points", "not_points"]);
    expect(params.tool_type.enum).toEqual(["surface", "plane", "curve", "mutual"]);
    expect(params.points.type).toBe("array");
    expect(params.surfaces.description).toMatch(/body:<id>/);
    const off = await e.run("get_feature_catalog", { kind: "offset_surface" });
    expect((off.parameters as Record<string, { unit?: string }>).distance.unit).toBe("mm");
    const tool = e.tools().find((t) => t.name === "add_trim")!;
    expect(tool.description).toMatch(/report\.pieces/);
  });

  it("boundary, fill and knit by name, with the rebuild's report in each result", async () => {
    const { host, e, surface } = await withSurface();
    // surface_info chains the open edges into a loop an agent can pass to add_fill.
    const info = await e.run("surface_info", {});
    const s = (info.surfaces as { id: string; closed: boolean; open_loops: { edges: string[]; closed: boolean; length_mm: number }[]; next: string }[])[0];
    expect(s).toMatchObject({ id: surface, closed: false });
    expect(s.open_loops).toHaveLength(1);
    expect(s.open_loops[0]).toMatchObject({ closed: true, length_mm: 40 });
    expect(s.next).toMatch(/add_fill/);
    const free = await e.run("find_edges", { body: surface, free: true });
    expect((free.edges as { free?: boolean }[]).every((x) => x.free)).toBe(true);
    expect(free.edges).toHaveLength(4);
    const fill = await e.run("add_fill", { edges: s.open_loops[0].edges, continuity: "tangent" });
    expect(fill).toMatchObject({ ok: true, feature: { kind: "fill", report: { deviation_mm: 0.0001 } } });
    const fillId = (fill.feature as { id: string }).id;
    const knit = await e.run("add_knit", { surfaces: [`body:${surface}`, `body:${fillId}`], solid: true, tolerance: 0.02 });
    expect(knit).toMatchObject({ ok: true, feature: { report: { closed: true, solid: true } } });
    const kf = psOf(host.working).features[(knit.feature as { id: string }).id];
    expect(kf.params.tolerance).toEqual({ t: "expr", v: "0.02 mm" });
    expect(kf.params.solid).toEqual({ t: "bool", v: true });
  });

  it("trim takes pick points as [x, y, z] lists and checks keep and references", async () => {
    const { host, e, surface } = await withSurface();
    const bad = await e.run("add_trim", { surfaces: [`body:${surface}`], tool_type: "plane", plane: "top", keep: "left" });
    expect(bad.ok).toBe(false);
    expect(String(bad.error)).toMatch(/keep/);
    const notSurface = await e.run("add_trim", { surfaces: ["plane:top"], tool_type: "plane", plane: "top" });
    expect(notSurface.ok).toBe(false);
    const t = await e.run("add_trim", { surfaces: [`body:${surface}`], tool_type: "plane", plane: "front", keep: "front" });
    expect(t).toMatchObject({ ok: true, feature: { report: { pieces: [{ point_mm: [3, 5, 0], kept: true }, { kept: false }] } } });
    const id = (t.feature as { id: string }).id;
    const ed = await e.run("edit_feature", { feature: id, params: { keep: "points", points: [[8, 5, 0]] } });
    expect(ed.ok).toBe(true);
    expect(psOf(host.working).features[id].params.points).toEqual({ t: "json", v: [[8, 5, 0]] });
    const wrong = await e.run("edit_feature", { feature: id, params: { points: [[1, 2]] } });
    expect(wrong.ok).toBe(false);
  });

  it("an offset past the radius of curvature is refused with the largest distance that works", async () => {
    const { host, e, surface } = await withSurface();
    const before = host.ops.length;
    const r = await e.run("add_offset_surface", { surfaces: [`face:${surface}.surf.0`], distance: "99 mm" });
    expect(r.ok).toBe(false);
    expect(String(r.error)).toMatch(/under 10\.0000 mm/);
    expect(host.ops.length).toBe(before);
    const ok = await e.run("add_offset_surface", { surfaces: [`body:${surface}`], distance: 2 });
    expect(ok).toMatchObject({ ok: true, feature: { report: { max_distance_mm: 10 } } });
  });
});

describe("free loops", () => {
  it("chains edges given in any order and direction, and leaves an open chain open", () => {
    const sq = square("b", 0);
    const shuffled = [sq[2], sq[0], { ...sq[3], points: new Float32Array([0, 0, 0, 0, 10, 0]) }, sq[1]];
    const loops = freeLoops({ id: "b", faces: [], edges: shuffled, bbox: { min: [0, 0, 0], max: [10, 10, 0] } });
    expect(loops).toHaveLength(1);
    expect(loops[0].closed).toBe(true);
    expect(loops[0].edges).toHaveLength(4);
    const open = freeLoops({ id: "b", faces: [], edges: sq.slice(0, 3), bbox: { min: [0, 0, 0], max: [10, 10, 0] } });
    expect(open).toEqual([{ edges: [sq[0].ref, sq[1].ref, sq[2].ref], closed: false, length_mm: 30 }]);
  });
});
