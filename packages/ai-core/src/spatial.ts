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
  /** Optional predicate to skip non-actionable pairs (e.g. two parts locked in the same rigid group or fastener-to-fastener). */
  skipPair?: (a: SpatialPart, b: SpatialPart) => boolean;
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
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      if (o.skipPair?.(parts[i], parts[j])) continue;
      near.push([j, boxGap(parts[i].box, parts[j].box)]);
    }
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

/** Recognises standard fastener/hardware names so large screw arrays never crowd out primary structural parts in layout summaries. */
const FASTENER_NAME_RE = /\b(ISO|DIN|ANSI|ASME)\s*\d|\bM\d+(?:\.\d+)?\s*[x×]\s*\d|\b(screw|bolt|nut|washer|rivet|spacer|standoff)\b/i;

/**
 * What the Assembly assistant reads of where things are: each instance's placement, box and mates, and the relations
 * between instances in assembly coordinates. `bodyOf` gives an instance's part (null when it is not rebuilt here).
 *
 * Secondary members of active rigid groups are rolled up onto their group's primary instance (avoiding N× redundant
 * entries and zero-value intra-group pair checks), and structural/mated parts are prioritised ahead of fastener arrays.
 */
export function assemblyLayout(d: AssemblyData, bodyOf: (inst: Instance) => Pick<BodyView, "bbox" | "faces"> | null | undefined, o: RelationOptions & { maxInstances?: number } = {}): Record<string, unknown> {
  const insts = Object.values(d.instances).filter((i) => !i.suppressed);
  const primaryGroupInfo = new Map<string, { name: string; member_count: number }>();
  const secondaryIds = new Set<string>();
  const groupIdOf = new Map<string, string>();
  for (const raw of Object.values(d.groups ?? {})) {
    const g = raw as { id?: string; name?: string; instances?: string[]; suppressed?: boolean } | null;
    if (!g || g.suppressed || !Array.isArray(g.instances) || g.instances.length < 2) continue;
    const activeMembers = g.instances.filter((id) => d.instances[id] && !d.instances[id].suppressed);
    if (activeMembers.length < 2) continue;
    const gid = g.id ?? activeMembers[0];
    primaryGroupInfo.set(activeMembers[0], { name: g.name || activeMembers[0], member_count: activeMembers.length });
    groupIdOf.set(activeMembers[0], gid);
    for (let k = 1; k < activeMembers.length; k++) {
      secondaryIds.add(activeMembers[k]);
      groupIdOf.set(activeMembers[k], gid);
    }
  }

  const primaryInsts = insts.filter((i) => !secondaryIds.has(i.id));
  const isFastener = (i: Instance) => FASTENER_NAME_RE.test(i.name);
  // Structural & primary parts first; fastener arrays last so screws never crowd out chassis/mechanisms.
  const ordered = [
    ...primaryInsts.filter((i) => !isFastener(i)),
    ...primaryInsts.filter((i) => isFastener(i)),
  ];

  const placed = new Map<string, SpatialPart>();
  const fastenerIdSet = new Set<string>();
  for (const i of ordered) {
    if (isFastener(i)) fastenerIdSet.add(i.id);
    const b = bodyOf(i);
    const p = b ? placedPart(i.id, i.name, b, i.transform) : null;
    if (p) placed.set(i.id, p);
  }
  const max = o.maxInstances ?? 40;
  const rows = ordered.slice(0, max).map((i) => {
    const p = placed.get(i.id);
    const mates = matesOf(d, i);
    const grp = primaryGroupInfo.get(i.id);
    return {
      name: i.name, id: i.id, ...(i.fixed ? { fixed: true } : {}), ...placement(i.transform),
      ...(p ? { bbox_mm: { min: rv(p.box.min), max: rv(p.box.max) } } : {}),
      ...(grp ? { rigid_group: grp } : {}),
      ...(mates.length ? { mated: mates } : {}),
    };
  });
  const rel = relations([...placed.values()], {
    ...o,
    skipPair: (a, b) => {
      if (o.skipPair?.(a, b)) return true;
      const ga = groupIdOf.get(a.id);
      if (ga && ga === groupIdOf.get(b.id)) return true;
      // Fastener-to-fastener gaps waste relation slots on large screw arrays.
      if (fastenerIdSet.has(a.id) && fastenerIdSet.has(b.id)) return true;
      return false;
    },
  });
  return {
    frame: "assembly coordinates, mm; rotation is from the part's own orientation in its Component",
    instances: rows,
    ...(ordered.length > max ? { instances_not_listed: ordered.length - max } : {}),
    ...(secondaryIds.size > 0 ? { rigid_group_subparts_rolled_up: secondaryIds.size } : {}),
    relative: rel.pairs,
    ...(rel.omitted ? { relative_omitted: rel.omitted } : {}),
  };
}

// ------------------------------------------------------------------ Spatial Radar & Semantic Relative Placement

export type RelativeSide = "top" | "bottom" | "left" | "right" | "front" | "back" | "center";
export type RelativeAlign = "x" | "y" | "z" | "min_x" | "max_x" | "min_y" | "max_y" | "min_z" | "max_z";

/**
 * Deterministic world-space translation `[dx, dy, dz]` (mm) that seats `instBox`
 * semantically against `targetBox`:
 * - `"top"` / `"bottom"` (±Z), `"right"` / `"left"` (±X), `"back"` / `"front"` (±Y):
 *   seats the touching faces at `clearanceMm` (default 0 = flush), and centres the
 *   two transverse axes unless overridden in `align` (e.g. `["min_x", "max_y"]`).
 * - `"center"`: aligns all 3 bounding-box centres (plus optional `align` overrides).
 * `offsetMm` is added last in world X, Y, Z.
 */
export function computeRelativeDelta(
  instBox: Box,
  targetBox: Box,
  side: RelativeSide,
  align: readonly RelativeAlign[] = [],
  clearanceMm = 0,
  offsetMm: readonly [number, number, number] = [0, 0, 0],
): Vec3 {
  const ic = (k: number) => (instBox.min[k] + instBox.max[k]) / 2;
  const tc = (k: number) => (targetBox.min[k] + targetBox.max[k]) / 2;
  const delta: [number, number, number] = [tc(0) - ic(0), tc(1) - ic(1), tc(2) - ic(2)];

  // Primary placement axis
  if (side === "top") delta[2] = targetBox.max[2] + clearanceMm - instBox.min[2];
  else if (side === "bottom") delta[2] = targetBox.min[2] - clearanceMm - instBox.max[2];
  else if (side === "right") delta[0] = targetBox.max[0] + clearanceMm - instBox.min[0];
  else if (side === "left") delta[0] = targetBox.min[0] - clearanceMm - instBox.max[0];
  else if (side === "back") delta[1] = targetBox.max[1] + clearanceMm - instBox.min[1];
  else if (side === "front") delta[1] = targetBox.min[1] - clearanceMm - instBox.max[1];

  // Explicit alignment overrides
  for (const a of align) {
    if (a === "x") delta[0] = tc(0) - ic(0);
    else if (a === "y") delta[1] = tc(1) - ic(1);
    else if (a === "z") delta[2] = tc(2) - ic(2);
    else if (a === "min_x") delta[0] = targetBox.min[0] - instBox.min[0];
    else if (a === "max_x") delta[0] = targetBox.max[0] - instBox.max[0];
    else if (a === "min_y") delta[1] = targetBox.min[1] - instBox.min[1];
    else if (a === "max_y") delta[1] = targetBox.max[1] - instBox.max[1];
    else if (a === "min_z") delta[2] = targetBox.min[2] - instBox.min[2];
    else if (a === "max_z") delta[2] = targetBox.max[2] - instBox.max[2];
  }

  return [delta[0] + offsetMm[0], delta[1] + offsetMm[1], delta[2] + offsetMm[2]];
}

export interface InstanceRadar {
  bbox_mm: { min: Vec3; max: Vec3 };
  contacts: { name: string; id: string; axis: string }[];
  clashes: { name: string; id: string; overlap_pct: number; separate_mm: Vec3 }[];
  floating?: { nearest: string; id: string; gap_mm: number; move_to_touch_mm: Vec3 };
  summary: string;
}

/** Minimum translation of `B` that eliminates bounding-box overlap with `A`. */
function minSeparationVec(A: Box, B: Box): Vec3 {
  let bestK = 0;
  let bestShift = Infinity;
  for (let k = 0; k < 3; k++) {
    const pushPos = A.max[k] - B.min[k]; // move B along +k
    const pushNeg = A.min[k] - B.max[k]; // move B along -k
    const candidate = Math.abs(pushPos) <= Math.abs(pushNeg) ? pushPos : pushNeg;
    if (Math.abs(candidate) < Math.abs(bestShift)) {
      bestK = k;
      bestShift = candidate;
    }
  }
  const v: Vec3 = [0, 0, 0];
  v[bestK] = r2(bestShift);
  return v;
}

/** Vector that moves `B` just enough along separated axes to touch `A` flush. */
function moveToTouchVec(A: Box, B: Box): Vec3 {
  const v: Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const r = axisRel(A, B, k);
    if (r.side === 1 && r.gap > TOUCH_MM) v[k] = r2(-r.gap);
    else if (r.side === -1 && r.gap > TOUCH_MM) v[k] = r2(r.gap);
  }
  return v;
}

/**
 * Compact Spatial Radar for one assembly instance against all other live
 * instances (skipping siblings locked in the same RigidGroup). Designed to
 * externalize spatial awareness directly into tool outputs for smaller LLMs.
 */
export function spatialRadarForInstance(
  d: AssemblyData,
  targetInstId: string,
  boxOf: (inst: Instance) => Box | null | undefined,
): InstanceRadar | null {
  const target = d.instances[targetInstId];
  if (!target || target.suppressed || target.hidden) return null;
  const tBox = boxOf(target);
  if (!tBox) return null;

  // Map instance id -> rigid group id so internal multi-body COTS siblings are never reported as clashes.
  const groupOf = new Map<string, string>();
  for (const [gid, g] of Object.entries(d.groups ?? {})) {
    const gr = g as { instances?: string[]; suppressed?: boolean };
    if (gr?.suppressed || !Array.isArray(gr?.instances)) continue;
    for (const iid of gr.instances) groupOf.set(iid, gid);
  }
  const myGroup = groupOf.get(targetInstId);

  const contacts: InstanceRadar["contacts"] = [];
  const clashes: InstanceRadar["clashes"] = [];
  let nearest: { inst: Instance; box: Box; gap: number } | null = null;

  for (const other of Object.values(d.instances)) {
    if (other.id === targetInstId || other.suppressed || other.hidden) continue;
    if (myGroup && groupOf.get(other.id) === myGroup) continue;
    const oBox = boxOf(other);
    if (!oBox) continue;

    const ax = [0, 1, 2].map((k) => axisRel(oBox, tBox, k));
    const sep = ax.filter((x) => x.side !== 0);
    if (!sep.length) {
      // Interpenetrating bounding boxes (skip razor-thin <= 0.05 mm touch tolerance).
      const ovBox: Box = {
        min: [Math.max(oBox.min[0], tBox.min[0]), Math.max(oBox.min[1], tBox.min[1]), Math.max(oBox.min[2], tBox.min[2])],
        max: [Math.min(oBox.max[0], tBox.max[0]), Math.min(oBox.max[1], tBox.max[1]), Math.min(oBox.max[2], tBox.max[2])],
      };
      const minOv = Math.min(ovBox.max[0] - ovBox.min[0], ovBox.max[1] - ovBox.min[1], ovBox.max[2] - ovBox.min[2]);
      if (minOv > 0.05) {
        const smallV = Math.max(1e-6, Math.min(vol(oBox), vol(tBox)));
        const pct = Math.min(100, Math.round((100 * vol(ovBox)) / smallV));
        clashes.push({ name: other.name, id: other.id, overlap_pct: pct, separate_mm: minSeparationVec(oBox, tBox) });
      } else {
        contacts.push({ name: other.name, id: other.id, axis: "touching" });
      }
      continue;
    }

    const gap = boxGap(oBox, tBox);
    if (gap <= 0.05) {
      const touchAx = sep.find((x) => x.gap <= 0.05) ?? sep[0];
      contacts.push({ name: other.name, id: other.id, axis: sideOf(touchAx) });
    } else if (!nearest || gap < nearest.gap) {
      nearest = { inst: other, box: oBox, gap };
    }
  }

  clashes.sort((a, b) => b.overlap_pct - a.overlap_pct);
  const topContacts = contacts.slice(0, 4);
  const topClashes = clashes.slice(0, 4);
  const floating =
    !topContacts.length && !topClashes.length && nearest
      ? {
          nearest: nearest.inst.name,
          id: nearest.inst.id,
          gap_mm: r2(nearest.gap),
          move_to_touch_mm: moveToTouchVec(nearest.box, tBox),
        }
      : undefined;

  const bits: string[] = [];
  if (topClashes.length) {
    bits.push(
      `CLASH with ${topClashes.map((c) => `${c.name} (${c.overlap_pct}% box overlap; separate by ${JSON.stringify(c.separate_mm)} mm)`).join(", ")}`,
    );
  }
  if (topContacts.length) {
    bits.push(`Touches ${topContacts.map((c) => `${c.name} (${c.axis})`).join(", ")}`);
  }
  if (floating) {
    bits.push(
      `FLOATING ${floating.gap_mm} mm from nearest part ${floating.nearest} (move by ${JSON.stringify(floating.move_to_touch_mm)} mm or call place_relative to seat flush)`,
    );
  }
  if (!bits.length) bits.push("Placed (only part in assembly)");

  return {
    bbox_mm: { min: rv(tBox.min), max: rv(tBox.max) },
    contacts: topContacts,
    clashes: topClashes,
    ...(floating ? { floating } : {}),
    summary: bits.join("; "),
  };
}

/**
 * Component-level Spatial Radar: deterministic checks run automatically after
 * every mutating feature in a Component so small LLMs immediately catch:
 * 1. Missed / no-op cuts (extrude remove, hole, boolean subtract removing 0 mm³)
 * 2. Detached / floating newly created solids (with exact move-to-touch vector)
 * 3. Unintended solid-solid overlap inside a multi-body Component
 */
export function spatialRadarForBodies(
  beforeBodies: readonly BodyView[],
  afterBodies: readonly BodyView[],
  touched: readonly { name: string; kind: string; suppressed?: boolean; params?: Record<string, { t?: string; v?: unknown }> }[],
): string[] {
  const out: string[] = [];
  const solids = (bs: readonly BodyView[]) => bs.filter((b) => b.kind !== "surface" && b.bbox && (b.volume == null || b.volume > 0));
  const bSol = solids(beforeBodies);
  const aSol = solids(afterBodies);

  // 1. No-op / missed subtractive cut detection
  const totalVol = (bs: readonly BodyView[]) => bs.reduce((s, b) => s + (b.volume ?? 0), 0);
  const hasAllVols = bSol.length > 0 && bSol.every((b) => typeof b.volume === "number") && aSol.every((b) => typeof b.volume === "number");
  if (hasAllVols) {
    const dv = totalVol(aSol) - totalVol(bSol);
    for (const f of touched) {
      if (f.suppressed) continue;
      const op = f.params?.operation?.t === "choice" ? String(f.params.operation.v ?? "") : "";
      const isSubtractive =
        f.kind === "hole" ||
        ((f.kind === "extrude" || f.kind === "revolve" || f.kind === "sweep" || f.kind === "loft") && op === "remove") ||
        (f.kind === "boolean" && op === "subtract");
      if (isSubtractive && Math.abs(dv) < 1e-4) {
        const flipVal = f.params?.flip?.t === "bool" ? Boolean(f.params.flip.v) : false;
        const flipHint =
          f.kind === "extrude" || f.kind === "hole"
            ? ` (flip is currently ${flipVal} — try flip: ${!flipVal}, or check sketch plane/depth)`
            : " (check sketch plane, tool overlap, or depth)";
        out.push(`SPATIAL RADAR: ${f.name} (${f.kind}) removed 0 mm³ — it missed all solid bodies${flipHint}.`);
      }
    }
  }

  // 2. Detached / floating newly added solid detection
  const beforeIds = new Set(bSol.map((b) => b.id));
  const newlyAdded = aSol.filter((b) => !beforeIds.has(b.id));
  const preExisting = aSol.filter((b) => beforeIds.has(b.id));
  if (newlyAdded.length && preExisting.length) {
    for (const nb of newlyAdded.slice(0, 2)) {
      let minGap = Infinity;
      let bestOther: BodyView | null = null;
      for (const ob of preExisting) {
        const g = boxGap(ob.bbox!, nb.bbox!);
        if (g < minGap) {
          minGap = g;
          bestOther = ob;
        }
      }
      if (bestOther && minGap > 0.05) {
        const mv = moveToTouchVec(bestOther.bbox!, nb.bbox!);
        out.push(
          `SPATIAL RADAR: New solid "${nb.name ?? nb.id}" floats ${r2(minGap)} mm away from "${bestOther.name ?? bestOther.id}" (move by ${JSON.stringify(mv)} mm to touch/merge).`,
        );
      }
    }
  }

  return out;
}

// ------------------------------------------------------------------ Semantic Orientation, Hole Matching & Face Landmarks

const cross3 = (a: readonly number[], b: readonly number[]): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

const unit3 = (v: readonly number[]): Vec3 | null => {
  const l = len(v);
  return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : null;
};

const DIR_MAP: Record<string, Vec3> = {
  "+x": [1, 0, 0],
  right: [1, 0, 0],
  "-x": [-1, 0, 0],
  left: [-1, 0, 0],
  "+y": [0, 1, 0],
  back: [0, 1, 0],
  "-y": [0, -1, 0],
  front: [0, -1, 0],
  "+z": [0, 0, 1],
  top: [0, 0, 1],
  up: [0, 0, 1],
  "-z": [0, 0, -1],
  bottom: [0, 0, -1],
  down: [0, 0, -1],
};

/** Parse a semantic direction ("+x", "-z", "top", "front", …) or 3-vector into a unit vector. */
export function parseDirection(dir: unknown): Vec3 | null {
  if (typeof dir === "string") {
    const key = dir.trim().toLowerCase().replace("−", "-");
    return DIR_MAP[key] ? [...DIR_MAP[key]] : null;
  }
  if (Array.isArray(dir) && dir.length === 3 && dir.every((x) => typeof x === "number" && Number.isFinite(x))) {
    return unit3(dir as Vec3);
  }
  return null;
}

/** 3×3 row-major minimal rotation taking unit vector `a` onto unit vector `b`. */
function rotBetween(a: Vec3, b: Vec3): number[] {
  const u = unit3(a) ?? [0, 0, 1];
  const w = unit3(b) ?? [0, 0, 1];
  const c = Math.max(-1, Math.min(1, dot(u, w)));
  let k = cross3(u, w);
  const s = len(k);
  if (s < 1e-9) {
    if (c > 0) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const perp = Math.abs(u[2]) < 0.9 ? [u[1], -u[0], 0] : [0, u[2], -u[1]];
    k = unit3(perp)!;
  } else {
    k = [k[0] / s, k[1] / s, k[2] / s];
  }
  const t = Math.atan2(s, c);
  const sn = Math.sin(t);
  const cs = Math.cos(t);
  const [x, y, z] = k;
  return [
    cs + x * x * (1 - cs), x * y * (1 - cs) - z * sn, x * z * (1 - cs) + y * sn,
    y * x * (1 - cs) + z * sn, cs + y * y * (1 - cs), y * z * (1 - cs) - x * sn,
    z * x * (1 - cs) - y * sn, z * y * (1 - cs) + x * sn, cs + z * z * (1 - cs),
  ];
}

function mul3x3(a: readonly number[], b: readonly number[]): number[] {
  const o: number[] = new Array(9);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      o[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
    }
  }
  return o;
}

function apply3(m: readonly number[], v: readonly number[]): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

/**
 * Rotate an assembly instance's transform cleanly in place about its current
 * world bounding-box centre so `fromAxisWorld` points along `toAxisWorld` (with
 * an optional secondary `upFromWorld` → `upToWorld` roll alignment about
 * `toAxisWorld`). Preserves visual position so parts never fling off-screen.
 */
export function computeOrientTransform(
  instTransform: M16,
  instBox: Box,
  fromAxisWorld: Vec3,
  toAxisWorld: Vec3,
  upFromWorld?: Vec3,
  upToWorld?: Vec3,
): M16 {
  const toU = unit3(toAxisWorld) ?? [0, 0, 1];
  let R = rotBetween(fromAxisWorld, toU);

  if (upFromWorld && upToWorld) {
    const rotUp = apply3(R, upFromWorld);
    // Project both secondary axes onto the plane perpendicular to toU
    const pFrom = unit3(sub(rotUp, scale(toU, dot(rotUp, toU))));
    const pTo = unit3(sub(upToWorld, scale(toU, dot(upToWorld, toU))));
    if (pFrom && pTo) {
      const R2 = rotBetween(pFrom, pTo);
      R = mul3x3(R2, R);
    }
  }

  const Rinst = [
    instTransform[0], instTransform[1], instTransform[2],
    instTransform[4], instTransform[5], instTransform[6],
    instTransform[8], instTransform[9], instTransform[10],
  ];
  const Rnew = mul3x3(R, Rinst);

  const c: Vec3 = [
    (instBox.min[0] + instBox.max[0]) / 2,
    (instBox.min[1] + instBox.max[1]) / 2,
    (instBox.min[2] + instBox.max[2]) / 2,
  ];
  const tOld: Vec3 = [instTransform[3], instTransform[7], instTransform[11]];
  const shifted = apply3(R, sub(tOld, c));
  const tNew: Vec3 = [c[0] + shifted[0], c[1] + shifted[1], c[2] + shifted[2]];

  return [
    Rnew[0], Rnew[1], Rnew[2], tNew[0],
    Rnew[3], Rnew[4], Rnew[5], tNew[1],
    Rnew[6], Rnew[7], Rnew[8], tNew[2],
    0, 0, 0, 1,
  ];
}

export interface FaceLandmark {
  ref: string;
  at_mm: number;
}

export interface BodyLandmarks {
  top?: FaceLandmark;
  bottom?: FaceLandmark;
  right?: FaceLandmark;
  left?: FaceLandmark;
  back?: FaceLandmark;
  front?: FaceLandmark;
}

const CARDINAL_LANDMARKS: readonly { key: keyof BodyLandmarks; dir: Vec3; axis: 0 | 1 | 2; sign: 1 | -1 }[] = [
  { key: "top", dir: [0, 0, 1], axis: 2, sign: 1 },
  { key: "bottom", dir: [0, 0, -1], axis: 2, sign: -1 },
  { key: "right", dir: [1, 0, 0], axis: 0, sign: 1 },
  { key: "left", dir: [-1, 0, 0], axis: 0, sign: -1 },
  { key: "back", dir: [0, 1, 0], axis: 1, sign: 1 },
  { key: "front", dir: [0, -1, 0], axis: 1, sign: -1 },
];

/**
 * Extract compact semantic face landmarks (`top`, `bottom`, `right`, `left`,
 * `back`, `front`) for a solid body so small models get exact `face:...` refs
 * directly from `list_bodies` without separate `find_faces` calls.
 */
export function bodyFaceLandmarks(body: Pick<BodyView, "faces">): BodyLandmarks | undefined {
  const planes = (body.faces ?? []).filter((f) => f.type === "plane" && f.normal && f.origin);
  if (!planes.length) return undefined;
  const out: BodyLandmarks = {};
  let count = 0;
  for (const { key, dir, axis, sign } of CARDINAL_LANDMARKS) {
    const aligned = planes.filter((f) => dot(f.normal!, dir) >= COS1);
    if (!aligned.length) continue;
    let bestExt = -Infinity;
    for (const f of aligned) {
      const ext = f.origin![axis] * sign;
      if (ext > bestExt) bestExt = ext;
    }
    const outer = aligned
      .filter((f) => f.origin![axis] * sign >= bestExt - 0.1)
      .sort((a, b) => (b.area ?? 0) - (a.area ?? 0))[0];
    if (outer) {
      out[key] = { ref: outer.ref, at_mm: r2(outer.origin![axis]) };
      count++;
    }
  }
  return count > 0 ? out : undefined;
}

export type HoleMatchType = "clearance" | "tap" | "press" | "same";

export interface ExtractedHole {
  source_instance: string;
  source_instance_id: string;
  ref: string;
  group?: string;
  center_mm: Vec3;
  axis: Vec3;
  source_diameter_mm: number;
  recommended_diameter_mm: number;
  nominal_metric?: string;
  depth_mm?: number;
}

/** ISO metric fastener table: nominal mm, typical PCB/bracket hole range [min,max], ISO 273 medium clearance, coarse tap drill. */
const ISO_METRIC_HOLES: readonly { label: string; nom: number; min: number; max: number; clearance: number; tap: number }[] = [
  { label: "M1.6", nom: 1.6, min: 1.45, max: 1.85, clearance: 1.8, tap: 1.25 },
  { label: "M2", nom: 2.0, min: 1.86, max: 2.35, clearance: 2.4, tap: 1.6 },
  { label: "M2.5", nom: 2.5, min: 2.36, max: 2.85, clearance: 2.9, tap: 2.05 },
  { label: "M3", nom: 3.0, min: 2.86, max: 3.5, clearance: 3.4, tap: 2.5 },
  { label: "M4", nom: 4.0, min: 3.8, max: 4.6, clearance: 4.5, tap: 3.3 },
  { label: "M5", nom: 5.0, min: 4.8, max: 5.6, clearance: 5.5, tap: 4.2 },
  { label: "M6", nom: 6.0, min: 5.8, max: 6.7, clearance: 6.6, tap: 5.0 },
  { label: "M8", nom: 8.0, min: 7.7, max: 9.1, clearance: 9.0, tap: 6.8 },
  { label: "M10", nom: 10.0, min: 9.6, max: 11.2, clearance: 11.0, tap: 8.5 },
  { label: "M12", nom: 12.0, min: 11.6, max: 13.6, clearance: 13.5, tap: 10.2 },
];

/** Compute matching diameter on a mating part (clearance, tap drill, H7 press/slip, or identical). */
export function recommendedHoleDiameter(
  sourceDiameterMm: number,
  mode: HoleMatchType = "clearance",
  clearanceOverrideMm?: number,
): { diameter_mm: number; nominal_metric?: string } {
  const iso = ISO_METRIC_HOLES.find((m) => sourceDiameterMm >= m.min && sourceDiameterMm <= m.max);
  if (mode === "same") {
    return { diameter_mm: r2(sourceDiameterMm + (clearanceOverrideMm ?? 0)), ...(iso ? { nominal_metric: iso.label } : {}) };
  }
  if (mode === "press") {
    return { diameter_mm: r2(sourceDiameterMm + (clearanceOverrideMm ?? 0.02)), ...(iso ? { nominal_metric: iso.label } : {}) };
  }
  if (mode === "tap") {
    if (iso && clearanceOverrideMm == null) return { diameter_mm: iso.tap, nominal_metric: iso.label };
    return { diameter_mm: r2(Math.max(0.5, sourceDiameterMm * 0.84 + (clearanceOverrideMm ?? 0))), ...(iso ? { nominal_metric: iso.label } : {}) };
  }
  // clearance
  if (clearanceOverrideMm != null) {
    return { diameter_mm: r2(sourceDiameterMm + clearanceOverrideMm), ...(iso ? { nominal_metric: iso.label } : {}) };
  }
  if (iso) return { diameter_mm: iso.clearance, nominal_metric: iso.label };
  return { diameter_mm: r2(sourceDiameterMm + 0.4) };
}

function canonicalAxis(v: Vec3): Vec3 {
  const u = unit3(v) ?? [0, 0, 1];
  // Prefer positive Z, else positive Y, else positive X for deterministic deduplication.
  if (Math.abs(u[2]) > 0.1 ? u[2] < 0 : Math.abs(u[1]) > 0.1 ? u[1] < 0 : u[0] < 0) {
    return [-u[0], -u[1], -u[2]];
  }
  return u;
}

/**
 * Extract cylindrical mounting holes from a placed assembly instance in world
 * coordinates (mm), deduplicating coaxial bore segments and recommending exact
 * mating diameters.
 */
export function extractInstanceHoles(
  inst: Pick<Instance, "id" | "name" | "transform">,
  body: Pick<BodyView, "faces">,
  mode: HoleMatchType = "clearance",
  clearanceOverrideMm?: number,
  axisFilter: "z" | "x" | "y" | "all" = "all",
): ExtractedHole[] {
  const out: ExtractedHole[] = [];
  const seenGroups = new Set<string>();

  for (const f of body.faces ?? []) {
    if (f.type !== "cylinder" || !f.axis || f.radius == null || f.radius <= 0) continue;
    const isHole = f.class ? f.class === "hole" && (!f.role || f.role === "bore") : f.concave === true;
    if (!isHole) continue;
    if (f.group && seenGroups.has(f.group)) continue;

    const wDir = canonicalAxis(rotateM(inst.transform, f.axis.dir));
    if (axisFilter === "z" && Math.abs(wDir[2]) < 0.985) continue;
    if (axisFilter === "x" && Math.abs(wDir[0]) < 0.985) continue;
    if (axisFilter === "y" && Math.abs(wDir[1]) < 0.985) continue;

    const wOrigin = applyM(inst.transform, f.axis.origin);
    const dMm = r2(f.radius * 2);

    // Deduplicate coaxial cylindrical segments (e.g. split cylinder seams in STEP imports)
    const dup = out.some((h) => {
      if (Math.abs(h.source_diameter_mm - dMm) > 0.08) return false;
      if (Math.abs(dot(h.axis, wDir)) < COS1) return false;
      const diff = sub(wOrigin, h.center_mm);
      const perp = sub(diff, scale(wDir, dot(diff, wDir)));
      return len(perp) < 0.15;
    });
    if (dup) continue;
    if (f.group) seenGroups.add(f.group);

    const rec = recommendedHoleDiameter(dMm, mode, clearanceOverrideMm);
    const depth = (f as { depth?: number }).depth ?? (f.rec as { depth?: number } | undefined)?.depth;
    out.push({
      source_instance: inst.name,
      source_instance_id: inst.id,
      ref: f.ref,
      ...(f.group ? { group: f.group } : {}),
      center_mm: rv(wOrigin),
      axis: rv(wDir),
      source_diameter_mm: dMm,
      recommended_diameter_mm: rec.diameter_mm,
      ...(rec.nominal_metric ? { nominal_metric: rec.nominal_metric } : {}),
      ...(typeof depth === "number" && depth > 0 ? { depth_mm: r2(depth) } : {}),
    });
  }
  return out;
}
