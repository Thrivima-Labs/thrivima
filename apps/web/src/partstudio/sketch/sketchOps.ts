/** Sketch editing operations: corner fillet, mirror (Trim is trim.ts). Pure functions on Sketch. */
import { formatLength } from "../../ui/format/numbers";
import { isRef, REF_ORIGIN } from "./refs";
import { constraintRefs, entityPoints, measure, pointMap, type SConstraint, type SEntity, type Sketch } from "./sketchModel";

type P = [number, number];
type Line = Extract<SEntity, { type: "line" }>;
const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1]];
const len = (a: P) => Math.hypot(a[0], a[1]);

/**
 * Hands out ids the way `nextId` does, remembering the ones it gave, so an
 * operation can name everything it creates before building the result.
 */
function idAllocator(s: Sketch) {
  const used = new Set<string>([...s.points.map((p) => p.id), ...s.entities.map((e) => e.id)]);
  return (prefix: string) => {
    let i = 1;
    while (used.has(`${prefix}${i}`)) i++;
    const id = `${prefix}${i}`;
    used.add(id);
    return id;
  };
}

// ---------------------------------------------------------------- fillet

/** A corner where exactly two lines meet, measured for a fillet. */
export interface Corner {
  pid: string;
  lines: [Line, Line];
  at: P;
  /** Unit vectors from the corner along each line. */
  dirs: [P, P];
  /** Each line's length. */
  lengths: [number, number];
  /** Half the angle between the lines. */
  half: number;
  /** Unit vector into the corner's opening, where the fillet's centre lies. */
  bisector: P;
  /** The largest radius: one that uses up the shorter line whole (see filletCorner). */
  maxRadius: number;
}

/**
 * The corner at point `pid`, or why it cannot take a fillet. Curves in `skip` (construction,
 * hidden helpers) are not sides of a corner: a centre rectangle's diagonals end in its corners
 * and used to make them three-line points that would not round (2d-c-08).
 */
export function cornerAt(s: Sketch, pid: string, skip?: ReadonlySet<string>): Corner | { error: string } {
  // A chain typed from 0, 0 starts on the origin itself: that corner rounds like any other (the axes
  // through it are reference lines, not sides of the corner).
  const lines = s.entities.filter((e): e is Line => e.type === "line" && !isRef(e.id) && !skip?.has(e.id) && (e.p1 === pid || e.p2 === pid));
  if (isRef(pid) && lines.length !== 2) return { error: "The origin can't take a fillet. Click a corner where two lines meet." };
  if (lines.length !== 2) return { error: "Pick a corner where exactly two lines meet." };
  const P = pointMap(s);
  const c = P.get(pid);
  if (!c) return { error: "Pick a corner where exactly two lines meet." };
  const at: P = [c.x, c.y];
  const far = (l: Line) => P.get(l.p1 === pid ? l.p2 : l.p1);
  const legs = lines.map((l) => {
    const q = far(l);
    const v = q ? sub([q.x, q.y], at) : ([0, 0] as P);
    const n = len(v);
    return { v: (n > 0 ? [v[0] / n, v[1] / n] : [0, 0]) as P, n };
  });
  if (legs.some((l) => l.n < 1e-9)) return { error: "One of these lines has no length, so there is no corner to round." };
  const cos = legs[0].v[0] * legs[1].v[0] + legs[0].v[1] * legs[1].v[1];
  const half = Math.acos(Math.max(-1, Math.min(1, cos))) / 2;
  if (half < 1e-3) return { error: "These lines overlap, so there is no corner to round." };
  if (half > Math.PI / 2 - 1e-3) return { error: "These lines meet in a straight line, so there is no corner to round." };
  const bis: P = [legs[0].v[0] + legs[1].v[0], legs[0].v[1] + legs[1].v[1]];
  const bl = len(bis);
  return {
    pid,
    lines: [lines[0], lines[1]],
    at,
    dirs: [legs[0].v, legs[1].v],
    lengths: [legs[0].n, legs[1].n],
    half,
    bisector: [bis[0] / bl, bis[1] / bl],
    maxRadius: Math.min(legs[0].n, legs[1].n) * Math.tan(half),
  };
}

/**
 * The point a Fillet click on `pid` means. A click on the origin, where a
 * chain typed from 0, 0 starts on a point of its own, picks the origin
 * first (2d-d-07): that chain's corner there is the one meant.
 */
export function filletPointFor(s: Sketch, pid: string): string {
  if (!isRef(pid)) return pid;
  // The session's sketch has the origin in it only while something refers to it.
  const o = pointMap(s).get(pid) ?? (pid === REF_ORIGIN ? { x: 0, y: 0 } : undefined);
  if (!o) return pid;
  const owns = (id: string) => s.entities.some((e) => !isRef(e.id) && (e.type === "line" ? e.p1 === id || e.p2 === id : e.type === "arc" ? e.start === id || e.end === id : false));
  if (owns(pid)) return pid;
  const tol = 1e-6 * Math.max(1, Math.abs(o.x), Math.abs(o.y));
  const twin = s.points.find((q) => !isRef(q.id) && Math.abs(q.x - o.x) <= tol && Math.abs(q.y - o.y) <= tol && owns(q.id));
  return twin?.id ?? pid;
}

/** Where a fillet of radius `r` touches the lines, and its centre. */
export function filletGeometry(c: Corner, r: number): { t0: P; t1: P; center: P } {
  const dist = r / Math.tan(c.half);
  const h = r / Math.sin(c.half);
  return {
    t0: [c.at[0] + c.dirs[0][0] * dist, c.at[1] + c.dirs[0][1] * dist],
    t1: [c.at[0] + c.dirs[1][0] * dist, c.at[1] + c.dirs[1][1] * dist],
    center: [c.at[0] + c.bisector[0] * h, c.at[1] + c.bisector[1] * h],
  };
}

/** The fillet arc of radius `r` as a polyline, for previews. */
export function filletArc(c: Corner, r: number, steps = 24): P[] {
  const { t0, t1, center } = filletGeometry(c, r);
  const a0 = Math.atan2(t0[1] - center[1], t0[0] - center[0]);
  let a1 = Math.atan2(t1[1] - center[1], t1[0] - center[0]);
  // The short way round: the arc faces the corner.
  while (a1 - a0 > Math.PI) a1 -= 2 * Math.PI;
  while (a0 - a1 > Math.PI) a1 += 2 * Math.PI;
  return Array.from({ length: steps + 1 }, (_, k) => {
    const t = a0 + ((a1 - a0) * k) / steps;
    return [center[0] + r * Math.cos(t), center[1] + r * Math.sin(t)] as P;
  });
}

/**
 * Drag to size: the radius whose arc passes under `pt`, measured along the
 * corner's bisector, so the arc follows the pointer.
 */
export function radiusTowards(c: Corner, pt: P): number {
  const d = (pt[0] - c.at[0]) * c.bisector[0] + (pt[1] - c.at[1]) * c.bisector[1];
  const s = Math.sin(c.half);
  // The arc's middle sits r(1/sin(half) - 1) from the corner.
  const r = d > 0 ? (d * s) / (1 - s) : 0;
  return Math.min(r, c.maxRadius * 0.999);
}

export type FilletResult =
  | { ok: true; sketch: Sketch; construction: string[]; arc: string }
  | { ok: false; error: string };

// Constraints that measure a line's length (not just its direction), which a
// fillet would change by shortening the line.
const measuresLength = (k: SConstraint, lineId: string) =>
  ((k.type === "length" || k.type === "midpoint") && k.line === lineId) || (k.type === "equal" && (k.a === lineId || k.b === lineId));

function retargetLines(k: SConstraint, to: Map<string, string>): SConstraint {
  const m = (id: string) => to.get(id) ?? id;
  switch (k.type) {
    case "length":
    case "midpoint":
      return to.has(k.line) ? { ...k, line: m(k.line) } : k;
    case "equal":
      return to.has(k.a) || to.has(k.b) ? { ...k, a: m(k.a), b: m(k.b) } : k;
    default:
      return k;
  }
}

/**
 * Rounds the corner at point `pid` with radius `r` (SK-7).
 *
 * Dimensions keep measuring to the sharp corner. When anything refers to the
 * corner point, or measures the length of either line, the corner stays as a
 * "virtual sharp": the point is kept on both lines' extensions, and lengths
 * that were measured along a line move to a construction line from its far
 * end to the corner. Directions (horizontal, parallel, angle…) stay on the
 * real lines. So an 80 × 50 rectangle stays 80 × 50 after a fillet.
 *
 * `construction` lists the construction lines the caller must add to the
 * sketch's construction set.
 */
export function filletCorner(s: Sketch, pid: string, r: number, skip?: ReadonlySet<string>): FilletResult {
  const c = cornerAt(s, pid, skip);
  if ("error" in c) return { ok: false, error: c.error };
  if (!(r > 0) || !Number.isFinite(r)) return { ok: false, error: "Enter a radius greater than zero." };
  const fits = 1 + 1e-7;
  if (r > c.maxRadius * fits) return { ok: false, error: `Too large for these lines: use ${formatLength(c.maxRadius)} or less.` };
  const [l0, l1] = c.lines;
  const { t0, t1, center } = filletGeometry(c, r);
  const fresh = idAllocator(s);
  // A radius that uses a line up whole (an R20 and an R10 on a 30 mm edge): the fillet starts at
  // the line's far end, and the line stays as construction from there to the sharp corner, so the
  // new arc is tangent to what it was and joins the next curve without a zero-length line.
  const along = r / Math.tan(c.half);
  const spent = c.lengths.map((L) => along >= L * (1 - 1e-7) && along <= L * fits);
  const farOf = (l: Line) => (l.p1 === pid ? l.p2 : l.p1);
  const id0 = spent[0] ? farOf(l0) : fresh("p"), id1 = spent[1] ? farOf(l1) : fresh("p"), idc = fresh("p"), aid = fresh("a");

  const cornerUsed =
    s.constraints.some((k) => constraintRefs(k).includes(pid)) ||
    s.entities.some((e) => e.id !== l0.id && e.id !== l1.id && entityPoints(e).includes(pid));
  const measured = [l0, l1].filter((l, k) => !spent[k] && s.constraints.some((k2) => measuresLength(k2, l.id)));
  const virtualSharp = cornerUsed || measured.length > 0 || spent.some(Boolean);

  const reattach = (l: Line, to: string, k: number): Line => (spent[k] ? l : l.p1 === pid ? { ...l, p1: to } : { ...l, p2: to });
  let points = [
    ...s.points,
    ...(spent[0] ? [] : [{ id: id0, x: t0[0], y: t0[1] }]),
    ...(spent[1] ? [] : [{ id: id1, x: t1[0], y: t1[1] }]),
    { id: idc, x: center[0], y: center[1] },
  ];
  const entities: SEntity[] = s.entities.map((e) => (e.id === l0.id ? reattach(l0, id0, 0) : e.id === l1.id ? reattach(l1, id1, 1) : e));
  // Arcs run counter-clockwise from start to end; this order takes the short way round.
  const crossZ = (t0[0] - center[0]) * (t1[1] - center[1]) - (t0[1] - center[1]) * (t1[0] - center[0]);
  const [st, en] = crossZ > 0 ? [id0, id1] : [id1, id0];
  entities.push({ type: "arc", id: aid, center: idc, start: st, end: en });
  let constraints: SConstraint[] = [
    ...s.constraints,
    { type: "tangent", a: l0.id, b: aid },
    { type: "tangent", a: l1.id, b: aid },
    { type: "radius", circle: aid, r },
  ];
  const construction: string[] = [l0, l1].filter((_, k) => spent[k]).map((l) => l.id);
  if (virtualSharp) {
    // The infinite lines meet at the sharp corner, so it follows them (a used-up line still ends there).
    constraints.push(...[l0, l1].filter((_, k) => !spent[k]).map((l): SConstraint => ({ type: "point_on_line", p: pid, line: l.id })));
    const to = new Map<string, string>();
    for (const l of measured) {
      const vid = fresh("l");
      entities.push({ type: "line", id: vid, p1: l.p1 === pid ? l.p2 : l.p1, p2: pid });
      construction.push(vid);
      to.set(l.id, vid);
    }
    constraints = constraints.map((k) => retargetLines(k, to));
  } else {
    // Nothing refers to the corner any more.
    points = points.filter((p) => p.id !== pid);
  }
  return { ok: true, sketch: { ...s, points, entities, constraints }, construction, arc: aid };
}

// ---------------------------------------------------------------- chamfer

/** How a chamfer is sized: one distance on both lines, a distance on each, or a distance and the bevel's angle to that line. */
export type ChamferSpec = { mode: "equal"; d: number } | { mode: "two"; d: number; d2: number } | { mode: "angle"; d: number; deg: number };

export type ChamferResult = { ok: true; sketch: Sketch; construction: string[]; line: string; ends: [P, P] } | { ok: false; error: string };

/**
 * How far along each of the corner's lines (in `c.lines` order) the bevel starts. The first value
 * is measured along line `first`; with an angle, the other leg follows from the triangle the
 * bevel cuts off (law of sines).
 */
export function chamferLegs(c: Corner, spec: ChamferSpec, first: 0 | 1 = 0): [number, number] | { error: string } {
  const pos = (v: number) => v > 0 && Number.isFinite(v);
  if (!pos(spec.d)) return { error: "Enter a distance greater than zero." };
  let other: number;
  if (spec.mode === "equal") other = spec.d;
  else if (spec.mode === "two") {
    if (!pos(spec.d2)) return { error: "Enter a second distance greater than zero." };
    other = spec.d2;
  } else {
    const a = (spec.deg * Math.PI) / 180, corner = 2 * c.half;
    if (!(a > 1e-9) || a >= Math.PI - corner - 1e-9) return { error: `The angle must be between 0° and ${formatAngle(180 - (corner * 180) / Math.PI)} at this corner.` };
    other = (spec.d * Math.sin(a)) / Math.sin(corner + a);
  }
  return first === 0 ? [spec.d, other] : [other, spec.d];
}

const formatAngle = (deg: number) => `${Math.round(deg * 100) / 100}°`;

/**
 * Cuts the corner at point `pid` off with a straight line (2d-c-13), as `filletCorner` rounds it:
 * the corner stays as a virtual sharp held on both lines' extensions, so the chamfer's distances
 * are dimensions from it (and lengths measured along a line move to a construction line to it).
 * A leg that uses its line up whole (a 10 mm chamfer on a 10 mm edge) leaves that line as
 * construction, and the bevel starts at its far end.
 */
export function chamferCorner(s: Sketch, pid: string, spec: ChamferSpec, first: 0 | 1 = 0, skip?: ReadonlySet<string>): ChamferResult {
  const c = cornerAt(s, pid, skip);
  if ("error" in c) return { ok: false, error: c.error.replace(/fillet/g, "chamfer").replace(/to round/g, "to cut") };
  const legs = chamferLegs(c, spec, first);
  if ("error" in legs) return { ok: false, error: legs.error };
  const fits = 1 + 1e-7;
  for (const k of [0, 1] as const) {
    if (legs[k] > c.lengths[k] * fits) {
      const room = spec.mode === "angle" && k !== first ? "a smaller distance or angle" : `${formatLength(c.lengths[k])} or less`;
      return { ok: false, error: `Too large for these lines: use ${room}.` };
    }
  }
  const [l0, l1] = c.lines;
  const spent = legs.map((d, k) => d >= c.lengths[k] * (1 - 1e-7));
  const fresh = idAllocator(s);
  const farOf = (l: Line) => (l.p1 === pid ? l.p2 : l.p1);
  const at = (k: 0 | 1): P => [c.at[0] + c.dirs[k][0] * legs[k], c.at[1] + c.dirs[k][1] * legs[k]];
  const ida = spent[0] ? farOf(l0) : fresh("p"), idb = spent[1] ? farOf(l1) : fresh("p"), lid = fresh("l");
  const A = at(0), B = at(1);
  const points = [...s.points, ...(spent[0] ? [] : [{ id: ida, x: A[0], y: A[1] }]), ...(spent[1] ? [] : [{ id: idb, x: B[0], y: B[1] }])];
  const reattach = (l: Line, to: string, k: number): Line => (spent[k] ? l : l.p1 === pid ? { ...l, p1: to } : { ...l, p2: to });
  const entities: SEntity[] = s.entities.map((e) => (e.id === l0.id ? reattach(l0, ida, 0) : e.id === l1.id ? reattach(l1, idb, 1) : e));
  entities.push({ type: "line", id: lid, p1: ida, p2: idb });
  const measured = [l0, l1].filter((l, k) => !spent[k] && s.constraints.some((x) => measuresLength(x, l.id)));
  let constraints: SConstraint[] = [...s.constraints, ...[l0, l1].filter((_, k) => !spent[k]).map((l): SConstraint => ({ type: "point_on_line", p: pid, line: l.id }))];
  // The sizes as dimensions from the sharp corner; a used-up leg is held by its own line already.
  const legEnd = [ida, idb];
  if (spec.mode === "angle" && !spent[0] && !spent[1]) {
    const line = [l0, l1][first];
    constraints.push({ type: "distance", a: pid, b: legEnd[first], d: legs[first] });
    const probe: Sketch = { ...s, points, entities, constraints };
    constraints.push({ type: "angle", a: line.id, b: lid, deg: measure(probe, { type: "angle", a: line.id, b: lid, deg: 0 }) });
  } else {
    for (const k of [0, 1] as const) if (!spent[k]) constraints.push({ type: "distance", a: pid, b: legEnd[k], d: legs[k] });
  }
  const construction: string[] = [l0, l1].filter((_, k) => spent[k]).map((l) => l.id);
  const to = new Map<string, string>();
  for (const l of measured) {
    const vid = fresh("l");
    entities.push({ type: "line", id: vid, p1: farOf(l), p2: pid });
    construction.push(vid);
    to.set(l.id, vid);
  }
  constraints = constraints.map((k) => retargetLines(k, to));
  return { ok: true, sketch: { ...s, points, entities, constraints }, construction, line: lid, ends: [A, B] };
}

// ---------------------------------------------------------------- mirror

export interface MirrorResult {
  sketch: Sketch;
  /** Each new entity with the one it copies, in the order they were made. */
  copies: { from: string; id: string }[];
}

/**
 * Mirrors entities across a line (SK-4). Each mirrored point gets a
 * symmetric constraint with its original, so the copy follows later edits;
 * points on the axis are shared. Mirrored circles also get an equal radius.
 * Null when nothing would be created.
 */
export function mirror(s: Sketch, ids: readonly string[], axisId: string): MirrorResult | null {
  const axis = s.entities.find((e) => e.id === axisId);
  if (axis?.type !== "line") return null;
  const P = pointMap(s);
  const a = P.get(axis.p1), b = P.get(axis.p2);
  if (!a || !b) return null;
  const d = [b.x - a.x, b.y - a.y];
  const dl = d[0] ** 2 + d[1] ** 2;
  if (dl < 1e-18) return null;
  const reflect = (x: number, y: number): P => {
    const t = ((x - a.x) * d[0] + (y - a.y) * d[1]) / dl;
    const fx = a.x + d[0] * t, fy = a.y + d[1] * t;
    return [2 * fx - x, 2 * fy - y];
  };
  const fresh = idAllocator(s);
  const points = [...s.points];
  const entities = [...s.entities];
  const constraints = [...s.constraints];
  const mapped = new Map<string, string>();
  const mapPoint = (pid: string): string => {
    if (pid === axis.p1 || pid === axis.p2) return pid;
    const known = mapped.get(pid);
    if (known) return known;
    const p = P.get(pid);
    if (!p) return pid;
    const [x, y] = reflect(p.x, p.y);
    // A point on the axis is its own mirror image.
    if (Math.hypot(x - p.x, y - p.y) < 1e-9) {
      mapped.set(pid, pid);
      return pid;
    }
    const id = fresh("p");
    points.push({ id, x, y });
    constraints.push({ type: "symmetric", a: pid, b: id, line: axisId });
    mapped.set(pid, id);
    return id;
  };
  const copies: { from: string; id: string }[] = [];
  for (const id of new Set(ids)) {
    const e = s.entities.find((x) => x.id === id);
    if (!e || e.id === axisId) continue;
    // Mapped points are computed before the new entity is built: they add
    // points and constraints of their own (the old code lost them, SK-4).
    if (e.type === "line") {
      const p1 = mapPoint(e.p1), p2 = mapPoint(e.p2);
      // A line lying on the axis is its own mirror image.
      if (p1 === e.p1 && p2 === e.p2) continue;
      const nid = fresh("l");
      entities.push({ type: "line", id: nid, p1, p2 });
      copies.push({ from: e.id, id: nid });
    } else if (e.type === "circle") {
      const center = mapPoint(e.center);
      const nid = fresh("c");
      entities.push({ type: "circle", id: nid, center, r: e.r });
      constraints.push({ type: "equal", a: e.id, b: nid });
      copies.push({ from: e.id, id: nid });
    } else if (e.type === "arc") {
      // Mirroring reverses the direction of travel: swap start and end.
      const center = mapPoint(e.center), start = mapPoint(e.end), end = mapPoint(e.start);
      const nid = fresh("a");
      entities.push({ type: "arc", id: nid, center, start, end });
      copies.push({ from: e.id, id: nid });
    } else if (e.type === "ellipse" || e.type === "elliptical_arc") {
      // The mirror image keeps the ratio; its minor point (a quarter turn
      // counter-clockwise) would land on the wrong side, so it is not copied.
      const center = mapPoint(e.center), major = mapPoint(e.major);
      const nid = fresh("e");
      entities.push(
        e.type === "ellipse"
          ? { type: "ellipse", id: nid, center, major, ratio: e.ratio }
          : { type: "elliptical_arc", id: nid, center, major, ratio: e.ratio, start: mapPoint(e.end), end: mapPoint(e.start) },
      );
      copies.push({ from: e.id, id: nid });
    } else {
      // A spline's mirror image is the spline through (or on) the mirrored points.
      const nid = fresh("s");
      entities.push({ ...e, id: nid, points: e.points.map(mapPoint) });
      copies.push({ from: e.id, id: nid });
    }
  }
  return copies.length ? { sketch: { points, entities, constraints }, copies } : null;
}
