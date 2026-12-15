/**
 * Pick rules shared by click, hover, double-click and "select other". Pure
 * functions over ray-cast candidates, so they are unit-tested without WebGL.
 */
import type { ViewportHit } from "./compat";
import { DRAG_SLOP_PX } from "./navigation";
import type { PickHit, PickKind, Vec3 } from "./types";

export const ALL_PICK_KINDS: ReadonlySet<PickKind> = new Set<PickKind>(["vertex", "edge", "face", "body", "plane", "sketch-region", "sketch-point", "sketch-curve"]);

export interface FilterProps {
  pickFilter?: ReadonlySet<PickKind> | "none";
  pickingEnabled?: boolean;
}

/** The filter in force: none while picking is off, every kind when no filter is given. */
export function effectiveFilter(p: FilterProps): ReadonlySet<PickKind> | "none" {
  if (p.pickingEnabled === false) return "none";
  return p.pickFilter ?? ALL_PICK_KINDS;
}

/** Edges are ray-cast only when the filter can return one. */
export const wantsEdges = (filter: ReadonlySet<PickKind> | "none") => filter !== "none" && filter.has("edge");

/** Origin planes are ray-cast only when the filter can return one. */
export const wantsPlanes = (filter: ReadonlySet<PickKind> | "none") => filter !== "none" && filter.has("plane");

/** The nearest mesh triangle under the cursor. `face` is unset for meshes without B-rep faces. */
export interface SurfaceCandidate {
  body: string;
  face?: string;
  point: Vec3;
  normal?: Vec3;
  depth: number;
}

/** The nearest edge segment under the cursor. */
export interface EdgeCandidate {
  body: string;
  edge: string;
  point: Vec3;
  depth: number;
}

const surfaceHit = (s: SurfaceCandidate): ViewportHit =>
  s.face
    ? { ref: s.face, kind: "face", body: s.body, face: s.face, point: s.point, normal: s.normal, depth: s.depth }
    : { ref: `body:${s.body}`, kind: "body", body: s.body, point: s.point, normal: s.normal, depth: s.depth };

const edgeHit = (e: EdgeCandidate): ViewportHit => ({ ref: e.edge, kind: "edge", body: e.body, edge: e.edge, point: e.point, depth: e.depth });

/**
 * Within a few pixels of depth, smaller things win (C1 picking): points over
 * curves and edges, those over regions, regions over faces and bodies, and
 * those over origin planes. A sketch drawn on a face is then picked over the
 * face, an edge over the faces it bounds, and the end face of a part sitting
 * on Top over Top.
 */
export const KIND_RANK: Readonly<Record<PickKind, number>> = {
  vertex: 0,
  "sketch-point": 0,
  edge: 1,
  "sketch-curve": 1,
  "sketch-region": 2,
  face: 3,
  plane: 4,
  body: 3,
};

/**
 * `h` as the filter wants it: as it is, as its body when only bodies may be
 * picked, or null. (An edge never becomes its face here: the face is a hit
 * of its own in the same ray cast.)
 */
function allowed(h: ViewportHit, filter: ReadonlySet<PickKind>): ViewportHit | null {
  if (filter.has(h.kind)) return h;
  if (filter.has("body") && h.body) return h.kind === "body" ? h : { ...h, ref: `body:${h.body}`, kind: "body", face: undefined, edge: undefined };
  return null;
}

/** Every allowed hit, one per ref (the nearest), nearest first: "select other" (Alt+click). */
export function listPicks(hits: readonly ViewportHit[], filter: ReadonlySet<PickKind> | "none"): ViewportHit[] {
  if (filter === "none") return [];
  const out = new Map<string, ViewportHit>();
  for (const raw of hits) {
    const h = allowed(raw, filter);
    if (!h) continue;
    const prev = out.get(h.ref);
    if (!prev || h.depth < prev.depth) out.set(h.ref, h);
  }
  return [...out.values()].sort((a, b) => a.depth - b.depth);
}

/**
 * Exactly one hit for one click, from every hit of the view's single ray
 * cast (bodies, edges, origin planes, pickable sources): the nearest allowed
 * hit, unless something smaller lies within `slackAt(depth)` of it (world
 * units: a few pixels at that depth), in which case the smallest of those
 * wins (KIND_RANK), then the nearest.
 */
export function choosePick(hits: readonly ViewportHit[], filter: ReadonlySet<PickKind> | "none", slackAt: (depth: number) => number, prefer?: PickKind): ViewportHit | null {
  // A field that takes this kind first (Extrude's profiles: sketch regions) gets the nearest one under the
  // pointer, behind a part's face or not: a region drawn on Top under a plate was out of reach and the click
  // took the plate's face instead (usability run).
  if (prefer && filter !== "none" && filter.has(prefer)) {
    const own = listPicks(hits, filter).find((h) => h.kind === prefer);
    if (own) return own;
  }
  // Solid surfaces hide what lies behind them, whatever the filter takes:
  // with only edges pickable, an edge behind a face is still out of reach.
  let surface = Infinity;
  for (const h of hits) if (h.kind === "face" || h.kind === "body") surface = Math.min(surface, h.depth);
  const reach = surface + (Number.isFinite(surface) ? slackAt(surface) : 0);
  const list = listPicks(hits, filter).filter((h) => h.depth <= reach);
  if (!list.length) return null;
  const limit = list[0].depth + slackAt(list[0].depth);
  let best = list[0];
  for (const h of list) {
    if (h.depth > limit) break;
    const rank = KIND_RANK[h.kind] - KIND_RANK[best.kind];
    // Same size and both measured on screen: the one nearer the pointer.
    if (rank < 0 || (rank === 0 && h.distPx != null && best.distPx != null && h.distPx < best.distPx)) best = h;
  }
  return best;
}

/** The hits of a ray cast as C1 hits: surface and edge candidates of bodies. */
export const surfaceToHit = (s: SurfaceCandidate): ViewportHit => surfaceHit(s);
export const edgeToHit = (e: EdgeCandidate): ViewportHit => edgeHit(e);

/** A hit from a source that is not a body (origin planes, sketches) in the migration shape: no body is "". */
export const foreignHit = (h: PickHit): ViewportHit => ({ ...h, body: h.body ?? "" });

// ------------------------------------------------------------ tolerances

/** Sketched curves and points: thin (1.25 px) and often on a face, so a wider reach than edges. */
export const SKETCH_CURVE_PICK_PX = 12;
/** Sketch points: a little under the curves' reach, so a short line is still a line away from its ends. */
export const SKETCH_POINT_PICK_PX = 10;

/**
 * A pick tolerance in CSS px for this display. The base is in CSS px, which
 * already keeps its physical size on a high-density screen; below 1 dppx
 * (browser zoomed out) a CSS px is smaller than a device px, so the reach
 * grows to keep the same size under the finger or mouse (at most double).
 * A coarse pointer (touch, pen) gets half as much again.
 */
export function pickPx(base: number, dpr: number, coarse = false): number {
  const d = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const px = base * Math.min(2, Math.max(1, 1 / d));
  return coarse ? px * 1.5 : px;
}

/** This display's density and pointer, for pickPx; 1 and fine outside a browser (tests). */
export function displayPick(): { dpr: number; coarse: boolean } {
  if (typeof window === "undefined") return { dpr: 1, coarse: false };
  let coarse = false;
  try {
    coarse = !!window.matchMedia?.("(pointer: coarse)").matches;
  } catch {
    /* no media queries: a mouse */
  }
  return { dpr: window.devicePixelRatio || 1, coarse };
}

/** `base` CSS px as a tolerance for this display (pickPx with displayPick). */
export function displayPickPx(base: number): number {
  const d = displayPick();
  return pickPx(base, d.dpr, d.coarse);
}

/**
 * Points (vertices, sketch points) under a finger reach at least this far, in
 * CSS px: about half a fingertip's contact (7 to 10 mm across on a phone).
 * Mouse and pen reaches are unchanged; nothing drawn changes size.
 */
export const FINGER_POINT_PICK_PX = 22;

/** A point's pick tolerance for this display: displayPickPx, and at least FINGER_POINT_PICK_PX under a coarse pointer. */
export function displayPointPickPx(base: number): number {
  const d = displayPick();
  const px = pickPx(base, d.dpr, d.coarse);
  return d.coarse ? Math.max(px, FINGER_POINT_PICK_PX) : px;
}

// ------------------------------------------------------- select other (cycling)

/** Kinds a sketch is made of: what Alt-click finds under a solid. */
export const SKETCH_PICK_KINDS: ReadonlySet<PickKind> = new Set<PickKind>(["sketch-point", "sketch-curve", "sketch-region"]);

/**
 * Pick-through (Alt-click): the sketch entity under the pointer as if no solid
 * were in front of it, or null when the ray meets no sketch. Points beat
 * curves beat regions within the depth slack, as in choosePick.
 */
export function pickThrough(hits: readonly ViewportHit[], filter: ReadonlySet<PickKind> | "none", slackAt: (depth: number) => number): ViewportHit | null {
  if (filter === "none") return null;
  const sketchOnly = hits.filter((h) => SKETCH_PICK_KINDS.has(h.kind));
  const kinds = new Set([...filter].filter((k) => SKETCH_PICK_KINDS.has(k)));
  return kinds.size ? choosePick(sketchOnly, kinds, slackAt) : null;
}

/** The candidates a cycle steps through: `first` (what the click picked), then the rest nearest first. */
export function cycleOrder(first: ViewportHit | null, candidates: readonly ViewportHit[]): ViewportHit[] {
  if (!first) return [...candidates];
  return [first, ...candidates.filter((h) => h.ref !== first.ref)];
}

/** A cycle in progress: where it was started and what it steps through. */
export interface PickCycle {
  x: number;
  y: number;
  /** When the last click of the cycle happened (ms). */
  t: number;
  refs: readonly string[];
  hits: readonly ViewportHit[];
  index: number;
}

/** A click this soon after the last one is the second half of a double-click, not "next". */
export const CYCLE_DOUBLE_CLICK_MS = 350;

export interface CycleClick {
  x: number;
  y: number;
  t: number;
  /** Alt-click: pick-through on a fresh spot, then the next candidate. */
  alt: boolean;
  /** Plain repeated clicks step too (outside dialogs, where a repeated click would toggle). */
  repeat: boolean;
}

export type CycleStep =
  /** Use `hit` (null: nothing there) and keep `cycle` for the next click. */
  | { kind: "pick"; hit: ViewportHit | null; cycle: PickCycle | null }
  /** The second click of a double-click: change nothing. */
  | { kind: "ignore"; cycle: PickCycle | null };

const sameRefs = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((r, i) => r === b[i]);

/**
 * One click with "select other" (pure, so it is unit-tested):
 * - a click on a new spot (or over different candidates) starts a cycle on
 *   what a plain click picks, or with Alt on the sketch under the solid;
 * - Alt-click, or a plain click when `repeat`, on the same spot steps to the
 *   next candidate, wrapping round;
 * - a plain click within CYCLE_DOUBLE_CLICK_MS of the last is the second half
 *   of a double-click and changes nothing.
 */
export function cycleClick(
  prev: PickCycle | null,
  click: CycleClick,
  normal: ViewportHit | null,
  through: ViewportHit | null,
  candidates: readonly ViewportHit[],
): CycleStep {
  const near = prev && Math.hypot(click.x - prev.x, click.y - prev.y) < CLICK_SLOP_PX;
  const order0 = cycleOrder(normal, candidates);
  const refs = [...new Set(order0.map((h) => h.ref))].sort();
  const same = !!near && sameRefs(refs, prev!.refs);
  if (same && !click.alt && click.t - prev!.t < CYCLE_DOUBLE_CLICK_MS) return { kind: "ignore", cycle: { ...prev!, t: click.t } };
  if (same && (click.alt || click.repeat) && prev!.hits.length > 1) {
    const index = (prev!.index + 1) % prev!.hits.length;
    return { kind: "pick", hit: prev!.hits[index], cycle: { ...prev!, t: click.t, index } };
  }
  const first = click.alt ? through ?? order0[1] ?? normal : normal;
  const hits = cycleOrder(first, order0);
  const cycle = hits.length ? { x: click.x, y: click.y, t: click.t, refs, hits, index: 0 } : null;
  return { kind: "pick", hit: first, cycle };
}

/** A press and release closer than this (CSS px) are a click, not a drag (plan §2.6). */
export const CLICK_SLOP_PX = DRAG_SLOP_PX;

export const isClick = (down: { x: number; y: number }, up: { x: number; y: number }) => Math.hypot(up.x - down.x, up.y - down.y) < CLICK_SLOP_PX;
