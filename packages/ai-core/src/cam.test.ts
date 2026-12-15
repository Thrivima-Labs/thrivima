import { describe, expect, it } from "vitest";
import { camData, camJob, camTools, defaultCoolant, findTool, fnv, modelToWcs, placeSetup, planHoles, sectionLevels, wcsToModel, type CamHost, type CamSetup } from "./cam";
import type { Document, Op } from "./types";

/** A 10 × 20 × 5 box from (0, 0, 0), as triangles (positions only matter here). */
const box = {
  positions: [0, 0, 0, 10, 0, 0, 10, 20, 0, 0, 20, 0, 0, 0, 5, 10, 0, 5, 10, 20, 5, 0, 20, 5],
  indices: [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7],
  faces: [{ ref: "face:top", type: "plane", normal: [0, 0, 1] as [number, number, number] }, { ref: "face:side", type: "plane", normal: [1, 0, 0] as [number, number, number] }],
};
const setup = (patch: Partial<CamSetup> = {}): CamSetup => ({ name: "S", order: "a", source: { tab: "p" }, wcs: { origin: "stock_top_center" }, stock: { mode: "relative", offsets: { side: 2, top: 1, bottom: 0 } }, ...patch });

describe("placeSetup", () => {
  it("puts the origin on the stock's top centre and grows the stock around the part", () => {
    const p = placeSetup(setup(), box);
    expect(p.stock.max[2]).toBeCloseTo(0);
    expect(p.stock.min).toEqual([-7, -12, -6]);
    expect(p.part.max[2]).toBeCloseTo(-1);
    expect(wcsToModel(p.wcs, [0, 0, 0])).toEqual([5, 10, 6]);
    expect(modelToWcs(p.wcs, [10, 20, 5])).toEqual([5, 10, -1]);
  });

  it("takes Z from a picked face and keeps the frame right-handed", () => {
    const p = placeSetup(setup({ wcs: { origin: "model", z_face: "face:side" } }), box);
    expect(p.wcs.z).toEqual([1, 0, 0]);
    const [x, y, z] = [p.wcs.x, p.wcs.y, p.wcs.z];
    const c = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
    expect(c.map((v, i) => Math.abs(v - z[i]) < 1e-9).every(Boolean)).toBe(true);
    // The part's +X extent becomes its height.
    expect(p.part.max[2] - p.part.min[2]).toBeCloseTo(10);
  });

  it("makes a fixed stock centred on the part", () => {
    const p = placeSetup(setup({ wcs: { origin: "stock_top_corner" }, stock: { mode: "fixed", size: [30, 40, 8], offsets: { top: 0.5 } } }), box);
    expect(p.stock.min).toEqual([0, 0, -8]);
    expect(p.stock.max).toEqual([30, 40, 0]);
  });
});

describe("jobs", () => {
  const data = camData({
    setups: { s1: setup() as unknown as Record<string, unknown> },
    tools: { t1: { name: "Ø6 mm flat end mill", number: 1, kind: "flat", diameter: 6 } },
    operations: {
      b: { name: "B", setup: "s1", order: "b", kind: "drill", tool: "std-drill-34", generated: { geometry: "x", toolpath: "y", at: 1 } },
      a: { name: "A", setup: "s1", order: "a", kind: "facing", tool: "t1" },
    },
  });
  it("orders operations, takes library tools and drops bookkeeping", () => {
    const p = placeSetup(setup(), box);
    const job = camJob(data, "s1", p, { library: { "std-drill-34": { name: "Ø3.4 mm drill", number: 11, kind: "drill", diameter: 3.4 } } }) as { operations: Record<string, unknown>[]; tools: Record<string, unknown> };
    expect(job.operations.map((o) => o.id)).toEqual(["a", "b"]);
    expect(Object.keys(job.tools).sort()).toEqual(["std-drill-34", "t1"]);
    expect(job.operations.every((o) => !("generated" in o) && !("setup" in o))).toBe(true);
  });
  it("finds tools by id, name or description", () => {
    const lib = { "std-flat-3": { name: "Ø3 mm flat end mill", number: 2, kind: "flat" as const, diameter: 3 } };
    expect(findTool(data, lib, "6 mm flat")?.id).toBe("t1");
    expect(findTool(data, lib, "3 mm flat")).toMatchObject({ id: "std-flat-3", fromLibrary: true });
    expect(findTool(data, lib, "Ø6 mm flat end mill")?.id).toBe("t1");
    expect(findTool(data, lib, "9 mm ball")).toBeNull();
  });
  it("sections at a step and around every flat level, highest first", () => {
    const lv = sectionLevels({ min: [0, 0, -6], max: [0, 0, 0] }, [-1], 1);
    expect(lv[0]).toBe(0);
    expect(lv).toContain(-1.02);
    expect(lv).toContain(-0.998);
    expect([...lv].sort((a, b) => b - a)).toEqual(lv);
  });
  it("hashes stably and sensitively", () => {
    expect(fnv([[1, 2, 3], "a"])).toBe(fnv([[1, 2, 3], "a"]));
    expect(fnv([[1, 2, 3.001], "a"])).not.toBe(fnv([[1, 2, 3], "a"]));
  });
});

describe("production CAM fixes", () => {
  it("computes true through-hole depth from partBottom and excludes shallow face mills from boring", () => {
    const lib = {
      "std-face-25": { name: "Ø25 mm flat end mill", number: 15, kind: "flat" as const, diameter: 25, flute_length: 6 },
      "std-flat-10": { name: "Ø10 mm flat end mill", number: 3, kind: "flat" as const, diameter: 10, flute_length: 22 },
    };
    const plan = planHoles(
      [
        { center: [0, 0], diameter: 20, top: 0, floor: null },
        { center: [10, 0], diameter: 32, top: 0, floor: null },
      ],
      { setups: {}, tools: {}, operations: {}, posts: {} },
      lib,
      -86,
    );
    expect(plan[0]).toMatchObject({ diameter: 20, through: true, depth: 86, method: "bore", tool: "std-flat-10" });
    expect(plan[1]).toMatchObject({ diameter: 32, through: true, depth: 86, method: "bore", tool: "std-flat-10" });
  });

  it("enables flood coolant by default for metals and off for wood/plastics", () => {
    expect(defaultCoolant("aluminium-6061")).toBe("flood");
    expect(defaultCoolant("steel-1018")).toBe("flood");
    expect(defaultCoolant("stainless-304")).toBe("flood");
    expect(defaultCoolant("plywood")).toBe("off");
    expect(defaultCoolant("pom")).toBe("off");
  });

  it("exposes cylinder stock, work offset, fixtures, op_names and full G-code retrieval over MCP", async () => {
    let doc: Document = {
      id: "d1", name: "Test", tabs: { ps: { id: "ps", name: "Component 1", order: "a", kind: { type: "part_studio", features: {}, variables: {} } as never } },
    } as Document;
    const apply1 = (d: Document, op: Op): Document => {
      const o = op as unknown as Record<string, any>;
      if (o.op === "batch") return o.ops.reduce(apply1, d);
      if (o.op === "create_tab") return { ...d, tabs: { ...d.tabs, [o.tab.id]: o.tab } };
      if (o.op === "set_entry") {
        const t = d.tabs[o.tab] as any;
        const c = { ...(t.kind.collections ?? {}) };
        const coll = { ...(c[o.collection] ?? {}) };
        coll[o.id] = o.value;
        c[o.collection] = coll;
        return { ...d, tabs: { ...d.tabs, [o.tab]: { ...t, kind: { ...t.kind, collections: c } } } };
      }
      return d;
    };
    let n = 0;
    let postedProgram: Record<string, unknown> | null = null;
    const gcodeLines = Array.from({ length: 60 }, (_, i) => `N${(i + 1) * 10} G01 X${i}.`);
    const host: CamHost = {
      doc: () => doc,
      async apply(op) { doc = apply1(doc, op); return { ok: true }; },
      orderKeyBetween: () => `k${++n}`,
      newId: (p) => `${p}${++n}`,
      async regenTab() {
        return {
          bodies: [{ id: "b1", name: "B", kind: "solid", volume: 1000, edges: [], faces: box.faces.map((f) => ({ ...f, area: 200 })), mesh: { positions: box.positions, indices: box.indices } }],
          features: {},
        } as never;
      },
      cam: {
        async library() { return { tools: { "std-face-25": { name: "Ø25 flat", number: 15, kind: "flat", diameter: 25, flute_length: 6 } }, materials: [] }; },
        async feeds() { return { rpm: 3000, feed: 1000, plunge_feed: 300, stepdown: 2, stepover: 2, note: "" }; },
        async generate() { return { toolpaths: [], holes: [], levels: [], part_box: { min: [0, 0, -5], max: [10, 20, 0] }, ms: 1, cycle_time: 10 }; },
        async simulate() { return { events: [], deviation: null, total: 0 }; },
        async post(_post, prog) { postedProgram = prog; return { text: gcodeLines.join("\n"), lines: gcodeLines.length, warnings: [] }; },
      },
    };
    const tools = Object.fromEntries(camTools(host).map((t) => [t.name, t]));
    const s = await tools.create_setup.run({
      part_tab: "Component 1", name: "Op 2 Fixture", material: "stainless-304",
      stock_shape: "cylinder", work_offset: 55, post: "haas", program: 2048,
      fixtures: [{ min: [-20, -20, -10], max: [-12, 20, 0], name: "Vise Jaw" }],
    }) as Record<string, any>;
    expect(s.ok).toBe(true);
    const camTab = doc.tabs[s.tab.id] as any;
    const savedSetup = camTab.kind.collections.setups[s.setup.id];
    expect(savedSetup.stock.shape).toBe("cylinder");
    expect(savedSetup.work_offset).toBe(55);
    expect(savedSetup.post).toBe("haas");
    expect(savedSetup.program).toBe(2048);
    expect(savedSetup.fixtures).toHaveLength(1);

    const opRes = await tools.add_cam_operation.run({ tab: s.tab.id, setup: s.setup.id, kind: "facing", tool: "std-face-25", name: "Face Stainless Top" }) as Record<string, any>;
    expect(opRes.ok).toBe(true);
    const savedOp = (doc.tabs[s.tab.id] as any).kind.collections.operations[opRes.operation.id];
    expect(savedOp.coolant).toBe("flood");

    const fullPost = await tools.post_gcode.run({ tab: s.tab.id, setup: s.setup.id, full: true }) as Record<string, any>;
    expect(fullPost.ok).toBe(true);
    expect(fullPost.lines).toBe(60);
    expect(fullPost.text.split("\n")).toHaveLength(60);
    expect((postedProgram as any).op_names[opRes.operation.id]).toBe("Face Stainless Top");
    expect((postedProgram as any).work_offset).toBe(55);

    const page = await tools.post_gcode.run({ tab: s.tab.id, setup: s.setup.id, start_line: 41, max_lines: 10 }) as Record<string, any>;
    expect(page.returned_lines).toBe(10);
    expect(page.has_more).toBe(true);
  });

  it("propagates toolpath generation errors from simulate and post_gcode without invoking simulate/post", async () => {
    let doc: Document = {
      id: "d1", name: "Test", tabs: { ps: { id: "ps", name: "Component 1", order: "a", kind: { type: "part_studio", features: {}, variables: {} } as never } },
    } as Document;
    const apply1 = (d: Document, op: Op): Document => {
      const o = op as unknown as Record<string, any>;
      if (o.op === "batch") return o.ops.reduce(apply1, d);
      if (o.op === "create_tab") return { ...d, tabs: { ...d.tabs, [o.tab.id]: o.tab } };
      if (o.op === "set_entry") {
        const t = d.tabs[o.tab] as any;
        const c = { ...(t.kind.collections ?? {}) };
        const coll = { ...(c[o.collection] ?? {}) };
        coll[o.id] = o.value;
        c[o.collection] = coll;
        return { ...d, tabs: { ...d.tabs, [o.tab]: { ...t, kind: { ...t.kind, collections: c } } } };
      }
      return d;
    };
    let n = 0;
    let simulateCalled = 0;
    let postCalled = 0;
    const host: CamHost = {
      doc: () => doc,
      async apply(op) { doc = apply1(doc, op); return { ok: true }; },
      orderKeyBetween: () => `k${++n}`,
      newId: (p) => `${p}${++n}`,
      async regenTab() {
        return {
          bodies: [{ id: "b1", name: "B", kind: "solid", volume: 1000, edges: [], faces: box.faces.map((f) => ({ ...f, area: 200 })), mesh: { positions: box.positions, indices: box.indices } }],
          features: {},
        } as never;
      },
      cam: {
        async library() { return { tools: { "std-face-25": { name: "Ø25 flat", number: 15, kind: "flat", diameter: 25, flute_length: 6 } }, materials: [] }; },
        async feeds() { return { rpm: 3000, feed: 1000, plunge_feed: 300, stepdown: 2, stepover: 2, note: "" }; },
        async generate() { return { error: "tool too large for pocket", toolpaths: [], holes: [], levels: [], part_box: { min: [0, 0, -5], max: [10, 20, 0] }, ms: 1, cycle_time: 0 }; },
        async simulate() { simulateCalled++; return { events: [], deviation: null, total: 0 }; },
        async post() { postCalled++; return { text: "", lines: 0, warnings: [] }; },
      },
    };
    const tools = Object.fromEntries(camTools(host).map((t) => [t.name, t]));
    const s = await tools.create_setup.run({ part_tab: "Component 1", name: "Op 1" }) as Record<string, any>;
    expect(s.ok).toBe(true);
    await tools.add_cam_operation.run({ tab: s.tab.id, setup: s.setup.id, kind: "facing", tool: "std-face-25" });

    const sim = await tools.simulate.run({ tab: s.tab.id, setup: s.setup.id }) as Record<string, any>;
    expect(sim).toEqual({ ok: false, error: "tool too large for pocket" });
    expect(simulateCalled).toBe(0);

    const post = await tools.post_gcode.run({ tab: s.tab.id, setup: s.setup.id }) as Record<string, any>;
    expect(post).toEqual({ ok: false, error: "tool too large for pocket" });
    expect(postCalled).toBe(0);
  });
});
