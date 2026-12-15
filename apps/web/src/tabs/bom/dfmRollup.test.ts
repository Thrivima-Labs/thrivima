import { describe, expect, it } from "vitest";
import type { Document } from "../../doc/types";
import { rollupParts } from "./dfmRollupData";

const doc = {
  id: "d", name: "D", variables: {},
  tabs: {
    ps: { id: "ps", name: "Parts", order: "a", kind: { type: "part_studio", variables: {}, features: {}, collections: { parts: { p1: { name: "Housing" } } } } },
    sc: { id: "sc", name: "Bolt.scad", order: "b", kind: { type: "scad", source: "" } },
  },
} as unknown as Document;
const line = (key: string, name: string, q = 1) => ({ key, kind: "part", quantity: q, total_quantity: q, cells: [name] });

describe("manufacturability roll-up", () => {
  it("checks each made part variant once and skips purchased, hardware, linked and non-Component lines", () => {
    const r = rollupParts(
      doc,
      [
        line("ps:p1", "Housing", 2),
        line("ps:p1@Long", "Housing (Long)", 1),
        line("ps:p2", "Bought", 1),
        line("ps:p3", "ISO 4762 M3x10", 4),
        line("x:other~v1/ps:p1", "Linked Housing", 1),
        line("path:belt1", "Belt", 1),
        line("sc:o1", "Bolt", 1),
        { ...line("asm", "Sub"), kind: "assembly" },
      ],
      0,
      { "ps:p2": { purchased: true } },
    );
    expect(r.parts).toEqual([
      { key: "ps:p1", tab: "ps", part: "p1", configuration: null, name: "Housing", quantity: 2 },
      { key: "ps:p1@Long", tab: "ps", part: "p1", configuration: "Long", name: "Housing (Long)", quantity: 1 },
    ]);
    expect(r.skipped).toBe(5);
  });
});
