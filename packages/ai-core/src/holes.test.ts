/**
 * R8-A: the Hole wizard and the standards tools headless. gc-core (wasm)
 * applies the ops and resolves holes; the rebuild is a stand-in that answers
 * like gc-features regen/hole.rs does for the request (the same gc-core
 * resolver, so the same messages), because volumes are proven in
 * gc-features (tests/holes.rs) and the MCP e2e.
 */
import { readFileSync } from "node:fs";
import * as gcd from "@graphicad/wasm/pkg/gc_wasm_drawing.js";
import { beforeAll, describe, expect, it } from "vitest";
import { createDocEngine, type DocHost } from "./docEngine";
import { createEngine, runTool, type ToolResult } from "./engine";
import { standardsKernel, type StandardsKernel } from "./holes";
import { docApply, emptyDoc, loadWasm, wasmHost } from "./testing/wasmHost";
import type { Document, Feature, ParamValue, RegenView } from "./types";

let k: StandardsKernel;
beforeAll(() => {
  loadWasm();
  gcd.initSync({ module: readFileSync(new URL("../../wasm/pkg/gc_wasm_drawing_bg.wasm", import.meta.url)) });
  k = standardsKernel(gcd);
});

const v = (p: ParamValue | undefined): unknown => (p ? p.v : undefined);
const mm = (p: ParamValue | undefined): number | null => {
  const s = String(v(p) ?? "");
  if (!s || s === "auto") return null;
  return parseFloat(s);
};

/** The rebuild stand-in: every Hole resolved by gc-core, as the server does. */
function regen(doc: Document): RegenView {
  const tab = Object.values(doc.tabs)[0];
  const features: RegenView["features"] = {};
  const holes: NonNullable<RegenView["holes"]> = [];
  if (tab.kind.type === "part_studio") {
    for (const f of Object.values(tab.kind.features) as Feature[]) {
      if (f.kind !== "hole") {
        features[f.id] = { status: "ok" };
        continue;
      }
      const p = f.params;
      const end = String(v(p.end) ?? "through_all");
      const req = {
        standard: v(p.standard) ?? "iso", type: v(p.type) ?? "clearance", size: v(p.size) ?? "M5", fit: v(p.fit) ?? "normal",
        diameter: mm(p.diameter), style: v(p.style) ?? "simple", fastener: v(p.fastener) ?? "auto", end,
        depth: end === "blind" ? mm(p.depth) ?? 10 : null, thread_depth: mm(p.thread_depth), thread_through: v(p.thread_through) ?? true,
        thread_class: v(p.thread_class) ?? "", hand: v(p.hand) ?? "right", thread_relief: v(p.thread_relief) ?? false, tap: v(p.tap) ?? "cutting",
        bottom: v(p.bottom) ?? "point", tip_angle: 118, taper_bore: v(p.taper_bore) ?? "drill",
        spotface_diameter: mm(p.spotface_diameter), spotface_depth: mm(p.spotface_depth),
      };
      const r = k.resolveHole(req, end === "blind" ? (req.depth as number) : null, end === "through_all" || end === "up_to_next");
      if (r.ok) {
        features[f.id] = { status: "ok" };
        holes.push({ feature: f.id, point: [0, 0, 0], axis: [0, 0, -1], size: String(req.size), kind: String(req.type), callout: String(r.callout), callout_lines: r.lines as string[], drill: r.drill as number });
      } else features[f.id] = { status: "error", message: String(r.error) };
    }
  }
  return { bodies: [], features, holes, threads: [] };
}

function plateDoc(): Document {
  let d = emptyDoc();
  d = docApply(d, { op: "add_feature", tab: "ps1", feature: { id: "sk", name: "Sketch 1", order: "A", kind: "sketch", suppressed: false, params: { plane: { t: "refs", v: ["plane:top"] }, geometry: { t: "json", v: { points: [{ id: "h", x: 10, y: 10 }], entities: [], constraints: [] } } } } });
  return d;
}

describe("add_hole takes every Hole wizard option", () => {
  const cases: [string, Record<string, unknown>, string][] = [
    ["drilled flat", { type: "drilled", diameter: "5 mm", end: "blind", depth: "6 mm", bottom: "flat" }, "⌀5 ↧ 6"],
    ["spotface for an ISO 4032 nut", { type: "clearance", size: "M8", style: "spotface", fastener: "iso4032" }, "⌀9 THRU · SF ⌀17 ↧ 1"],
    ["counterbore for a button head", { type: "clearance", size: "M5", style: "counterbore", fastener: "iso7380" }, "⌀5.5 THRU · ⌴ ⌀10.5 ↧ 3.2"],
    ["countersink, unified 82°", { type: "clearance", standard: "ansi_inch", size: "1/4-20", style: "countersink" }, "⌀6.756 THRU · ⌵ ⌀12.878 × 82°"],
    ["tapped blind with relief, left hand, 5H", { type: "tapped", size: "M8x1", end: "blind", depth: "15 mm", thread_depth: "10 mm", thread_relief: true, hand: "left", thread_class: "5H" }, "M8x1-5H-LH ↧ 10 · ⌀7 ↧ 15"],
    ["tapped through, forming tap", { type: "tapped", size: "M6", tap: "forming" }, "M6x1-6H THRU"],
    ["tapered NPT, reamed", { type: "tapered_tapped", standard: "npt", size: "1/8", end: "blind", depth: "12 mm", thread_depth: "auto", taper_bore: "reamed" }, "1/8-27 NPT ↧ 6.703 · ⌀8.318 ↧ 12"],
    ["hole series, flipped, surface normal, up to next", { type: "clearance", size: "M5", series: true, flip: true, axis: "surface", end: "up_to_next" }, "⌀5.5 THRU"],
  ];
  for (const [what, args, callout] of cases) {
    it(what, async () => {
      const host = wasmHost(plateDoc(), { regen });
      const engine = createEngine(host);
      const r = await engine.run("add_hole", { points: ["spoint:sk:h"], ...args });
      expect(r.ok, JSON.stringify(r)).toBe(true);
      const f = Object.values((host.working.tabs.ps1.kind as { features: Record<string, Feature> }).features).find((x) => x.kind === "hole")!;
      for (const [key, val] of Object.entries(args)) expect(String(v(f.params[key])), key).toBe(String(val));
      expect(regen(host.working).holes?.[0]?.callout).toBe(callout);
    });
  }

  it("refuses what the tables do not cover, with the rebuild's message", async () => {
    const host = wasmHost(plateDoc(), { regen });
    const engine = createEngine(host);
    const bad = async (args: Record<string, unknown>) => {
      const r = (await engine.run("add_hole", { points: ["spoint:sk:h"], ...args })) as ToolResult & { error?: string };
      expect(r.ok).toBe(false);
      return String(r.error);
    };
    expect(await bad({ type: "tapped", size: "M7x0.3" })).toContain("M7x0.3 is not an ISO 261 thread; nearest: M7x1, M7x0.75");
    expect(await bad({ type: "tapped", size: "M6", end: "blind", depth: "6 mm", thread_depth: "8 mm" })).toContain("thread depth 8 mm is deeper than the drill depth 6 mm: set thread depth to 6 mm or less, or drill deeper");
    expect(await bad({ type: "tapped", size: "M6", thread_class: "6g" })).toContain("6g is an external (bolt) class; a tapped hole needs an internal class such as 6H");
    expect(await bad({ type: "clearance", size: "M5", style: "countersink", fastener: "iso4762" })).toContain("sits in a counterbore");
    // A choice the catalogue does not have is caught before the rebuild.
    expect(await bad({ type: "tapped", size: "M6", bottom: "round" })).toMatch(/bottom/);
  });

  it("describes the new fields in the add_hole schema", () => {
    const tool = createEngine(wasmHost()).tools().find((t) => t.name === "add_hole")!;
    const props = tool.parameters.properties as Record<string, { enum?: string[]; description?: string }>;
    for (const key of ["fastener", "spotface_diameter", "spotface_depth", "up_to", "flip", "axis", "thread_through", "hand", "thread_relief", "tap", "bottom", "taper_bore", "series"]) expect(props[key], key).toBeTruthy();
    expect(props.type.enum).toContain("tapered_tapped");
    expect(props.end.enum).toEqual(["blind", "through_all", "up_to_face", "up_to_next"]);
    expect(props.fastener.enum).toEqual(["auto", "iso4762", "iso7380", "iso10642", "iso4032", "asme_shcs", "asme_flat82"]);
    expect(props.standard.enum).toEqual(["iso", "ansi_inch", "bsp", "npt", "ba", "bsf"]);
  });
});

describe("standards tools", () => {
  function docHost(rg?: RegenView): DocHost {
    let n = 0;
    const h: DocHost & { working: Document } = {
      working: plateDoc(),
      doc: () => h.working,
      async apply(op) {
        h.working = docApply(h.working, op);
        return { ok: true };
      },
      regenTab: async () => rg ?? null,
      orderKeyBetween: () => "Z",
      newId: (p) => `${p}${++n}`,
      standards: async () => k,
    };
    return h;
  }
  const run = (h: DocHost, name: string, args: Record<string, unknown>) => runTool(h as never, createDocEngine(h).tools().find((t) => t.name === name)!, args) as Promise<ToolResult & Record<string, unknown>>;

  it("lookup_thread returns the row, drills, classes and heads", async () => {
    const h = docHost();
    const m8 = await run(h, "lookup_thread", { designation: "M8x1.25-6H" });
    expect(m8.ok).toBe(true);
    const t = m8.thread as Record<string, unknown>;
    expect([t.designation, t.family, t.tap_drill, t.class, t.hole_standard, t.hole_size]).toEqual(["M8x1.25", "iso_metric", 6.8, "6H", "iso", "M8"]);
    expect((t.heads as Record<string, Record<string, number>>).iso4762.cbore_diameter).toBe(14);
    expect((t.classes as { internal: string[] }).internal).toContain("6H");
    const unf = await run(h, "lookup_thread", { designation: "1/4-28 UNF-2A" });
    expect((unf.thread as Record<string, unknown>).tap_drill_label).toBe("#3");
    expect(unf.callout_external).toBe("1/4-28 UNF-2A");
    const npt = await run(h, "lookup_thread", { designation: "1/8", standard: "npt" });
    expect((npt.thread as Record<string, unknown>).designation).toBe("1/8-27 NPT");
    expect((npt.thread as Record<string, unknown>).taper).toBe(1 / 16);
    for (const d of ["G1/4", "R1/4", "Rc1/4", "NPTF 1/4", "#10-32", "M8x1-6g LH"]) expect((await run(h, "lookup_thread", { designation: d })).ok, d).toBe(true);
    const bad = await run(h, "lookup_thread", { designation: "1/4-30" });
    expect(bad).toMatchObject({ ok: false, error: "1/4-30 is not UNC/UNF/UNEF; nearest: 1/4-28 UNF", nearest: ["1/4-28 UNF"] });
  });

  it("list_hole_sizes filters by standard, series and fastener", async () => {
    const h = docHost();
    const coarse = await run(h, "list_hole_sizes", { standard: "iso", series: "coarse" });
    expect(coarse.count).toBe(34);
    const sizes = (coarse.rows as { hole_size: string }[]).map((r) => r.hole_size);
    expect(sizes[0]).toBe("M1");
    expect(sizes.at(-1)).toBe("M64");
    const unef = await run(h, "list_hole_sizes", { family: "unified", series: "UNEF" });
    expect(unef.count).toBe(15);
    const csk = await run(h, "list_hole_sizes", { fastener: "iso10642", compact: false });
    expect((csk.rows as { heads: Record<string, unknown> }[]).every((r) => r.heads.iso10642)).toBe(true);
    const npt = await run(h, "list_hole_sizes", { standard: "npt" });
    expect(npt.count).toBe(20);
  });

  it("get_hole_callouts reads the rebuild", async () => {
    const rg: RegenView = {
      bodies: [], features: { ho: { status: "ok" } },
      holes: [{ feature: "ho", point: [10, 10, 0], axis: [0, 0, 1], size: "M6", kind: "tapped", callout: "M6x1-6H ↧ 6 · ⌀5 ↧ 8", callout_lines: ["M6x1-6H ↧ 6", "⌀5 ↧ 8"], thread: "M6x1-6H", drill: 5 }],
      threads: [{ feature: "ho", body: "ex", face: "ho.hole.h.wall0", designation: "M6x1", class: "6H", internal: true, length: 6, note: "M6x1-6H ↧ 6" }],
    };
    const r = await run(docHost(rg), "get_hole_callouts", {});
    expect(r.ok).toBe(true);
    expect((r.holes as { lines: string[] }[])[0].lines).toEqual(["M6x1-6H ↧ 6", "⌀5 ↧ 8"]);
    expect((r.threads as { note: string }[])[0].note).toBe("M6x1-6H ↧ 6");
    expect((await run(docHost(), "get_hole_callouts", {})).ok).toBe(false);
  });
});
