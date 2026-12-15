import { initSync } from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { drawArc, drawLine, spot } from "./draw";
import type { Sketch } from "./sketchModel";
import { solveSketch } from "./solve";
import { looseEnds, tieLooseEnds } from "./tools/modify2";
import { mergePoint, pointNear, weldNewPoints } from "./weld";
import { REF_ORIGIN } from "./refs";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

const empty: Sketch = { points: [], entities: [], constraints: [] };

describe("weldNewPoints", () => {
  it("a line typed to an arc's end, a hair away, joins it instead of leaving a gap", () => {
    const arc = drawArc(empty, spot(0, 0), spot(10, 0), spot(0, 10));
    const end = arc.points.find((p) => Math.hypot(p.x, p.y - 10) < 1e-9)!;
    const line = drawLine(arc, spot(0.00002, 10.00001), spot(-20, 10)).sketch;
    const w = weldNewPoints(arc, line);
    expect(w.welded).toBe(1);
    const l = w.sketch.entities.find((e) => e.type === "line")!;
    expect(l.type === "line" && l.p1).toBe(end.id);
    expect(looseEnds(w.sketch).map((x) => x.point)).not.toContain(end.id);
  });
  it("points further than the tolerance, and a line's own two ends, stay apart", () => {
    const a = drawLine(empty, spot(0, 0), spot(10, 0)).sketch;
    const far = drawLine(a, spot(10.01, 0), spot(20, 0)).sketch;
    expect(weldNewPoints(a, far).welded).toBe(0);
    // A new zero-length line can't fold onto one existing point.
    const tiny = drawLine(a, spot(0, 0.0001), spot(0.0001, 0)).sketch;
    expect(weldNewPoints(a, tiny).welded).toBe(1);
  });
  it("mergePoint moves constraints and drops a coincidence with itself", () => {
    const s: Sketch = { points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 0, y: 0 }], entities: [], constraints: [{ type: "coincident", a: "a", b: "b" }, { type: "fix", p: "b", x: 0, y: 0 }] };
    expect(mergePoint(s, "b", "a")).toEqual({ points: [{ id: "a", x: 0, y: 0 }], entities: [], constraints: [{ type: "fix", p: "a", x: 0, y: 0 }] });
  });
});

describe("pointNear", () => {
  it("a typed spot on an existing point means that point (not the origin), a solved arc's hair-off end included", () => {
    const s = drawLine(empty, spot(10, 20), spot(60, 20)).sketch;
    const start = s.points.find((q) => q.x === 10)!.id;
    expect(pointNear(s, [10, 20])).toBe(start);
    expect(pointNear(s, [10 + 2e-5, 20 - 1e-5])).toBe(start);
    expect(pointNear(s, [10.01, 20])).toBeNull();
    const withOrigin: Sketch = { ...s, points: [{ id: REF_ORIGIN, x: 0, y: 0 }, ...s.points] };
    expect(pointNear(withOrigin, [0, 0])).toBeNull();
  });
});

describe("tieLooseEnds with the solver", () => {
  it("joins ends pinned a hair apart (merging away the second pin) and leaves no loose end", () => {
    // Two lines whose meeting ends are both fixed, 0.00003 mm apart: a coincidence alone conflicts.
    const s: Sketch = {
      points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 10, y: 0 }, { id: "c", x: 10.00003, y: 0 }, { id: "d", x: 10, y: 10 }],
      entities: [{ type: "line", id: "l1", p1: "a", p2: "b" }, { type: "line", id: "l2", p1: "c", p2: "d" }],
      constraints: [{ type: "fix", p: "b", x: 10, y: 0 }, { type: "fix", p: "c", x: 10.00003, y: 0 }],
    };
    const r = tieLooseEnds(s, [], 0.05, solveSketch);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(solveSketch(r.sketch).status).not.toBe("conflicting");
    expect(r.measured?.tied).toBe(2);
    expect(looseEnds(r.sketch).length).toBe(2); // the outer ends a and d only
  });
});

describe("weldNewPoints leaves alone what something else holds", () => {
  it("a trimmed arc's new end held on a line is not folded onto that line's typed end (2D-50)", () => {
    const before: Sketch = {
      points: [
        { id: "c", x: 0, y: 0 },
        { id: "a1", x: 31.2249, y: 25 },
        { id: "a2", x: 90, y: 25 },
        { id: "s", x: 40, y: 0 },
        { id: "e", x: 0, y: 40 },
      ],
      entities: [
        { type: "line", id: "l1", p1: "a1", p2: "a2" },
        { type: "arc", id: "h", center: "c", start: "s", end: "e" },
      ],
      constraints: [],
    };
    // Trim gave the arc a new end 9e-5 from a1, on l1.
    const after: Sketch = {
      ...before,
      points: [...before.points, { id: "n", x: 31.22499, y: 25 }],
      entities: [before.entities[0], { type: "arc", id: "h", center: "c", start: "n", end: "e" }],
      constraints: [{ type: "point_on_line", p: "n", line: "l1" }],
    };
    expect(weldNewPoints(before, after).welded).toBe(0);
  });
});
