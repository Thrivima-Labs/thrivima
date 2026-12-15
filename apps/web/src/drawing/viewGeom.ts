/**
 * Effective (cropped and broken) view geometry in TypeScript, mirroring
 * `crates/gc-drawing/src/geom.rs` (`crop_geometry`) and
 * `crates/gc-drawing/src/breaks.rs` (`ViewBreaks::apply`).
 *
 * Used by sheet picking, hover highlights, section snap anchors, auto-balloons,
 * and attached-annotation anchor resolution so broken and cropped views behave
 * at their rendered positions without changing the WASM ABI.
 */
import { viewScale, type P2, type View, type ViewBreak, type ViewFace, type ViewGeometry } from "./model";

const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const cross = (a: P2, b: P2) => a[0] * b[1] - a[1] * b[0];
const dist = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lerp = (a: P2, b: P2, t: number): P2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/** Even-odd point-in-polygon test (mirrors `geom::inside_even_odd`). */
export function insidePolygon(p: P2, poly: readonly P2[]): boolean {
  let inside = false;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < a[0] + ((p[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1])) {
      inside = !inside;
    }
  }
  return inside;
}

function flush(cur: P2[], out: P2[][]) {
  if (cur.length >= 2) out.push(cur.slice());
  cur.length = 0;
}

/** Parts of `pl` inside closed polygon `poly` (mirrors `geom::clip_polyline_polygon`). */
export function clipPolylinePolygon(pl: readonly P2[], poly: readonly P2[]): P2[][] {
  const out: P2[][] = [];
  const n = poly.length;
  if (n < 3 || !pl.length) return out;
  if (pl.length === 1) {
    if (insidePolygon(pl[0], poly)) out.push([pl[0]]);
    return out;
  }
  const cur: P2[] = [];
  for (let s = 1; s < pl.length; s++) {
    const a = pl[s - 1];
    const b = pl[s];
    const d = sub(b, a);
    const params: number[] = [0];
    for (let i = 0; i < n; i++) {
      const p = poly[i];
      const q = poly[(i + 1) % n];
      const e = sub(q, p);
      const den = cross(d, e);
      if (Math.abs(den) < 1e-18) continue;
      const t = cross(sub(p, a), e) / den;
      const u = cross(sub(p, a), d) / den;
      if (t > 0 && t < 1 && u >= -1e-12 && u <= 1 + 1e-12) params.push(t);
    }
    params.push(1);
    params.sort((x, y) => x - y);
    for (let k = 0; k < params.length - 1; k++) {
      const t0 = params[k];
      const t1 = params[k + 1];
      if (t1 - t0 < 1e-12) continue;
      const p0 = lerp(a, b, t0);
      const p1 = lerp(a, b, t1);
      if (insidePolygon(lerp(a, b, (t0 + t1) / 2), poly)) {
        if (!cur.length) cur.push(p0);
        else if (dist(cur[cur.length - 1], p0) > 1e-9) {
          flush(cur, out);
          cur.push(p0);
        }
        cur.push(p1);
      } else {
        flush(cur, out);
      }
    }
  }
  flush(cur, out);
  return out;
}

/** Parts of `pl` outside every band `[lo, hi]` along `axis` (mirrors `geom::clip_polyline_bands`). */
export function clipPolylineBands(pl: readonly P2[], axis: 0 | 1, bands: readonly [number, number][]): P2[][] {
  const inside = (p: P2) => bands.some(([lo, hi]) => p[axis] > lo && p[axis] < hi);
  const out: P2[][] = [];
  if (!pl.length) return out;
  if (pl.length === 1) {
    if (!inside(pl[0])) out.push([pl[0]]);
    return out;
  }
  const cur: P2[] = [];
  for (let s = 1; s < pl.length; s++) {
    const a = pl[s - 1];
    const b = pl[s];
    const d = b[axis] - a[axis];
    const params: number[] = [0];
    if (Math.abs(d) > 1e-15) {
      for (const [lo, hi] of bands) {
        for (const c of [lo, hi]) {
          const t = (c - a[axis]) / d;
          if (t > 0 && t < 1) params.push(t);
        }
      }
    }
    params.push(1);
    params.sort((x, y) => x - y);
    for (let k = 0; k < params.length - 1; k++) {
      const t0 = params[k];
      const t1 = params[k + 1];
      if (t1 - t0 < 1e-12) continue;
      const p0 = lerp(a, b, t0);
      const p1 = lerp(a, b, t1);
      if (!inside(lerp(a, b, (t0 + t1) / 2))) {
        if (!cur.length) cur.push(p0);
        else if (dist(cur[cur.length - 1], p0) > 1e-9) {
          flush(cur, out);
          cur.push(p0);
        }
        cur.push(p1);
      } else {
        flush(cur, out);
      }
    }
  }
  flush(cur, out);
  return out;
}

function bboxOf(pts: Iterable<P2>): [P2, P2] | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let any = false;
  for (const p of pts) {
    any = true;
    if (p[0] < x0) x0 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[0] > x1) x1 = p[0];
    if (p[1] > y1) y1 = p[1];
  }
  return any ? [[x0, y0], [x1, y1]] : null;
}

function geomBounds(g: ViewGeometry): [P2, P2] | null {
  if (g.bbox) return g.bbox;
  const pts: P2[] = [];
  for (const list of [g.visible, g.hidden, g.smooth, g.outlines, g.threads]) {
    for (const pl of list ?? []) for (const p of pl) pts.push(p);
  }
  for (const [, pl] of g.edges ?? []) for (const p of pl) pts.push(p);
  for (const [, c, r] of g.circles ?? []) {
    pts.push([c[0] - r, c[1] - r], [c[0] + r, c[1] + r]);
  }
  return bboxOf(pts);
}

function circleIntersectsPolygon(c: P2, r: number, poly: readonly P2[]): boolean {
  if (insidePolygon(c, poly)) return true;
  const ring: P2[] = [];
  for (let i = 0; i <= 72; i++) {
    const a = (i * 2 * Math.PI) / 72;
    ring.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
  }
  return clipPolylinePolygon(ring, poly).length > 0;
}

/** Cropped view geometry (mirrors `geom::crop_geometry`). */
export function cropViewGeometry(g: ViewGeometry, poly: readonly P2[]): ViewGeometry {
  if (poly.length < 3) return g;
  const clipAll = (list: P2[][] | undefined) => (list ? list.flatMap((pl) => clipPolylinePolygon(pl, poly)) : undefined);
  const edges: [string, P2[]][] = (g.edges ?? []).flatMap(([id, pl]) =>
    clipPolylinePolygon(pl, poly).map((piece): [string, P2[]] => [id, piece]),
  );
  const circles: [string, P2, number][] = (g.circles ?? []).filter(([, c, r]) => circleIntersectsPolygon(c, r, poly));
  const vertices: [string, P2][] = (g.vertices ?? []).filter(([, p]) => insidePolygon(p, poly));
  const kept = new Set<string>([...edges.map(([id]) => id), ...circles.map(([id]) => id)]);
  const faces: ViewFace[] | undefined = g.faces?.reduce<ViewFace[]>((acc, f) => {
    const lines = (f.lines ?? []).flatMap((pl) => clipPolylinePolygon(pl, poly));
    const circle = f.circle && insidePolygon(f.circle[0], poly) ? f.circle : null;
    const point = f.point && insidePolygon(f.point, poly) ? f.point : null;
    const fEdges = (f.edges ?? []).filter((e) => kept.has(e));
    if (fEdges.length || lines.length || circle) {
      acc.push({ id: f.id, edges: fEdges, lines, point, circle });
    }
    return acc;
  }, []);
  const own = geomBounds(g);
  const cb = bboxOf(poly);
  let bbox: [P2, P2] | null = cb ?? own;
  if (own && cb) {
    const minX = Math.max(own[0][0], cb[0][0]);
    const minY = Math.max(own[0][1], cb[0][1]);
    const maxX = Math.min(own[1][0], cb[1][0]);
    const maxY = Math.min(own[1][1], cb[1][1]);
    bbox = minX <= maxX && minY <= maxY ? [[minX, minY], [maxX, maxY]] : cb;
  }
  return {
    ...g,
    visible: clipAll(g.visible),
    hidden: clipAll(g.hidden),
    smooth: clipAll(g.smooth),
    outlines: clipAll(g.outlines),
    threads: clipAll(g.threads),
    explode_lines: clipAll(g.explode_lines),
    edges,
    circles,
    vertices,
    ...(faces !== undefined ? { faces } : {}),
    bbox,
  };
}

interface AxisBreakMap {
  axis: 0 | 1;
  bands: [number, number][];
  gaps: number[];
  knots: [number, number][];
}

function piecewise(knots: readonly [number, number][], c: number, inverse: boolean): number {
  const pick = (k: [number, number]): [number, number] => (inverse ? [k[1], k[0]] : k);
  const first = pick(knots[0]);
  if (c <= first[0]) return c - first[0] + first[1];
  for (let i = 0; i < knots.length - 1; i++) {
    const a = pick(knots[i]);
    const b = pick(knots[i + 1]);
    if (c <= b[0]) {
      const span = b[0] - a[0];
      if (span <= 1e-12) return b[1];
      return a[1] + ((c - a[0]) * (b[1] - a[1])) / span;
    }
  }
  const last = pick(knots[knots.length - 1]);
  return c - last[0] + last[1];
}

function buildAxisMap(axis: 0 | 1, breaks: readonly ViewBreak[], scale: number): AxisBreakMap | null {
  const raw = breaks
    .filter((b) => Number.isFinite(b.from) && Number.isFinite(b.to))
    .map((b): [number, number, number] => {
      const lo = Math.min(b.from, b.to);
      const hi = Math.max(b.from, b.to);
      const gap = Math.max(0, b.gap ?? 6) / scale;
      return [lo, hi, gap];
    })
    .filter(([lo, hi, gap]) => hi - lo > gap + 1e-9)
    .sort((a, b) => a[0] - b[0]);

  const bands: [number, number][] = [];
  const gaps: number[] = [];
  for (const [lo, hi, gap] of raw) {
    const last = bands[bands.length - 1];
    if (last && lo <= last[1]) {
      last[1] = Math.max(last[1], hi);
    } else {
      bands.push([lo, hi]);
      gaps.push(gap);
    }
  }
  if (!bands.length) return null;
  let removed = 0;
  for (let i = 0; i < bands.length; i++) removed += bands[i][1] - bands[i][0] - gaps[i];
  const shift = removed / 2;
  const knots: [number, number][] = [];
  let taken = 0;
  for (let i = 0; i < bands.length; i++) {
    const [lo, hi] = bands[i];
    const g = gaps[i];
    const at = lo - taken + shift;
    knots.push([lo, at], [hi, at + g]);
    taken += hi - lo - g;
  }
  return { axis, bands, gaps, knots };
}

export class ViewBreakMap {
  constructor(private readonly maps: readonly AxisBreakMap[]) {}

  isEmpty(): boolean {
    return this.maps.length === 0;
  }

  /** Unbroken view-local point -> broken view-local point. */
  map(p: P2): P2 {
    let x = p[0];
    let y = p[1];
    for (const m of this.maps) {
      if (m.axis === 0) x = piecewise(m.knots, x, false);
      else y = piecewise(m.knots, y, false);
    }
    return [x, y];
  }

  /** Broken view-local point -> unbroken view-local point. */
  unmap(p: P2): P2 {
    let x = p[0];
    let y = p[1];
    for (const m of this.maps) {
      if (m.axis === 0) x = piecewise(m.knots, x, true);
      else y = piecewise(m.knots, y, true);
    }
    return [x, y];
  }

  inside(p: P2): boolean {
    return this.maps.some((m) => m.bands.some(([lo, hi]) => p[m.axis] > lo && p[m.axis] < hi));
  }

  circleKept(c: P2, r: number): boolean {
    return this.maps.every((m) => m.bands.every(([lo, hi]) => c[m.axis] + r <= lo || c[m.axis] - r >= hi));
  }

  clip(pl: readonly P2[]): P2[][] {
    let pieces: P2[][] = [pl.slice()];
    for (const m of this.maps) {
      pieces = pieces.flatMap((p) => clipPolylineBands(p, m.axis, m.bands));
    }
    const closed = pl.length > 2 && dist(pl[0], pl[pl.length - 1]) < 1e-9;
    if (closed && pieces.length > 1) {
      const first = pieces[0];
      const last = pieces[pieces.length - 1];
      if (dist(first[0], pl[0]) < 1e-9 && dist(last[last.length - 1], pl[0]) < 1e-9) {
        pieces.shift();
        pieces[pieces.length - 1] = [...last, ...first.slice(1)];
      }
    }
    return pieces.map((piece) => piece.map((q) => this.map(q)));
  }

  apply(g: ViewGeometry): ViewGeometry {
    if (this.isEmpty()) return g;
    const clipAll = (list: P2[][] | undefined) => (list ? list.flatMap((pl) => this.clip(pl)) : undefined);
    // Keep broken edge pieces separate so picking does not hit empty air across the break gap,
    // and straight edge segments retain 2 endpoints for linear dimension orientation.
    const edges: [string, P2[]][] = (g.edges ?? []).flatMap(([id, pl]) =>
      this.clip(pl).map((piece): [string, P2[]] => [id, piece]),
    );
    const circles: [string, P2, number][] = (g.circles ?? [])
      .filter(([, c, r]) => this.circleKept(c, r))
      .map(([id, c, r]) => [id, this.map(c), r]);
    const vertices: [string, P2][] = (g.vertices ?? [])
      .filter(([, p]) => !this.inside(p))
      .map(([id, p]) => [id, this.map(p)]);
    const faces: ViewFace[] | undefined = g.faces?.map((f) => ({
      id: f.id,
      edges: f.edges ? [...f.edges] : [],
      lines: clipAll(f.lines) ?? [],
      point: f.point && !this.inside(f.point) ? this.map(f.point) : null,
      circle: f.circle && this.circleKept(f.circle[0], f.circle[1]) ? [this.map(f.circle[0]), f.circle[1]] : null,
    }));
    const bbox = g.bbox ? ([this.map(g.bbox[0]), this.map(g.bbox[1])] as [P2, P2]) : g.bbox;
    return {
      ...g,
      visible: clipAll(g.visible),
      hidden: clipAll(g.hidden),
      smooth: clipAll(g.smooth),
      outlines: clipAll(g.outlines),
      threads: clipAll(g.threads),
      explode_lines: clipAll(g.explode_lines),
      edges,
      circles,
      vertices,
      ...(faces !== undefined ? { faces } : {}),
      bbox,
    };
  }
}

/** Builds the break-view coordinate map for `v` (empty when `v` has no active breaks). */
export function viewBreaksOf(v: View): ViewBreakMap {
  const list = v.breaks;
  if (!list?.length) return new ViewBreakMap([]);
  const s = viewScale(v);
  const scale = s > 0 ? s : 1;
  const maps: AxisBreakMap[] = [];
  for (const [axis, kind] of [[0, "horizontal"], [1, "vertical"]] as const) {
    const ofAxis = list.filter((b) => (b.axis ?? "horizontal") === kind);
    const m = buildAxisMap(axis, ofAxis, scale);
    if (m) maps.push(m);
  }
  return new ViewBreakMap(maps);
}

/** Marks objects returned by `effectiveViewGeom` so repeated calls are idempotent. */
const EFFECTIVE = new WeakSet<ViewGeometry>();

/**
 * View geometry as rendered on the sheet: crop applied, then view breaks.
 * Idempotent when passed a `ViewGeometry` already produced by `effectiveViewGeom`.
 */
export function effectiveViewGeom(v: View, rawGeom: ViewGeometry | undefined): ViewGeometry | undefined {
  if (!rawGeom || EFFECTIVE.has(rawGeom)) return rawGeom;
  const hasCrop = (v.crop?.length ?? 0) >= 3;
  const vb = viewBreaksOf(v);
  const hasBreaks = !vb.isEmpty();
  if (!hasCrop && !hasBreaks) return rawGeom;
  let g = rawGeom;
  if (hasCrop) g = cropViewGeometry(g, v.crop!);
  if (hasBreaks) g = vb.apply(g);
  EFFECTIVE.add(g);
  return g;
}

/** Unbroken view-local point -> sheet mm, passing through the view's breaks. */
export function localPointToSheet(v: View, p: P2): P2 {
  const mapped = viewBreaksOf(v).map(p);
  const s = viewScale(v);
  return [v.position[0] + s * mapped[0], v.position[1] + s * mapped[1]];
}

/** Sheet mm -> unbroken view-local point (inverse of `localPointToSheet`). */
export function sheetToLocalUnbroken(v: View, p: P2): P2 {
  const s = viewScale(v);
  const local: P2 = [(p[0] - v.position[0]) / s, (p[1] - v.position[1]) / s];
  return viewBreaksOf(v).unmap(local);
}
