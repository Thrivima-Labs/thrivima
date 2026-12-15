/**
 * How parts sit relative to each other, in words and millimetres, for the
 * assistants: per axis a gap, touching or an overlap; one box inside another;
 * the closest pair of facing planar faces (what a planar or fastened mate, or
 * "move it until it touches", needs) with the move that closes the gap; flush
 * faces; coaxial or nearly coaxial round faces. The Component context, the
 * Assembly context and get_relations share it. It goes with every message,
 * so pairs are chosen (every pair for a few parts, nearest neighbours for
 * many) and the output has a hard size cap.
 */
import { applyM, boxMoved, rotateM, type AssemblyData, type Box, type Connector, type Instance, type M16 } from "./assembly";
import type { BodyView, FaceInfo, Vec3 } from "./types";

export const TOUCH_MM = 0.01;
const COS1 = Math.cos(Math.PI / 180);
const r2 = (n: number) => Math.round(n * 100) / 100 || 0;
const rv = (v: readonly number[]): Vec3 => [r2(v[0]), r2(v[1]), r2(v[2])];
const sub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scale = (a: readonly number[], s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const len = (a: readonly number[]) => Math.hypot(a[0], a[1], a[2]);
const AX = ["X", "Y", "Z"];
const WORDS = [["to the right of", "to the left of"], ["on the +Y side of", "on the −Y side of"], ["above", "below"]];

export interface SpatialPart { id: string; name: string; box: Box; faces?: readonly FaceInfo[] }

interface AxisRel { k: number; side: 1 | -1 | 0; gap: number; overlap: number; cd: number }

function axisRel(A: Box, B: Box, k: number): AxisRel {
  const up = B.min[k] - A.max[k], down = A.min[k] - B.max[k];
  const cd = (B.min[k] + B.max[k] - A.min[k] - A.max[k]) / 2;
  if (up >= -TOUCH_MM) return { k, side: 1, gap: Math.max(0, up), overlap: 0, cd };
  if (down >= -TOUCH_MM) return { k, side: -1, gap: Math.max(0, down), overlap: 0, cd };
  return { k, side: 0, gap: 0, overlap: Math.min(A.max[k], B.max[k]) - Math.max(A.min[k], B.min[k]), cd };
}

const sideOf = (x: AxisRel) => `${x.side > 0 ? "+" : "−"}${AX[x.k]}`;
const axisText = (x: AxisRel) =>
  x.side === 0 ? `overlap ${r2(x.overlap)} mm${Math.abs(x.cd) <= 0.5 ? ", centred" : ""}` : x.gap <= TOUCH_MM ? `touching, b on ${sideOf(x)}` : `gap ${r2(x.gap)} mm, b on ${sideOf(x)}`;
const within = (I: Box, O: Box) => [0, 1, 2].every((k) => I.min[k] >= O.min[k] - TOUCH_MM && I.max[k] <= O.max[k] + TOUCH_MM);
const vol = (b: Box) => (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2]);
const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : xs[0]);

/** Distance between two boxes (0 when they touch or overlap). */
export const boxGap = (A: Box, B: Box) => Math.hypot(...[0, 1, 2].map((k) => Math.max(0, B.min[k] - A.max[k], A.min[k] - B.max[k])));

function sentence(a: string, b: string, ax: AxisRel[], A: Box, B: Box): string {
  const sep = ax.filter((x) => x.side !== 0).sort((x, y) => y.gap - x.gap);
  const centred = ax.filter((x) => x.side === 0 && Math.abs(x.cd) <= 0.5).map((x) => AX[x.k]);
  const over = ax.filter((x) => x.side === 0 && Math.abs(x.cd) > 0.5).map((x) => AX[x.k]);
  const tail = `${centred.length ? `; centred in ${list(centred)} (within 0.5 mm)` : ""}${over.length ? `; overlapping in ${list(over)}` : ""}`;
  if (!sep.length) {
    if (within(B, A)) return `${b} is inside ${a}'s bounding box${tail}`;
    if (within(A, B)) return `${a} is inside ${b}'s bounding box${tail}`;
    const v = vol({ min: [0, 1, 2].map((k) => Math.max(A.min[k], B.min[k])) as Vec3, max: [0, 1, 2].map((k) => Math.min(A.max[k], B.max[k])) as Vec3 });
    const small = Math.min(vol(A), vol(B));
    return `${b} and ${a} interpenetrate: their boxes share ${r2(v)} mm³${small > 0 ? ` (${Math.round((100 * v) / small)} % of the smaller)` : ""}${tail}`;
  }
  const [m, ...rest] = sep;
  const gapWords = (x: AxisRel) => (x.gap <= TOUCH_MM ? "touching (gap 0 mm)" : `${r2(x.gap)} mm away`);
  // "on the +Y side of" already names its axis.
  const paren = (x: AxisRel) => (x.k === 1 ? "" : ` (${sideOf(x)})`);
  let s = `${b} is ${rest.length ? "" : "directly "}${WORDS[m.k][m.side > 0 ? 0 : 1]} ${a}${paren(m)}, ${gapWords(m)}`;
  for (const x of rest) s += `, and ${WORDS[x.k][x.side > 0 ? 0 : 1]} it${paren(x)} ${gapWords(x)}`;
  return s + tail;
}

/** The faces relations read: the largest planar ones and the round ones with an axis, a few dozen each. */
function keyFaces(faces: readonly FaceInfo[] | undefined): { planes: FaceInfo[]; rounds: FaceInfo[] } {
  const all = faces ?? [];
  const big = (x: FaceInfo, y: FaceInfo) => (y.area ?? 0) - (x.area ?? 0);
  return {
    planes: all.filter((f) => f.type === "plane" && f.origin && f.normal).sort(big).slice(0, 48),
    rounds: all.filter((f) => f.axis && f.radius != null && f.radius > 0).sort(big).slice(0, 48),
  };
}

const reach = (f: FaceInfo) => (f.area != null ? Math.sqrt(f.area / Math.PI) : Infinity);

/**
 * Planar faces of a and b that face each other (opposite normals, b's in front of a's and overlapping it sideways),
 * closest first: gap_mm along a's normal and move_b_mm, the move of b that makes them touch.
 */
export function facingFaces(A: SpatialPart, B: SpatialPart, max = 3): Record<string, unknown>[] {
  const out: { fa: FaceInfo; fb: FaceInfo; d: number; side: Vec3; area: number }[] = [];
  const pb = keyFaces(B.faces).planes;
  for (const fa of keyFaces(A.faces).planes) {
    for (const fb of pb) {
      if (dot(fa.normal!, fb.normal!) > -COS1) continue;
      const v = sub(fb.origin!, fa.origin!);
      const d = dot(v, fa.normal!);
      if (d < -TOUCH_MM) continue;
      const side = sub(v, scale(fa.normal!, d));
      if (len(side) > reach(fa) + reach(fb) + TOUCH_MM) continue;
      out.push({ fa, fb, d, side, area: Math.min(fa.area ?? 0, fb.area ?? 0) });
    }
  }
  out.sort((x, y) => x.d - y.d || y.area - x.area);
  return out.slice(0, max).map((x) => ({
    a: x.fa.ref, b: x.fb.ref, gap_mm: r2(Math.max(0, x.d)), normal: rv(x.fa.normal!),
    ...(x.d > TOUCH_MM ? { move_b_mm: rv(scale(x.fa.normal!, -x.d)) } : { touching: true }),
    ...(len(x.side) > TOUCH_MM ? { centre_offset_mm: rv(x.side) } : {}),
  }));
}

/** Planar faces of a and b in one plane, pointing the same way (flush), largest first. */
function flushFaces(A: SpatialPart, B: SpatialPart, max = 3): Record<string, unknown>[] {
  const out: { a: string; b: string; at: number; normal: Vec3; area: number }[] = [];
  const pb = keyFaces(B.faces).planes;
  for (const fa of keyFaces(A.faces).planes) {
    for (const fb of pb) {
      if (dot(fa.normal!, fb.normal!) < COS1 || Math.abs(dot(sub(fb.origin!, fa.origin!), fa.normal!)) > TOUCH_MM) continue;
      out.push({ a: fa.ref, b: fb.ref, at: dot(fa.origin!, fa.normal!), normal: rv(fa.normal!), area: Math.min(fa.area ?? 0, fb.area ?? 0) });
    }
  }
  return out.sort((x, y) => y.area - x.area).slice(0, max).map(({ area: _area, at, ...x }) => ({ ...x, plane_offset_mm: r2(at) }));
}

/**
 * Round faces of a and b on parallel axes no further apart than twice the larger radius, closest first: coaxial when
 * they share the axis, else move_b_mm puts b's axis on a's.
 */
export function coaxialFaces(A: SpatialPart, B: SpatialPart, max = 3): Record<string, unknown>[] {
  const out: { fa: FaceInfo; fb: FaceInfo; perp: Vec3; off: number }[] = [];
  const rb = keyFaces(B.faces).rounds;
  for (const fa of keyFaces(A.faces).rounds) {
    const da = fa.axis!.dir;
    for (const fb of rb) {
      if (Math.abs(dot(da, fb.axis!.dir)) < COS1 * len(da) * len(fb.axis!.dir)) continue;
      const v = sub(fb.axis!.origin, fa.axis!.origin);
      const u = scale(da, 1 / (len(da) || 1));
      const perp = sub(v, scale(u, dot(v, u)));
      const off = len(perp);
      if (off > 2 * Math.max(fa.radius!, fb.radius!) + TOUCH_MM) continue;
      out.push({ fa, fb, perp, off });
    }
  }
  out.sort((x, y) => x.off - y.off || y.fa.radius! - x.fa.radius!);
  return out.slice(0, max).map((x) => ({
    a: x.fa.ref, b: x.fb.ref, radius_a_mm: r2(x.fa.radius!), radius_b_mm: r2(x.fb.radius!), axis: rv(x.fa.axis!.dir),
    ...(x.off <= TOUCH_MM ? { coaxial: true } : { axis_offset_mm: r2(x.off), move_b_mm: rv(scale(x.perp, -1)) }),
  }));
}

/** How b sits relative to a. `detail`: every facing, flush and coaxial candidate (get_relations); else the best one of each. */
export function relatePair(A: SpatialPart, B: SpatialPart, detail = false): Record<string, unknown> {
  const ax = [0, 1, 2].map((k) => axisRel(A.box, B.box, k));
  const n = detail ? 3 : 1;
  const facing = facingFaces(A, B, n);
  const coax = coaxialFaces(A, B, n);
  const flush = detail ? flushFaces(A, B) : [];
  const one = (xs: Record<string, unknown>[]) => (detail ? xs : xs[0]);
  return {
    a: A.name, b: B.name,
    ...(detail ? { a_id: A.id, b_id: B.id, a_bbox_mm: { min: rv(A.box.min), max: rv(A.box.max) }, b_bbox_mm: { min: rv(B.box.min), max: rv(B.box.max) } } : {}),
    from_a_to_b_mm: rv(ax.map((x) => x.cd)),
    note: sentence(A.name, B.name, ax, A.box, B.box),
    axes: { x: axisText(ax[0]), y: axisText(ax[1]), z: axisText(ax[2]) },
    ...(facing.length ? { facing: one(facing) } : {}),
    ...(coax.length ? { coaxial: one(coax) } : {}),
    ...(flush.length ? { flush } : {}),
  };
}

export interface RelationOptions {
  /** Up to this many parts every pair is a candidate; beyond, each part's nearest neighbours. Default 10. */
  pairwise?: number;
  /** Nearest neighbours per part beyond `pairwise`. Default 2. */
  neighbours?: number;
  /** Most pairs returned. Default 40. */
  maxPairs?: number;
  /** Most characters of JSON returned. Default 12000. */
  maxChars?: number;
}

/**
 * Relations between parts, nearest pairs first: each part's nearest neighbour, then the other candidates by gap.
 * `omitted` counts the candidates the caps left out.
 */
export function relations(parts: readonly SpatialPart[], o: RelationOptions = {}): { pairs: Record<string, unknown>[]; omitted: number } {
  const n = parts.length;
  const all = n <= (o.pairwise ?? 10);
  const k = o.neighbours ?? 2;
  const seen = new Set<string>();
  const first: [number, number, number][] = [];
  const rest: [number, number, number][] = [];
  for (let i = 0; i < n; i++) {
    const near: [number, number][] = [];
    for (let j = 0; j < n; j++) if (j !== i) near.push([j, boxGap(parts[i].box, parts[j].box)]);
    near.sort((x, y) => x[1] - y[1] || x[0] - y[0]);
    near.slice(0, all ? n : k).forEach(([j, g], rank) => {
      const key = i < j ? `${i},${j}` : `${j},${i}`;
      if (seen.has(key)) return;
      seen.add(key);
      (rank === 0 ? first : rest).push([Math.min(i, j), Math.max(i, j), g]);
    });
  }
  rest.sort((x, y) => x[2] - y[2]);
  const pairs: Record<string, unknown>[] = [];
  const maxPairs = o.maxPairs ?? 40, maxChars = o.maxChars ?? 12000;
  let chars = 0;
  const cands = [...first, ...rest];
  for (const [i, j] of cands) {
    if (pairs.length >= maxPairs) break;
    const r = relatePair(parts[i], parts[j]);
    const size = JSON.stringify(r).length + 1;
    if (chars + size > maxChars) break;
    chars += size;
    pairs.push(r);
  }
  return { pairs, omitted: cands.length - pairs.length };
}

// ------------------------------------------------------------------ assemblies

/** A part's body placed by `m`: its box and the faces relations read, in assembly coordinates. */
export function placedPart(id: string, name: string, body: Pick<BodyView, "bbox" | "faces">, m: M16): SpatialPart | null {
  if (!body.bbox) return null;
  const { planes, rounds } = keyFaces(body.faces);
  const faces = [...new Set([...planes, ...rounds])].map((f) => ({
    ...f,
    ...(f.origin ? { origin: applyM(m, f.origin) } : {}),
    ...(f.normal ? { normal: rotateM(m, f.normal) } : {}),
    ...(f.axis ? { axis: { origin: applyM(m, f.axis.origin), dir: rotateM(m, f.axis.dir) } } : {}),
  }));
  return { id, name, box: boxMoved(body.bbox, m), faces };
}

/**
 * A pose in words a model can reuse: where the part's origin is, and its turn from the part's own orientation as an
 * axis and angle and as rotations about world X, then Y, then Z (set_instance's rotate, from an unturned part).
 */
export function placement(m: M16): Record<string, unknown> {
  const origin_mm = rv([m[3], m[7], m[11]]);
  const c = Math.min(1, Math.max(-1, (m[0] + m[5] + m[10] - 1) / 2));
  const ang = Math.acos(c);
  if (ang < 1e-6) return { origin_mm };
  let axis: Vec3;
  if (Math.sin(ang) > 1e-4) {
    axis = [m[9] - m[6], m[2] - m[8], m[4] - m[1]];
  } else {
    // Half a turn: the axis from the diagonal, signs from the off-diagonal terms (R = 2aaᵀ − I).
    const d = [m[0], m[5], m[10]].map((v) => Math.sqrt(Math.max(0, (v + 1) / 2)));
    const i = d.indexOf(Math.max(...d));
    const off = [[0, m[1], m[2]], [m[1], 0, m[6]], [m[2], m[6], 0]][i];
    axis = d.map((v, j) => (j === i ? v : Math.sign(off[j]) * v)) as Vec3;
  }
  axis = scale(axis, 1 / (len(axis) || 1));
  const deg = (r: number) => r2((r * 180) / Math.PI);
  return {
    origin_mm,
    rotation: { axis: rv(axis), deg: deg(ang) },
    rotate_xyz_deg: [deg(Math.atan2(m[9], m[10])), deg(Math.asin(Math.max(-1, Math.min(1, -m[8])))), deg(Math.atan2(m[4], m[0]))],
  };
}

/** Where a connector is: the face or edge it sits on, else its origin in the part's coordinates. */
const connectorWhere = (c: Connector | undefined) => (!c ? "?" : c.attach?.ref ?? c.ref ?? `connector at ${JSON.stringify(rv(c.origin))}`);

/** "Shoulder: revolute with Base, face:upper.near on face:base.far": each mate an instance is in, from its side. */
export function matesOf(d: AssemblyData, inst: Instance): string[] {
  const out: string[] = [];
  for (const m of Object.values(d.mates)) {
    if (m.suppressed) continue;
    const ca = d.connectors[m.a], cb = d.connectors[m.b];
    const mine = ca?.instance === inst.id ? ca : cb?.instance === inst.id ? cb : null;
    if (!mine) continue;
    const other = mine === ca ? cb : ca;
    out.push(`${m.name}: ${m.kind} with ${(other && d.instances[other.instance]?.name) ?? "?"}, ${connectorWhere(mine)} on ${connectorWhere(other)}`);
  }
  return out;
}

/**
 * What the Assembly assistant reads of where things are: each instance's placement, box and mates, and the relations
 * between instances in assembly coordinates. `bodyOf` gives an instance's part (null when it is not rebuilt here).
 */
export function assemblyLayout(d: AssemblyData, bodyOf: (inst: Instance) => Pick<BodyView, "bbox" | "faces"> | null | undefined, o: RelationOptions & { maxInstances?: number } = {}): Record<string, unknown> {
  const insts = Object.values(d.instances).filter((i) => !i.suppressed);
  const placed = new Map<string, SpatialPart>();
  for (const i of insts) {
    const b = bodyOf(i);
    const p = b ? placedPart(i.id, i.name, b, i.transform) : null;
    if (p) placed.set(i.id, p);
  }
  const max = o.maxInstances ?? 40;
  const rows = insts.slice(0, max).map((i) => {
    const p = placed.get(i.id);
    const mates = matesOf(d, i);
    return {
      name: i.name, id: i.id, ...(i.fixed ? { fixed: true } : {}), ...placement(i.transform),
      ...(p ? { bbox_mm: { min: rv(p.box.min), max: rv(p.box.max) } } : {}),
      ...(mates.length ? { mated: mates } : {}),
    };
  });
  const rel = relations([...placed.values()], o);
  return {
    frame: "assembly coordinates, mm; rotation is from the part's own orientation in its Component",
    instances: rows,
    ...(insts.length > max ? { instances_not_listed: insts.length - max } : {}),
    relative: rel.pairs,
    ...(rel.omitted ? { relative_omitted: rel.omitted } : {}),
  };
}
