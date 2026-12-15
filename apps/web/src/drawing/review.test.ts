import { describe, expect, it } from "vitest";
import { reviewOf } from "./ReviewPanel";
import type { Sheet } from "./model";

const sheet = (over: Partial<Sheet> = {}): Sheet => ({
  id: "s1", name: "Sheet 1", size: "a3",
  views: [{ id: "front", position: [150, 150], scale: 1, kind: { type: "base", source: { document: "d", tab: "ps" }, orientation: "front" } } as never],
  annotations: [],
  ...over,
});
const geom = { front: { edges: [["e1", [[-20, -10], [20, -10]]], ["e2", [[-20, 10], [20, 10]]]] as never, circles: [["c1", [0, 0], 3]] as never } };

describe("Check drawing", () => {
  it("a bare sheet: dimensions, the hole and the title block are findings, errors first", () => {
    const r = reviewOf(sheet(), geom, { front: [{ feature: "h1", callout: "⌀6 THRU", spec: {}, count: 2, edge: "c1", center: [0, 0] }] }, { name: "Bracket" }, "Drawing 1");
    expect(r.ready).toBe(false);
    expect(r.findings[0].severity).toBe("error");
    expect(r.findings.map((f) => f.code)).toEqual(expect.arrayContaining(["view_undimensioned", "hole_unspecified", "title_block_incomplete", "no_general_tolerance"]));
    expect(r.score).toBeLessThan(100);
  });

  it("a finished sheet scores 100", () => {
    const s = sheet({
      annotations: [
        { type: "dimension", id: "d1", kind: { type: "linear", orientation: "vertical" }, refs: [{ view: "front", target: { edge: "e1" } }, { view: "front", target: { edge: "e2" } }], text_position: [180, 150] } as never,
        { type: "dimension", id: "d2", kind: { type: "diameter" }, refs: [{ view: "front", target: { edge: "c1" } }], text_position: [160, 160] } as never,
      ],
      title_block: { part_number: "BR-1", material: "S235", drawn_by: "AD", date: "2026-11-24", general_tolerances: "ISO 2768-mK", revision: "A" } as never,
    });
    const r = reviewOf(s, geom, { front: [{ feature: "h1", callout: "⌀6 THRU", spec: {}, count: 2, edge: "c1", center: [0, 0] }] }, { name: "Bracket" }, "Drawing 1");
    expect(r.findings).toEqual([]);
    expect(r.score).toBe(100);
  });
});
