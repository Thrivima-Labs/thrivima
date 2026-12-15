import { initSync } from "@graphicad/wasm";
import { planAssemblyInsert, resolveItem, withPlanned, type PlanContext } from "@graphicad/ai-core/src/library";
import { beforeAll, describe, expect, it } from "vitest";
import type { Document } from "../doc/types";
import { buildBom, purchasedOf } from "../tabs/bomData";

// The app's tsconfig has no Node types: load fs by a specifier TypeScript does not resolve (as sketchOps.test.ts does).
const NODE_FS: string = "node:fs";

beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

function assemblyWithHardware(): Document {
  let n = 0;
  let doc = {
    id: "d", name: "Arm", units: "mm",
    tabs: {
      asm: { id: "asm", name: "Assembly 1", order: "W", kind: { type: "assembly", collections: {} } },
      ps: { id: "ps", name: "Bracket", order: "V", kind: { type: "part_studio", variables: {}, features: {}, collections: { parts: { b1: { name: "Bracket" } } } } },
    },
  } as unknown as PlanContext["doc"];
  const ctx = (): PlanContext => ({ doc, newId: (p) => `${p}${++n}`, between: (a) => (a ? `${a}V` : "V") });
  const put = (family: string, config: string, count: number) => {
    const plan = planAssemblyInsert(ctx(), "asm", resolveItem(family, config).pick!, Array.from({ length: count }, () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]));
    doc = withPlanned(doc, plan.ops);
  };
  put("nema-stepper", "NEMA 17 48mm", 1);
  put("ball-bearing", "608", 2);
  put("iso4762", "M3x10", 4);
  put("iso4762", "M3x16", 2);
  // A part of our own beside them.
  const asm = doc.tabs.asm.kind as { collections: Record<string, Record<string, unknown>> };
  asm.collections.instances.own = { id: "own", name: "Bracket", kind: "part", source: { document: "d", tab: "ps", part: "b1" }, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], fixed: false, suppressed: false, hidden: false };
  return doc as unknown as Document;
}

describe("library parts in the BOM (F30)", () => {
  it("are purchased hardware lines under their standard designations, grouped and counted", () => {
    const doc = assemblyWithHardware();
    const bom = buildBom(doc);
    if (!bom || "error" in bom) throw new Error(String(bom && bom.error));
    const col = (k: string) => bom.columns.findIndex((c) => c.key === k);
    const rows = bom.lines.map((l) => ({ name: l.cells[col("name")], qty: l.quantity, purchased: l.cells[col("purchased")], description: l.cells[col("description")] }));
    const by = (name: string) => rows.find((r) => r.name === name);
    expect(by("ISO 4762 M3×10")).toMatchObject({ qty: 4 });
    expect(by("ISO 4762 M3×16")).toMatchObject({ qty: 2 });
    expect(by("608-2RS")).toMatchObject({ qty: 2 });
    expect(by("NEMA 17 stepper motor (48 mm)")).toMatchObject({ qty: 1 });
    expect(String(by("608-2RS")!.description)).toMatch(/8×22×7/);
    expect(by("Bracket")).toMatchObject({ qty: 1 });
    // Purchased in the CSV column for the hardware, not for our own part.
    const purchased = rows.filter((r) => r.purchased && r.purchased !== "No" && r.purchased !== "false" && r.purchased !== 0).map((r) => r.name);
    expect(purchased.sort()).toEqual(["608-2RS", "ISO 4762 M3×10", "ISO 4762 M3×16", "NEMA 17 stepper motor (48 mm)"]);
  });

  it("keeps a purchased flag the BOM sets", () => {
    const doc = assemblyWithHardware();
    const tab = Object.values(doc.tabs).find((t) => t.name === "Deep-groove ball bearing")!;
    const part = Object.values((tab.kind as { features: Record<string, { id: string }> }).features)[0].id;
    expect(purchasedOf(doc, `${tab.id}:${part}@608`, undefined)).toBe(true);
    expect(purchasedOf(doc, `${tab.id}:${part}@608`, { purchased: false })).toBe(false);
    expect(purchasedOf(doc, "ps:b1", undefined)).toBe(false);
  });
});
