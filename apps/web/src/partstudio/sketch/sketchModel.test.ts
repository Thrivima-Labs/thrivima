import { describe, expect, it } from "vitest";
import { applyExpressions, asSketch, emptySketch, pruneConstraints } from "./sketchModel";

describe("asSketch", () => {
  it("fills missing points, entities and constraints so callers can map them", () => {
    expect(asSketch(undefined)).toEqual(emptySketch());
    expect(asSketch({ points: [{ id: "h", x: 0, y: 0 }] })).toEqual({
      points: [{ id: "h", x: 0, y: 0 }],
      entities: [],
      constraints: [],
    });
  });
});

describe("applyExpressions", () => {
  it("does not throw when constraints is missing, which older or AI sketches omit", () => {
    const raw = { points: [{ id: "p1", x: 0, y: 0 }], entities: [] } as never;
    expect(() => applyExpressions(raw, () => 1)).not.toThrow();
    expect(applyExpressions(raw, () => 1).constraints).toEqual([]);
  });

  it("returns the same object when every dimension already matches", () => {
    const s = emptySketch();
    expect(applyExpressions(s, () => 1)).toBe(s);
  });
});

describe("pruneConstraints", () => {
  it("treats a missing constraints array as empty", () => {
    const raw = { points: [{ id: "p1", x: 0, y: 0 }], entities: [] } as never;
    expect(pruneConstraints(raw).constraints).toEqual([]);
  });
});
