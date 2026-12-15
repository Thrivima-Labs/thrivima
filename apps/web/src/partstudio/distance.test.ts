import { describe, expect, it } from "vitest";
import { deltas, measurePair } from "./distance";
import type { FaceInfo, RegenBody } from "./regen";

type V = [number, number, number];

/** An axis-aligned box [lo, hi] as a body: six flat faces of two triangles, refs face:<id>.<side>. */
function box(id: string, lo: V, hi: V): RegenBody {
  const c = (i: number): V => [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]];
  const positions = new Float32Array(Array.from({ length: 8 }, (_, i) => c(i)).flat());
  // Quads by corner index, wound outward; [side, normal].
  const quads: [number[], string, V][] = [
    [[0, 2, 6, 4], "xmin", [-1, 0, 0]],
    [[1, 5, 7, 3], "xmax", [1, 0, 0]],
    [[0, 4, 5, 1], "ymin", [0, -1, 0]],
    [[2, 3, 7, 6], "ymax", [0, 1, 0]],
    [[0, 1, 3, 2], "zmin", [0, 0, -1]],
    [[4, 6, 7, 5], "zmax", [0, 0, 1]],
  ];
  const indices: number[] = [];
  const faceInfo: FaceInfo[] = [];
  for (const [q, side, n] of quads) {
    faceInfo.push({ ref: `face:${id}.${side}`, start: indices.length, count: 6, type: "plane", origin: c(q[0]), normal: n });
    indices.push(q[0], q[1], q[2], q[0], q[2], q[3]);
  }
  return { id, kind: "solid", positions, indices: new Uint32Array(indices), faceInfo, faces: faceInfo.map((f) => ({ ref: f.ref, start: f.start, count: f.count })) };
}

/** A cylinder's side face, axis along Z through (cx, cy), from z0 to z1, `n` facets starting at angle `phase` (deg). */
function cylinder(id: string, cx: number, cy: number, r: number, z0: number, z1: number, n: number, phase = 0): RegenBody {
  const pos: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = ((phase + (360 * i) / n) * Math.PI) / 180;
    pos.push(cx + r * Math.cos(t), cy + r * Math.sin(t), z0, cx + r * Math.cos(t), cy + r * Math.sin(t), z1);
  }
  const idx: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = 2 * i;
    const b = 2 * ((i + 1) % n);
    idx.push(a, b, b + 1, a, b + 1, a + 1);
  }
  const side: FaceInfo = { ref: `face:${id}.side`, start: 0, count: idx.length, type: "cylinder", radius: r, axis: { origin: [cx, cy, z0], dir: [0, 0, 1] } };
  // The top rim as an edge polyline, closed.
  const rim: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = ((phase + (360 * i) / n) * Math.PI) / 180;
    rim.push(cx + r * Math.cos(t), cy + r * Math.sin(t), z1);
  }
  return {
    id, kind: "solid", positions: new Float32Array(pos), indices: new Uint32Array(idx), faceInfo: [side],
    faces: [{ ref: side.ref, start: 0, count: idx.length }],
    edges: [{ ref: `edge:${id}.side|${id}.top`, points: new Float32Array(rim) }],
  };
}

const near = (a: number, b: number, tol = 1e-4) => expect(Math.abs(a - b)).toBeLessThan(tol);

describe("measurePair", () => {
  const A = box("a", [0, 0, 0], [10, 10, 10]);
  const B = box("b", [20, 15, 0], [30, 25, 10]);

  it("gives the minimum, maximum and centre distance between two parts, with the points they run between", () => {
    const m = measurePair([A, B], null, "body:a", "body:b")!;
    near(m.min.d, Math.hypot(10, 5));
    const [dx, dy, dz] = deltas(m.min).map(Math.abs);
    near(dx, 10);
    near(dy, 5);
    near(dz, 0);
    near(m.max!.d, Math.hypot(30, 25, 10));
    near(m.center!.d, Math.hypot(20, 15));
    expect(m.normal).toBe(false);
  });

  it("measures between faces, an edge and a vertex on the faces' triangles", () => {
    const m = measurePair([A, B], null, "face:a.xmax", "face:b.xmin")!;
    near(m.min.d, Math.hypot(10, 5));
    near(m.min.a[0], 10);
    near(m.min.b[0], 20);
    near(m.angle!, 0);
    const perpendicular = measurePair([A, B], null, "face:a.xmax", "face:b.ymin")!;
    near(perpendicular.angle!, 90);
    near(perpendicular.min.d, Math.hypot(10, 5));
  });

  it("is zero where two parts touch or cross", () => {
    const C = box("c", [10, 0, 0], [20, 10, 10]);
    near(measurePair([A, C], null, "body:a", "body:c")!.min.d, 0);
    const D = box("d", [5, 5, 5], [15, 15, 15]);
    near(measurePair([A, D], null, "face:a.zmax", "face:d.xmin")!.min.d, 0);
  });

  it("moves closest points off a round face's facets onto the true cylinder", () => {
    // Facets every 12° starting at 6°: no vertex faces +X, so the facets alone sit 0.027 mm short.
    const C = cylinder("c", 0, 0, 5, 0, 10, 30, 6);
    const W = box("w", [20, -10, 0], [30, 10, 10]);
    const m = measurePair([C, W], null, "face:c.side", "face:w.xmin")!;
    near(m.min.d, 15, 1e-6);
    near(m.min.a[0], 5, 1e-6);
    const two = cylinder("e", 30, 0, 5, 0, 10, 30, 6);
    const p = measurePair([C, two], null, "face:c.side", "face:e.side")!;
    near(p.min.d, 20, 1e-6);
    near(p.max!.d, Math.hypot(40, 10), 1e-6);
    near(p.center!.d, 30);
    near(p.angle!, 0);
  });

  it("measures a circular edge to a face from the true circle", () => {
    const C = cylinder("c", 0, 0, 5, 0, 10, 30, 6);
    const W = box("w", [20, -10, 0], [30, 10, 10]);
    const m = measurePair([C, W], null, "edge:c.side|c.top", "face:w.xmin")!;
    near(m.min.d, 15, 1e-6);
    near(m.center!.a[0], 0, 1e-3);
    near(m.center!.a[2], 10, 1e-3);
  });

  it("measures to a plane along its normal: nearest and farthest, and zero when it is crossed", () => {
    const planes = {
      "plane:right": { origin: [0, 0, 0] as V, x: [0, 1, 0] as V, y: [0, 0, 1] as V, n: [1, 0, 0] as V },
      "feature:p1": { origin: [5, 0, 0] as V, x: [0, 1, 0] as V, y: [0, 0, 1] as V, n: [1, 0, 0] as V },
      "plane:top": { origin: [0, 0, 0] as V, x: [1, 0, 0] as V, y: [0, 1, 0] as V, n: [0, 0, 1] as V },
    };
    const m = measurePair([A, B], planes, "plane:right", "body:b")!;
    expect(m.normal).toBe(true);
    near(m.min.d, 20);
    near(m.max!.d, 30);
    near(m.min.a[0], 0);
    near(m.min.b[0], 20);
    near(measurePair([A, B], planes, "feature:p1", "body:a")!.min.d, 0);
    near(measurePair([A, B], planes, "body:a", "feature:p1")!.max!.d, 5);
    const pp = measurePair([A, B], planes, "plane:right", "feature:p1")!;
    near(pp.min.d, 5);
    expect(pp.max).toBeNull();
    const crossing = measurePair([A, B], planes, "plane:right", "plane:top")!;
    near(crossing.min.d, 0);
    near(crossing.angle!, 90);
  });

  it("measures a cylinder to a plane from the true surface", () => {
    const planes = { "feature:p": { origin: [20, 0, 0] as V, x: [0, 1, 0] as V, y: [0, 0, 1] as V, n: [-1, 0, 0] as V } };
    const C = cylinder("c", 0, 0, 5, 0, 10, 30, 6);
    const m = measurePair([C], planes, "face:c.side", "feature:p")!;
    near(m.min.d, 15, 1e-6);
  });

  it("follows a body's placement", () => {
    const moved = { ...B, matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 100, 1]) };
    near(measurePair([A, moved], null, "body:a", "body:b")!.min.d, Math.hypot(10, 5, 90));
  });

  it("is null for a ref the model does not have", () => {
    expect(measurePair([A, B], null, "body:a", "face:nope")).toBeNull();
  });

  it("measures two parts of tens of thousands of triangles quickly", () => {
    const big = (id: string, cx: number) => {
      // A finely faceted cylinder: 2 × 12 000 triangles over 40 rings.
      const n = 600;
      const rings = 21;
      const pos: number[] = [];
      for (let k = 0; k < rings; k++) for (let i = 0; i < n; i++) {
        const t = (2 * Math.PI * i) / n;
        pos.push(cx + 10 * Math.cos(t), 10 * Math.sin(t), k);
      }
      const idx: number[] = [];
      for (let k = 0; k + 1 < rings; k++) for (let i = 0; i < n; i++) {
        const a = k * n + i;
        const b = k * n + ((i + 1) % n);
        idx.push(a, b, b + n, a, b + n, a + n);
      }
      const f: FaceInfo = { ref: `face:${id}.side`, start: 0, count: idx.length, type: "cylinder", radius: 10, axis: { origin: [cx, 0, 0], dir: [0, 0, 1] } };
      return { id, kind: "solid", positions: new Float32Array(pos), indices: new Uint32Array(idx), faceInfo: [f], faces: [{ ref: f.ref, start: 0, count: idx.length }] } as RegenBody;
    };
    const P = big("p", 0);
    const Q = big("q", 50);
    const t0 = performance.now();
    const m = measurePair([P, Q], null, "body:p", "body:q")!;
    const ms = performance.now() - t0;
    near(m.min.d, 30, 1e-3);
    near(m.max!.d, Math.hypot(70, 20), 1e-3);
    expect(ms).toBeLessThan(1500);
  });
});
