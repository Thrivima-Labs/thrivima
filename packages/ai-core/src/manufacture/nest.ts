/**
 * Nesting: flat outlines onto stock sheets by greedy bottom-left with
 * rotation. Pure, deterministic and polygon-exact (a circle is a circle, not
 * its bounding square), so a plate with a bolt circle nests where a box would
 * not.
 *
 * Parts go in by area, largest first, onto the first sheet where they fit,
 * else a new sheet. On a sheet a part is tried in every allowed rotation at
 * candidate corners (the margin, and just past the right and top of every
 * part already placed), lowest then leftmost; the first free spot is then
 * slid down and left until it touches, which is what lets a part tuck into
 * the pocket an earlier part left. Of the rotations the one that ends
 * lowest wins. Holes are not nested into: a part sits in the outer outline of
 * every other (the cheap side of "greedy").
 */
import { area, bboxOf, insideWithGap, type P2, polygonsConflict, rotatePts, shiftPts, signedArea } from "./geom";

export interface NestPartIn {
  /** Unique id of the part; copies share it. */
  id: string;
  name: string;
  /** The outer outline as a polygon, flat coordinates (arcs already flattened). */
  outline: P2[];
  /** Net material area (outline minus holes), mm². */
  area: number;
  quantity: number;
  /** Allowed rotations in degrees; default the options'. A grain-locked part gives [0, 180]. */
  rotations?: number[];
  /** Cut-outs, flat coordinates: smaller parts may be nested inside them (part-in-part). */
  holes?: P2[][];
}

export interface NestOptions {
  /** Usable sheet size, mm. */
  width: number;
  height: number;
  /** Clear border all round the sheet, mm. */
  margin?: number;
  /** Least gap between two parts (kerf plus web), mm. */
  spacing?: number;
  /** Rotations tried, degrees; default 0, 90, 180, 270. */
  rotations?: number[];
  /** Stop adding sheets at this many; what is left over is reported as unplaced. */
  maxSheets?: number;
  /** Nest small parts inside larger parts' cut-outs (default true). */
  partInPart?: boolean;
}

export interface Placement {
  id: string;
  name: string;
  /** 1-based copy number of the part. */
  copy: number;
  /** Where the rotated outline's bounding-box corner sits on the sheet. */
  x: number;
  y: number;
  /** Degrees counter-clockwise, applied about the flat's origin before the corner is placed. */
  rotation: number;
  /** Extent after rotation. */
  w: number;
  h: number;
  area: number;
}

export interface NestedSheet {
  index: number;
  width: number;
  height: number;
  placements: Placement[];
  /** Net material of the parts, mm². */
  used_area: number;
  /** used_area / sheet area, 0..1. */
  utilisation: number;
}

export interface NestResult {
  sheets: NestedSheet[];
  unplaced: { id: string; name: string; copy: number; reason: string }[];
}

type Score = "low" | "narrow";

interface Shape { rotation: number; pts: P2[]; w: number; h: number; holes: P2[][] }
interface Placed { pts: P2[]; x0: number; y0: number; x1: number; y1: number; /** Inside corners (notches) where another part may sit. */ reflex: P2[]; /** Cut-outs big enough to take a part, on the sheet. */ holes: P2[][] }

const EPS = 1e-6;

/** The outline rotated by `rotation`, its bounding-box corner at the origin. */
function shapeAt(outline: readonly P2[], rotation: number, holes: readonly P2[][] = []): Shape {
  const r = rotatePts(outline, rotation);
  const b = bboxOf(r);
  return { rotation, pts: shiftPts(r, -b.min[0], -b.min[1]), w: b.max[0] - b.min[0], h: b.max[1] - b.min[1], holes: holes.map((h) => shiftPts(rotatePts(h, rotation), -b.min[0], -b.min[1])) };
}

/** How a part's flat coordinates move to the sheet for a placement: rotate about the origin, then shift by this. */
export function placementShift(outline: readonly P2[], p: Pick<Placement, "x" | "y" | "rotation">): [number, number] {
  const b = bboxOf(rotatePts(outline, p.rotation));
  return [p.x - b.min[0], p.y - b.min[1]];
}

/** The vertices where an outline turns inwards: a smaller part can tuck into the corner they make. */
function reflexVertices(pts: readonly P2[]): P2[] {
  const sign = Math.sign(signedArea(pts)) || 1;
  const out: P2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[(i + pts.length - 1) % pts.length], b = pts[i], c = pts[(i + 1) % pts.length];
    const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    // A nearly straight turn (a flattened arc) is not a notch.
    if (cr * sign < -1e-6 * Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.hypot(c[0] - b[0], c[1] - b[1]) - 1e-9) out.push(b);
  }
  return out;
}

class Sheet {
  placed: Placed[] = [];
  placements: Placement[] = [];
  used = 0;
  readonly width: number;
  readonly height: number;
  readonly margin: number;
  readonly gap: number;
  readonly partInPart: boolean;
  constructor(width: number, height: number, margin: number, gap: number, partInPart = true) {
    this.width = width;
    this.height = height;
    this.margin = margin;
    this.gap = gap;
    this.partInPart = partInPart;
  }

  private free(s: Shape, x: number, y: number): boolean {
    const m = this.margin;
    if (x < m - EPS || y < m - EPS || x + s.w > this.width - m + EPS || y + s.h > this.height - m + EPS) return false;
    const g = this.gap;
    let moved: P2[] | null = null;
    for (const q of this.placed) {
      if (x + s.w + g <= q.x0 + EPS || q.x1 + g <= x + EPS || y + s.h + g <= q.y0 + EPS || q.y1 + g <= y + EPS) continue;
      moved ??= shiftPts(s.pts, x, y);
      if (!polygonsConflict(q.pts, moved, g)) continue;
      // Inside one of q's cut-outs, clear of its edges, is free (part-in-part).
      const mv = moved;
      if (!q.holes.some((h) => insideWithGap(mv, h, g))) return false;
    }
    return true;
  }

  private slide(s: Shape, x: number, y: number): [number, number] {
    for (let round = 0; round < 3; round++) {
      const x0 = x, y0 = y;
      for (const step of [32, 16, 8, 4, 2, 1, 0.5, 0.25, 0.1]) while (this.free(s, x, y - step)) y -= step;
      for (const step of [32, 16, 8, 4, 2, 1, 0.5, 0.25, 0.1]) while (this.free(s, x - step, y)) x -= step;
      if (x === x0 && y === y0) break;
    }
    return [x, y];
  }

  /** The best spot for the part: lowest finished height, then leftmost, over every rotation. */
  find(shapes: Shape[], score: Score): { shape: Shape; x: number; y: number } | null {
    const m = this.margin, g = this.gap;
    const xs = [...new Set([m, ...this.placed.map((q) => q.x1 + g)])].sort((a, b) => a - b);
    const ys = [...new Set([m, ...this.placed.map((q) => q.y1 + g)])].sort((a, b) => a - b);
    let best: { shape: Shape; x: number; y: number } | null = null;
    for (const s of shapes) {
      let at: [number, number] | null = null;
      // Corners first (lowest, then leftmost), then the inside corners of earlier parts; the lower of the two wins.
      search: for (const y of ys) {
        if (y + s.h > this.height - m + EPS) break;
        for (const x of xs) {
          if (x + s.w > this.width - m + EPS) break;
          if (this.free(s, x, y)) {
            at = [x, y];
            break search;
          }
        }
      }
      // Cut-outs of earlier parts: their lower left corner, then slid into place.
      if (this.partInPart)
        for (const q of this.placed)
          for (const h of q.holes) {
            const hb = bboxOf(h);
            if (hb.max[0] - hb.min[0] < s.w + 2 * g - EPS || hb.max[1] - hb.min[1] < s.h + 2 * g - EPS) continue;
            for (const [x, y] of [[hb.min[0] + g, hb.min[1] + g], [(hb.min[0] + hb.max[0] - s.w) / 2, (hb.min[1] + hb.max[1] - s.h) / 2]] as P2[]) {
              if ((!at || y < at[1] - EPS || (Math.abs(y - at[1]) <= EPS && x < at[0] - EPS)) && this.free(s, x, y)) {
                at = [x, y];
                break;
              }
            }
          }
      for (const q of this.placed) {
        for (const v of q.reflex) {
          const x = v[0] + g, y = v[1] + g;
          if ((!at || y < at[1] - EPS || (Math.abs(y - at[1]) <= EPS && x < at[0] - EPS)) && this.free(s, x, y)) at = [x, y];
        }
      }
      if (!at) continue;
      const [x, y] = this.slide(s, at[0], at[1]);
      // "low": the rotation that ends lowest (fills in rows along the sheet's length); "narrow": the one that ends leftmost (fills in columns).
      const cand = score === "low" ? [y + s.h, x] : [x + s.w, y];
      const cur = best ? (score === "low" ? [best.y + best.shape.h, best.x] : [best.x + best.shape.w, best.y]) : null;
      if (!cur || cand[0] < cur[0] - EPS || (Math.abs(cand[0] - cur[0]) <= EPS && cand[1] < cur[1] - EPS)) best = { shape: s, x, y };
    }
    return best;
  }

  add(p: NestPartIn, copy: number, s: Shape, x: number, y: number) {
    const pts = shiftPts(s.pts, x, y);
    const holes = this.partInPart ? s.holes.filter((h) => area(h) > 100).map((h) => shiftPts(h, x, y)) : [];
    this.placed.push({ pts, x0: x, y0: y, x1: x + s.w, y1: y + s.h, reflex: reflexVertices(pts), holes });
    this.placements.push({ id: p.id, name: p.name, copy, x, y, rotation: s.rotation, w: s.w, h: s.h, area: p.area });
    this.used += p.area;
  }
}

/** One greedy pass: parts in the given order, rotations scored one way. */
function pass(parts: readonly NestPartIn[], o: NestOptions, order: "area" | "long", score: Score): NestResult {
  const margin = o.margin ?? 0, gap = o.spacing ?? 0;
  const rotations = o.rotations?.length ? o.rotations : [0, 90, 180, 270];
  const sheets: Sheet[] = [];
  const unplaced: NestResult["unplaced"] = [];
  const items = parts
    .flatMap((p) => Array.from({ length: Math.max(0, Math.round(p.quantity)) }, (_, i) => ({ p, copy: i + 1 })))
    .map((it) => {
      const rots = it.p.rotations?.length ? it.p.rotations : rotations;
      const b = bboxOf(it.p.outline);
      return { ...it, rots, box: (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]), long: Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1]) };
    })
    .sort((a, b) => (order === "area" ? b.box - a.box : b.long - a.long) || b.box - a.box || b.p.area - a.p.area || a.p.name.localeCompare(b.p.name) || a.copy - b.copy);
  const shapeCache = new Map<string, Shape[]>();
  for (const it of items) {
    const key = `${it.p.id}|${it.rots.join(",")}`;
    let shapes = shapeCache.get(key);
    if (!shapes) {
      shapes = [...new Set(it.rots.map((r) => ((r % 360) + 360) % 360))].map((r) => shapeAt(it.p.outline, r, it.p.holes ?? []));
      shapeCache.set(key, shapes);
    }
    const fits = shapes.filter((s) => s.w <= o.width - 2 * margin + EPS && s.h <= o.height - 2 * margin + EPS);
    if (!fits.length) {
      const b = bboxOf(it.p.outline);
      unplaced.push({ id: it.p.id, name: it.p.name, copy: it.copy, reason: `${(b.max[0] - b.min[0]).toFixed(1)} × ${(b.max[1] - b.min[1]).toFixed(1)} mm does not fit a ${o.width} × ${o.height} mm sheet with a ${margin} mm border` });
      continue;
    }
    let done = false;
    for (const sh of sheets) {
      const at = sh.find(fits, score);
      if (at) {
        sh.add(it.p, it.copy, at.shape, at.x, at.y);
        done = true;
        break;
      }
    }
    if (done) continue;
    if (o.maxSheets != null && sheets.length >= o.maxSheets) {
      unplaced.push({ id: it.p.id, name: it.p.name, copy: it.copy, reason: `no room within ${o.maxSheets} sheet${o.maxSheets === 1 ? "" : "s"}` });
      continue;
    }
    const sh = new Sheet(o.width, o.height, margin, gap, o.partInPart !== false);
    const at = sh.find(fits, score);
    if (!at) {
      unplaced.push({ id: it.p.id, name: it.p.name, copy: it.copy, reason: "no position found on an empty sheet" });
      continue;
    }
    sh.add(it.p, it.copy, at.shape, at.x, at.y);
    sheets.push(sh);
  }
  return {
    sheets: sheets.map((s, i) => ({ index: i + 1, width: s.width, height: s.height, placements: s.placements, used_area: s.used, utilisation: s.used / (s.width * s.height) })),
    unplaced,
  };
}

/**
 * Nests the parts. A greedy pass is quick but unlucky on some sets (the rotation that ends lowest can leave no room
 * for its twin), so four passes run, parts by bounding-box area or by longest side, rotations scored lowest-first or
 * leftmost-first, and the best is kept: fewest sheets, then the parts packed onto the earliest sheets (which leaves
 * the last one as the biggest offcut).
 */
export function nest(parts: readonly NestPartIn[], o: NestOptions): NestResult {
  let best: NestResult | null = null;
  let bestKey = [Infinity, Infinity, 0];
  for (const [order, score] of [["area", "low"], ["area", "narrow"], ["long", "low"], ["long", "narrow"]] as ["area" | "long", Score][]) {
    const r = pass(parts, o, order, score);
    const key = [r.sheets.length, r.unplaced.length, -r.sheets.reduce((s, x) => s + x.utilisation ** 2, 0)];
    if (!best || key[0] < bestKey[0] || (key[0] === bestKey[0] && (key[1] < bestKey[1] || (key[1] === bestKey[1] && key[2] < bestKey[2] - 1e-9)))) {
      best = r;
      bestKey = key;
    }
  }
  return best!;
}
