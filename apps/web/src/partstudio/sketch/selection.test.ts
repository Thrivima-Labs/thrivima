import { describe, expect, it } from "vitest";
import { REF_X } from "./refs";
import { chainOf, selectionSummary } from "./selection";
import type { Sketch } from "./sketchModel";

/** A rectangle (four lines sharing corners), a circle, and a slot-like pair: a line and an arc joined by a coincidence. */
const sk = (): Sketch => ({
  points: [
    { id: "a", x: 0, y: 0 }, { id: "b", x: 10, y: 0 }, { id: "c", x: 10, y: 5 }, { id: "d", x: 0, y: 5 },
    { id: "o", x: 30, y: 0 },
    { id: "s1", x: 50, y: 0 }, { id: "s2", x: 60, y: 0 }, { id: "s2b", x: 60, y: 0 }, { id: "s3", x: 50, y: 0.0001 }, { id: "m", x: 55, y: 0 },
  ],
  entities: [
    { type: "line", id: "l1", p1: "a", p2: "b" },
    { type: "line", id: "l2", p1: "b", p2: "c" },
    { type: "line", id: "l3", p1: "c", p2: "d" },
    { type: "line", id: "l4", p1: "d", p2: "a" },
    { type: "circle", id: "k", center: "o", r: 4 },
    { type: "line", id: "sl", p1: "s1", p2: "s2" },
    { type: "arc", id: "sa", center: "m", start: "s2b", end: "s3" },
  ],
  constraints: [{ type: "coincident", a: "s2", b: "s2b" }],
});

describe("chainOf", () => {
  it("a rectangle's side takes all four sides", () => {
    expect(chainOf(sk(), "l3").sort()).toEqual(["l1", "l2", "l3", "l4"]);
  });
  it("a circle is a chain of its own", () => {
    expect(chainOf(sk(), "k")).toEqual(["k"]);
  });
  it("coincident ends join, a shared centre does not", () => {
    expect(chainOf(sk(), "sa").sort()).toEqual(["sa", "sl"]);
  });
  it("does not walk through skipped curves: Offset's hidden helpers to its copy (2d-c-11)", () => {
    const s = sk();
    // An offset copy of l1, joined to the rectangle only by two helper lines from its corners.
    s.points.push({ id: "a2", x: 0, y: -2 }, { id: "b2", x: 10, y: -2 });
    s.entities.push({ type: "line", id: "copy", p1: "a2", p2: "b2" }, { type: "line", id: "h1", p1: "a", p2: "a2" }, { type: "line", id: "h2", p1: "b", p2: "b2" });
    expect(chainOf(s, "l3")).toContain("copy");
    expect(chainOf(s, "l3", new Set(["h1", "h2"])).sort()).toEqual(["l1", "l2", "l3", "l4"]);
    expect(chainOf(s, "copy", new Set(["h1", "h2"]))).toEqual(["copy"]);
  });
});

describe("selectionSummary", () => {
  it("counts by kind, in words", () => {
    expect(selectionSummary(sk(), new Set(["l1", "l2", "k", "a"]))).toBe("4 selected: 2 lines, 1 circle, 1 point");
    expect(selectionSummary(sk(), new Set([REF_X]))).toBe("1 selected: the X axis");
    expect(selectionSummary(sk(), new Set())).toBeNull();
  });
});
