import { beforeAll, describe, expect, it } from "vitest";
import { emptySketch, type Sketch } from "../sketchModel";
import { importSvg } from "./svgImport";
import { hiddenIds } from "./meta";
import { danglingRefs, loadSolver, regions, solve } from "./testSolver";

beforeAll(loadSolver);

const ok = (r: ReturnType<typeof importSvg>) => {
  if (!r.ok) throw new Error(r.error);
  return r;
};
function settled(s: Sketch) {
  expect(danglingRefs(s)).toEqual([]);
  const r = solve(s);
  expect(r.status).not.toBe("redundant");
  expect(r.status).not.toBe("conflicting");
  expect(r.dof).toBe(0);
  return r;
}
const areas = (s: Sketch) => (regions(s, [...hiddenIds(s)]) as { area: number }[]).map((r) => r.area).sort((a, b) => b - a);

describe("SVG import", () => {
  it("a 40×20 mm rounded rect (rx 5) with a Ø10 hole: true arcs and a circle, pinned, the right areas", () => {
    const svg = `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="40mm" height="20mm" viewBox="0 0 40 20">
      <!-- a plate --><rect x="0" y="0" width="40" height="20" rx="5"/><circle cx="20" cy="10" r="5"/></svg>`;
    const r = ok(importSvg(emptySketch(), svg, { at: [0, 0] }));
    expect(r.report.entities).toEqual({ line: 4, arc: 4, circle: 1 });
    expect(r.report.scale).toBeCloseTo(1, 12);
    expect(r.report.size).toEqual([40, 20]);
    settled(r.sketch);
    const a = areas(r.sketch);
    expect(a[0]).toBeCloseTo(40 * 20 - (4 - Math.PI) * 25 - Math.PI * 25, 4);
  });
  it("y is flipped and px are 25.4/96 mm without units; groups' transforms compose", () => {
    const svg = `<svg viewBox="0 0 96 96"><g transform="translate(10,0)"><g transform="scale(2)"><line x1="0" y1="0" x2="0" y2="10"/></g></g></svg>`;
    const r = ok(importSvg(emptySketch(), svg, { anchor: "bottom_left" }));
    const ys = r.sketch.points.map((p) => p.y).sort((a, b) => a - b);
    expect(ys[1] - ys[0]).toBeCloseTo(20 * (25.4 / 96), 9);
    expect(r.report.entities).toEqual({ line: 1 });
  });
  it("cubic and quadratic Béziers become exact control-point splines; S and T reflect their control points", () => {
    const svg = `<svg width="100mm" viewBox="0 0 100 100"><path d="M0 0 C 10 20 30 20 40 0 S 70 -20 80 0 Q 90 10 100 0 T 120 0"/></svg>`;
    const r = ok(importSvg(emptySketch(), svg, { anchor: "bottom_left", pin: false }));
    expect(r.report.entities).toEqual({ spline: 4 });
    const sp = r.sketch.entities.filter((e) => e.type === "spline");
    expect(sp.map((e) => e.type === "spline" && e.degree)).toEqual([3, 3, 2, 2]);
    // The S piece's first control point is the C piece's second, reflected: (50, -20) in SVG, (50, 20) flipped.
    const P = new Map(r.sketch.points.map((p) => [p.id, p]));
    const s2 = sp[1];
    const c1 = s2.type === "spline" ? P.get(s2.points[1])! : null;
    expect([c1!.x, c1!.y].map((v) => +v.toFixed(9))).toEqual([50, 20 + 20]);
  });
  it("an arc under a skew becomes Bézier pieces, and the deviation is reported", () => {
    const svg = `<svg width="50mm" viewBox="0 0 50 50"><path transform="skewX(20)" d="M 10 25 A 15 15 0 0 1 40 25"/></svg>`;
    const r = ok(importSvg(emptySketch(), svg));
    expect(r.report.entities.spline).toBe(2);
    expect(r.report.arcDeviation).toBeGreaterThan(0);
    expect(r.report.arcDeviation).toBeLessThan(0.01);
  });
  it("fits a width, skips text and hidden groups, refuses a file with nothing to draw", () => {
    const svg = `<svg viewBox="0 0 10 10"><text x="0" y="5">hi</text><g style="display:none"><rect width="5" height="5"/></g><polygon points="0,0 10,0 5,8"/></svg>`;
    const r = ok(importSvg(emptySketch(), svg, { width: 30 }));
    expect(r.report.skipped).toEqual({ text: 1 });
    expect(r.report.entities).toEqual({ line: 3 });
    expect(r.report.size[0]).toBeCloseTo(30, 9);
    settled(r.sketch);
    expect(importSvg(emptySketch(), "<svg><text>x</text></svg>")).toMatchObject({ ok: false, error: expect.stringMatching(/no geometry.*1 text/) });
    expect(importSvg(emptySketch(), "hello")).toMatchObject({ ok: false });
  });
});
