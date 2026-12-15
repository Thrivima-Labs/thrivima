import { initSync } from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import type { Document } from "../doc/types";
import { buildBom, hardwareLine, massOf, partMaterial, purchasedDefault, splitPartKey, studioPart, type Bom } from "./bomData";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

const doc = {
  id: "d", name: "Doc",
  tabs: {
    ps: { id: "ps", name: "Component 1", order: "a", kind: { type: "part_studio", features: {}, collections: { parts: { b1: { name: "Bracket", material: "Steel" }, b2: { material: "PLA", density: 1.3 } } } } },
  },
} as unknown as Document;

describe("bomData", () => {
  it("mass = volume × density: 21.0 cm³ of Aluminium 6061 is 56.7 g", () => {
    expect((massOf(21000, "Aluminium 6061") ?? 0) * 1000).toBeCloseTo(56.7, 6);
    expect(massOf(21000, "Unobtainium")).toBeNull();
    expect((massOf(1000, null, 2) ?? 0) * 1000).toBeCloseTo(2, 9);
  });
  it("reads a part's name and material from its Component", () => {
    expect(studioPart(doc, "ps", "b1")).toEqual({ name: "Bracket", material: "Steel" });
    expect(studioPart(doc, "nope", "b1")).toEqual({});
  });
  it("prefers the part's own material and density, then the BOM's", () => {
    expect(partMaterial(doc, "ps:b1", { material: "Brass" })).toEqual({ material: "Steel", density: 7.85, from: "part" });
    expect(partMaterial(doc, "ps:b2", {})).toEqual({ material: "PLA", density: 1.3, from: "part" });
    expect(partMaterial(doc, "ps:b3", { material: "Brass" })).toEqual({ material: "Brass", density: 8.5, from: "bom" });
    expect(partMaterial(doc, "ps:b3", undefined)).toEqual({ material: "", density: null, from: null });
  });
  it("splits a part key", () => {
    expect(splitPartKey("ps:b1@Large")).toEqual({ tab: "ps", part: "b1", configuration: "Large" });
    expect(splitPartKey("ps:b1")).toEqual({ tab: "ps", part: "b1", configuration: null });
  });
});

const SCREW = "Pan Head Screw DIN EN ISO 7045 - M3 x 6 - H Steel 4.6 Plain";
const NUT = "Hexagon Nut DIN 934 - M3 x 0.5 Steel 6 Plain";

/** An imported assembly: 45 instances of one screw part, 3 nuts, one printed base. */
function imported(bomProps: Record<string, Record<string, unknown>> = {}, settings: Record<string, unknown> = {}): Document {
  const instances: Record<string, unknown> = {};
  const add = (id: string, name: string, part: string) => (instances[id] = { id, name, source: { tab: "ps", part }, suppressed: false });
  for (let i = 0; i < 45; i++) add(`s${i}`, i ? `${SCREW} (${i + 1})` : SCREW, "p31");
  for (let i = 0; i < 3; i++) add(`n${i}`, i ? `${NUT} (${i + 1})` : NUT, "p40");
  add("b", "Base_SO101", "p1");
  return {
    id: "d", name: "SO-101",
    tabs: {
      ps: { id: "ps", name: "SO101", order: "a", kind: { type: "part_studio", features: {} } },
      asm: { id: "asm", name: "SO101_Assembly", order: "b", kind: { type: "assembly", collections: { instances } } },
      bom: { id: "bom", name: "BOM 1", order: "c", kind: { type: "bom", collections: { properties: bomProps, settings: { main: { view: "flattened", ...settings } } } } },
    },
  } as unknown as Document;
}
const lines = (b: ReturnType<typeof buildBom>) => {
  if (!b || "error" in b) throw new Error(`no BOM: ${JSON.stringify(b)}`);
  const col = (k: string) => b.columns.findIndex((c) => c.key === k);
  return b.lines.map((l) => ({ key: l.key, qty: l.quantity, name: l.cells[col("name")], type: l.cells[col("type")], description: l.cells[col("description")], purchased: l.cells[col("purchased")] }));
};

describe("hardware in the BOM", () => {
  it("names hardware by its standard description and keeps the file's name as the description", () => {
    expect(hardwareLine(undefined, SCREW)).toEqual({ hardware: true, name: "M3 × 6 pan head screw", description: SCREW, original: SCREW });
    expect(hardwareLine({ name: "Screw, black" }, SCREW)).toEqual({ hardware: true, name: "Screw, black", description: "", original: null });
    expect(hardwareLine({ description: "From the kit" }, SCREW).description).toBe("From the kit");
    expect(hardwareLine(undefined, "Base_SO101")).toEqual({ hardware: false, name: "Base_SO101", description: "", original: null });
    expect(hardwareLine({ hardware: true }, "Bearing 22")).toEqual({ hardware: true, name: "Bearing 22", description: "", original: null });
  });
  it("a name given to the part in its Component is never relabelled from its words", () => {
    const doc = imported();
    (doc.tabs.ps.kind as { collections?: unknown }).collections = { parts: { p40: { name: "Impeller Lock Nut" } } };
    const nut = lines(buildBom(doc, "bom")).find((l) => l.key === "ps:p40");
    expect(nut).toMatchObject({ name: "Impeller Lock Nut", type: "Hardware" });
    // The imported screw keeps its standard description: nobody named it.
    expect(lines(buildBom(doc, "bom")).find((l) => l.key === "ps:p31")?.name).toBe("M3 × 6 pan head screw");
  });

  it("hardware is purchased unless the user unticks it", () => {
    expect(purchasedDefault(undefined, true)).toBe(true);
    expect(purchasedDefault({ purchased: false }, true)).toBe(false);
    expect(purchasedDefault({}, false)).toBe(false);
    expect(purchasedDefault({ purchased: true }, false)).toBe(true);
  });
  it("lists one line per distinct fastener with its quantity, typed Hardware", () => {
    const l = lines(buildBom(imported(), "bom"));
    expect(l).toEqual([
      { key: "ps:p31", qty: 45, name: "M3 × 6 pan head screw", type: "Hardware", description: SCREW, purchased: true },
      { key: "ps:p40", qty: 3, name: "M3 hex nut", type: "Hardware", description: NUT, purchased: true },
      { key: "ps:p1", qty: 1, name: "Base_SO101", type: "Part", description: "", purchased: false },
    ]);
  });
  it("the hardware property overrides the name either way", () => {
    const l = lines(buildBom(imported({ "ps:p31": { hardware: false }, "ps:p1": { hardware: true } }), "bom"));
    expect(l.map((x) => [x.key, x.type, x.name, x.purchased])).toEqual([
      ["ps:p31", "Part", SCREW, false], ["ps:p40", "Hardware", "M3 hex nut", true], ["ps:p1", "Hardware", "Base_SO101", true],
    ]);
  });
  it("filters to hardware only or parts only, with totals over what is shown", () => {
    const props = { "ps:p31": { cost: 0.02 }, "ps:p1": { cost: 3 } };
    const hw = buildBom(imported(props, { filter: "hardware" }), "bom") as Bom;
    expect(lines(hw).map((x) => x.key)).toEqual(["ps:p31", "ps:p40"]);
    expect(hw.totals.qty).toBe(48);
    expect(hw.totals.ext_cost).toBeCloseTo(0.9, 6);
    const parts = buildBom(imported(props, { filter: "parts" }), "bom") as Bom;
    expect(lines(parts).map((x) => x.key)).toEqual(["ps:p1"]);
    expect(parts.totals.qty).toBe(1);
    // Item numbers do not depend on the filter.
    const all = buildBom(imported(props), "bom") as Bom;
    expect(parts.lines[0].item).toBe(all.lines[2].item);
  });
  it("the purchased filter counts hardware as purchased", () => {
    expect(lines(buildBom(imported({}, { filter: "purchased" }), "bom")).map((x) => x.key)).toEqual(["ps:p31", "ps:p40"]);
    expect(lines(buildBom(imported({ "ps:p40": { purchased: false } }, { filter: "manufactured" }), "bom")).map((x) => x.key)).toEqual(["ps:p40", "ps:p1"]);
  });
});
