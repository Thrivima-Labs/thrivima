/**
 * R7-B: the sheet-metal tools headless, on the wasm host: catalogue kinds
 * (add_sheet_metal, add_flange, add_sketched_bend, …), sheet_metal_info,
 * flat_pattern (json from the rebuild, dxf/svg from the host) and
 * set_sheet_metal_rules going through edit_feature.
 */
import { describe, expect, it } from "vitest";
import { createEngine } from "./engine";
import type { SheetHost, SheetView } from "./sheetMetal";
import { wasmHost } from "./testing/wasmHost";
import type { Document, RegenView } from "./types";

const ps = (d: Document) => {
  const t = Object.values(d.tabs)[0];
  if (t.kind.type !== "part_studio") throw new Error("not a component");
  return t.kind;
};

/** A rebuild with one sheet: rules from the base feature's params, one 90° bend. */
function sheetRegen(doc: Document): RegenView {
  const p = ps(doc);
  const base = Object.values(p.features).find((f) => f.kind === "sheet_metal");
  const features = Object.fromEntries(Object.keys(p.features).map((id) => [id, { status: "ok" as const }]));
  if (!base) return { bodies: [], features };
  const num = (k: string, d: number) => {
    const v = base.params[k] as { v?: string } | undefined;
    return v?.v ? parseFloat(v.v) : d;
  };
  const t = num("thickness", 1.5), r = num("bend_radius", 1.5), k = num("k_factor", 0.44);
  const ba = (Math.PI / 2) * (r + k * t);
  const flange = Object.values(p.features).find((f) => f.kind === "flange");
  const sheet: SheetView = {
    thickness: t, bend_radius: r, k_factor: k, base_feature: base.id, fixed_face: `${base.id}.end`,
    rules: { material: "custom", thickness: t, bend_radius: r, k_factor: k, allowance: "k_factor", relief: "rectangular", relief_ratio: 1, corner_relief: "square", corner_relief_size: 0, min_flange: 2.5 * t + r, source: "typed" },
    flat: {
      frame: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] },
      min: [0, 0], max: [36 + (flange ? ba + 11 : 4), 20], size: [36 + (flange ? ba + 11 : 4), 20], area: 20 * (36 + (flange ? ba + 11 : 4)),
      loops: [{ outer: true, points: [[0, 0], [40, 0], [40, 20], [0, 20]], edges: [{ type: "line", a: [0, 0], b: [40, 0] }, { type: "circle", center: [10, 10], radius: 2.5 }] }],
      bends: flange ? [{ id: "B1", face: `face:${flange.id}.bend.e.0`, faces: [`face:${flange.id}.bend.e.0`], feature: flange.id, direction: "up", angle: 90, radius: r, k_factor: k, allowance: ba, deduction: 2 * (r + t) - ba, outside_setback: r + t, length: 20, line: [[36 + ba / 2, 0], [36 + ba / 2, 20]], start: [[36, 0], [36, 20]], end: [[36 + ba, 0], [36 + ba, 20]] }] : [],
    },
    checks: flange ? [] : [{ kind: "short_flange", message: "x", fix: "y" }],
  };
  return {
    bodies: [{ id: base.id, name: "Sheet 1", kind: "sheet", faces: [{ ref: `face:${base.id}.end`, type: "plane", normal: [0, 0, 1], origin: [20, 10, t], area: 800 }], edges: [], sheet }],
    features,
  };
}

async function bracket() {
  const host = wasmHost(undefined, { regen: sheetRegen }) as ReturnType<typeof wasmHost> & SheetHost;
  const engine = createEngine(host);
  const sk = await engine.run("create_sketch", { plane: "plane:top", entities: [{ type: "rectangle", id: "plate", corner: [0, 0], width: 40, height: 20, fixed: true }] });
  expect(sk.ok).toBe(true);
  const base = await engine.run("add_sheet_metal", { profiles: [(sk.regions as { ref: string }[])[0].ref], thickness: 2, bend_radius: 2 });
  expect(base.error).toBeUndefined();
  return { host, engine, base: (base.feature as { id: string }).id };
}

describe("sheet-metal tools", () => {
  it("every sheet-metal kind has an add_ tool with typed parameters", async () => {
    const { engine } = await bracket();
    const names = engine.tools().map((t) => t.name);
    for (const k of ["sheet_metal", "flange", "hem", "sketched_bend", "jog", "convert_sheet_metal", "unfold", "fold"]) expect(names).toContain(`add_${k}`);
    for (const t of ["sheet_metal_info", "flat_pattern", "set_sheet_metal_rules"]) expect(names).toContain(t);
    const cat = await engine.run("get_feature_catalog", { kind: "flange" });
    expect(cat.parameters).toMatchObject({ position: { enum: ["material_inside", "material_outside", "bend_outside"] }, corner: { enum: ["open", "closed", "miter"] } });
    const jog = await engine.run("get_feature_catalog", { kind: "jog" });
    expect(Object.keys(jog.parameters as object)).toEqual(expect.arrayContaining(["line", "offset", "offset_type", "position", "flip_side"]));
    const hem = await engine.run("get_feature_catalog", { kind: "hem" });
    expect(hem.parameters).toMatchObject({ corner: { enum: ["open", "miter"] } });
  });

  it("sheet_metal_info surfaces start_mm and end_mm when provided", async () => {
    const { engine, host } = await bracket();
    const withEdges = (doc: Document): RegenView => {
      const base = sheetRegen(doc);
      const sm = base.bodies[0].sheet!;
      sm.edges = [{ ref: "edge:e0", face: `face:${sm.base_feature}.end`, length: 40, start: [0, 0, 2], end: [40, 0, 2], mid: [20, 0, 2], dir: [1, 0, 0], side: "a", outline: true }];
      return base;
    };
    host.setRegen(withEdges);
    const info = await engine.run("sheet_metal_info", {});
    expect(info).toMatchObject({
      ok: true,
      parts: [{ flange_edges: [{ ref: "edge:e0", start_mm: [0, 0, 2], end_mm: [40, 0, 2], along: [1, 0, 0] }] }],
    });
  });

  it("sheet_metal_info: rules, bend table and checks as data", async () => {
    const { engine, host, base } = await bracket();
    let info = await engine.run("sheet_metal_info", {});
    expect(info).toMatchObject({ ok: true, parts: [{ rules_feature: base, rules: { thickness_mm: 2, bend_radius_mm: 2, k_factor: 0.44, min_flange_mm: 7 }, bends: [], checks: [{ kind: "short_flange" }] }] });
    const fl = await engine.run("add_flange", { edges: ["edge:x"], length: 15 });
    // The edge does not exist in the stand-in rebuild: the tool says so before anything is saved.
    expect(fl.ok).toBe(false);
    expect(String(fl.error)).toMatch(/edge:x/);
    host.setRegen(sheetRegen);
    const g = await engine.run("sheet_metal_info", { gauges: true });
    expect((g.gauges as unknown[]).length).toBe(30);
    expect(g.gauges).toContainEqual({ material: "mild_steel", gauge: "14", thickness_mm: 1.897, bend_radius_mm: 1.897, k_factor: 0.44 });
    info = await engine.run("sheet_metal_info", { part: "nope" });
    expect(info).toMatchObject({ ok: false });
    expect(String(info.error)).toMatch(/body:/);
  });

  it("set_sheet_metal_rules edits the base feature through edit_feature", async () => {
    const { engine, host, base } = await bracket();
    const r = await engine.run("set_sheet_metal_rules", { thickness: "1.5 mm", k_factor: 0.4, allowance: "k_factor" });
    expect(r.error).toBeUndefined();
    expect(ps(host.working).features[base].params).toMatchObject({ thickness: { t: "expr", v: "1.5 mm" }, k_factor: { t: "expr", v: "0.4" }, allowance: { t: "choice", v: "k_factor" } });
    expect(r).toMatchObject({ ok: true, sheet: { rules: { thickness_mm: 1.5, k_factor: 0.4 } } });
    expect(host.changes.at(-1)?.label).toMatch(/^Changed .*thickness, k_factor, allowance/);
    const bad = await engine.run("set_sheet_metal_rules", { gauge: "14" });
    expect(String(bad.error)).toMatch(/material/);
    const typo = await engine.run("set_sheet_metal_rules", { thicknes: 2 });
    expect(String(typo.error)).toMatch(/did you mean "thickness"/);
  });

  it("flat_pattern: json from the rebuild, dxf and svg from the host", async () => {
    const { engine, host } = await bracket();
    const j = await engine.run("flat_pattern", { format: "json" });
    expect(j).toMatchObject({ ok: true, size_mm: [40, 20], outline: [{ outer: true, edges: [{ type: "line" }, { type: "circle", radius: 2.5 }] }] });
    const none = await engine.run("flat_pattern", { format: "dxf" });
    expect(String(none.error)).toMatch(/server/);
    const asked: string[] = [];
    host.exportFlat = async (format, part) => {
      asked.push(`${format}:${part}`);
      return { text: "0\nSECTION\n0\nLINE\n8\nOUTLINE\n0\nLINE\n8\nBEND_UP\n0\nEOF\n" };
    };
    const written: string[] = [];
    host.writeFile = (path) => (written.push(path), `/abs/${path}`);
    const d = await engine.run("flat_pattern", { format: "dxf", path: "out/flat.dxf" });
    expect(d).toMatchObject({ ok: true, format: "dxf", path: "/abs/out/flat.dxf", layers: ["OUTLINE", "BEND_UP"] });
    expect(asked).toEqual([`dxf:${(j.part as string).slice(5)}`]);
    const s = await engine.run("flat_pattern", { format: "svg" });
    expect(s).toMatchObject({ ok: true, format: "svg", content: expect.stringContaining("SECTION") });
  });

  it("without a kernel, the tools say what is missing", async () => {
    const host = wasmHost();
    const engine = createEngine(host);
    const r = await engine.run("sheet_metal_info", {});
    expect(r).toMatchObject({ ok: false });
    expect(String(r.error)).toMatch(/geometry kernel/);
  });
});
