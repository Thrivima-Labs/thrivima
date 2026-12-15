/**
 * The drawing readout and typed shapes (UX-E), and the shapes the tools make:
 * what the readout shows for a shape in progress, and that typed values make
 * exactly that shape with driving dimensions.
 */
import { describe, expect, it } from "vitest";
import { angleOf, drawLine, drawRect, lineEnd, rectCorner, spot, sweepOf } from "./draw";
import { orthoWord } from "./Hud";
import { infer } from "./inference";
import { splitCoord } from "./coordInput";
import { pointRole, readout, tempDimensions, typedKeys, typedPointer, typedShape, type HudKey } from "./readout";
import { toolDef } from "./tools";
import { emptySketch, measure, pointMap, type SConstraint, type Sketch } from "./sketchModel";

const lengths = (s: Sketch) => s.constraints.filter((c): c is Extract<SConstraint, { type: "length" }> => c.type === "length");

describe("the drawing readout", () => {
  it("shows a rectangle's width and height from its first corner to the pointer", () => {
    const f = readout("rect", [spot(10, 10)], [90, -40]);
    expect(f.map((x) => [x.key, x.short, x.unit, x.value])).toEqual([
      ["width", "W", "mm", 80],
      ["height", "H", "mm", 50],
    ]);
  });

  it("shows a line's length and its angle counter-clockwise from +x", () => {
    const f = readout("line", [spot(0, 0)], [0, 30]);
    expect(f.map((x) => [x.key, Math.round(x.value * 1000) / 1000])).toEqual([
      ["length", 30],
      ["angle", 90],
    ]);
  });

  it("shows a circle's diameter, and an arc's radius then its sweep", () => {
    expect(readout("circle", [spot(0, 0)], [3, 4])[0]).toMatchObject({ key: "diameter", short: "⌀", value: 10 });
    expect(readout("arc", [spot(0, 0)], [0, 5])[0]).toMatchObject({ key: "radius", value: 5 });
    const arc = readout("arc", [spot(0, 0), spot(5, 0)], [0, 5]);
    expect(arc.map((x) => x.key)).toEqual(["radius", "sweep"]);
    expect(arc[1].value).toBeCloseTo(90);
  });

  it("before the first click (and for points) it reads the pointer's X and Y; tools with no size show nothing", () => {
    expect(readout("rect", [], [1, 2]).map((f) => [f.key, f.value])).toEqual([["x", 1], ["y", 2]]);
    expect(readout("point", [spot(0, 0)], [1, 1]).map((f) => f.key)).toEqual(["x", "y"]);
    expect(readout("select", [spot(0, 0)], [1, 1])).toEqual([]);
  });

  it("draws faint dimensions of what typing would lock", () => {
    const t = tempDimensions("rect", [spot(0, 0)], [80, 50]);
    expect(t?.constraints.map((c) => c.type)).toEqual(["length", "length"]);
    expect(t && t.constraints.map((c) => Math.round(measure(t.sketch, c)))).toEqual([80, 50]);
    expect(tempDimensions("circle", [spot(0, 0)], [10, 0])?.constraints[0].type).toBe("diameter");
    expect(tempDimensions("line", [spot(0, 0)], [0, 0])).toBeNull();
  });
});

describe("typed shapes", () => {
  it("80, Tab, 50 makes an 80 x 50 rectangle on the pointer's side with two driving dimensions", () => {
    const r = typedShape("rect", emptySketch(), [spot(0, 0)], [-10, 10], spot(0, 0), { width: 80, height: 50 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const xs = r.sketch.points.map((p) => p.x), ys = r.sketch.points.map((p) => p.y);
    expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]).toEqual([-80, 0, 0, 50]);
    expect(lengths(r.sketch).map((c) => c.d).sort()).toEqual([50, 80]);
    expect(r.sketch.constraints.filter((c) => c.type === "horizontal" || c.type === "vertical")).toHaveLength(4);
  });

  it("2d-d-11: from a typed corner the sizes go +X/+Y whatever the pointer; a negative size goes the other way", () => {
    const box = (r: ReturnType<typeof typedShape>) => {
      if (!r.ok) throw new Error(r.error);
      const xs = r.sketch.points.map((p) => p.x), ys = r.sketch.points.map((p) => p.y);
      return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    };
    const corner = { ...spot(12.5, -35), typed: true };
    expect(box(typedShape("rect", emptySketch(), [], [-50, -80], corner, { width: 12.5, height: 35 }))).toEqual([12.5, 25, -35, 0]);
    expect(box(typedShape("rect", emptySketch(), [], [50, 80], corner, { width: -12.5, height: 35 }))).toEqual([0, 12.5, -35, 0]);
    // A clicked corner still takes the pointer's side for a positive size; the dimension is the size.
    const r = typedShape("rect", emptySketch(), [spot(0, 0)], [-10, -10], spot(0, 0), { width: -80, height: 50 });
    expect(box(r)).toEqual([-80, 0, -50, 0]);
    expect(r.ok && lengths(r.sketch).map((c) => c.d).sort()).toEqual([50, 80]);
  });

  it("a width alone follows the pointer for the height, which stays free", () => {
    const r = typedShape("rect", emptySketch(), [spot(0, 0)], [30, 20], spot(0, 0), { width: 40 });
    expect(r.ok && lengths(r.sketch).map((c) => c.d)).toEqual([40]);
    expect(r.ok && Math.max(...r.sketch.points.map((p) => p.y))).toBe(20);
  });

  it("refuses a zero size with the field to fix", () => {
    expect(typedShape("rect", emptySketch(), [spot(0, 0)], [5, 5], spot(0, 0), { width: 0 })).toMatchObject({ ok: false, key: "width" });
    expect(typedShape("circle", emptySketch(), [spot(0, 0)], [0, 0], spot(0, 0), {})).toMatchObject({ ok: false, key: "diameter" });
  });

  it("a typed line keeps its angle exactly and goes on as a chain", () => {
    const r = typedShape("line", emptySketch(), [spot(0, 0)], [10, 10], spot(0, 0), { length: 20, angle: 30 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const P = pointMap(r.sketch);
    const end = P.get(r.chain!.end.id!)!;
    expect(end.x).toBeCloseTo(20 * Math.cos(Math.PI / 6));
    expect(end.y).toBeCloseTo(10);
    expect(r.sketch.constraints.some((c) => c.type === "horizontal" || c.type === "vertical")).toBe(false);
    expect(lengths(r.sketch).map((c) => c.d)).toEqual([20]);
    expect(r.chain!.start.id).toBe(r.sketch.points[0].id);
    // The typed angle is a driving dimension too, to the X axis (reference geometry).
    expect(r.sketch.constraints).toContainEqual({ type: "angle", a: "ref-x", b: r.sketch.entities[0].id, deg: 30 });
  });

  it("a typed level line gets its horizontal constraint", () => {
    const r = typedShape("line", emptySketch(), [spot(0, 0)], [10, 10], spot(0, 0), { length: 20, angle: 180 });
    expect(r.ok && r.sketch.constraints.some((c) => c.type === "horizontal")).toBe(true);
  });

  it("a typed diameter makes a circle with its diameter dimension", () => {
    const r = typedShape("circle", emptySketch(), [spot(1, 1)], [9, 9], spot(0, 0), { diameter: 12 });
    expect(r.ok && r.sketch.entities[0]).toMatchObject({ type: "circle", r: 6 });
    expect(r.ok && r.sketch.constraints).toEqual([{ type: "diameter", circle: r.ok ? r.sketch.entities[0].id : "", d: 12 }]);
  });

  it("the rubber band shows the typed size", () => {
    expect(typedPointer("rect", [spot(0, 0)], [-1, -1], spot(0, 0), { width: 80, height: 50 })).toEqual([-80, -50]);
    const p = typedPointer("circle", [spot(0, 0)], [0, 2], spot(0, 0), { diameter: 10 })!;
    expect(p[0]).toBeCloseTo(0);
    expect(p[1]).toBeCloseTo(5);
  });
});

describe("tool shapes", () => {
  it("a rectangle's first edge is its width and its second its height", () => {
    const s = drawRect(emptySketch(), spot(0, 0), spot(30, 20), { width: 30, height: 20 });
    const [w, h] = lengths(s);
    expect([Math.round(measure(s, w)), Math.round(measure(s, h))]).toEqual([30, 20]);
  });

  it("a line close to level is made level; an existing point is reused", () => {
    const a = drawLine(emptySketch(), spot(0, 0), spot(10, 0.2));
    expect(a.sketch.constraints).toEqual([{ type: "horizontal", line: a.line }]);
    const b = drawLine(a.sketch, { id: a.end, x: 10, y: 0.2 }, spot(10, 20));
    expect(b.start).toBe(a.end);
    expect(b.sketch.points).toHaveLength(3);
  });

  it("the geometry helpers agree with each other", () => {
    expect(rectCorner([0, 0], null, 5, 3)).toEqual([5, 3]);
    expect(angleOf([0, 0], [-1, 0])).toBeCloseTo(180);
    expect(lineEnd([0, 0], 2, 90)[1]).toBeCloseTo(2);
    expect(sweepOf([0, 0], [1, 0], [0, -1])).toBeCloseTo(270);
  });
});

describe("inference in the shapes the tools make (main's 6e076dd, ported)", () => {
  it("a click snapped to the origin makes a point fixed there", () => {
    const inf = infer(emptySketch(), [0.3, -0.2], { snapRadius: 1 });
    expect(inf.snap?.kind).toBe("origin");
    const r = drawLine(emptySketch(), { id: null, x: inf.at[0], y: inf.at[1], snap: inf.snap! }, spot(20, 5));
    expect(r.sketch.points.find((p) => p.id === r.start)).toMatchObject({ x: 0, y: 0 });
    expect(r.sketch.constraints).toContainEqual({ type: "fix", p: r.start, x: 0, y: 0 });
  });

  it("a click snapped to a midpoint is tied to its line", () => {
    const a = drawLine(emptySketch(), spot(0, 0), spot(20, 0));
    const inf = infer(a.sketch, [10.2, 0.1], { snapRadius: 1 });
    expect(inf.snap).toMatchObject({ kind: "mid", midOf: a.line });
    const b = drawLine(a.sketch, { id: null, x: inf.at[0], y: inf.at[1], snap: inf.snap! }, spot(10, 15));
    expect(b.sketch.constraints).toContainEqual({ type: "midpoint", p: b.start, line: a.line });
  });

  it("an alignment snap lines the pointer up with the last click and draws its guide", () => {
    const inf = infer(emptySketch(), [30, 0.4 + 10], { from: [5, 10], snapRadius: 1 });
    expect(inf.at[1]).toBe(10);
    expect(inf.snap?.kind).toBe("horizontal");
    expect(inf.guides.length).toBeGreaterThan(0);
    expect(infer(emptySketch(), [30, 10.4], { from: [5, 10], snapRadius: 1, shift: true }).snap).toBeNull();
  });
});

describe("typing before the first click (sizes first, then where the shape starts)", () => {
  it("a rectangle takes width and height first, then X and Y; a point and an arc only X and Y", () => {
    expect(typedKeys("rect", 0)).toEqual(["width", "height", "x", "y"]);
    expect(typedKeys("line", 0)).toEqual(["length", "angle", "x", "y"]);
    expect(typedKeys("circle", 0)).toEqual(["diameter", "x", "y"]);
    expect(typedKeys("point", 0)).toEqual(["x", "y"]);
    expect(typedKeys("rect", 1)).toEqual(["width", "height"]);
  });

  it("reads the size from the start, then the pointer's X and Y", () => {
    const f = readout("rect", [], [30, 20], spot(0, 0));
    expect(f.map((x) => [x.key, x.value])).toEqual([["width", 30], ["height", 20], ["x", 30], ["y", 20]]);
  });

  // QA THR-003: the hint said "type X, Y" while Tab visits the sizes first, so 60 Tab 15 made a Ø60 circle at X = 15.
  it("the status hint names the typed fields in the order Tab visits them, and its comma form is a coordinate", () => {
    const word: Partial<Record<HudKey, string>> = { length: "length", angle: "angle", width: "width", height: "height", diameter: "diameter", x: "X, Y" };
    for (const t of ["line", "rect", "circle"] as const) {
      const hint = toolDef(t).hint;
      const typed = hint.slice(hint.indexOf("type "));
      const order = typedKeys(t, 0).filter((k) => k !== "y").map((k) => typed.indexOf(word[k]!));
      expect(order.every((i) => i >= 0), `${t}: ${hint}`).toBe(true);
      expect([...order].sort((a, b) => a - b), `${t}: ${hint}`).toEqual(order);
      expect(splitCoord("60, 15")).toMatchObject({ rel: false, polar: false, a: "60", b: "15" });
      expect(hint).toContain("60, 15");
    }
  });
});

describe("typed values beyond line, rectangle and circle", () => {
  it("an arc takes a typed radius once its centre is placed, places its start there, then takes its sweep", () => {
    expect(typedKeys("arc", 0)).toEqual(["x", "y"]);
    expect(typedKeys("arc", 1)).toEqual(["radius"]);
    expect(typedKeys("arc", 2)).toEqual(["sweep"]);
    const p = typedPointer("arc", [spot(0, 0)], [0, 3], spot(0, 0), { radius: 12 })!;
    expect(p[0]).toBeCloseTo(0);
    expect(p[1]).toBeCloseTo(12);
  });

  it("a level or upright line reads Horizontal or Vertical rather than its angle", () => {
    expect(orthoWord({ key: "angle", value: 180 })).toBe("Horizontal");
    expect(orthoWord({ key: "angle", value: 270.2 })).toBe("Vertical");
    expect(orthoWord({ key: "angle", value: 45 })).toBeNull();
    expect(orthoWord({ key: "length", value: 0 })).toBeNull();
  });
});

describe("typed fields say what they place (usability run: typed X/Y on an undocumented corner)", () => {
  it("names the point", () => {
    expect(pointRole("rect")).toBe("Corner");
    expect(pointRole("rect-center")).toBe("Centre");
    expect(pointRole("rect-center", 1)).toBe("Corner");
    expect(pointRole("circle")).toBe("Centre");
    expect(pointRole("line")).toBe("Start");
    expect(pointRole("point")).toBe("Point");
    expect(pointRole("trim")).toBe("");
  });
  it("labels the readout's fields with the point and the measure", () => {
    expect(readout("rect", [], [3, 4]).map((f) => f.label)).toEqual(["Corner X", "Corner Y"]);
    expect(readout("circle", [], [0, 0]).map((f) => f.label)).toEqual(["Centre X", "Centre Y"]);
    expect(readout("circle", [{ x: 0, y: 0 } as never], [5, 0]).map((f) => f.label)).toEqual(["Diameter ⌀"]);
  });
});
