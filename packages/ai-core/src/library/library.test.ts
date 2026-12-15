import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Document, Op, Tab } from "../types";
import {
  allPicks, beltLength, centreFor, configurationOf, customPick, defaultPick, familyById, findPolygons, GT2_BELT_LENGTHS, instanceName, LIBRARY,
  libraryInfo, pickOfTab, planAssemblyInsert, planBelt, planLibraryTab, planStudioInsert, polygonArea, previewScad, previewTree, resolveItem,
  runRecipe, searchLibrary, type LibraryPick, type PlanContext,
} from "./index";

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(here, "../../../../testdata/library/parts.json");

function emptyDoc(): Document {
  return {
    id: "doc1", name: "Test", tabs: {
      asm: { id: "asm", name: "Assembly 1", order: "W", kind: { type: "assembly", collections: {} } },
      ps: { id: "ps", name: "Component 1", order: "V", kind: { type: "part_studio", variables: {}, features: {} } },
    },
  };
}

function ctxFor(doc: Document): PlanContext {
  let n = 0;
  return { doc, newId: (p) => `${p}${++n}`, between: (a) => (a ? `${a}V` : "V") };
}

/** Applies the ops this module emits (create_tab, add_feature, set_config_value, set_entry) to a plain copy. */
function apply(doc: Document, ops: Op[]): Document {
  const d: Document = JSON.parse(JSON.stringify(doc));
  for (const op of ops) {
    if (op.op === "create_tab") d.tabs[op.tab.id] = JSON.parse(JSON.stringify(op.tab)) as Tab;
    else if (op.op === "add_feature") (d.tabs[op.tab].kind as { features: Record<string, unknown> }).features[op.feature.id] = op.feature;
    else if (op.op === "set_config_value") {
      const k = d.tabs[op.tab].kind as { configurations?: Record<string, Record<string, string>> };
      ((k.configurations ??= {})[op.configuration] ??= {})[op.name] = op.expr ?? "";
    } else if (op.op === "set_entry") {
      const k = d.tabs[op.tab].kind as { collections?: Record<string, Record<string, unknown>> };
      ((k.collections ??= {})[op.collection] ??= {})[op.id] = op.value;
    } else throw new Error(`unexpected op ${op.op}`);
  }
  return d;
}

const pick = (family: string, config?: string): LibraryPick => {
  const r = resolveItem(family, config);
  if (!r.pick) throw new Error(r.error);
  return r.pick;
};

describe("catalog", () => {
  it("covers the brief's families with sourced, unique ids", () => {
    const ids = LIBRARY.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const want of ["nema-stepper", "servo", "ball-bearing", "linear-bearing", "iso4762", "iso7380", "iso4032", "iso7089", "heat-set-insert", "gt2-pulley", "gt2-idler", "gt2-belt", "spur-gear", "shaft-coupler", "linear-shaft", "extrusion"]) {
      expect(ids).toContain(want);
    }
    for (const f of LIBRARY) {
      expect(f.source.length, f.id).toBeGreaterThan(20);
      expect(defaultPick(f).item.config, f.id).toBe(f.defaultItem.split("/").slice(1).join("/"));
      for (const v of f.variants) {
        const configs = v.items.map((i) => i.config);
        expect(new Set(configs).size, `${f.id}/${v.key}`).toBe(configs.length);
        // Every variable a configuration sets exists in the tab.
        for (const i of v.items) for (const k of Object.keys(i.vars)) expect(v.variables, `${f.id}/${v.key}/${i.config}`).toHaveProperty(k);
      }
    }
  });

  it("finds items however they are written", () => {
    expect(pick("iso4762", "M3x10").item.designation).toBe("ISO 4762 M3×10");
    expect(pick("ISO 4762", "m3×10").item.config).toBe("M3×10");
    expect(pick("ball-bearing", "608").item.designation).toBe("608-2RS");
    expect(pick("ball-bearing", "608-2RS").item.config).toBe("608");
    expect(pick("ball-bearing", "F608").item.designation).toBe("F608ZZ");
    expect(pick("nema-stepper", "NEMA 17 48mm").item.designation).toBe("NEMA 17 stepper motor (48 mm)");
    expect(pick("gt2-pulley", "20T 5mm bore").item.config).toBe("20T · 5 mm bore");
    expect(pick("gt2-pulley", "80T 8mm bore").item.config).toBe("80T · 8 mm bore");
    expect(pick("iso4762", "M2.5x10").item.config).toBe("M2.5×10");
    expect(pick("servo", "sts3215").item.designation).toBe("Feetech STS3215 servo");
    expect(pick("shoulder-bolt", "0.500\" #10-24").item.config).toBe("Ø1/4\" (#10-24) × 0.500\"");
    expect(pick("shoulder-bolt", "0.3125\" #10-24").item.config).toBe("Ø1/4\" (#10-24) × 0.3125\"");
    expect(pick("shim-washer", "Ø1/4\" .030\"").item.config).toBe("Ø1/4\" × .030\"");
    expect(pick("asme-flat82", "1/4-20 1/2\"").item.config).toBe("1/4-20×1/2\"");
    expect(pick("dowel-pin", "Ø1/4\" 3/8\"").item.config).toBe("Ø1/4\" × 3/8\"");
    expect(pick("geneva-wheel", "6 slots C50.8").item.config).toBe("6 slots · C50.8 · pin Ø6.35 · 6.35 mm");
    expect(pick("geneva-drive", "6 slots C50.8").item.config).toBe("6 slots · C50.8 · pin Ø6.35");
    expect(resolveItem("nema-stepper", "48 mm").error).toBeUndefined();
    expect(resolveItem("nema-stepper", "34 mm").error).toMatch(/matches 2/);
    expect(resolveItem("teapot").error).toMatch(/no library family/);
    expect(resolveItem("iso4762", "M3x11").error).toMatch(/no configuration/);
  });

  it("searches by name, standard, keyword and designation", () => {
    expect(searchLibrary("nema 17")[0].id).toBe("nema-stepper");
    expect(searchLibrary("608")[0].id).toBe("ball-bearing");
    expect(searchLibrary("m3x10").map((f) => f.id)).toContain("iso4762");
    expect(searchLibrary("so-101")[0].id).toBe("servo");
    expect(searchLibrary("", "bearings").map((f) => f.id)).toEqual(["ball-bearing", "linear-bearing", "cross-roller-bearing"]);
    expect(searchLibrary("zzzz")).toEqual([]);
  });
});

describe("recipes", () => {
  it("every item's recipe runs and prints as OpenSCAD", () => {
    let n = 0;
    for (const f of LIBRARY) for (const p of allPicks(f)) {
      const tree = previewTree(p);
      expect(tree.type, `${f.id} ${p.item.config}`).toBeTruthy();
      n++;
    }
    expect(n).toBeGreaterThan(300);
    const scad = previewScad(pick("nema-stepper", "NEMA 17 48mm"));
    expect(scad).toMatch(/linear_extrude\(height = 48/);
    expect(scad).toMatch(/cylinder\(h = 24, r1 = 2.5/);
    // The tapped holes are drilled 2.5 mm (M3 tap drill), 4.5 deep.
    expect(scad).toMatch(/translate\(\[15\.5, 15\.5, -4\.5\]\)/);
  });

  it("GT2 outlines have one groove per tooth and the 2 mm pitch", () => {
    for (const t of [16, 20, 80]) {
      const tree = runRecipe(familyById("gt2-pulley")!.variants[0].features[0].kind === "script" ? (familyById("gt2-pulley")!.variants[0].features[0] as { source: string }).source : "", { teeth: t, smooth: 0, bore: 5, tooth_w: 7, flange_t: 1, flange_d: 16, hub_d: 16, hub_l: 7 });
      const [outline] = findPolygons(tree);
      expect(outline.length).toBe(t * 11);
      const R = t / Math.PI - 0.254;
      const area = polygonArea(outline);
      // Below the outside circle by the grooves, above the root circle.
      expect(area).toBeLessThan(Math.PI * R * R);
      expect(area).toBeGreaterThan(Math.PI * (R - 0.75) ** 2);
    }
  });
});

describe("belts", () => {
  it("computes the open-belt length and snaps it to a stocked length", () => {
    const r = 20 / Math.PI;
    expect(beltLength(r, r, 100)).toBeCloseTo(200 + 40, 9);
    expect(centreFor(r, r, 240)).toBeCloseTo(100, 6);
    const p = planBelt(20, 20, 100);
    expect(p.length).toBe(240);
    expect(p.centre).toBeCloseTo(100, 6);
    const q = planBelt(20, 60, 120);
    expect(GT2_BELT_LENGTHS).toContain(q.length);
    expect(beltLength(20 / Math.PI, 60 / Math.PI, q.centre)).toBeCloseTo(q.length, 6);
    expect(Math.abs(q.length - q.exact)).toBeLessThanOrEqual(12);
    expect(() => planBelt(20, 80, 20)).toThrow(/overlap/);
    const c = customPick(familyById("gt2-belt")!, { teeth1: 20, teeth2: 20, centre: 99 });
    expect(c.pick.item.designation).toBe("GT2 closed belt 240 mm, 6 mm wide");
    expect(c.note).toMatch(/240 mm, which puts the centres 100 mm apart \(\+1 mm\)/);
  });
});

describe("planning", () => {
  it("creates a library tab once and reuses it, adding only missing configurations", () => {
    let doc = emptyDoc();
    const ctx = ctxFor(doc);
    const a = planAssemblyInsert(ctx, "asm", pick("iso4762", "M3x10"));
    expect(a.createdTab).toBe(true);
    expect(a.instances).toHaveLength(1);
    doc = apply(doc, a.ops);
    const tab = doc.tabs[a.tabId];
    expect(tab.name).toBe("ISO 4762 M3 socket head cap screw");
    const ps = tab.kind as { variables: Record<string, string>; configurations: Record<string, Record<string, string>>; features: Record<string, { kind: string; params: Record<string, { v: unknown }> }> };
    expect(ps.configurations["M3×10"]).toEqual({ length: "10 mm", thread_l: "10 mm" });
    expect(Object.values(ps.features).map((f) => f.kind)).toEqual(["script", "script", "thread"]);
    const inst = (doc.tabs.asm.kind as { collections: Record<string, Record<string, { source: { configuration: string; part: string }; fixed: boolean; name: string }>> }).collections.instances[a.instances[0].id];
    expect(inst.source.configuration).toBe("M3×10");
    expect(inst.source.part).toBe(a.partId);
    expect(inst.fixed).toBe(true);
    expect(libraryInfo(doc, a.tabId, "M3×10")).toMatchObject({ designation: "ISO 4762 M3×10", purchased: true });

    // The same part again: no new tab, no new configuration, a second instance.
    const b = planAssemblyInsert({ ...ctx, doc }, "asm", pick("iso4762", "M3×10"), [[1, 0, 0, 20, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]]);
    expect(b.tabId).toBe(a.tabId);
    expect(b.createdTab).toBe(false);
    expect(b.ops.filter((o) => o.op !== "set_entry" || o.collection !== "instances")).toEqual([]);
    doc = apply(doc, b.ops);
    const names = Object.values((doc.tabs.asm.kind as { collections: Record<string, Record<string, { name: string; fixed: boolean }>> }).collections.instances);
    expect(names.map((i) => i.name).sort()).toEqual(["ISO 4762 M3×10", "ISO 4762 M3×10 <2>"]);
    expect(names.filter((i) => i.fixed)).toHaveLength(1);

    // Another length of the same size: the same tab, one more configuration.
    const c = planLibraryTab({ ...ctx, doc }, pick("iso4762", "M3×16"));
    expect(c.tabId).toBe(a.tabId);
    expect(c.addedConfiguration).toBe(true);
    expect(c.ops).toContainEqual({ op: "set_config_value", tab: a.tabId, configuration: "M3×16", name: "length", expr: "16 mm" });
    // Another size is another tab (its thread designation differs).
    expect(planLibraryTab({ ...ctx, doc }, pick("iso4762", "M4×10")).createdTab).toBe(true);
  });

  it("puts single-configuration parts in the base configuration", () => {
    const doc = emptyDoc();
    const p = pick("servo", "sg90");
    expect(configurationOf(p.item)).toBeNull();
    const a = planAssemblyInsert(ctxFor(doc), "asm", p);
    const d = apply(doc, a.ops);
    expect(a.configuration).toBeNull();
    expect(libraryInfo(d, a.tabId, null)?.designation).toBe("TowerPro SG90 micro servo");
    expect(pickOfTab(d, a.tabId, null)?.item.designation).toBe("TowerPro SG90 micro servo");
  });

  it("bakes the configuration's values into Component features", () => {
    const doc = emptyDoc();
    const s = planStudioInsert(ctxFor(doc), "ps", pick("nema-stepper", "NEMA 17 48mm"));
    const d = apply(doc, s.ops);
    const ps = d.tabs.ps.kind as { variables: Record<string, string>; features: Record<string, { kind: string; name: string; params: Record<string, { t: string; v: unknown }> }> };
    expect(Object.keys(ps.variables)).toEqual([]);
    const feats = Object.values(ps.features);
    expect(feats.map((f) => f.kind)).toEqual(["script", "sketch", "hole"]);
    expect(feats[0].name).toBe("NEMA 17 stepper motor (48 mm) · Motor body");
    expect((feats[0].params.values.v as Record<string, string>).body_l).toBe("48 mm");
    expect(feats[2].params.depth).toEqual({ t: "expr", v: "4.5 mm" });
    expect(feats[2].params.points.v).toHaveLength(4);
    expect((d.tabs.ps.kind as { collections: Record<string, Record<string, { name: string }>> }).collections.parts[s.partId].name).toBe("NEMA 17 stepper motor (48 mm)");
  });

  it("rebuilds a custom size from its tab", () => {
    let doc = emptyDoc();
    const belt = customPick(familyById("gt2-belt")!, { teeth1: 20, teeth2: 60, centre: 150 }).pick;
    const a = planAssemblyInsert(ctxFor(doc), "asm", belt);
    doc = apply(doc, a.ops);
    expect(pickOfTab(doc, a.tabId, a.configuration)?.item.designation).toBe(belt.item.designation);
  });

  it("names copies like the assembly does", () => {
    expect(instanceName("608-2RS", [])).toBe("608-2RS");
    expect(instanceName("608-2RS", ["608-2RS", "608-2RS <2>"])).toBe("608-2RS <3>");
  });
});

// ------------------------------------------------------------------ the kernel fixture

/**
 * Parts the Rust test rebuilds with OCCT (crates/gc-features/tests/library.rs),
 * with volumes and boxes worked out by hand here.
 */
function handChecked() {
  const PI = Math.PI;
  const nema = (() => {
    const w = 42.3, c = 4, L = 48;
    const body = (w * w - 2 * c * c) * L;
    const tip = 1.25 / Math.tan((59 * PI) / 180);
    const holes = 4 * (PI * 1.25 ** 2 * 4.5 + (PI * 1.25 ** 2 * tip) / 3);
    const pilot = PI * 11 ** 2 * 2;
    const segment = 2.5 ** 2 * Math.acos(2 / 2.5) - 2 * Math.sqrt(2.5 ** 2 - 4);
    const shaft = PI * 2.5 ** 2 * 22 - segment * 15;
    const conn = 16 * 4 * 8;
    return { volume: body - holes + pilot + shaft + conn, min: [-21.15, -25.15, -48], max: [21.15, 21.15, 24] };
  })();
  const bearing = { volume: (PI / 4) * (22 ** 2 - 8 ** 2) * 7 - 2 * 0.4 * (PI / 4) * (19.9 ** 2 - 12.2 ** 2), min: [-11, -11, 0], max: [11, 11, 7] };
  const screw = { volume: PI * 2.75 ** 2 * 3 - (Math.sqrt(3) / 2) * 2.5 ** 2 * 1.3 + PI * 1.5 ** 2 * 10, min: [-2.75, -2.75, -10], max: [2.75, 2.75, 3] };
  const pulley = (() => {
    const p = pick("gt2-pulley", "20T 5mm bore");
    const [outline] = findPolygons(previewTree(p));
    const teeth = polygonArea(outline) * 7;
    // The set screw's Ø2.5 bore through the hub wall, from the Ø5 bore to the Ø16 hub (midpoint rule).
    let screwHole = 0;
    const n = 400;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const y = -1.25 + (2.5 * (i + 0.5)) / n, w = -1.25 + (2.5 * (j + 0.5)) / n;
      if (y * y + w * w > 1.25 ** 2) continue;
      screwHole += (Math.sqrt(64 - y * y) - Math.sqrt(6.25 - y * y)) * (2.5 / n) ** 2;
    }
    const R = 20 / PI - 0.254;
    return {
      volume: 2 * PI * 8 ** 2 * 1 + PI * 8 ** 2 * 7 + teeth - PI * 2.5 ** 2 * 16 - screwHole,
      min: [-8, -8, 0], max: [8, 8, 16], outsideRadius: R,
    };
  })();
  // An M2.5 female hex spacer: the hexagon (s = 5) less the Ø2.05 bore, 6 mm long.
  const spacer = { volume: ((Math.sqrt(3) / 2) * 5 ** 2 - PI * 1.025 ** 2) * 6, min: [-5 / Math.sqrt(3), -2.5, 0], max: [5 / Math.sqrt(3), 2.5, 6] };
  // The STS3215 against Feetech's STS3215_03a.step as GraphiCAD imports it (45.4 × 24.8 × 39.6 mm, output axis at
  // x = 12.5 and the case's top face at z = 14.4 in the file): the box only, and the eight screw pilots below.
  const sts = { volume: null, min: [-22.7 - 12.5, -12.4, -19.4 - 14.4], max: [22.7 - 12.5, 12.4, 20.2 - 14.4] };
  return [
    { pick: pick("servo", "sts3215"), expected: sts },
    { pick: pick("hex-spacer", "M2.5×6 FF"), expected: spacer },
    { pick: pick("nema-stepper", "NEMA 17 48mm"), expected: nema },
    { pick: pick("ball-bearing", "608"), expected: bearing },
    { pick: pick("iso4762", "M3x10"), expected: screw },
    { pick: pick("gt2-pulley", "20T 5mm bore"), expected: pulley },
  ];
}

function fixture(): string {
  const parts = handChecked().map(({ pick: p, expected }) => {
    const doc: Document = { id: "doc", name: "fixture", tabs: {} };
    const plan = planLibraryTab(ctxFor(doc), p);
    const tab = (plan.ops[0] as { tab: Tab }).tab;
    return {
      name: p.item.designation, configuration: plan.configuration, part: plan.partId, tab,
      expected: { volume: expected.volume == null ? null : Math.round(expected.volume * 1000) / 1000, min: expected.min.map((v) => Math.round(v * 1e6) / 1e6), max: expected.max.map((v) => Math.round(v * 1e6) / 1e6) },
    };
  });
  return `${JSON.stringify({ note: "Generated by packages/ai-core/src/library/library.test.ts (UPDATE_LIBRARY_FIXTURE=1); read by crates/gc-features/tests/library.rs.", parts }, null, 1)}\n`;
}

describe("kernel fixture", () => {
  it("is up to date (UPDATE_LIBRARY_FIXTURE=1 rewrites it)", () => {
    const now = fixture();
    if (process.env.UPDATE_LIBRARY_FIXTURE) writeFileSync(FIXTURE, now);
    expect(readFileSync(FIXTURE, "utf8")).toBe(now);
  });
});
