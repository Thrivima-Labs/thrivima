import { describe, expect, it } from "vitest";
import { selectionOf } from "./constraints";
import { paletteFor, selectionShape, type PaletteEntry } from "./palette";
import type { Sketch } from "./sketchModel";

// Two slanted lines that meet at an angle, one parallel to the first, two circles, an arc and a lone point.
const base = (): Sketch => ({
  points: [
    { id: "p1", x: 0, y: 0 },
    { id: "p2", x: 10, y: 1 },
    { id: "p3", x: 0, y: 5 },
    { id: "p4", x: 10, y: 15 },
    { id: "p5", x: 0, y: 20 },
    { id: "p6", x: 10, y: 21 },
    { id: "p7", x: 40, y: 0 },
    { id: "p8", x: 60, y: 0 },
    { id: "p9", x: 80, y: 0 },
    { id: "p10", x: 85, y: 0 },
    { id: "p11", x: 80, y: 5 },
    { id: "p12", x: 30, y: 30 },
    { id: "p13", x: -20, y: 30 },
  ],
  entities: [
    { type: "line", id: "l1", p1: "p1", p2: "p2" },
    { type: "line", id: "l2", p1: "p3", p2: "p4" },
    { type: "line", id: "l3", p1: "p5", p2: "p6" },
    { type: "circle", id: "c1", center: "p7", r: 5 },
    { type: "circle", id: "c2", center: "p8", r: 3 },
    { type: "arc", id: "a1", center: "p9", start: "p10", end: "p11" },
  ],
  constraints: [],
});

/** "constraint:horizontal", "dimension:length", ... in order. */
const names = (entries: PaletteEntry[]) => entries.map((e) => (e.kind === "constraint" ? `constraint:${e.option.kind}` : `dimension:${e.dim ?? e.c.type}`));
const palette = (s: Sketch, ids: string[]) => names(paletteFor(s, selectionOf(s, ids)));

describe("constraint palette", () => {
  it("offers a line Horizontal, Vertical and Length", () => {
    expect(palette(base(), ["l1"])).toEqual(["constraint:horizontal", "constraint:vertical", "dimension:length"]);
  });

  it("offers two lines Parallel, Perpendicular, Angle and Equal", () => {
    expect(palette(base(), ["l1", "l2"])).toEqual(["constraint:parallel", "constraint:perpendicular", "dimension:angle", "constraint:equal"]);
  });

  it("has no angle for parallel lines", () => {
    expect(palette(base(), ["l1", "l3"])).not.toContain("dimension:angle");
  });

  it("offers a circle or an arc Radius and Diameter", () => {
    expect(palette(base(), ["c1"])).toEqual(["dimension:radius", "dimension:diameter"]);
    expect(palette(base(), ["a1"])).toEqual(["dimension:radius", "dimension:diameter"]);
  });

  it("offers two circles Equal, Concentric and Tangent", () => {
    expect(palette(base(), ["c1", "c2"])).toEqual(["constraint:equal", "constraint:concentric", "constraint:tangent"]);
  });

  it("offers a point and a line Point on line and Midpoint", () => {
    const p = paletteFor(base(), selectionOf(base(), ["p12", "l1"]));
    expect(names(p)).toEqual(["constraint:on-curve", "constraint:midpoint"]);
    // "On curve" on a line makes a point-on-line constraint.
    expect(p[0].kind === "constraint" && p[0].option.make()).toEqual([{ type: "point_on_line", p: "p12", line: "l1" }]);
  });

  it("offers a line and a circle Tangent", () => {
    expect(palette(base(), ["l1", "c1"])).toEqual(["constraint:tangent"]);
  });

  it("offers two points and a line Symmetric", () => {
    expect(palette(base(), ["p12", "p13", "l2"])).toEqual(["constraint:symmetric"]);
  });

  it("leaves out what the selection already has", () => {
    const s = base();
    s.constraints.push({ type: "horizontal", line: "l1" }, { type: "length", line: "l1", d: 10 });
    // Already horizontal, so not vertical either; the length is set.
    expect(palette(s, ["l1"])).toEqual([]);
    s.constraints.push({ type: "diameter", circle: "c1", d: 10 });
    // A diameter sizes the circle: no radius on top of it.
    expect(palette(s, ["c1"])).toEqual([]);
  });

  it("falls back to every constraint that applies, and the inferred dimension, for other selections", () => {
    // Two points: Coincident, Horizontal, Vertical, Fix, and the distance between them.
    const p = paletteFor(base(), selectionOf(base(), ["p12", "p13"]));
    expect(names(p).slice(0, 4)).toEqual(["constraint:coincident", "constraint:horizontal", "constraint:vertical", "constraint:fix"]);
    const dim = p[4];
    expect(dim.kind === "dimension" && dim.dim === null && dim.label).toBe("Distance");
  });

  it("names the selection's shape", () => {
    const s = base();
    expect(selectionShape(selectionOf(s, ["l1"]))).toBe("line");
    expect(selectionShape(selectionOf(s, ["l1", "l2", "l3"]))).toBe("other");
    expect(selectionShape(selectionOf(s, ["c1", "a1"]))).toBe("two-rounds");
  });
});
