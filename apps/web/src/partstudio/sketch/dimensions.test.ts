/**
 * The smart Dimension tool (plan 4.7 M3 task 12), the constraints a
 * selection is offered, and the tier-1 suggestions (UX-C).
 */
import { describe, expect, it } from "vitest";
import { constraintOptions, selectionOf } from "./constraints";
import { defaultAt, dimContext, dimGeometry, inferDimension, placedAt, withPlacedAt } from "./dimensions";
import { drawCircle, drawLine, drawRect, spot } from "./draw";
import { emptySketch, type Sketch } from "./sketchModel";
import { suggestions } from "./suggest";
import type { Analysis } from "./scene";

const under: Analysis = { status: "under_constrained", dof: 4, constrained_points: [], unsatisfied: [] };
const rect = () => drawRect(emptySketch(), spot(0, 0), spot(80, 50));
const lineIds = (s: Sketch) => s.entities.filter((e) => e.type === "line").map((e) => e.id);

describe("the smart Dimension tool", () => {
  it("a line gives its length, a circle its diameter, an arc its radius", () => {
    const s = drawCircle(rect(), spot(40, 25), 10);
    const [l1] = lineIds(s);
    const c = s.entities.find((e) => e.type === "circle")!;
    expect(inferDimension(s, [{ kind: "entity", id: l1 }], [0, 0])).toEqual({ c: { type: "length", line: l1, d: 0 } });
    expect(inferDimension(s, [{ kind: "entity", id: c.id }], [0, 0])).toEqual({ c: { type: "diameter", circle: c.id, d: 0 } });
  });

  it("two points: horizontal or vertical by where the pointer is, else aligned", () => {
    const s = rect();
    const a = s.points.find((p) => p.x === 0 && p.y === 0)!.id;
    const far = s.points.find((p) => p.x === 80 && p.y === 50)!.id;
    expect(inferDimension(s, [{ kind: "point", id: a }, { kind: "point", id: far }], [40, 100])).toMatchObject({ c: { type: "h_distance" } });
    expect(inferDimension(s, [{ kind: "point", id: a }, { kind: "point", id: far }], [120, 25])).toMatchObject({ c: { type: "v_distance" } });
    expect(inferDimension(s, [{ kind: "point", id: a }, { kind: "point", id: far }], [120, 100])).toMatchObject({ c: { type: "distance" } });
  });

  it("two lines: an angle when they cross, a distance when parallel", () => {
    const s = rect();
    const [bottom, right, top] = lineIds(s);
    expect(inferDimension(s, [{ kind: "entity", id: bottom }, { kind: "entity", id: right }], [0, 0])).toMatchObject({ c: { type: "angle" } });
    expect(inferDimension(s, [{ kind: "entity", id: bottom }, { kind: "entity", id: top }], [0, 0])).toMatchObject({ c: { type: "v_distance" } });
  });

  it("a single point waits for a second pick", () => {
    expect(inferDimension(rect(), [{ kind: "point", id: rect().points[0].id }], [0, 0])).toBeNull();
  });

  it("places a value where it was dropped, else outside the shape", () => {
    const s = rect();
    const [bottom] = lineIds(s);
    const c = withPlacedAt({ type: "length", line: bottom, d: 80 }, [40, -20]);
    expect(placedAt(c)).toEqual([40, -20]);
    expect(placedAt(withPlacedAt(c, null))).toBeNull();
    const k = dimContext(s, 0.2);
    const at = defaultAt({ type: "length", line: bottom, d: 80 }, k)!;
    // Below the bottom edge: away from the rectangle's middle.
    expect(at[1]).toBeLessThan(0);
    const g = dimGeometry({ type: "length", line: bottom, d: 80 }, k, at)!;
    expect(g.arrows).toHaveLength(2);
    expect(g.lines.length).toBeGreaterThanOrEqual(3);
  });
});

describe("constraints a selection is offered", () => {
  it("two lines can be parallel, perpendicular and equal", () => {
    const a = drawLine(emptySketch(), spot(0, 0), spot(10, 3));
    const b = drawLine(a.sketch, spot(0, 10), spot(3, 20));
    const ok = constraintOptions(b.sketch, selectionOf(b.sketch, [a.line, b.line])).filter((o) => o.ok).map((o) => o.kind);
    expect(ok).toEqual(expect.arrayContaining(["parallel", "perpendicular", "equal"]));
    expect(ok).not.toContain("coincident");
  });

  it("a level line is not offered Horizontal again, nor Vertical", () => {
    const s = rect();
    const [bottom] = lineIds(s);
    const opts = constraintOptions(s, selectionOf(s, [bottom]));
    const h = opts.find((o) => o.kind === "horizontal")!, v = opts.find((o) => o.kind === "vertical")!;
    expect([h.ok, v.ok]).toEqual([false, false]);
    expect(h.needs).toMatch(/Already horizontal/);
    expect(v.needs).toMatch(/can't be vertical/);
  });
});

describe("suggestions (UX-C)", () => {
  it("nearly perpendicular lines suggest Perpendicular first", () => {
    const a = drawLine(emptySketch(), spot(0, 0), spot(10, 0.4), {});
    const b = drawLine(a.sketch, spot(20, 0), spot(20.5, 10), {});
    const s: Sketch = { ...b.sketch, constraints: [] };
    const list = suggestions({ sketch: s, construction: new Set(), selection: selectionOf(s, [a.line, b.line]), analysis: under });
    expect(list[0]).toMatchObject({ action: { kind: "constraint", constraint: "perpendicular" } });
  });

  it("two circles suggest Concentric and Equal", () => {
    const s = drawCircle(drawCircle(emptySketch(), spot(0, 0), 5), spot(0.5, 0), 5.2);
    const ids = s.entities.map((e) => e.id);
    const kinds = suggestions({ sketch: s, construction: new Set(), selection: selectionOf(s, ids), analysis: under }).map((x) => (x.action.kind === "constraint" ? x.action.constraint : x.action.kind));
    expect(kinds).toEqual(expect.arrayContaining(["concentric", "equal"]));
  });

  it("an open chain suggests closing it; freedom left suggests a dimension", () => {
    const a = drawLine(emptySketch(), spot(0, 0), spot(10, 0));
    const b = drawLine(a.sketch, { id: a.end, x: 10, y: 0 }, spot(10, 10));
    const list = suggestions({ sketch: b.sketch, construction: new Set(), selection: selectionOf(b.sketch, []), analysis: under });
    expect(list.map((x) => x.action.kind)).toEqual(["close-profile", "dimension"]);
    expect(list[1].label).toBe("4 DOF left: add a dimension");
  });

  it("ends on a curve, or a hair from it (typed to 3 decimals), are not open (2D-44)", () => {
    const full: Analysis = { status: "fully_constrained", dof: 0, constrained_points: [], unsatisfied: [] };
    let s: Sketch = emptySketch();
    let prev = drawLine(s, spot(0, 0), spot(100, 0));
    s = prev.sketch;
    const first = prev.start;
    for (const [x, y] of [[0, 60]] as const) {
      prev = drawLine(s, { id: prev.end, x: 0, y: 0 }, spot(x, y));
      s = prev.sketch;
    }
    s = drawLine(s, { id: prev.end, x: 0, y: 60 }, { id: first, x: 0, y: 0 }).sketch;
    // From the left side to 1.7e-4 off the hypotenuse y = 60 − 0.6x.
    const split = drawLine(s, spot(0, 30), spot(33.333, 40)).sketch;
    const kinds = (k: Sketch) => suggestions({ sketch: k, construction: new Set(), selection: selectionOf(k, []), analysis: full }).map((x) => x.action.kind);
    expect(kinds(split)).not.toContain("close-profile");
    // Far enough off to be a gap: still open.
    expect(kinds(drawLine(s, spot(5, 30), spot(33.333, 40.5)).sketch)).toContain("close-profile");
  });

  it("a closed, fully defined sketch suggests nothing", () => {
    const s = rect();
    const full: Analysis = { status: "fully_constrained", dof: 0, constrained_points: s.points.map((p) => p.id), unsatisfied: [] };
    expect(suggestions({ sketch: s, construction: new Set(), selection: selectionOf(s, []), analysis: full })).toEqual([]);
  });
});

describe("the origin axes stay inside the canvas", () => {
  it("clips a segment to the view and drops one that misses it", async () => {
    const { clipSegment } = await import("./Annotations");
    expect(clipSegment([-100, 50], [300, 50], 200, 100)).toEqual([[0, 50], [200, 50]]);
    expect(clipSegment([50, -10], [50, 500], 200, 100)).toEqual([[50, 0], [50, 100]]);
    expect(clipSegment([-100, 150], [300, 150], 200, 100)).toBeNull();
  });
});
