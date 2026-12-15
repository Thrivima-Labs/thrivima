/**
 * The FEA tools headless through the document engine: gc-core (wasm)
 * applies the ops; the server is a stand-in that answers like
 * gc_features regen/fea.rs and records what it was asked. These tests are
 * about the tools' rules (one op per gesture, nothing saved on a refusal,
 * the set-up sent with every request); the numbers are proven in gc-fea's
 * analytic tests and the live runs.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { createDocEngine, type DocHost } from "./docEngine";
import { runTool, type ToolResult } from "./engine";
import { feaSetupOf, feaTargetOf, FEA_TOOL_NAMES } from "./fea";
import { validate } from "./schema";
import { docApply, loadWasm } from "./testing/wasmHost";
import type { Document, Op } from "./types";

const FACES = new Set(["face:base.start", "face:up.start", "face:up.end"]);

function testDoc(): Document {
  return { id: "d1", name: "Bracket", units: "mm", tabs: { ps: { id: "ps", name: "Bracket", order: "a", kind: { type: "part_studio", variables: {}, features: {} } } } };
}

interface Host extends DocHost {
  working: Document;
  ops: Op[];
  asked: Record<string, unknown>[];
}

function host(server = true): Host {
  let n = 0;
  const h: Host = {
    working: testDoc(),
    ops: [],
    asked: [],
    doc: () => h.working,
    async apply(op) {
      h.working = docApply(h.working, op);
      h.ops.push(op);
      return { ok: true };
    },
    regenTab: async () => null,
    orderKeyBetween: () => "V",
    newId: (p) => `${p}${++n}`,
    ...(server
      ? {
          async feaRequest(req: Record<string, unknown>) {
            h.asked.push(req);
            if (req.action === "materials") return { ok: true, materials: [{ key: "petg" }] };
            const setup = (req.setup ?? {}) as Record<string, Record<string, unknown>>;
            const study = setup.study;
            if (!study) throw new Error("no study yet: set a material first");
            if (!["petg", "pla"].includes(String(study.material))) throw new Error(`no material \`${study.material}\``);
            for (const [id, e] of Object.entries(setup)) {
              for (const f of (e.faces as string[] | undefined) ?? []) if (!FACES.has(f)) throw new Error(`${e.kind} \`${e.name ?? id}\`: no face \`${f}\``);
            }
            const items: Array<{ id: string; kind: string; name?: string; area_mm2: number }> =
              Object.entries(setup).filter(([, e]) => e.kind !== "study").map(([id, e]) => ({ ...e, id, kind: String(e.kind), area_mm2: 2040 }));
            const fixtures = items.filter((i) => i.kind === "fixture").length;
            const loads = items.filter((i) => i.kind === "load").length;
            if (req.action === "check") return { ok: true, part: { id: "base", name: "Bracket" }, material: { name: "PETG", yield_xy_mpa: { value: 45, source: "typical" } }, items, fixtures, loads, ready: fixtures > 0 && loads > 0 };
            if (req.action === "run") {
              if (!fixtures) throw new Error("there is no fixture: a part held by nothing is free to float");
              return { ok: true, sentence: "Lowest safety factor 5.31 at 6.5 mm of print height", min_safety_factor: { value: 5.31 }, critical_layer_band: { height_mm: 6.5 }, max_von_mises: { mpa: 3.1 }, mesh: { tets: 21600 }, legends: {}, worst_elements: [1, 2, 3, 4, 5] };
            }
            if (req.action === "orientation") return { ok: true, sentence: "Best orientation: rotate 90° about Y", best: { improvement: 2.22 } };
            throw new Error("unknown");
          },
        }
      : {}),
  };
  return h;
}

function tools(h: Host) {
  const all = createDocEngine(h).tools();
  return (name: string, args: unknown): Promise<ToolResult> => runTool(h, all.find((t) => t.name === name)!, args);
}

beforeAll(() => loadWasm());

describe("FEA tools", () => {
  it("with several Components, a named tab is the one checked and saved; without one, the first", async () => {
    // Component 2 added after the Bracket: the Analysis panel open on it must not reach the Bracket.
    const h = host();
    h.working = { ...h.working, tabs: { ...h.working.tabs, ps2: { id: "ps2", name: "Component 2", order: "b", kind: { type: "part_studio", variables: {}, features: {} } } } };
    const call = tools(h);
    expect((await call("fea_material", { tab: "ps2", material: "petg" })).ok).toBe(true);
    expect(h.asked.at(-1)).toMatchObject({ tab: "ps2", action: "check" });
    expect(h.ops.at(-1)).toMatchObject({ op: "set_entry", tab: "ps2" });
    expect(feaSetupOf(h.working.tabs.ps2).study).toBeDefined();
    expect(feaSetupOf(h.working.tabs.ps).study).toBeUndefined();
    // No tab and no current tab (MCP): the document's first Component.
    await call("fea_material", { material: "pla" });
    expect(h.asked.at(-1)).toMatchObject({ tab: "ps" });
    // No tab, but a current one (the Assistant in Component 2, the Analysis panel on it): that one.
    const h2 = host();
    h2.working = h.working;
    h2.currentTab = () => "ps2";
    await tools(h2)("fea_material", { material: "pla" });
    expect(h2.asked.at(-1)).toMatchObject({ tab: "ps2" });
  });

  it("are all offered, each with a worked example that fits its schema and an Example in its description", () => {
    const all = createDocEngine(host()).tools();
    for (const name of FEA_TOOL_NAMES) {
      const t = all.find((x) => x.name === name);
      expect(t, name).toBeTruthy();
      expect(t!.description).toMatch(/Example: \{/);
      expect(t!.example, name).toBeTruthy();
      expect(validate(t!.parameters, t!.example!), name).toEqual([]);
    }
  });

  it("set up a study one undo step per gesture: material, fixture, load", async () => {
    const h = host();
    const call = tools(h);
    expect((await call("fea_material", { material: "petg" })).ok).toBe(true);
    expect((await call("add_fea_fixture", { faces: ["face:base.start", "face:up.start"], name: "Base" })).ok).toBe(true);
    const ld = await call("add_fea_load", { type: "force", faces: "face:up.end", force_n: 50, direction: "-y", name: "Push" });
    expect(ld.ok).toBe(true);
    expect(ld.ready_to_run).toBe(true);
    expect(h.ops.map((o) => o.op)).toEqual(["set_entry", "set_entry", "set_entry"]);
    const setup = feaSetupOf(h.working.tabs.ps);
    expect(setup.study).toMatchObject({ kind: "study", material: "petg" });
    expect(Object.values(setup).find((e) => e.kind === "load")).toMatchObject({ type: "force", faces: ["face:up.end"], force_n: 50, direction: "-y" });
    // Every request carries the set-up it is about.
    expect(h.asked.every((r) => r.action !== "check" || r.setup)).toBe(true);
  });

  it("saves nothing when the server refuses an item", async () => {
    const h = host();
    const call = tools(h);
    await call("fea_material", { material: "petg" });
    const n = h.ops.length;
    const bad = await call("add_fea_fixture", { faces: ["face:gone"] });
    expect(bad.ok).toBe(false);
    expect(String(bad.error)).toMatch(/Nothing was saved: .*no face `face:gone`/);
    expect(h.ops.length).toBe(n);
    const badMat = await call("fea_material", { material: "unobtanium" });
    expect(badMat.ok).toBe(false);
    expect(feaSetupOf(h.working.tabs.ps).study.material).toBe("petg");
  });

  it("checks load arguments before asking the server", async () => {
    const h = host();
    const call = tools(h);
    await call("fea_material", { material: "petg" });
    expect((await call("add_fea_load", { type: "force", faces: ["face:up.end"] })).error).toMatch(/force_n/);
    expect((await call("add_fea_load", { type: "pressure", faces: ["face:up.end"] })).error).toMatch(/mpa/);
    expect((await call("add_fea_load", { type: "acceleration" })).error).toMatch(/vector_m_s2/);
    expect((await call("add_fea_load", { type: "gravity" })).ok).toBe(true);
  });

  it("merges material changes and clears fields with null", async () => {
    const h = host();
    const call = tools(h);
    await call("fea_material", { material: "petg", overrides: { yield_mpa: 50 }, print: { up: "+y", infill: 0.2 } });
    await call("fea_material", { print: { infill: null } });
    const st = feaSetupOf(h.working.tabs.ps).study;
    expect(st).toMatchObject({ material: "petg", overrides: { yield_mpa: 50 }, print: { up: "+y" } });
    expect((st.print as Record<string, unknown>).infill).toBeUndefined();
  });

  it("run, results and the orientation study go to the server with the set-up and come back as numbers", async () => {
    const h = host();
    const call = tools(h);
    await call("fea_material", { material: "petg" });
    await call("add_fea_fixture", { faces: ["face:base.start"] });
    await call("add_fea_load", { type: "force", faces: ["face:up.end"], force_n: 50 });
    const run = await call("run_fea", {});
    expect(run).toMatchObject({ ok: true, min_safety_factor: { value: 5.31 }, critical_layer_band: { height_mm: 6.5 } });
    expect(run.worst_elements).toBeUndefined(); // the trimmed view; fea_results has them
    const res = await call("fea_results", {});
    expect(res.worst_elements).toHaveLength(5);
    const ori = await call("print_orientation_study", { candidates: [{ about: "x", deg: 45 }] });
    expect(ori.sentence).toMatch(/Best orientation/);
    const asked = h.asked.find((r) => r.action === "orientation")!;
    expect(asked.candidates).toEqual([{ about: "x", deg: 45 }]);
    expect(Object.keys(asked.setup as object)).toHaveLength(3);
  });

  it("keeps the target safety factor with the study as one undo step, but never sends it to the solver", async () => {
    const h = host();
    const call = tools(h);
    await call("fea_material", { material: "petg" });
    expect(feaTargetOf(h.working.tabs.ps)).toBe(2);
    const n = h.ops.length;
    const t = await call("fea_material", { target_safety_factor: 3 });
    expect(t).toMatchObject({ ok: true, summary: "Set the target safety factor to 3", target_safety_factor: 3 });
    expect(h.ops.length).toBe(n + 1);
    expect(feaTargetOf(h.working.tabs.ps)).toBe(3);
    // A later material change keeps it; the solve set-up never carries it (it is how results are read, not an input).
    await call("fea_material", { material: "pla" });
    expect(feaTargetOf(h.working.tabs.ps)).toBe(3);
    expect(feaSetupOf(h.working.tabs.ps).study.target_sf).toBeUndefined();
    await call("add_fea_fixture", { faces: ["face:base.start"] });
    await call("add_fea_load", { type: "force", faces: ["face:up.end"], force_n: 50 });
    const run = await call("run_fea", {});
    expect(h.asked.filter((r) => r.action === "run").every((r) => !("target_sf" in ((r.setup as Record<string, Record<string, unknown>>).study)))).toBe(true);
    // The reply carries the panel's own words, read against that target.
    expect(run).toMatchObject({ target_safety_factor: 3, verdict: "Safe" });
    expect((run.in_words as Record<string, string>).headline).toMatch(/^Safe by 1\.8×/);
    expect((await call("fea_setup", {})).target_safety_factor).toBe(3);
    await call("fea_material", { target_safety_factor: null });
    expect(feaTargetOf(h.working.tabs.ps)).toBe(2);
  });

  it("remove_fea_item removes by name as one op, and needs confirmation (a deletion)", async () => {
    const h = host();
    const call = tools(h);
    await call("fea_material", { material: "petg" });
    await call("add_fea_load", { type: "gravity", name: "Weight" });
    const unconfirmed = await call("remove_fea_item", { items: ["Weight"] });
    expect(unconfirmed.ok).toBe(false);
    const n = h.ops.length;
    const r = await call("remove_fea_item", { items: ["weight"], confirmed: true });
    expect(r.ok).toBe(true);
    expect(h.ops.length).toBe(n + 1);
    expect(Object.values(feaSetupOf(h.working.tabs.ps)).some((e) => e.kind === "load")).toBe(false);
  });

  it("without a server says so and saves nothing", async () => {
    const h = host(false);
    const call = tools(h);
    const r = await call("fea_material", { material: "petg" });
    expect(r.ok).toBe(false);
    expect(String(r.error)).toMatch(/Thrivima server/);
    expect(h.ops).toEqual([]);
    expect((await call("run_fea", {})).error).toMatch(/Thrivima server/);
  });
});
