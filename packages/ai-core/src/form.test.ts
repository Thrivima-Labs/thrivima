/**
 * R7-E form tools headless on the wasm-backed engine host: add_rib (with a
 * whole sketch), add_wrap / add_emboss (regions and text), add_coil,
 * add_spring (its kernel numbers come back as `properties`),
 * spring_properties (the same formulas as the kernel), and springs from the
 * standard parts library.
 */
import { describe, expect, it } from "vitest";
import { createEngine, type ToolResult } from "./engine";
import { customPick, familyById, planStudioInsert, previewScad, resolveItem } from "./library";
import { coilsForRate, springProperties } from "./spring";
import { allOk, emptyDoc, wasmHost } from "./testing/wasmHost";
import type { Document, Feature, PartStudio, RegenView } from "./types";

const psOf = (d: Document): PartStudio => {
  const t = Object.values(d.tabs)[0];
  if (t.kind.type !== "part_studio") throw new Error("not a component");
  return t.kind;
};
const feature = (d: Document, id: string): Feature => psOf(d).features[id];
const idOf = (r: ToolResult) => (r.feature as { id: string }).id;

describe("form tools through the engine", () => {
  it("add_rib takes a whole sketch and stores its open lines", async () => {
    const host = wasmHost(emptyDoc(), { regen: allOk });
    const engine = createEngine(host);
    const sk = await engine.run("create_sketch", {
      plane: "plane:front",
      name: "Gussets",
      entities: [
        { type: "line", id: "g1", from: [5, 45], to: [45, 5] },
        { type: "line", id: "g2", from: [5, 30], to: [30, 5] },
      ],
    });
    expect(sk.ok).toBe(true);
    const sketch = (sk.sketch as { id: string }).id;
    const rib = await engine.run("add_rib", { profiles: [`feature:${sketch}`], thickness: 4, sides: "Both sides (symmetric)", direction: "parallel" });
    expect(rib.error).toBeUndefined();
    const f = feature(host.working, idOf(rib));
    expect(f.kind).toBe("rib");
    expect(f.params.profiles).toEqual({ t: "refs", v: [`sline:${sketch}:g1`, `sline:${sketch}:g2`] });
    expect(f.params.thickness).toEqual({ t: "expr", v: "4 mm" });
    expect(f.params.sides).toEqual({ t: "choice", v: "symmetric" });
    // A bad reference is refused before anything is applied.
    const bad = await engine.run("add_rib", { profiles: ["region:x:y"], thickness: 4 });
    expect(bad.ok).toBe(false);
  });

  it("add_wrap with text, and add_emboss defaulting to an emboss", async () => {
    const withCylinder = (doc: Document): RegenView => ({
      ...allOk(doc),
      bodies: [{
        id: "cyl", name: "Bottle", edges: [], volume: 9425, bbox: { min: [-10, -10, 0], max: [10, 10, 30] },
        faces: [{ ref: "face:cyl.side", type: "cylinder", area: 1885, origin: [0, -10, 15], normal: [0, -1, 0] }],
      }] as RegenView["bodies"],
    });
    const host = wasmHost(emptyDoc(), { regen: withCylinder });
    const engine = createEngine(host);
    const text = await engine.run("add_wrap", { source: "text", text: "GC", size: 6, y: 15, face: ["face:cyl.side"], mode: "deboss", depth: 0.5 });
    expect(text.error).toBeUndefined();
    const t = feature(host.working, idOf(text));
    expect(t.params).toMatchObject({ source: { t: "choice", v: "text" }, text: { t: "text", v: "GC" }, size: { t: "expr", v: "6 mm" }, mode: { t: "choice", v: "deboss" } });
    const em = await engine.run("add_emboss", { source: "text", text: "Hi", face: ["face:cyl.side"] });
    expect(em.error).toBeUndefined();
    expect(feature(host.working, idOf(em)).params.mode).toEqual({ t: "choice", v: "emboss" });
    expect(feature(host.working, idOf(em)).kind).toBe("wrap");
  });

  it("add_coil and add_spring; the spring's kernel numbers come back", async () => {
    const withSpring = (doc: Document): RegenView => {
      const r = allOk(doc);
      for (const [id, f] of Object.entries(psOf(doc).features)) {
        if (f.kind === "spring") r.features[id] = { status: "ok", data: { spring: { rate_n_per_mm: 2, solid_height_mm: 15.1 } } };
      }
      return r;
    };
    const host = wasmHost(emptyDoc(), { regen: withSpring });
    const engine = createEngine(host);
    const coil = await engine.run("add_coil", { diameter: 20, turns: 5, pitch: 5, section: "square", section_size: 2, position: "outside" });
    expect(coil.error).toBeUndefined();
    expect(feature(host.working, idOf(coil)).params).toMatchObject({ section: { t: "choice", v: "square" }, position: { t: "choice", v: "outside" } });
    const props = await engine.run("spring_properties", { wire_d: 1.2, mean_d: 10, rate: 2, free_length: 35 });
    expect(props.ok).toBe(true);
    const sp = await engine.run("add_spring", props.spring_params as Record<string, unknown>);
    expect(sp.error).toBeUndefined();
    expect((sp.feature as { properties: { rate_n_per_mm: number } }).properties.rate_n_per_mm).toBe(2);
    expect(feature(host.working, idOf(sp)).params).toMatchObject({ wire_d: { t: "expr", v: "1.2 mm" }, ends: { t: "choice", v: "closed_ground" } });
  });
});

describe("spring_properties", () => {
  it("matches the kernel's numbers (crates/gc-features/src/regen/spring.rs tests)", () => {
    const p = springProperties({ type: "compression", wire_d: 1, mean_d: 10, active_coils: 8, free_length: 30, ends: "closed_ground" });
    expect(p.rate_n_per_mm).toBeCloseTo(81_700 / 64_000, 12);
    expect(p.total_coils).toBe(10);
    expect(p.pitch_mm).toBeCloseTo(3.5, 12);
    expect(p.solid_height_mm).toBeCloseTo(10, 12);
    expect(p.max_deflection_mm).toBeCloseTo(20, 12);
    const t = springProperties({ type: "torsion", wire_d: 1, mean_d: 10, active_coils: 6 });
    expect(t.rate_nmm_per_deg).toBeCloseTo((203_400 / (64 * 10 * 6)) * (Math.PI / 180), 12);
    expect(() => springProperties({ type: "compression", wire_d: 1, mean_d: 10, active_coils: 8, free_length: 9 })).toThrow(/longer than 10 mm/);
  });

  it("solves the coils for a rate, and warns", async () => {
    const engine = createEngine(wasmHost());
    const r = await engine.run("spring_properties", { wire_d: 1.2, mean_d: 10, rate: 2, free_length: 35 });
    expect(r.ok).toBe(true);
    expect((r.properties as { rate_n_per_mm: number }).rate_n_per_mm).toBeCloseTo(2, 3);
    expect(r.solved_active_coils).toBeCloseTo(coilsForRate("compression", 1.2, 10, 2), 3);
    expect(r.warnings).toBeUndefined();
    const w = await engine.run("spring_properties", { wire_d: 1, mean_d: 8, active_coils: 5, free_length: 40 });
    expect((w.warnings as string[]).join(" ")).toMatch(/without setting.*buckle/);
    const bad = await engine.run("spring_properties", { wire_d: 1, mean_d: 8 });
    expect(bad).toMatchObject({ ok: false });
  });
});

describe("springs in the library", () => {
  it("a compression spring for 2 N/mm, inserted as a Spring feature", () => {
    const fam = familyById("compression-spring")!;
    expect(fam.category).toBe("springs");
    const { pick, note } = customPick(fam, { rate: 2, wire_d: 1.2, mean_d: 10, free_length: 35 });
    expect(pick.item.designation).toContain("(2 N/mm)");
    expect(note).toMatch(/active coils give 2 N\/mm/);
    let n = 0;
    const doc = emptyDoc("ps");
    const plan = planStudioInsert({ doc, newId: (p) => `${p}${++n}`, between: (a) => `${a ?? ""}V` }, "ps", pick);
    const f = plan.features[0];
    expect(f.kind).toBe("spring");
    expect(f.params).toMatchObject({ type: { t: "choice", v: "compression" }, wire_d: { t: "expr", v: "1.2 mm" }, free_length: { t: "expr", v: "35 mm" } });
    expect(previewScad(pick)).toMatch(/linear_extrude\(height = 35, center = false, twist = -/);
    expect(() => customPick(fam, { rate: 50, wire_d: 0.5, mean_d: 10, free_length: 35 })).toThrow(/active coil/);
    expect(resolveItem("torsion-spring").pick?.variant.features[0]).toMatchObject({ kind: "feature", feature: "spring" });
    expect(previewScad(resolveItem("extension-spring").pick!)).toContain("hull()");
  });
});
