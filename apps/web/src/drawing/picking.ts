/**
 * Picking on the sheet: which view or annotation is under a point, which edge,
 * circle or vertex of a view is near it, and what to draw while it is hovered
 * (DT-8). Pure, so the Drawing tab and its tests share it.
 *
 * View geometry is in the view's own frame (model millimetres); the sheet is
 * in paper millimetres, y up. A view maps one to the other by its position
 * and scale, without rotation (`View::to_sheet` in crates/gc-drawing).
 */
import { segDist, textCorners, viewScale, viewTitle, type DisplayItem, type P2, type Pick, type Sheet, type View, type ViewGeometry } from "./model";
import { effectiveViewGeom, localPointToSheet } from "./viewGeom";
export { cropViewGeometry, effectiveViewGeom, localPointToSheet, sheetToLocalUnbroken, viewBreaksOf } from "./viewGeom";

/** A view's or annotation's extent on the sheet: [x0, y0, x1, y1] in paper mm. */
export interface HitBox {
  id: string;
  box: [number, number, number, number];
}

const area = (b: HitBox) => (b.box[2] - b.box[0]) * (b.box[3] - b.box[1]);
export const inBox = (p: P2, b: HitBox["box"], pad = 0) => p[0] >= b[0] - pad && p[0] <= b[2] + pad && p[1] >= b[1] - pad && p[1] <= b[3] + pad;

/** Distance from `p` to a box; 0 inside it. */
export function boxDistance(p: P2, b: HitBox["box"]) {
  const dx = Math.max(b[0] - p[0], 0, p[0] - b[2]);
  const dy = Math.max(b[1] - p[1], 0, p[1] - b[3]);
  return Math.hypot(dx, dy);
}

/** The smallest of `boxes` containing `p` whose id is in `ids` (all when absent). */
export function smallestHit(boxes: readonly HitBox[], p: P2, ids?: ReadonlySet<string>): HitBox | null {
  let best: HitBox | null = null;
  for (const b of boxes) {
    if (ids && !ids.has(b.id)) continue;
    if (!inBox(p, b.box)) continue;
    if (!best || area(b) < area(best)) best = b;
  }
  return best;
}

/** The view whose box is nearest to `p` (0 inside it), within `maxMm`. */
export function nearestView(sheet: Sheet, boxes: readonly HitBox[], p: P2, maxMm = Infinity): View | null {
  let best: { d: number; v: View } | null = null;
  for (const v of sheet.views) {
    const b = boxes.find((x) => x.id === v.id);
    if (!b) continue;
    const d = boxDistance(p, b.box);
    if (d <= maxMm && (!best || d < best.d || (d === best.d && area(b) < area(boxes.find((x) => x.id === best!.v.id)!)))) best = { d, v };
  }
  return best?.v ?? null;
}

export const toLocal = (v: View, p: P2): P2 => {
  const s = viewScale(v);
  return [(p[0] - v.position[0]) / s, (p[1] - v.position[1]) / s];
};
export const toSheet = (v: View, q: P2): P2 => {
  const s = viewScale(v);
  return [v.position[0] + s * q[0], v.position[1] + s * q[1]];
};

/** Whether `p` is inside polygon `pts` (even-odd). */
function inPolygon(p: P2, pts: readonly P2[]) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const normDeg = (deg: number) => ((deg % 360) + 360) % 360;
const pointOnArc = (c: P2, r: number, deg: number): P2 => {
  const rad = (deg * Math.PI) / 180;
  return [c[0] + r * Math.cos(rad), c[1] + r * Math.sin(rad)];
};

/** Distance from `p` to a CCW circular arc from `startDeg` to `endDeg` (degrees). */
export function arcDistance(p: P2, center: P2, radius: number, startDeg: number, endDeg: number): number {
  const dx = p[0] - center[0];
  const dy = p[1] - center[1];
  const distToCenter = Math.hypot(dx, dy);
  if (Math.abs(endDeg - startDeg) >= 360 - 1e-9) {
    return Math.abs(distToCenter - radius);
  }
  const sweep = normDeg(endDeg - startDeg);
  if (sweep > 1e-9 && distToCenter > 1e-12) {
    const ang = normDeg((Math.atan2(dy, dx) * 180) / Math.PI);
    const rel = normDeg(ang - startDeg);
    if (rel <= sweep + 1e-9) return Math.abs(distToCenter - radius);
  }
  const p0 = pointOnArc(center, radius, startDeg);
  const p1 = pointOnArc(center, radius, endDeg);
  return Math.min(Math.hypot(p[0] - p0[0], p[1] - p0[1]), Math.hypot(p[0] - p1[0], p[1] - p1[1]));
}

/** Tight axis-aligned bounding box [x0, y0, x1, y1] of a CCW arc from `startDeg` to `endDeg` (degrees). */
export function arcBox(center: P2, radius: number, startDeg: number, endDeg: number): [number, number, number, number] {
  if (Math.abs(endDeg - startDeg) >= 360 - 1e-9) {
    return [center[0] - radius, center[1] - radius, center[0] + radius, center[1] + radius];
  }
  const p0 = pointOnArc(center, radius, startDeg);
  const p1 = pointOnArc(center, radius, endDeg);
  let x0 = Math.min(p0[0], p1[0]);
  let y0 = Math.min(p0[1], p1[1]);
  let x1 = Math.max(p0[0], p1[0]);
  let y1 = Math.max(p0[1], p1[1]);
  const sweep = normDeg(endDeg - startDeg);
  if (sweep > 1e-9) {
    for (const card of [0, 90, 180, 270]) {
      if (normDeg(card - startDeg) <= sweep + 1e-9) {
        const pt = pointOnArc(center, radius, card);
        x0 = Math.min(x0, pt[0]);
        y0 = Math.min(y0, pt[1]);
        x1 = Math.max(x1, pt[0]);
        y1 = Math.max(y1, pt[1]);
      }
    }
  }
  return [x0, y0, x1, y1];
}

/** The extent of display-list items on the sheet, text boxes and arc sweeps included; null when empty. */
export function itemsBox(items: readonly DisplayItem[]): [number, number, number, number] | null {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (p: P2, r = 0) => {
    x0 = Math.min(x0, p[0] - r);
    y0 = Math.min(y0, p[1] - r);
    x1 = Math.max(x1, p[0] + r);
    y1 = Math.max(y1, p[1] + r);
  };
  for (const it of items) {
    if (it.a) add(it.a);
    if (it.b) add(it.b);
    it.pts?.forEach((p) => add(p));
    if (it.center) {
      const r = it.radius ?? 0;
      if (it.type === "arc" && it.start != null && it.end != null) {
        const [ax0, ay0, ax1, ay1] = arcBox(it.center, r, it.start, it.end);
        add([ax0, ay0]);
        add([ax1, ay1]);
      } else {
        add(it.center, r);
      }
    }
    if (it.pos) {
      for (const c of textCorners({ pos: it.pos, height: it.height ?? 3.5, rotation: it.rotation, anchor: it.anchor, text: it.text })) {
        add(c);
      }
    }
  }
  return x0 < x1 || y0 < y1 ? [x0, y0, x1, y1] : null;
}

/**
 * Distance from `p` to what display-list `items` draw: their lines and
 * curves, and 0 inside a text's box or a filled shape. An annotation is hit
 * where it is drawn, not anywhere in its bounding box, so a dimension's
 * extension lines never cover the view they measure.
 */
export function itemsDistance(items: readonly DisplayItem[], p: P2): number {
  let best = Infinity;
  const seg = (a: P2, b: P2) => (best = Math.min(best, segDist(p, a, b)));
  for (const it of items) {
    if (it.a && it.b) seg(it.a, it.b);
    if (it.pts && it.pts.length > 1) {
      for (let i = 1; i < it.pts.length; i++) seg(it.pts[i - 1], it.pts[i]);
      if (it.closed || it.type === "filled_polygon") {
        seg(it.pts[it.pts.length - 1], it.pts[0]);
        if (inPolygon(p, it.pts)) best = 0;
      }
    }
    if (it.center && it.radius != null) {
      const d = it.type === "arc" && it.start != null && it.end != null
        ? arcDistance(p, it.center, it.radius, it.start, it.end)
        : Math.abs(Math.hypot(p[0] - it.center[0], p[1] - it.center[1]) - it.radius);
      best = Math.min(best, d);
    }
    if (it.pos && it.text != null && inPolygon(p, textCorners({ pos: it.pos, height: it.height ?? 3.5, rotation: it.rotation, anchor: it.anchor, text: it.text }))) best = 0;
  }
  return best;
}

export type PickKind = "vertex" | "circle" | "edge";

/**
 * The nearest vertex, circle or straight-or-curved edge of view `v` within
 * `tolMm` of sheet point `p` (paper millimetres, so the reach is the same at
 * every view scale). Vertices win ties: they are smaller targets.
 */
export function pickInView(v: View, g: ViewGeometry | undefined, p: P2, opts: { tolMm?: number; kinds?: readonly PickKind[] } = {}): Pick | null {
  return nearestInView(v, g, p, opts)?.pick ?? null;
}

/** `pickInView` with the distance on paper, so picks in overlapping views can be compared. */
function nearestInView(v: View, rawGeom: ViewGeometry | undefined, p: P2, { tolMm = 2, kinds }: { tolMm?: number; kinds?: readonly PickKind[] } = {}): { d: number; pick: Pick } | null {
  const g = effectiveViewGeom(v, rawGeom);
  if (!g) return null;
  const s = viewScale(v);
  const q = toLocal(v, p);
  const tol = tolMm / s;
  const want = (k: PickKind) => !kinds || kinds.includes(k);
  let best: { d: number; pick: Pick } | null = null;
  const consider = (d: number, pick: Pick) => {
    if (d < tol && (!best || d < best.d)) best = { d, pick };
  };
  if (want("vertex")) for (const [id, c] of g.vertices ?? []) consider(Math.hypot(c[0] - q[0], c[1] - q[1]) * 0.7, { view: v.id, target: { vertex: id }, at: p });
  if (want("circle")) for (const [id, c, r] of g.circles ?? []) consider(Math.abs(Math.hypot(c[0] - q[0], c[1] - q[1]) - r), { view: v.id, target: { edge: id }, at: p, circle: true });
  if (want("edge")) {
    for (const [id, pl] of g.edges ?? []) {
      for (let i = 1; i < pl.length; i++) {
        const d = segDist(q, pl[i - 1], pl[i]);
        if (d < tol && (!best || d < best.d)) {
          const ends: [P2, P2] = [toSheet(v, pl[0]), toSheet(v, pl[pl.length - 1])];
          best = { d, pick: { view: v.id, target: { edge: id }, at: p, ...(pl.length === 2 ? { ends } : {}) } };
        }
      }
    }
  }
  const found = best as { d: number; pick: Pick } | null;
  return found ? { d: found.d * s, pick: found.pick } : null;
}

/**
 * The nearest entity to `p` in any view whose box (grown by `tolMm`) holds it:
 * views may overlap, and the one on top need not be the one meant.
 */
export function pickOnSheet(sheet: Sheet, geoms: Readonly<Record<string, ViewGeometry>>, boxes: readonly HitBox[], p: P2, opts: { tolMm?: number; kinds?: readonly PickKind[] } = {}): Pick | null {
  const tol = opts.tolMm ?? 2;
  let best: { d: number; pick: Pick } | null = null;
  for (const v of sheet.views) {
    const b = boxes.find((x) => x.id === v.id);
    if (!b || !inBox(p, b.box, tol)) continue;
    const hit = nearestInView(v, geoms[v.id], p, opts);
    if (hit && (!best || hit.d < best.d)) best = hit;
  }
  return best?.pick ?? null;
}

/** What to draw for a hovered or picked entity, in sheet millimetres. */
export type Highlight =
  | { kind: "edge"; pts: P2[]; pieces?: P2[][] }
  | { kind: "circle"; center: P2; r: number }
  | { kind: "vertex"; at: P2 };

export function highlightOf(v: View, rawGeom: ViewGeometry | undefined, pick: Pick): Highlight | null {
  const g = effectiveViewGeom(v, rawGeom);
  const t = pick.target;
  const s = viewScale(v);
  if ("vertex" in t) {
    const c = g?.vertices?.find(([id]) => id === t.vertex)?.[1];
    return c ? { kind: "vertex", at: toSheet(v, c) } : null;
  }
  if ("edge" in t) {
    const c = g?.circles?.find(([id]) => id === t.edge);
    if (c) return { kind: "circle", center: toSheet(v, c[1]), r: c[2] * s };
    const pieces = (g?.edges ?? [])
      .filter(([id]) => id === t.edge)
      .map(([, pl]) => pl.map((q) => toSheet(v, q)))
      .filter((pl) => pl.length > 1);
    if (!pieces.length) return null;
    return pieces.length === 1 ? { kind: "edge", pts: pieces[0] } : { kind: "edge", pts: pieces[0], pieces };
  }
  return { kind: "vertex", at: localPointToSheet(v, t.point) };
}

const fmt = (mm: number) => `${+mm.toFixed(2)} mm`;

/** "Circle ⌀20 mm · Front view", "Edge 300 mm · Top view", "Vertex · Front view": the status bar's words for a pick. */
export function describePick(sheet: Sheet, g: ViewGeometry | undefined, pick: Pick): string {
  const v = sheet.views.find((x) => x.id === pick.view);
  const where = v ? viewTitle(v, sheet) : "the view";
  const t = pick.target;
  if ("vertex" in t) return `Vertex · ${where}`;
  if ("point" in t) return `Point · ${where}`;
  const c = g?.circles?.find(([id]) => id === t.edge);
  if (c) return `Circle ⌀${fmt(2 * c[2])} · ${where}`;
  const pl = g?.edges?.find(([id]) => id === t.edge)?.[1];
  if (!pl) return `Edge · ${where}`;
  let len = 0;
  for (let i = 1; i < pl.length; i++) len += Math.hypot(pl[i][0] - pl[i - 1][0], pl[i][1] - pl[i - 1][1]);
  return `${pl.length === 2 ? "Edge" : "Curve"} ${fmt(len)} · ${where}`;
}

/** Two picks are the same entity of the same view. */
export const samePick = (a: Pick, b: Pick) => a.view === b.view && JSON.stringify(a.target) === JSON.stringify(b.target);
