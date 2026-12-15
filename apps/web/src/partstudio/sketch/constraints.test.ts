/** The Fix constraint on more than points (QA THR-016). */
import { describe, expect, it } from "vitest";
import { constraintOptions, selectionOf } from "./constraints";
import { drawCircle, drawLine, spot } from "./draw";
import { REF_X, withRefs } from "./refs";
import { emptySketch, type Sketch } from "./sketchModel";

const fixOf = (s: Sketch, ids: string[]) => constraintOptions(s, selectionOf(s, ids)).find((o) => o.kind === "fix")!;

describe("Fix", () => {
  const line = drawLine(emptySketch(), spot(0, 0), spot(30, 10), { infer: false });
  const withCircle = drawCircle(line.sketch, spot(50, 0), 5);
  const circle = withCircle.entities.at(-1)!;

  it("fixes a line by fixing both of its ends", () => {
    const o = fixOf(line.sketch, [line.line]);
    expect(o.ok).toBe(true);
    expect(o.make()).toEqual([
      { type: "fix", p: line.start, x: 0, y: 0 },
      { type: "fix", p: line.end, x: 30, y: 10 },
    ]);
  });

  it("fixes a circle's centre and says its size stays free", () => {
    const o = fixOf(withCircle, [circle.id]);
    expect(o.ok).toBe(true);
    expect(o.make()).toEqual([{ type: "fix", p: (circle as { center: string }).center, x: 50, y: 0 }]);
    expect(o.needs).toMatch(/size stays free/);
  });

  it("fixes points and entities together, once per point, and only points not fixed already", () => {
    const o = fixOf(line.sketch, [line.start, line.line]);
    expect(o.make().map((c) => (c as { p: string }).p)).toEqual([line.start, line.end]);
    const half: Sketch = { ...line.sketch, constraints: [...line.sketch.constraints, { type: "fix", p: line.start, x: 0, y: 0 }] };
    expect(fixOf(half, [line.line]).make()).toEqual([{ type: "fix", p: line.end, x: 30, y: 10 }]);
    const both: Sketch = { ...half, constraints: [...half.constraints, { type: "fix", p: line.end, x: 30, y: 10 }] };
    expect(fixOf(both, [line.line]).ok).toBe(false);
    expect(fixOf(both, [line.line]).needs).toMatch(/^Already/);
  });

  it("never fixes the axes, and says what it takes when nothing is selected", () => {
    const s = withRefs(line.sketch);
    expect(fixOf(s, [REF_X]).ok).toBe(false);
    expect(fixOf(s, [REF_X, line.line]).ok).toBe(false);
    const none = fixOf(line.sketch, []);
    expect(none.ok).toBe(false);
    expect(none.needs).toBe("Select points, lines, arcs, circles or curves");
  });
});
