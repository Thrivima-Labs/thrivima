/**
 * Round 5 Component tool fixes: features inserted mid-tree (before/after)
 * and moved, refs checked against the model at the feature's place in the
 * tree (F39), sketches on construction Plane features (F37), unit kinds kept
 * by variables and configuration overrides (F38), part names and materials
 * (F40).
 */
import { describe, expect, it } from "vitest";
import { createEngine } from "./engine";
import { allOk, emptyDoc, wasmHost } from "./testing/wasmHost";
import type { Document, PartStudio, RegenView } from "./types";

const psOf = (d: Document): PartStudio => {
  const t = Object.values(d.tabs)[0];
  if (t.kind.type !== "part_studio") throw new Error("not a component");
  return t.kind;
};
const ordered = (d: Document) => Object.values(psOf(d).features).sort((a, b) => (a.order < b.order ? -1 : 1));

const rect = { type: "rectangle", id: "r", center: [0, 0], width: 40, height: 20, fixed: true };

describe("feature order", () => {
  it("inserts before and after a feature, and moves one", async () => {
    const host = wasmHost(undefined, { regen: allOk });
    const e = createEngine(host);
    const a = await e.run("create_sketch", { plane: "top", name: "A", entities: [rect] });
    const c = await e.run("create_sketch", { plane: "top", name: "C", entities: [rect] });
    expect(a.ok && c.ok).toBe(true);
    const b = await e.run("create_sketch", { plane: "front", name: "B", entities: [rect], before: "C" });
    expect(b).toMatchObject({ ok: true, summary: "Added B before C" });
    const z = await e.run("create_sketch", { plane: "right", name: "Z", entities: [rect], after: "A" });
    expect(z.ok).toBe(true);
    expect(ordered(host.working).map((f) => f.name)).toEqual(["A", "Z", "B", "C"]);
    const mv = await e.run("move_feature", { feature: "Z", after: "C" });
    expect(mv).toMatchObject({ ok: true, summary: "Moved Z after C", order: ["A", "B", "C", "Z"] });
    expect((await e.run("move_feature", { feature: "Z" })).ok).toBe(false);
    expect((await e.run("create_sketch", { plane: "top", entities: [rect], before: "A", after: "C" })).error).toMatch(/not both/);
  });
});

describe("refs at the feature's place in the tree (F39)", () => {
  // A toy rebuild: each extrude makes face:<id>.end, and a feature named "Cover" consumes every earlier .end face.
  const toyRegen = (doc: Document, upTo?: string): RegenView => {
    const list = ordered(doc);
    const stop = upTo ? list.findIndex((f) => f.id === upTo) : list.length - 1;
    const faces: string[] = [];
    const features: RegenView["features"] = {};
    for (const f of list.slice(0, stop + 1)) {
      features[f.id] = { status: "ok" };
      if (f.name === "Cover") faces.length = 0;
      if (f.kind === "extrude") faces.push(`face:${f.id}.end`);
    }
    const planes = Object.fromEntries(faces.map((r, i) => [r, { origin: [i * 10, 0, 5] as [number, number, number], x: [1, 0, 0] as [number, number, number], y: [0, 1, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number] }]));
    return { bodies: [{ id: "b1", faces: faces.map((ref) => ({ ref, type: "plane", area: 100, normal: [0, 0, 1] })), edges: [] }], features, planes };
  };

  it("sketches on a face that a later feature consumes, by inserting before it", async () => {
    const host = wasmHost(undefined, { regen: (d) => toyRegen(d) });
    host.regenUpTo = async (id: string) => toyRegen(host.working, id);
    const e = createEngine(host);
    const sk = await e.run("create_sketch", { plane: "top", name: "S", entities: [rect] });
    const ex = await e.run("add_extrude", { profiles: [(sk.regions as { ref: string }[])[0].ref], depth: 5, name: "Belt" });
    expect(ex.ok).toBe(true);
    const beltFace = `face:${(ex.feature as { id: string }).id}.end`;
    const sk2 = await e.run("create_sketch", { plane: "top", name: "S2", entities: [rect] });
    const cover = await e.run("add_extrude", { profiles: [(sk2.regions as { ref: string }[])[0].ref], depth: 1, name: "Cover" });
    expect(cover.ok).toBe(true);
    // At the end of the tree the face is gone…
    const atEnd = await e.run("create_sketch", { plane: beltFace, entities: [rect] });
    expect(atEnd.ok).toBe(false);
    // …but before Cover it exists, and the frame (world_mm) comes from that model.
    const before = await e.run("create_sketch", { plane: beltFace, name: "On belt", entities: [{ type: "point", id: "p", at: [1, 2], fixed: true }], before: "S2" });
    expect(before).toMatchObject({ ok: true, summary: "Added On belt before S2" });
    const p = (before.points as { world_mm?: number[] }[])[0];
    expect(p.world_mm).toEqual([1, 2, 5]);
  });
});

describe("sketch on a construction plane (F37)", () => {
  it("accepts a Plane feature by id, plane:<id>, feature:<id> or name", async () => {
    const host = wasmHost(undefined, { regen: allOk });
    const e = createEngine(host);
    const pl = await e.run("add_plane", { name: "Mid plane", method: "offset", reference: ["plane:top"], offset: 12 });
    expect(pl.ok).toBe(true);
    const id = (pl.feature as { id: string }).id;
    for (const plane of [`plane:${id}`, `feature:${id}`, "Mid plane"]) {
      const sk = await e.run("create_sketch", { plane, entities: [rect] });
      expect(sk.ok, plane).toBe(true);
      const f = psOf(host.working).features[(sk.sketch as { id: string }).id];
      expect(f.params.plane).toEqual({ t: "refs", v: [`feature:${id}`] });
    }
    const bad = await e.run("create_sketch", { plane: "plane:nothere", entities: [rect] });
    expect(bad.error).toMatch(/Plane features: Mid plane/);
    // A plane field of another feature takes it too.
    const mirror = await e.run("add_mirror", { targets: [], plane: `plane:${id}` });
    expect(mirror.error ?? "").not.toMatch(/not accepted/);
  });
});

describe("units of variables and overrides (F38)", () => {
  it("keeps a unitless variable unitless in configurations and later edits", async () => {
    const host = wasmHost(undefined, { regen: allOk });
    const e = createEngine(host);
    expect((await e.run("set_variable", { name: "teeth", value: 20, unit: "none" })).ok).toBe(true);
    expect((await e.run("set_configuration_value", { configuration: "60T", variable: "teeth", value: "60" })).ok).toBe(true);
    expect(psOf(host.working).configurations?.["60T"]?.teeth).toBe("60");
    expect((await e.run("set_variable", { name: "teeth", value: 80 })).ok).toBe(true);
    expect(psOf(host.working).variables.teeth).toBe("80");
    expect((await e.run("set_variable", { name: "w", value: 10 })).ok).toBe(true);
    expect(psOf(host.working).variables.w).toBe("10 mm");
    expect((await e.run("set_configuration_value", { configuration: "60T", variable: "w", value: 12 })).ok).toBe(true);
    expect(psOf(host.working).configurations?.["60T"]?.w).toBe("12 mm");
    const wrong = await e.run("set_configuration_value", { configuration: "60T", variable: "teeth", value: "5 mm" });
    expect(wrong.error).toMatch(/plain number/);
  });
});

describe("part names and materials (F40)", () => {
  it("lists parts by the names users gave them and sets name and material", async () => {
    const regen = (): RegenView => ({ bodies: [{ id: "b1", name: "Part 1", faces: [], edges: [], volume: 1000 }], features: {} });
    const host = wasmHost(undefined, { regen });
    const e = createEngine(host);
    expect(((await e.run("list_bodies", {})).parts as { name: string }[])[0].name).toBe("Part 1");
    const set = await e.run("set_part", { part: "Part 1", name: "NEMA17 Motor", material: "aluminum 6061" });
    expect(set).toMatchObject({ ok: true, part: { id: "b1", name: "NEMA17 Motor", material: "Aluminium 6061" } });
    host.setRegen(regen);
    expect(((await e.run("list_bodies", {})).parts as { name: string }[])[0].name).toBe("NEMA17 Motor");
    expect((await e.run("set_part", { part: "body:b1", material: "unobtainium" })).error).toMatch(/Unknown material/);
  });

  it("colours a part over its material's look and clears it with null", async () => {
    const regen = (): RegenView => ({ bodies: [{ id: "b1", name: "Part 1", faces: [], edges: [], volume: 1000 }], features: {} });
    const e = createEngine(wasmHost(undefined, { regen }));
    expect(await e.run("set_part", { part: "Part 1", material: "Brass", color: "#4078d9" })).toMatchObject({ ok: true, part: { material: "Brass", color: [64 / 255, 120 / 255, 217 / 255] } });
    expect((await e.run("set_part", { part: "Part 1", color: "plaid" })).error).toMatch(/Unknown colour/);
    const cleared = await e.run("set_part", { part: "Part 1", color: null });
    expect(cleared.ok).toBe(true);
    expect((cleared.part as Record<string, unknown>).color).toBeUndefined();
  });

  it("lists the parts of a large import a page at a time", async () => {
    const regen = (): RegenView => ({ bodies: Array.from({ length: 450 }, (_, i) => ({ id: `imp.i${i}`, name: `C${i}`, faces: [], edges: [] })), features: {} });
    const e = createEngine(wasmHost(undefined, { regen }));
    const first = await e.run("list_bodies", {});
    expect((first.parts as unknown[]).length).toBe(200);
    expect(first).toMatchObject({ total: 450, offset: 0, next_offset: 200 });
    const last = await e.run("list_bodies", { offset: 400 });
    expect((last.parts as { id: string }[]).map((p) => p.id)).toEqual(Array.from({ length: 50 }, (_, i) => `imp.i${400 + i}`));
    expect(last).toMatchObject({ total: 450, offset: 400 });
    expect(last.next_offset).toBeUndefined();
  });
});

describe("failing features say why (F42)", () => {
  it("gives an error without a kernel message a sentence", async () => {
    const host = wasmHost(undefined, { regen: allOk });
    const e = createEngine(host);
    const sk = await e.run("create_sketch", { plane: "top", name: "S", entities: [rect] });
    expect(sk.ok).toBe(true);
    host.setRegen((d) => ({ bodies: [], features: Object.fromEntries(Object.keys(psOf(d).features).map((id) => [id, { status: "error" as const, message: "" }])) }));
    const list = await e.run("list_features", {});
    expect((list.features as { message?: string }[])[0].message).toMatch(/S fails to rebuild and the kernel gave no reason/);
    expect(((list.rebuild as { errors: { message: string }[] }).errors)[0].message).toMatch(/no reason/);
  });
});

describe("dimensions drawn in the app can be edited and removed (F41)", () => {
  it("names an unnamed dimension by what it measures", async () => {
    const doc = emptyDoc();
    const ps = psOf(doc);
    ps.features.s1 = {
      id: "s1", name: "Sketch 1", order: "V", kind: "sketch", suppressed: false,
      params: {
        plane: { t: "refs", v: ["plane:top"] },
        geometry: { t: "json", v: { points: [{ id: "p1", x: 0, y: 0, fixed: true }, { id: "p2", x: 10, y: 0 }], entities: [{ type: "line", id: "l1", p1: "p1", p2: "p2" }], constraints: [{ type: "horizontal", line: "l1" }, { type: "length", line: "l1", d: 10 }] } },
        construction: { t: "json", v: [] },
      },
    };
    const host = wasmHost(doc, { regen: allOk });
    const e = createEngine(host);
    const got = await e.run("get_feature", { feature: "Sketch 1" });
    expect(got.constraints).toContain("dim_length_l1: length(l1) = 10 mm");
    const set = await e.run("edit_sketch", { sketch: "Sketch 1", set_dimensions: [{ name: "dim_length_l1", value: 25 }] });
    expect(set.ok).toBe(true);
    const k = (psOf(host.working).features.s1.params.geometry as { v: { constraints: { type: string; d?: number; name?: string }[] } }).v.constraints[1];
    expect(k).toMatchObject({ type: "length", d: 25, name: "dim_length_l1" });
    const rm = await e.run("edit_sketch", { sketch: "Sketch 1", remove: ["dim_length_l1"] });
    expect(rm.ok).toBe(true);
    expect((psOf(host.working).features.s1.params.geometry as { v: { constraints: unknown[] } }).v.constraints).toHaveLength(1);
  });
});

describe("document variables in a Component (F18)", () => {
  it("uses them by name, and a local variable shadows one", async () => {
    const doc = { ...emptyDoc(), variables: { pitch: "31 mm", wall: "2 mm" } };
    const host = wasmHost(doc, { regen: allOk });
    const e = createEngine(host);
    const sk = await e.run("create_sketch", { plane: "top", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: "pitch", height: "pitch / 2" }] });
    expect(sk.ok).toBe(true);
    expect((await e.run("set_variable", { name: "wall", value: 3 })).ok).toBe(true);
    const vars = await e.run("list_variables", {});
    expect(vars.variables).toEqual([{ name: "wall", expr: "3 mm", value: 3, dim: "length", shadows_document_variable: true }]);
    expect(vars.document_variables).toEqual([{ name: "pitch", expr: "31 mm", value: 31, dim: "length" }]);
  });
});
