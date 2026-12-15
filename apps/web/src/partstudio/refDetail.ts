/**
 * What tells one reference from its neighbours in a list (arm report F11,
 * F14): an edge's length and direction or diameter, a sketch point's
 * position. "Edge of Extrude 1 (1 of 12)" alone does not say which edge.
 */
import { formatLength, type LengthUnit } from "../ui";
import { pointMap, type Region, type Seg, type Sketch } from "./sketch/sketchModel";

const AXES = ["X", "Y", "Z"] as const;

/** "42.30 mm along X", "⌀8.00 mm", "31.12 mm"; null when the edge has no points. */
export function edgeDetail(points: ArrayLike<number> | undefined, units: LengthUnit): string | null {
  if (!points) return null;
  const n = Math.floor(points.length / 3);
  if (n < 2) return null;
  let len = 0;
  for (let i = 1; i < n; i++) len += Math.hypot(points[i * 3] - points[i * 3 - 3], points[i * 3 + 1] - points[i * 3 - 2], points[i * 3 + 2] - points[i * 3 - 1]);
  const l = (n - 1) * 3;
  const chord = [points[l] - points[0], points[l + 1] - points[1], points[l + 2] - points[2]];
  const c = Math.hypot(chord[0], chord[1], chord[2]);
  if (c < 1e-6 && len > 0) return `⌀${formatLength(2 * (loopRadius(points, n) ?? len / (2 * Math.PI)), units)}`;
  if (c >= len * (1 - 1e-6)) {
    const axis = chord.findIndex((v) => Math.abs(v) / c > Math.cos((1 * Math.PI) / 180));
    return axis >= 0 ? `${formatLength(len, units)} along ${AXES[axis]}` : formatLength(len, units);
  }
  return formatLength(len, units);
}

/**
 * The radius of the circle a closed polyline samples, or null when it is not
 * one. The polyline's length under-reads a circle (a Ø90 rim read "⌀89.99",
 * book survey 3d-d-10); the circle through three of its vertices does not.
 */
function loopRadius(p: ArrayLike<number>, n: number): number | null {
  if (n < 4) return null;
  const at = (i: number) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
  const a = at(0), b = at(Math.floor(n / 3)), c = at(Math.floor((2 * n) / 3));
  const ab = a.map((v, i) => b[i] - v), ac = a.map((v, i) => c[i] - v);
  const cross = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
  const l2 = (v: number[]) => v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
  const cc = l2(cross);
  if (cc < 1e-18) return null;
  // Circumcentre of a, b, c.
  const k1 = l2(ac), k2 = l2(ab);
  const t = [
    (k2 * (ac[1] * cross[2] - ac[2] * cross[1]) + k1 * (cross[1] * ab[2] - cross[2] * ab[1])) / (2 * cc),
    (k2 * (ac[2] * cross[0] - ac[0] * cross[2]) + k1 * (cross[2] * ab[0] - cross[0] * ab[2])) / (2 * cc),
    (k2 * (ac[0] * cross[1] - ac[1] * cross[0]) + k1 * (cross[0] * ab[1] - cross[1] * ab[0])) / (2 * cc),
  ];
  const r = Math.sqrt(l2(t));
  const centre = a.map((v, i) => v + t[i]);
  for (let i = 0; i < n; i++) if (Math.abs(Math.sqrt(l2(at(i).map((v, j) => v - centre[j]))) - r) > Math.max(1e-6, r * 1e-4)) return null;
  return r;
}

/** True when an edge can serve as an axis: it is straight, or a whole circle (gc-features `axis`). */
export function axisLikeEdge(points: ArrayLike<number> | undefined): boolean {
  if (!points) return false;
  const n = Math.floor(points.length / 3);
  if (n < 2) return false;
  let len = 0;
  for (let i = 1; i < n; i++) len += Math.hypot(points[i * 3] - points[i * 3 - 3], points[i * 3 + 1] - points[i * 3 - 2], points[i * 3 + 2] - points[i * 3 - 1]);
  const l = (n - 1) * 3;
  const c = Math.hypot(points[l] - points[0], points[l + 1] - points[1], points[l + 2] - points[2]);
  if (c >= len * (1 - 1e-6) && len > 0) return true;
  return c < 1e-6 && loopRadius(points, n) != null;
}

/** "(15.50, −15.50)": a sketch point in its own plane's coordinates. */
export function pointDetail(x: number, y: number, units: LengthUnit): string {
  const f = (v: number) => formatLength(Math.abs(v) < 5e-6 ? 0 : v, units).replace(/ (mm|in)$/, "").replace("-", "−");
  return `(${f(x)}, ${f(y)})`;
}

type EdgeLike = { ref: string; points: ArrayLike<number> };
const edgeIndex = new WeakMap<readonly unknown[], Map<string, EdgeLike>>();

/**
 * An edge of `bodies` by its ref. Lists name every edge, so a linear scan per
 * name made a long list quadratic; the index is built once per bodies array.
 */
export function edgeByRef(bodies: readonly { edges?: readonly EdgeLike[] }[], ref: string): EdgeLike | undefined {
  let m = edgeIndex.get(bodies);
  if (!m) {
    m = new Map();
    for (const b of bodies) for (const e of b.edges ?? []) if (!m.has(e.ref)) m.set(e.ref, e);
    edgeIndex.set(bodies, m);
  }
  return m.get(ref);
}

/** "1,021 mm²", "3.14 mm²", "1.58 in²". */
export function areaDetail(mm2: number, units: LengthUnit): string {
  const v = Math.abs(units === "in" ? mm2 / 645.16 : mm2);
  const unit = units === "in" ? "in²" : "mm²";
  const text = v >= 100 ? Math.round(v).toLocaleString("en-US") : v >= 1 ? v.toFixed(2) : v.toPrecision(3);
  return `${text} ${unit}`;
}

/** Sample points of a region boundary piece: its ends, and along an arc so its bulge counts. */
export function segPoints(g: Seg): [number, number][] {
  if (g.type === "arc") {
    const a0 = Math.atan2(g.a[1] - g.center[1], g.a[0] - g.center[0]);
    const a1 = Math.atan2(g.b[1] - g.center[1], g.b[0] - g.center[0]);
    let sweep = g.ccw ? a1 - a0 : a0 - a1;
    while (sweep <= 1e-9) sweep += 2 * Math.PI;
    const out: [number, number][] = [];
    for (let i = 0; i <= 32; i++) {
      const t = a0 + (g.ccw ? 1 : -1) * sweep * (i / 32);
      out.push([g.center[0] + g.r * Math.cos(t), g.center[1] + g.r * Math.sin(t)]);
    }
    return out;
  }
  if (g.type === "spline") return [g.a, g.b, ...g.poles];
  return [g.a, g.b];
}

/** A loop that is one whole circle (one or more arcs about one centre with one radius): its radius. */
function circleOf(loop: { segs: Seg[] }): number | null {
  const s = loop.segs;
  if (!s.length || !s.every((g) => g.type === "arc")) return null;
  const f = s[0] as Extract<Seg, { type: "arc" }>;
  const same = s.every((g) => g.type === "arc" && Math.abs(g.r - f.r) < 1e-6 && Math.hypot(g.center[0] - f.center[0], g.center[1] - f.center[1]) < 1e-6);
  return same ? f.r : null;
}

function inPolygon(pt: readonly [number, number], poly: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * A point inside a region, to say where it is. The middle of its outline's box when that is
 * in the region (a plate, a disk: where it was drawn); otherwise the solver's inside point.
 * A ring's box middle lies in its bore, so "around (0, 105)" read as the bore and a
 * position rule picked the wrong row (book phase 3, 3D-23).
 */
export function regionPoint(r: Pick<Region, "outer" | "holes"> & { inside?: [number, number] }): [number, number] | null {
  const outer = r.outer.segs.flatMap(segPoints);
  if (!outer.length) return null;
  const xs = outer.map((p) => p[0]), ys = outer.map((p) => p[1]);
  const mid: [number, number] = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
  const inHole = r.holes.some((h) => inPolygon(mid, h.segs.flatMap(segPoints)));
  return inPolygon(mid, outer) && !inHole ? mid : r.inside ?? mid;
}

/**
 * What tells a sketch region from the others in a list (book survey 3d-b-05):
 * "Ø70.00 ring with 1 hole · 1,021 mm² · at (0.00, 72.19)". The position is a
 * point inside the region (`regionPoint`), in the sketch's own coordinates.
 * `fillsHole`: the region lies in another region's hole (a bore's disk), so it
 * says "hole"; a region with one hole says "ring".
 */
export function regionDetail(r: Pick<Region, "outer" | "holes" | "area"> & Partial<Pick<Region, "inside">>, units: LengthUnit, opts: { fillsHole?: boolean } = {}): string {
  const round = circleOf(r.outer);
  const n = r.holes.length;
  const kind = n === 1 ? "ring with 1 hole" : n > 1 ? `with ${n} holes` : opts.fillsHole ? "hole" : "";
  const shape = [round != null ? `Ø${formatLength(2 * round, units).replace(/ (mm|in)$/, "")}` : "", kind].filter(Boolean).join(" ");
  const pt = regionPoint(r);
  const at = pt ? `at ${pointDetail(pt[0], pt[1], units)}` : "";
  return [shape, areaDetail(r.area, units), at].filter(Boolean).join(" · ");
}

/**
 * Where a sketch curve is, for a list of curves (paths, axes): a line's ends,
 * an arc's or circle's centre. Two "line 40 mm" read apart by this.
 */
export function sketchEntityWhere(s: Sketch, id: string, units: LengthUnit): string | null {
  const e = s.entities.find((x) => x.id === id);
  if (!e) return null;
  const P = pointMap(s);
  const pt = (pid: string) => {
    const q = P.get(pid);
    return q ? pointDetail(q.x, q.y, units) : null;
  };
  switch (e.type) {
    case "line": {
      const a = pt(e.p1), b = pt(e.p2);
      return a && b ? `${a} → ${b}` : null;
    }
    case "circle": {
      const c = pt(e.center);
      return c && `at ${c}`;
    }
    case "arc": {
      const c = pt(e.center);
      return c && `centre ${c}`;
    }
    default:
      return null;
  }
}

/**
 * What tells a face from its neighbours in a list (book survey 3d-d-03):
 * "⌀60.00 mm · 1,885 mm² · at (0, −5.0, 105.0)". Faces were "Face of
 * Revolve 1 (2 of 3)", and a cup's rim could not be told from its inside.
 */
export function faceDetail(f: { area?: number; origin?: readonly number[]; radius?: number | null } | undefined, units: LengthUnit): string | null {
  if (!f) return null;
  const scale = units === "in" ? 25.4 : 1;
  const c = (v: number) => {
    const r = Math.round((v / scale) * 10) / 10;
    return (Object.is(r, -0) || r === 0 ? "0" : r.toFixed(1)).replace("-", "−");
  };
  const parts = [
    f.radius != null && f.radius > 0 ? `⌀${formatLength(2 * f.radius, units)}` : "",
    f.area != null && f.area > 0 ? areaDetail(f.area, units) : "",
    f.origin && f.origin.length >= 3 ? `at (${f.origin.slice(0, 3).map(c).join(", ")})` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}
