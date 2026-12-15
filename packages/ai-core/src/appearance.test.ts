/**
 * Display opacity: the stored shape (additive, absent is opaque), "Apply to",
 * one op per change undone exactly by gc-core's inverse (wasm), and the MCP
 * tools' validation, dry run and status.
 */
import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { opacityOf, opacityOp, parseOpacity, targetsOf, withOpacity, type AppearanceItem } from "./appearance";
import { createDocEngine, type DocHost } from "./docEngine";
import { runTool } from "./engine";
import { docApply, loadWasm } from "./testing/wasmHost";
import type { Document, Op, RegenView } from "./types";

const inst = (id: string, part: string, extra: Record<string, unknown> = {}) => ({
  id, name: id.toUpperCase(), kind: "part", source: { document: "d1", tab: "ps1", part }, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], fixed: false, suppressed: false, hidden: false, ...extra,
});

function testDoc(): Document {
  return {
    id: "d1", name: "Doc", units: "mm",
    tabs: {
      ps1: { id: "ps1", name: "Parts", order: "a", kind: { type: "part_studio", variables: {}, features: {}, collections: { parts: { b1: { name: "Bracket", material: "Steel" } } } } },
      as1: { id: "as1", name: "Asm", order: "b", kind: { type: "assembly", collections: { instances: { a: inst("a", "b1"), b: inst("b", "b1"), c: inst("c", "b2"), h: inst("h", "b2", { hidden: true }) } } } },
    },
  };
}

describe("the stored shape", () => {
  it("is additive: absent is opaque, and reset takes the field away", () => {
    expect(opacityOf({})).toBe(1);
    expect(opacityOf({ appearance: { opacity: 0.3 } })).toBe(0.3);
    expect(parseOpacity("0.5")).toBe(0.5);
    expect(parseOpacity(7)).toBe(1);
    expect(parseOpacity("x")).toBeNull();
    const e = { id: "a", name: "A", appearance: { opacity: 0.5, other: 1 } };
    expect(withOpacity(e, 0.2)).toEqual({ id: "a", name: "A", appearance: { opacity: 0.2, other: 1 } });
    expect(withOpacity(e, null)).toEqual({ id: "a", name: "A" });
  });

  it("Apply to: this instance, every instance of the part, all visible", () => {
    const items: AppearanceItem[] = [
      { id: "a", name: "A", group: "b1", visible: true, opacity: 1 },
      { id: "b", name: "B", group: "b1", visible: true, opacity: 1 },
      { id: "c", name: "C", group: "b2", visible: true, opacity: 1 },
      { id: "h", name: "H", group: "b2", visible: false, opacity: 1 },
    ];
    expect(targetsOf(items, "a", "this")).toEqual(["a"]);
    expect(targetsOf(items, "a", "part")).toEqual(["a", "b"]);
    expect(targetsOf(items, "a", "visible")).toEqual(["a", "b", "c"]);
    expect(targetsOf(items, "zz", "visible")).toEqual([]);
  });
});

beforeAll(() => loadWasm());

describe("one undo step", () => {
  it("applies to several instances in one batch, and its inverse puts every one back", () => {
    const doc = testDoc();
    const entries = (doc.tabs.as1.kind as { collections: Record<string, Record<string, unknown>> }).collections.instances;
    const op = opacityOp("as1", "instances", entries, ["a", "b"], 0.3)!;
    expect(op.op).toBe("batch");
    const r = JSON.parse(gc.doc_apply(JSON.stringify(doc), JSON.stringify(op)));
    expect(r.error).toBeUndefined();
    const after = r.doc as Document;
    const inst2 = (after.tabs.as1.kind as { collections: Record<string, Record<string, Record<string, unknown>>> }).collections.instances;
    expect(opacityOf(inst2.a)).toBe(0.3);
    expect(opacityOf(inst2.b)).toBe(0.3);
    expect(opacityOf(inst2.c)).toBe(1);
    // gc-core's exact inverse restores the document.
    const undone = docApply(after, r.inverse as Op);
    expect(undone.tabs.as1).toEqual(doc.tabs.as1);
    // Nothing to change: no op.
    expect(opacityOp("as1", "instances", inst2, ["a"], 0.3)).toBeNull();
  });

  it("a part with no entry gets one, and a part reset keeps its other properties", () => {
    const parts: Record<string, unknown> = { b1: { name: "Bracket", material: "Steel", appearance: { opacity: 0.5 } } };
    expect(opacityOp("ps1", "parts", parts, ["b2"], 0.2, () => ({}))).toMatchObject({ op: "set_entry", id: "b2", value: { appearance: { opacity: 0.2 } } });
    expect(opacityOp("ps1", "parts", parts, ["b1"], null, () => ({}))).toMatchObject({ value: { name: "Bracket", material: "Steel" } });
    expect(opacityOp("ps1", "parts", parts, ["b2"], null, () => ({}))).toBeNull();
  });
});

describe("tools", () => {
  function host() {
    const h: DocHost & { working: Document; ops: Op[] } = {
      working: testDoc(), ops: [],
      doc: () => h.working,
      async apply(op) {
        try {
          h.working = docApply(h.working, op);
        } catch (e) {
          return { ok: false, error: String(e) };
        }
        h.ops.push(op);
        return { ok: true };
      },
      async regenTab(): Promise<RegenView> {
        return { features: {}, bodies: [{ id: "b1", name: "Part 1", faces: [], edges: [] }, { id: "b2", name: "Part 2", faces: [], edges: [] }] };
      },
      orderKeyBetween: () => "m",
      newId: (p) => `${p}_1`,
    };
    const tools = createDocEngine(h).tools();
    return { h, run: (name: string, args: Record<string, unknown>) => runTool(h, tools.find((t) => t.name === name)!, args) };
  }

  it("set_instance_appearance: one op for every instance of the part, dry run saves none", async () => {
    const { h, run } = host();
    const dry = await run("set_instance_appearance", { tab: "Asm", instance: "A", opacity: 0.3, apply_to: "part", dry_run: true });
    expect(dry).toMatchObject({ ok: true, status: "dry_run", instances: [{ id: "a" }, { id: "b" }] });
    expect(h.ops).toHaveLength(0);
    const r = await run("set_instance_appearance", { tab: "Asm", instance: "a", opacity: 0.3, apply_to: "part" });
    expect(r).toMatchObject({ ok: true, status: "applied", summary: "2 instances: 30 %" });
    expect(h.ops).toHaveLength(1);
    expect(await run("set_instance_appearance", { tab: "Asm", instance: "a", opacity: 0.3 })).toMatchObject({ ok: true, status: "unchanged" });
    expect(await run("set_instance_appearance", { tab: "Asm", instance: "c", preset: "ghost", apply_to: "visible" })).toMatchObject({ ok: true, instances: [{ id: "a" }, { id: "b" }, { id: "c" }] });
    await run("set_instance_appearance", { tab: "Asm", instance: "a", reset: true });
    const entries = (h.working.tabs.as1.kind as { collections: Record<string, Record<string, Record<string, unknown>>> }).collections.instances;
    expect(entries.a.appearance).toBeUndefined();
    expect(opacityOf(entries.b)).toBe(0.2);
  });

  it("set_body_appearance names parts by id or name and keeps their properties", async () => {
    const { h, run } = host();
    expect(await run("set_body_appearance", { tab: "Parts", part: "Bracket", opacity: 0.5 })).toMatchObject({ ok: true, status: "applied", parts: [{ id: "b1", name: "Bracket" }] });
    expect(await run("set_body_appearance", { tab: "Parts", part: "body:b2", preset: "hidden" })).toMatchObject({ ok: true, parts: [{ id: "b2", opacity: 0 }] });
    const parts = (h.working.tabs.ps1.kind as { collections: Record<string, Record<string, Record<string, unknown>>> }).collections.parts;
    expect(parts.b1).toEqual({ name: "Bracket", material: "Steel", appearance: { opacity: 0.5 } });
    expect(parts.b2).toEqual({ appearance: { opacity: 0 } });
  });

  it("refuses what is wrong and changes nothing", async () => {
    const { h, run } = host();
    for (const a of [{ instance: "a" }, { instance: "a", opacity: 2 }, { instance: "a", opacity: 0.5, preset: "50" }, { instance: "a", preset: "40" }, { instance: "zz", opacity: 0.5 }]) {
      const r = await run("set_instance_appearance", { tab: "Asm", ...a });
      expect(r, JSON.stringify(a)).toMatchObject({ ok: false });
    }
    expect((await run("set_body_appearance", { tab: "Parts", part: "nope", opacity: 0.5 })).error).toMatch(/No part/);
    expect(h.ops).toHaveLength(0);
  });
});
