/** insert_standard_part in an assembly: orientation, one copy per point, and onto a face with a fastened mate (R5F-06). */
import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { docApply, loadWasm } from "../testing/wasmHost";
import type { Document, Op } from "../types";
import { libraryTools, type LibraryToolHost } from "./tools";

beforeAll(loadWasm);

function host(): LibraryToolHost & { working: Document } {
  let n = 0;
  const h = {
    working: { id: "d", name: "D", tabs: { asm: { id: "asm", name: "Assembly", order: "a", kind: { type: "assembly" as const, collections: {} } } } } as Document,
    doc: () => h.working,
    newId: (p: string) => `${p}${++n}`,
    between: (a: string | null, b: string | null) => gc.order_key_between(a ?? "", b ?? ""),
    async apply(op: Op) {
      h.working = docApply(h.working, op);
      return { ok: true as const };
    },
    // A plate instance whose top face (z = 10, normal +Z) carries a connector at (5, 0, 10) in part space; the plate sits at x = 100.
    async connectorOn(_tab: string, instance: string, ref: string) {
      if (instance !== "Plate") return { error: "no such instance" };
      return { instance: "plate1", name: "Plate", connector: { origin: [5, 0, 10], x_axis: [1, 0, 0], z_axis: [0, 0, 1], ref, attach: { ref } }, world: [1, 0, 0, 105, 0, 1, 0, 0, 0, 0, 1, 10, 0, 0, 0, 1] };
    },
  };
  return h;
}
const insts = (h: { working: Document }) => Object.values((h.working.tabs.asm.kind as { collections: Record<string, Record<string, { name: string; transform: number[] }>> }).collections.instances);
const coll = (h: { working: Document }, c: string) => Object.values((h.working.tabs.asm.kind as { collections: Record<string, Record<string, unknown>> }).collections[c] ?? {});

describe("insert_standard_part placement", () => {
  it("orients by axes and puts one copy at each point, named", async () => {
    const h = host();
    const [, insert] = libraryTools(h);
    const r = await insert.run({ family: "iso4762", config: "M3x10", tab: "asm", name: "Horn screw", positions: [[0, 0, 0], [10, 0, 0]], z_axis: [0, -1, 0] });
    expect(r.ok).toBe(true);
    const list = insts(h);
    expect(list.map((i) => i.name)).toEqual(["Horn screw", "Horn screw <2>"]);
    expect([list[1].transform[3], list[1].transform[7], list[1].transform[11]]).toEqual([10, 0, 0]);
    expect([list[0].transform[2], list[0].transform[6], list[0].transform[10]]).toEqual([0, -1, 0]);
  });

  it("puts the part's frame on a face's connector, turned and offset, and fastens it there", async () => {
    const h = host();
    const [, insert] = libraryTools(h);
    const r = await insert.run({ family: "iso4762", config: "M3x10", tab: "asm", onto: { instance: "Plate", ref: "face:top", angle: 90, offset: [0, 0, 1] } });
    expect(r.ok).toBe(true);
    const t = insts(h)[0].transform;
    expect([t[3], t[7], t[11]]).toEqual([105, 0, 11]);
    expect(t[4]).toBeCloseTo(1, 12);
    const mates = coll(h, "mates") as { kind: string }[];
    expect(mates).toHaveLength(1);
    expect(mates[0].kind).toBe("fastened");
    // The plate's connector keeps its recipe (it follows the face); the screw's sits where the offset and turn put it back.
    const cs = coll(h, "connectors") as { instance: string; attach?: unknown; origin: number[] }[];
    expect(cs.find((c) => c.instance === "plate1")?.attach).toEqual({ ref: "face:top" });
    expect(cs.find((c) => c.instance !== "plate1")!.origin.map((v) => Math.round(v * 1e9) / 1e9 + 0)).toEqual([0, 0, -1]);
    expect((await insert.run({ family: "iso4762", config: "M3x10", tab: "asm", count: 2, onto: { instance: "Plate", ref: "face:top" } })).error).toMatch(/onto places one part/);
  });

  it("stamps vendor, SKU, unit_price, currency, and vendor_url onto the library config for BOM", async () => {
    const h = host();
    const [, insert] = libraryTools(h);
    const r = await insert.run({
      family: "ball-bearing",
      config: "608",
      tab: "asm",
      count: 4,
      vendor: "Robocraze",
      sku: "BRG-608ZZ",
      unit_price: 35,
      currency: "INR",
      vendor_url: "https://robocraze.com/products/608zz-bearing",
    });
    expect(r.ok).toBe(true);
    const libTab = Object.values(h.working.tabs).find((t) => t.kind.type === "part_studio");
    expect(libTab).toBeDefined();
    const cfg = (libTab!.kind as { collections?: { library?: Record<string, Record<string, unknown>> } }).collections?.library?.["cfg:608"];
    expect(cfg).toMatchObject({
      vendor: "Robocraze",
      part_number: "BRG-608ZZ",
      cost: 35,
      currency: "INR",
      vendor_url: "https://robocraze.com/products/608zz-bearing",
    });
  });
});
