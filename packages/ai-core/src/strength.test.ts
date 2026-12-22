/**
 * check_strength headless: what it fills in and says it assumed, that it
 * refines a mesh that cannot carry the answer, re-attaches renamed faces,
 * saves one undo step, and reports before and after. The server is a
 * stand-in with the shapes of gc_features regen/fea.rs and fea_setup.rs.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { createDocEngine, type DocHost } from "./docEngine";
import { runTool, type ToolDef, type ToolResult } from "./engine";
import { feaSetupOf } from "./fea";
import { libraryMaterial, reattachSetup, suggestSetup } from "./strength";
import { docApply, loadWasm } from "./testing/wasmHost";
import type { Document, Op } from "./types";

type Entry = Record<string, any>;

function world(id: string) {
  let n = 0;
  const w = {
    doc: { id, name: "Shelf", units: "mm", tabs: { ps: { id: "ps", name: "Bracket", order: "a", kind: { type: "part_studio", variables: {}, features: {} } } } } as Document,
    ops: [] as Op[],
    asked: [] as Entry[],
    faces: new Set(["face:hole1", "face:hole2", "face:tip", "face:back"]),
    sf: (_: Entry) => ({ value: 3, trust: { level: "good", summary: "Mesh check passed.", reasons: [], cautious_safety_factor: 2.8 } as Entry }),
    readOnly: null as string | null,
  };
  const host: DocHost = {
    doc: () => w.doc,
    async apply(op) {
      w.doc = docApply(w.doc, op);
      w.ops.push(op);
      return { ok: true };
    },
    regenTab: async () => null,
    orderKeyBetween: () => "V",
    newId: (p) => `${p}${++n}`,
    readOnlyReason: () => w.readOnly,
    async feaRequest(req: Record<string, unknown>) {
      w.asked.push(req);
      const setup = (req.setup ?? {}) as Record<string, Entry>;
      const items = Object.entries(setup).filter(([, e]) => e.kind !== "study");
      if (req.action === "propose") {
        return {
          ok: true,
          fixture: { faces: ["face:hole1", "face:hole2"], what: "the 2 holes of 5.0 mm", why: "2 equal parallel holes look like the bolt pattern" },
          load: { faces: ["face:tip"], what: "the flat face looking +Z at (80, 0, 10) mm", why: "farthest" },
          other_fixtures: [{ faces: ["face:back"], what: "the back", why: "large" }], other_loads: [],
        };
      }
      if (req.action === "repair") {
        const missing = items.flatMap(([id2, e]) => (e.faces ?? []).filter((f: string) => !w.faces.has(f)).map((f: string) => ({ id: id2, name: e.name, face: f, ...(e.anchors?.[f] ? { suggestion: "face:tip2", why: "same kind of face, 2.0 mm from where it was" } : {}) })));
        return { ok: true, missing };
      }
      for (const [, e] of items) for (const f of e.faces ?? []) if (!w.faces.has(f)) throw new Error(`no face \`${f}\``);
      if (req.action === "check") return { ok: true, items: items.map(([id2, e]) => ({ id: id2, anchors: Object.fromEntries((e.faces ?? []).map((f: string) => [f, { surface: "plane", at: [0, 0, 0] }])) })), ready: true };
      const { value, trust } = w.sf(req);
      return { ok: true, min_safety_factor: { value, governed_by: "layer_tension", at_mm: [1, 2, 3] }, critical_layer_band: { height_mm: 6.5 }, max_von_mises: { mpa: 3.1 }, max_deflection: { mm: 0.4 }, equilibrium: { applied_n: [0, 0, -196.1] }, trust, element_size_mm: req.element_size ?? 1.6 };
    },
  };
  const engine = createDocEngine(host);
  const call = (args: Record<string, unknown>): Promise<ToolResult> => runTool({ readOnlyReason: () => w.readOnly }, engine.tools().find((t: ToolDef) => t.name === "check_strength")!, args);
  const setup = () => feaSetupOf(w.doc.tabs.ps) as Record<string, Entry>;
  return { w, call, setup, host, engine };
}

beforeAll(loadWasm);

describe("check_strength", () => {
  it("answers \"will it hold 20 kg?\" in one call, saying what it assumed", async () => {
    const { w, call, setup } = world("s1");
    const r = await call({ load_kg: 20 });
    expect(r.ok).toBe(true);
    // 2.8 (allowing for the mesh) against 2.
    expect(r.verdict).toBe("Marginal");
    expect(r.cautious_safety_factor).toBe(2.8);
    const said = (r.assumptions as string[]).join("\n");
    expect(said).toContain("PETG");
    expect(said).toContain("2 holes of 5.0 mm");
    expect(said).toContain("straight down");
    expect((r.other_choices as Entry).fixed_faces[0].faces).toEqual(["face:back"]);
    // One undo step holds the whole set-up, with 20 kg as newtons and each face's description.
    expect(w.ops).toHaveLength(1);
    const e = Object.values(setup());
    const load = e.find((x) => x.kind === "load")!, hold = e.find((x) => x.kind === "fixture")!;
    expect(load).toMatchObject({ force_n: 196.133, direction: "-z", faces: ["face:tip"], name: "20 kg" });
    expect(hold.anchors["face:hole1"].surface).toBe("plane");
    expect(JSON.stringify(r).length).toBeLessThan(4000);
  });

  it("asks for the load instead of inventing one", async () => {
    const { w, call } = world("s2");
    const r = await call({});
    expect(r.ok).toBe(false);
    expect(r.error).toContain("How much must it carry?");
    expect(w.ops).toHaveLength(0);
  });

  it("refines once when the mesh cannot carry the answer, and never passes an unproven one", async () => {
    const { w, call, setup } = world("s3");
    const poor = { level: "poor", summary: "Do not rely on this number.", reasons: [{ code: "thin_wall", level: "poor", text: "Only 2 elements across", fix: "Use an element size of 0.8 mm or less." }], refine_to_mm: 0.8, cautious_safety_factor: 9 };
    w.sf = (req) => (req.element_size === 0.8 ? { value: 4.1, trust: { level: "good", summary: "", reasons: [], cautious_safety_factor: 3.9 } } : { value: 16, trust: poor });
    const r = await call({ load_n: 5 });
    expect(r.safety_factor).toBe(4.1);
    expect(setup().study.element_size).toBe(0.8);
    // Still poor after refining: said so, whatever the number.
    w.sf = () => ({ value: 16, trust: { ...poor, refine_to_mm: null } });
    const again = await call({});
    expect(again.verdict).toBe("Not proven");
    expect(String(again.next)).toContain("Do not give this as a pass");
  });

  it("re-attaches a renamed face, keeps the question, and gives before and after", async () => {
    const { w, call, setup } = world("s4");
    await call({ load_kg: 20 });
    // An edit renamed the loaded face and made the part stronger.
    w.faces.delete("face:tip");
    w.faces.add("face:tip2");
    w.sf = () => ({ value: 6, trust: { level: "good", summary: "", reasons: [], cautious_safety_factor: 5.6 } });
    const r = await call({});
    expect(r.ok).toBe(true);
    expect((r.assumptions as string[])[0]).toContain("now on face:tip2");
    expect(Object.values(setup()).find((x) => x.kind === "load")!.faces).toEqual(["face:tip2"]);
    expect((r.before as Entry).safety_factor).toBe(3);
    expect((r.change as Entry).safety_factor).toBe("+100 %");
  });

  it("says which load it lost when nothing looks like the old face", async () => {
    const { w, call } = world("s5");
    await call({ load_kg: 20 });
    const id = Object.entries(feaSetupOf(w.doc.tabs.ps)).find(([, e]) => e.kind === "load")![0];
    const { anchors: _, ...bare } = feaSetupOf(w.doc.tabs.ps)[id];
    w.doc = docApply(w.doc, { op: "set_entry", tab: "ps", collection: "fea", id, value: bare });
    w.faces.delete("face:tip");
    const r = await call({});
    expect(r.ok).toBe(false);
    expect(r.error).toContain("20 kg");
  });

  it("tells a viewer why it cannot set up a check", async () => {
    const { w, call } = world("s6");
    w.readOnly = "You can view this document but not edit it.";
    const r = await call({ load_kg: 5 });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("not edit");
    expect(w.ops).toHaveLength(0);
  });

  it("reads the part's own material", () => {
    expect(libraryMaterial("Aluminium 6061-T6")).toBe("al6061");
    expect(libraryMaterial("PETG (black)")).toBe("petg");
    expect(libraryMaterial("Oak")).toBeNull();
  });

  it("suggests a whole set-up as one undo step, and fills in only what is missing", async () => {
    const { w, host, setup } = world("s7");
    const r = await suggestSetup(host, w.doc.tabs.ps, 50);
    expect(r.ok).toBe(true);
    expect(w.ops).toHaveLength(1);
    expect((r.assumptions as string[]).join(" ")).toMatch(/PETG.*2 holes.*50 N straight down/);
    expect(Object.values(setup()).find((e) => e.kind === "load")).toMatchObject({ force_n: 50, anchors: { "face:tip": { surface: "plane" } } });
    // Nothing missing: nothing saved.
    expect(await suggestSetup(host, w.doc.tabs.ps, 80)).toEqual({ ok: true, assumptions: [] });
    expect(w.ops).toHaveLength(1);
  });

  it("puts a renamed face back in one step, and names one it cannot find", async () => {
    const { w, host, setup } = world("s8");
    await suggestSetup(host, w.doc.tabs.ps, 50);
    w.faces.delete("face:tip");
    w.faces.add("face:tip2");
    const r = await reattachSetup(host, w.doc.tabs.ps);
    expect(r.ok).toBe(true);
    expect((r.assumptions as string[])[0]).toContain("face:tip2");
    expect(Object.values(setup()).find((e) => e.kind === "load")!.faces).toEqual(["face:tip2"]);
    const [id, e] = Object.entries(setup()).find(([, x]) => x.kind === "load")!;
    const { anchors: _, ...bare } = e;
    w.doc = docApply(w.doc, { op: "set_entry", tab: "ps", collection: "fea", id, value: { ...bare, faces: ["face:gone"] } as never });
    expect((await reattachSetup(host, w.doc.tabs.ps)).error).toContain("50 N");
  });

  it("changes a load in place instead of adding a second one", async () => {
    const { w, host, engine, setup } = world("s9");
    await suggestSetup(host, w.doc.tabs.ps, 50);
    const id = Object.entries(setup()).find(([, e]) => e.kind === "load")![0];
    const add = engine.tools().find((t: ToolDef) => t.name === "add_fea_load")!;
    const r = await runTool({}, add, { id, type: "force", faces: ["face:tip"], force_n: 80, direction: "-z", name: "Shelf" });
    expect(r).toMatchObject({ ok: true, id });
    expect(String(r.summary)).toMatch(/^Changed Shelf: 80 N/);
    expect(Object.values(setup()).filter((e) => e.kind === "load")).toHaveLength(1);
    expect((await runTool({}, add, { id: "nope", type: "force", faces: ["face:tip"], force_n: 1 })).ok).toBe(false);
  });
});
