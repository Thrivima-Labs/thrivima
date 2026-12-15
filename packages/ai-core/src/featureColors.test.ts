/**
 * Feature colours: the stored shape read defensively, colour words, and
 * set_feature_color writing one undoable op through the real gc-core.
 */
import { describe, expect, it } from "vitest";
import { createEngine } from "./engine";
import { FEATURE_COLORS, parseColorText, parseFeatureColors } from "./featureColors";
import { docApply, emptyDoc, wasmHost } from "./testing/wasmHost";
import type { Document, Op, PartStudio, RegenView } from "./types";

const psOf = (d: Document) => Object.values(d.tabs)[0].kind as PartStudio;

describe("the stored shape", () => {
  it("keeps good entries and skips malformed ones", () => {
    expect(parseFeatureColors(null)).toEqual({});
    expect(parseFeatureColors({ a: { color: [1, 0, 0.5] }, b: { color: [1, 0] }, c: "red", d: { color: ["x", 0, 0] }, e: { color: [2, -1, 0.5] } })).toEqual({
      a: [1, 0, 0.5],
      e: [1, 0, 0.5],
    });
  });

  it("reads hex and colour words", () => {
    expect(parseColorText("#ff0000")).toEqual([1, 0, 0]);
    expect(parseColorText("00ff00")).toEqual([0, 1, 0]);
    expect(parseColorText("#00f")).toEqual([0, 0, 1]);
    expect(parseColorText(" Red ")).toEqual(parseColorText("#d13d3d"));
    expect(parseColorText("gray")).toEqual(parseColorText("grey"));
    expect(parseColorText("dark blue")![2]).toBeLessThan(parseColorText("blue")![2]);
    expect(parseColorText("light green")![0]).toBeGreaterThan(parseColorText("green")![0]);
    expect(parseColorText("chartreuse-ish")).toBeNull();
  });
});

describe("set_feature_color", () => {
  const doc = (): Document => {
    const d = emptyDoc();
    psOf(d).features = { ex1: { id: "ex1", name: "Boss", kind: "extrude", order: "a", suppressed: false, params: {} } } as PartStudio["features"];
    return d;
  };
  const regen = (): RegenView => ({ bodies: [{ id: "b1", name: "Part 1", faces: [{ ref: "face:ex1.end", type: "plane" }], edges: [] }], features: { ex1: { status: "ok" } } });

  it("colours a feature by name with one undoable op, lists it, and clears it", async () => {
    const host = wasmHost(doc(), { regen });
    const e = createEngine(host);
    const before = host.working;
    const r = await e.run("set_feature_color", { feature: "Boss", color: "red" });
    expect(r).toMatchObject({ ok: true, feature_color: { id: "ex1", name: "Boss", color: "#d13d3d", color_name: "red" } });
    expect(host.ops).toHaveLength(1);
    expect(host.ops[0]).toMatchObject({ op: "set_entry", collection: FEATURE_COLORS, id: "ex1" });
    expect(parseFeatureColors(psOf(host.working).collections?.[FEATURE_COLORS]).ex1).toBeDefined();
    // gc-core's inverse of the op puts the document back exactly.
    const r2 = JSON.parse((await import("@graphicad/wasm")).doc_apply(JSON.stringify(before), JSON.stringify(host.ops[0])));
    expect(docApply(r2.doc as Document, r2.inverse as Op).tabs).toEqual(before.tabs);

    const listed = (await e.run("list_features", {})).features as { id: string; color?: string; color_name?: string }[];
    expect(listed[0]).toMatchObject({ id: "ex1", color: "#d13d3d", color_name: "red" });

    expect(await e.run("set_feature_color", { feature: "ex1", color: "#D13D3D" })).toMatchObject({ ok: true, status: "unchanged" });
    expect(host.ops).toHaveLength(1);
    expect((await e.run("set_feature_color", { feature: "feature:ex1", color: null })).ok).toBe(true);
    expect(psOf(host.working).collections?.[FEATURE_COLORS]).toBeUndefined();
    expect(await e.run("set_feature_color", { feature: "Boss", color: null })).toMatchObject({ ok: true, status: "unchanged" });
  });

  it("refuses an unknown colour or feature without changing anything", async () => {
    const host = wasmHost(doc(), { regen });
    const e = createEngine(host);
    expect((await e.run("set_feature_color", { feature: "Boss", color: "sparkly" })).error).toMatch(/Unknown colour/);
    expect((await e.run("set_feature_color", { feature: "Nope", color: "red" })).error).toMatch(/No feature/);
    expect(host.ops).toHaveLength(0);
  });
});
