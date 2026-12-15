/** Arc to circle (fix/book-blend): an arc from a point, tangent to a circle, through the real solver. */
import { initSync } from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { arcToCircle, arcToCircleGeometry } from "./arcToCircle";
import { pointMap, type Sketch } from "./sketchModel";
import { solveSketch } from "./solve";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

type P = [number, number];
const d = (a: P, b: P) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const ring = (): Sketch => ({
  points: [{ id: "o", x: 0, y: 0 }, { id: "q", x: 30, y: 30 }],
  entities: [{ type: "circle", id: "k", center: "o", r: 10 }],
  constraints: [{ type: "fix", p: "o", x: 0, y: 0 }, { type: "radius", circle: "k", r: 10 }, { type: "fix", p: "q", x: 30, y: 30 }],
});

describe("arcToCircleGeometry", () => {
  it("without a radius: touches where the pointer points, through the point", () => {
    const g = arcToCircleGeometry(ring(), [30, 30], "k", [14, 0]);
    expect("error" in g).toBe(false);
    if ("error" in g) return;
    expect(g.t[0]).toBeCloseTo(10, 9);
    expect(g.t[1]).toBeCloseTo(0, 9);
    // Centre on the x axis, as far from (30, 30) as from the touch point: (42.5, 0), R 32.5.
    expect(g.c[0]).toBeCloseTo(42.5, 9);
    expect(g.r).toBeCloseTo(32.5, 9);
  });

  it("with a radius: every fit touches the circle, the one nearest the pointer wins", () => {
    for (const guess of [[20, 5], [5, 20], [-5, 5], [25, -10]] as P[]) {
      const g = arcToCircleGeometry(ring(), [30, 30], "k", guess, 20);
      expect("error" in g).toBe(false);
      if ("error" in g) continue;
      expect(d(g.t, [0, 0])).toBeCloseTo(10, 9);
      expect(d(g.t, g.c)).toBeCloseTo(20, 9);
      expect(d([30, 30], g.c)).toBeCloseTo(20, 9);
      // Tangent: the centres and the touch point are in line.
      const u: P = [g.c[0] - 0, g.c[1] - 0], v: P = [g.t[0], g.t[1]];
      expect(Math.abs(u[0] * v[1] - u[1] * v[0])).toBeLessThan(1e-6);
    }
  });

  it("a radius too small to reach says so", () => {
    const g = arcToCircleGeometry(ring(), [30, 30], "k", [20, 5], 5);
    expect("error" in g && g.error).toMatch(/No arc of radius 5/);
  });
});

describe("arcToCircle", () => {
  it("joins the point to the circle, tangent, and solves in place with its radius", () => {
    const r = arcToCircle(ring(), { id: "q", at: [30, 30] }, "k", [20, 5], { radius: 20 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const a = r.sketch.entities.find((e) => e.id === r.arc)!;
    expect(a.type).toBe("arc");
    if (a.type !== "arc") return;
    expect([a.start, a.end]).toContain("q");
    const solved = solveSketch(r.sketch);
    expect(solved.status).not.toBe("conflicting");
    const S = solved.sketch ?? r.sketch;
    const P0 = pointMap(S);
    const at = (id: string): P => [P0.get(id)!.x, P0.get(id)!.y];
    const t = a.start === "q" ? a.end : a.start;
    expect(d(at(t), r.fit.t)).toBeLessThan(1e-6);
    expect(d(at(a.center), at(t))).toBeCloseTo(20, 6);
  });

  it("with Trim to blend, two arcs into one boss trim it once both ends are tied in", () => {
    const s0: Sketch = { ...ring(), points: [...ring().points, { id: "q2", x: 30, y: -30 }], entities: [...ring().entities, { type: "line", id: "edge", p1: "q", p2: "q2" }] };
    const a = arcToCircle(s0, { id: "q", at: [30, 30] }, "k", [5, 20], { radius: 30, trim: true });
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    expect(a.sketch.entities.find((e) => e.id === "k")!.type).toBe("circle");
    const b = arcToCircle(a.sketch, { id: "q2", at: [30, -30] }, "k", [5, -20], { radius: 30, trim: true });
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    expect(b.sketch.entities.find((e) => e.id === "k")!.type).toBe("arc");
  });
});
