/**
 * Round trips through the real gc-sketch solver (the gc-wasm build the app
 * ships): each operation's result must reference only what exists, solve
 * without conflicts and keep its geometry where the operation put it.
 */
import { initSync } from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { local } from "../../kernel/local";
import { constraintRefs, entityPoints, pointMap, type SConstraint, type Sketch, type SolveResult } from "./sketchModel";
import { cornerAt, filletArc, filletCorner, mirror, radiusTowards } from "./sketchOps";

// The tests run in Node, but the app's tsconfig is for the browser and has no
// Node types: load fs by a specifier TypeScript does not resolve.
const NODE_FS: string = "node:fs";

beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  // `pnpm wasm` builds the bindings (they are not committed); the type check needs them too.
  initSync({ module: fs.readFileSync(new URL("../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

const solve = (s: Sketch) => local.sketchSolve<SolveResult>(s);
const drag = (s: Sketch, p: string, x: number, y: number) => local.sketchDrag<SolveResult>(s, p, x, y, true);

/** Every constraint and entity names only points and entities the sketch has. */
function danglingRefs(s: Sketch): string[] {
  const alive = new Set([...s.points.map((p) => p.id), ...s.entities.map((e) => e.id)]);
  return [...s.entities.flatMap(entityPoints), ...s.constraints.flatMap(constraintRefs)].filter((r) => !alive.has(r));
}

const at = (s: Sketch, id: string) => {
  const p = pointMap(s).get(id);
  if (!p) throw new Error(`no point ${id}`);
  return [p.x, p.y] as [number, number];
};
const dist = (s: Sketch, a: string, b: string) => {
  const [p, q] = [at(s, a), at(s, b)];
  return Math.hypot(q[0] - p[0], q[1] - p[1]);
};

describe("constraintRefs", () => {
  it("lists references only, never a dimension's expression", () => {
    const c = { type: "length", line: "l1", d: 20, expr: "wall * 2" } as SConstraint;
    expect(constraintRefs(c)).toEqual(["l1"]);
    expect(constraintRefs({ type: "symmetric", a: "p1", b: "p2", line: "l3" })).toEqual(["p1", "p2", "l3"]);
  });
});

describe("mirror", () => {
  // A vertical axis on x = 0 and two lines to its left.
  const twoLines = (): Sketch => ({
    points: [
      { id: "p1", x: 0, y: -40 },
      { id: "p2", x: 0, y: 40 },
      { id: "p3", x: -30, y: -10 },
      { id: "p4", x: -10, y: 20 },
      { id: "p5", x: -40, y: 25 },
    ],
    entities: [
      { type: "line", id: "l1", p1: "p1", p2: "p2" },
      { type: "line", id: "l2", p1: "p3", p2: "p4" },
      { type: "line", id: "l3", p1: "p4", p2: "p5" },
    ],
    constraints: [{ type: "vertical", line: "l1" }],
  });

  it("mirrors two lines about a vertical line with symmetric constraints, and solves", () => {
    const s = twoLines();
    const m = mirror(s, ["l2", "l3"], "l1");
    expect(m).not.toBeNull();
    const out = m!.sketch;
    expect(m!.copies.map((c) => c.from)).toEqual(["l2", "l3"]);
    // The SK-4 bug: the new points and constraints were lost and the copies dangled.
    expect(danglingRefs(out)).toEqual([]);
    // Three distinct points (p4 is shared by both lines) → three new points, three symmetric pairs.
    expect(out.points).toHaveLength(s.points.length + 3);
    const sym = out.constraints.filter((c) => c.type === "symmetric");
    expect(sym).toHaveLength(3);
    expect(sym.every((c) => c.type === "symmetric" && c.line === "l1")).toBe(true);
    // The copies keep their connection at the shared point.
    const [n1, n2] = m!.copies.map((c) => out.entities.find((e) => e.id === c.id)!);
    expect(n1.type === "line" && n2.type === "line" && n1.p2 === n2.p1).toBe(true);

    const r = solve(out);
    expect(r.status).not.toBe("conflicting");
    expect(r.max_residual).toBeLessThan(1e-6);
    // Mirrored points are exact reflections, and solving does not move anything.
    for (const c of sym) {
      if (c.type !== "symmetric") continue;
      const [x, y] = at(out, c.a);
      const [mx, my] = at(r.sketch, c.b);
      expect(mx).toBeCloseTo(-x, 9);
      expect(my).toBeCloseTo(y, 9);
    }
    for (const p of s.points) expect(at(r.sketch, p.id)).toEqual([p.x, p.y]);
  });

  it("keeps the copy symmetric when an original moves", () => {
    const m = mirror(twoLines(), ["l2", "l3"], "l1")!;
    const sym = m.sketch.constraints.find((c) => c.type === "symmetric" && c.a === "p3");
    expect(sym?.type).toBe("symmetric");
    const twin = sym!.type === "symmetric" ? sym!.b : "";
    const r = drag(m.sketch, "p3", -35, -20);
    expect(r.max_residual).toBeLessThan(1e-6);
    // The axis is only vertical, so the drag may move it too: reflect across where it ended up.
    const ax = at(r.sketch, "p1")[0];
    const [x, y] = at(r.sketch, "p3");
    const [tx, ty] = at(r.sketch, twin);
    expect(tx).toBeCloseTo(2 * ax - x, 6);
    expect(ty).toBeCloseTo(y, 6);
  });

  it("shares points on the axis instead of copying them", () => {
    const s: Sketch = {
      points: [
        { id: "p1", x: 0, y: -40 },
        { id: "p2", x: 0, y: 40 },
        { id: "p3", x: -30, y: 0 },
      ],
      entities: [
        { type: "line", id: "l1", p1: "p1", p2: "p2" },
        { type: "line", id: "l2", p1: "p2", p2: "p3" },
      ],
      constraints: [],
    };
    const m = mirror(s, ["l2"], "l1")!;
    const copy = m.sketch.entities.find((e) => e.id === m.copies[0].id);
    expect(copy?.type === "line" && copy.p1).toBe("p2");
    expect(m.sketch.points).toHaveLength(4);
    expect(solve(m.sketch).status).not.toBe("conflicting");
  });

  it("mirrors circles with an equal radius and arcs with their direction reversed", () => {
    const s: Sketch = {
      points: [
        { id: "p1", x: 10, y: -50 },
        { id: "p2", x: 10, y: 50 },
        { id: "p3", x: -20, y: 10 },
        { id: "p4", x: -20, y: -20 },
        { id: "p5", x: -10, y: -20 },
        { id: "p6", x: -20, y: -10 },
      ],
      entities: [
        { type: "line", id: "l1", p1: "p1", p2: "p2" },
        { type: "circle", id: "c1", center: "p3", r: 8 },
        { type: "arc", id: "a1", center: "p4", start: "p5", end: "p6" },
      ],
      constraints: [{ type: "vertical", line: "l1" }],
    };
    const m = mirror(s, ["c1", "a1"], "l1")!;
    expect(danglingRefs(m.sketch)).toEqual([]);
    const [c2, a2] = m.copies.map((c) => m.sketch.entities.find((e) => e.id === c.id)!);
    expect(c2.type).toBe("circle");
    expect(m.sketch.constraints).toContainEqual({ type: "equal", a: "c1", b: c2.id });
    // The copy of p5 (the original start) is the copy's end.
    expect(a2.type === "arc" && at(m.sketch, a2.end)).toEqual([30, -20]);
    const r = solve(m.sketch);
    expect(r.status).not.toBe("conflicting");
    expect(r.max_residual).toBeLessThan(1e-6);
  });

  it("creates nothing without entities or a line axis", () => {
    const s = twoLines();
    expect(mirror(s, [], "l1")).toBeNull();
    expect(mirror(s, ["l1"], "l1")).toBeNull();
    expect(mirror(s, ["l2"], "p1")).toBeNull();
  });
});

describe("filletCorner", () => {
  // An 80 × 50 rectangle with its bottom-left corner fixed at the origin:
  // p1 (0,0) → p2 (80,0) → p3 (80,50) → p4 (0,50).
  const rectangle = (dims: boolean): Sketch => ({
    points: [
      { id: "p1", x: 0, y: 0 },
      { id: "p2", x: 80, y: 0 },
      { id: "p3", x: 80, y: 50 },
      { id: "p4", x: 0, y: 50 },
    ],
    entities: [
      { type: "line", id: "l1", p1: "p1", p2: "p2" },
      { type: "line", id: "l2", p1: "p2", p2: "p3" },
      { type: "line", id: "l3", p1: "p3", p2: "p4" },
      { type: "line", id: "l4", p1: "p4", p2: "p1" },
    ],
    constraints: [
      { type: "horizontal", line: "l1" },
      { type: "vertical", line: "l2" },
      { type: "horizontal", line: "l3" },
      { type: "vertical", line: "l4" },
      ...(dims
        ? ([
            { type: "fix", p: "p1", x: 0, y: 0 },
            { type: "length", line: "l1", d: 80 },
            { type: "length", line: "l2", d: 50 },
          ] as SConstraint[])
        : []),
    ],
  });

  it("keeps dimensions measured to the sharp corner (SK-7)", () => {
    const s = rectangle(true);
    expect(solve(s).status).toBe("fully_constrained");
    const f = filletCorner(s, "p2", 10);
    expect(f.ok).toBe(true);
    if (!f.ok) return;
    expect(danglingRefs(f.sketch)).toEqual([]);
    // The two lengths now measure construction lines that end at the kept corner.
    expect(f.construction).toHaveLength(2);
    const lengths = f.sketch.constraints.filter((c) => c.type === "length");
    expect(lengths.map((c) => c.type === "length" && c.line).sort()).toEqual([...f.construction].sort());
    for (const id of f.construction) {
      const e = f.sketch.entities.find((x) => x.id === id);
      expect(e?.type === "line" && [e.p1, e.p2].includes("p2")).toBe(true);
    }

    const r = solve(f.sketch);
    expect(r.status).not.toBe("conflicting");
    expect(r.max_residual).toBeLessThan(1e-6);
    // Nothing moved: the rectangle is still 80 × 50 and the sharp corner stays put.
    expect(at(r.sketch, "p1")).toEqual([0, 0]);
    expect(at(r.sketch, "p3")[0]).toBeCloseTo(80, 6);
    expect(at(r.sketch, "p3")[1]).toBeCloseTo(50, 6);
    expect(at(r.sketch, "p2")[0]).toBeCloseTo(80, 6);
    expect(at(r.sketch, "p2")[1]).toBeCloseTo(0, 6);
    // The arc has the radius and meets the shortened lines at the tangent points.
    const arc = r.sketch.entities.find((e) => e.id === f.arc);
    expect(arc?.type).toBe("arc");
    if (arc?.type !== "arc") return;
    expect(dist(r.sketch, arc.center, arc.start)).toBeCloseTo(10, 6);
    expect(at(r.sketch, arc.center)[0]).toBeCloseTo(70, 6);
    expect(at(r.sketch, arc.center)[1]).toBeCloseTo(10, 6);
    // Changing a dimension later still sizes the rectangle, not a shortened edge.
    const wider = { ...r.sketch, constraints: r.sketch.constraints.map((c) => (c.type === "length" && c.d === 80 ? { ...c, d: 100 } : c)) };
    const r2 = solve(wider);
    expect(r2.status).not.toBe("conflicting");
    expect(at(r2.sketch, "p3")[0]).toBeCloseTo(100, 5);
    expect(at(r2.sketch, "p2")[0]).toBeCloseTo(100, 5);
  });

  it("drops the corner when nothing refers to it", () => {
    const f = filletCorner(rectangle(false), "p2", 10);
    expect(f.ok).toBe(true);
    if (!f.ok) return;
    expect(f.construction).toEqual([]);
    expect(f.sketch.points.some((p) => p.id === "p2")).toBe(false);
    expect(danglingRefs(f.sketch)).toEqual([]);
    const r = solve(f.sketch);
    expect(r.status).not.toBe("conflicting");
    expect(r.max_residual).toBeLessThan(1e-6);
  });

  it("keeps a corner other constraints refer to", () => {
    const s = rectangle(false);
    s.constraints.push({ type: "distance", a: "p1", b: "p2", d: 80 });
    const f = filletCorner(s, "p2", 5);
    expect(f.ok && f.sketch.constraints).toContainEqual({ type: "distance", a: "p1", b: "p2", d: 80 });
    expect(f.ok && f.construction).toEqual([]);
    expect(f.ok && solve(f.sketch).status).not.toBe("conflicting");
  });

  it("refuses radii that do not fit and points that are not corners", () => {
    const s = rectangle(true);
    const big = filletCorner(s, "p2", 60);
    expect(big.ok).toBe(false);
    expect(!big.ok && big.error).toMatch(/Too large.*50\.00 mm/);
    expect(filletCorner(s, "p2", 0).ok).toBe(false);
    const open: Sketch = { ...s, entities: s.entities.filter((e) => e.id !== "l2") };
    const notCorner = filletCorner(open, "p2", 5);
    expect(!notCorner.ok && notCorner.error).toMatch(/two lines/);
  });

  it("sizes the radius from the pointer along the bisector", () => {
    const c = cornerAt(rectangle(true), "p2");
    expect("error" in c).toBe(false);
    if ("error" in c) return;
    expect(c.maxRadius).toBeCloseTo(50, 9);
    // On the bisector at the arc's middle for r = 10: r(√2 − 1) from the corner.
    const d = 10 * (Math.SQRT2 - 1);
    const r = radiusTowards(c, [80 + c.bisector[0] * d, c.bisector[1] * d]);
    expect(r).toBeCloseTo(10, 6);
    expect(radiusTowards(c, [200, -200])).toBe(0);
    const arc = filletArc(c, 10);
    expect(arc[0][0]).toBeCloseTo(70, 9);
    expect(arc.at(-1)![1]).toBeCloseTo(10, 9);
  });
});
