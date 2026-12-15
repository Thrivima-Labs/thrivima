import { describe, expect, it } from "vitest";
import { drawLine, spot } from "../draw";
import { emptySketch, type Sketch } from "../sketchModel";
import { annotationSketch, finishEdit, hiddenIds, patternsOf, visibleSketch, withMeta } from "./meta";
import { slot, tangentArc } from "./shapes";

const ok = <T extends object>(r: T | { error: string }): T => {
  if ("error" in r) throw new Error(r.error);
  return r;
};

describe("sketch metadata", () => {
  it("hidden helpers are neither drawn nor annotated, but their dimensions are", () => {
    const s = ok(slot(emptySketch(), spot(0, 0), spot(40, 15), 10, { lockWidth: true })).sketch;
    const hidden = hiddenIds(s);
    expect(hidden.size).toBe(2);
    const v = visibleSketch(s);
    expect(v.entities.some((e) => hidden.has(e.id))).toBe(false);
    // Constraints keep their indices: the annotations and the solver's `unsatisfied` refer to them.
    const a = annotationSketch(s);
    expect(a.constraints).toHaveLength(s.constraints.length);
    // The width (a distance between points) still shows; the chords' constraints show as Tangent.
    expect(a.constraints.some((c) => c.type === "distance")).toBe(true);
    expect(a.constraints.filter((c) => c.type === "tangent")).toHaveLength(2);
    expect(a.constraints.some((c) => c.type === "point_on_line")).toBe(false);
  });

  it("show construction off hides construction and keeps the points other curves use", () => {
    const s = drawLine(drawLine(emptySketch(), spot(0, 0), spot(10, 0)).sketch, { id: "p2", x: 10, y: 0 }, spot(10, 10)).sketch;
    const v = visibleSketch(s, new Set(["l1"]));
    expect(v.entities.map((e) => e.id)).toEqual(["l2"]);
    expect(v.points.map((p) => p.id)).toEqual(["p1", "p2", "p3"]);
  });

  it("finishEdit: metadata survives code that rebuilds the sketch, helpers go with their owners", () => {
    const base = drawLine(emptySketch(), spot(0, 0), spot(20, 0), { infer: false }).sketch;
    const s = ok(tangentArc(base, "p2", [30, 10])).sketch;
    const arc = s.entities.find((e) => e.type === "arc")!;
    // An edit that knows nothing of helpers: it rebuilds the object without them.
    const rebuilt: Sketch = { points: s.points, entities: s.entities, constraints: s.constraints };
    const kept = finishEdit(s, rebuilt, []);
    expect(hiddenIds(kept.sketch).size).toBe(1);
    expect(kept.construction).toEqual([...hiddenIds(s)]);
    // Deleting the arc takes its helper (and the centre point only the helper used) with it.
    const noArc: Sketch = { ...rebuilt, entities: s.entities.filter((e) => e.id !== arc.id) };
    const gone = finishEdit(s, noArc, []);
    expect(hiddenIds(gone.sketch).size).toBe(0);
    expect(gone.sketch.entities.map((e) => e.id)).toEqual(["l1"]);
    expect(gone.sketch.points.map((p) => p.id).sort()).toEqual(["p1", "p2", "p3"].filter((id) => gone.sketch.points.some((q) => q.id === id)));
    expect(gone.sketch.constraints.every((c) => !JSON.stringify(c).includes('"h'))).toBe(true);
  });

  it("finishEdit: construction mode makes new entities construction; plain sketches stay plain", () => {
    const a = drawLine(emptySketch(), spot(0, 0), spot(10, 0)).sketch;
    const b = drawLine(a, spot(0, 5), spot(10, 5)).sketch;
    expect(finishEdit(a, b, [], { constructionMode: true }).construction).toEqual(["l2"]);
    const plain = finishEdit(a, b, []);
    expect(plain.sketch).toBe(b);
    expect(Object.keys(withMeta(b, { helpers: [] }))).toContain("helpers");
    expect(patternsOf(b)).toEqual([]);
  });
});
