/**
 * Fix and Orient for Component parts, shared by the app's part menus and the
 * Assistant (orient_part, set_part), so both write the same Transform and
 * refuse the same moves.
 *
 * A fixed part is `collections.parts[id].fixed`: a set_entry, so it is undone
 * like a name or colour and never rebuilds. It is a rule of the editors, not
 * of the kernel: a feature that moves a part is refused (Move) or turned
 * round (Mate) before it is written, so documents stay plain features.
 *
 * The Transform feature (gc-features regen.rs) turns about the WORLD origin,
 * X then Y then Z about the fixed world axes, then translates:
 * p' = Rz·Ry·Rx·p + d. Turning a part in place about its centre c is that
 * rotation with d = c − R·c.
 */
import type { ParamValue, Vec3 } from "./types";

/** Row-major 3×3. */
export type M3 = number[];

const RAD = Math.PI / 180;

export function rotAxis(axis: 0 | 1 | 2, deg: number): M3 {
  const c = Math.cos(deg * RAD);
  const s = Math.sin(deg * RAD);
  if (axis === 0) return [1, 0, 0, 0, c, -s, 0, s, c];
  if (axis === 1) return [c, 0, s, 0, 1, 0, -s, 0, c];
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

export function mul(a: M3, b: M3): M3 {
  const o: M3 = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o.push(a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]);
  return o;
}

export const applyM = (m: M3, v: ArrayLike<number>, k = 0): Vec3 => [
  m[0] * v[k] + m[1] * v[k + 1] + m[2] * v[k + 2],
  m[3] * v[k] + m[4] * v[k + 1] + m[5] * v[k + 2],
  m[6] * v[k] + m[7] * v[k + 1] + m[8] * v[k + 2],
];

/** The Transform's rotation for rx, ry, rz in degrees: Rz·Ry·Rx. */
export const fromEuler = (rx: number, ry: number, rz: number): M3 => mul(rotAxis(2, rz), mul(rotAxis(1, ry), rotAxis(0, rx)));

/** rx, ry, rz (degrees) with fromEuler(...) = m. At ry = ±90° only rx + rz is fixed, so rz is 0 there. */
export function toEuler(m: M3): [number, number, number] {
  const sy = Math.max(-1, Math.min(1, -m[6]));
  const ry = Math.asin(sy);
  if (Math.hypot(m[7], m[8]) > 1e-9) return [Math.atan2(m[7], m[8]) / RAD, ry / RAD, Math.atan2(m[3], m[0]) / RAD];
  return [Math.atan2(-m[5], m[4]) / RAD, ry / RAD, 0];
}

const norm = (v: ArrayLike<number>): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

/** The shortest turn taking direction `a` onto `b` (half a turn about a perpendicular when they are opposed). */
export function arc(a: ArrayLike<number>, b: ArrayLike<number>): M3 {
  const u = norm(a);
  const w = norm(b);
  let k: Vec3 = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
  const s = Math.hypot(...k);
  const c = Math.max(-1, Math.min(1, u[0] * w[0] + u[1] * w[1] + u[2] * w[2]));
  if (s < 1e-9) {
    if (c > 0) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
    k = norm(Math.abs(u[2]) < 0.9 ? [u[1], -u[0], 0] : [0, u[2], -u[1]]);
  } else k = [k[0] / s, k[1] / s, k[2] / s];
  // Rodrigues: R = cI + (1 − c)kkᵀ + sin·[k]×, with the angle atan2(s, c).
  const t = Math.atan2(s, c);
  const [sn, cs] = [Math.sin(t), Math.cos(t)];
  const [x, y, z] = k;
  return [
    cs + x * x * (1 - cs), x * y * (1 - cs) - z * sn, x * z * (1 - cs) + y * sn,
    y * x * (1 - cs) + z * sn, cs + y * y * (1 - cs), y * z * (1 - cs) - x * sn,
    z * x * (1 - cs) - y * sn, z * y * (1 - cs) + x * sn, cs + z * z * (1 - cs),
  ];
}

/** Where a face can be turned to face: down lays it flat on the Top plane. Front is the view from −Y. */
export const TOWARD: Record<string, Vec3> = { down: [0, 0, -1], up: [0, 0, 1], front: [0, -1, 0], back: [0, 1, 0], right: [1, 0, 0], left: [-1, 0, 0] };

/** One Transform's motion: degrees and millimetres. */
export interface OrientPose {
  r: M3;
  d: Vec3;
}

export interface OrientRequest {
  /** Turn about an axis through the part's centre. */
  turn?: { axis: "x" | "y" | "z"; deg: number };
  /** A planar face's outward normal, turned toward `toward` (default down: lay flat, lowest point on Z = 0). */
  normal?: ArrayLike<number>;
  toward?: string;
}

/**
 * The motion that orients a part with this bounding box and these points
 * (xyz triples in world mm: its mesh or its edges; the box corners stand in
 * when there are none).
 */
export function orientPose(req: OrientRequest, box: { min: ArrayLike<number>; max: ArrayLike<number> }, points?: ArrayLike<number>): OrientPose | string {
  let r: M3;
  if (req.turn) {
    const axis = "xyz".indexOf(req.turn.axis);
    if (axis < 0 || !Number.isFinite(req.turn.deg)) return "turn needs axis x, y or z and deg";
    r = rotAxis(axis as 0 | 1 | 2, req.turn.deg);
  } else if (req.normal) {
    const to = TOWARD[req.toward ?? "down"];
    if (!to) return `toward is one of ${Object.keys(TOWARD).join(", ")}`;
    r = arc(req.normal, to);
  } else return "Give a turn or a face.";
  const c: Vec3 = [0, 1, 2].map((k) => (box.min[k] + box.max[k]) / 2) as Vec3;
  const rc = applyM(r, c);
  const d: Vec3 = [c[0] - rc[0], c[1] - rc[1], c[2] - rc[2]];
  if (req.normal && (req.toward ?? "down") === "down") {
    let pts = points && points.length >= 3 ? points : null;
    if (!pts) {
      const corners: number[] = [];
      for (let i = 0; i < 8; i++) corners.push(i & 1 ? box.max[0] : box.min[0], i & 2 ? box.max[1] : box.min[1], i & 4 ? box.max[2] : box.min[2]);
      pts = corners;
    }
    let low = Infinity;
    for (let k = 0; k + 2 < pts.length; k += 3) low = Math.min(low, r[6] * pts[k] + r[7] * pts[k + 1] + r[8] * pts[k + 2]);
    d[2] = -low;
  }
  return { r, d };
}

/** `b` after `a`: one Transform for two steps (a part oriented twice in a row stays one feature). */
export const thenPose = (a: OrientPose, b: OrientPose): OrientPose => {
  const bd = applyM(b.r, a.d);
  return { r: mul(b.r, a.r), d: [bd[0] + b.d[0], bd[1] + b.d[1], bd[2] + b.d[2]] };
};

const num = (v: number) => String(Math.abs(v) < 5e-7 ? 0 : +v.toFixed(6));

/** The Transform parameters (expressions with units) for a motion. */
export function poseParams(p: OrientPose): Record<"dx" | "dy" | "dz" | "rx" | "ry" | "rz", string> {
  const [rx, ry, rz] = toEuler(p.r);
  const mm = (v: number) => `${num(v)} mm`;
  const deg = (v: number) => `${num(v)} deg`;
  return { dx: mm(p.d[0]), dy: mm(p.d[1]), dz: mm(p.d[2]), rx: deg(rx), ry: deg(ry), rz: deg(rz) };
}

/** A Transform's motion from numbers (degrees, mm): to merge another step into it. */
export const poseOf = (n: { dx: number; dy: number; dz: number; rx: number; ry: number; rz: number }): OrientPose => ({ r: fromEuler(n.rx, n.ry, n.rz), d: [n.dx, n.dy, n.dz] });

// ------------------------------------------------------------------ fixed

/** Ids of the fixed parts in `collections.parts`. */
export function fixedParts(parts: unknown): Set<string> {
  const out = new Set<string>();
  for (const [id, v] of Object.entries((parts ?? {}) as Record<string, { fixed?: unknown } | null>)) if (v?.fixed === true) out.add(id);
  return out;
}

const refsOf = (v: ParamValue | undefined) => (v?.t === "refs" ? v.v : []);
const UNFIX = "Unfix it first, or pick another part.";

/**
 * Why a feature may not be written because it moves a fixed part, or the
 * parameters to write instead: a Mate whose moving pick is on a fixed part
 * and whose staying pick is on a free one is turned round, so the fixed part
 * stays (gc-features mate.rs: `first` stays, `second` moves).
 */
export function guardFixed(
  kind: string,
  params: Record<string, ParamValue>,
  fixed: ReadonlySet<string>,
  bodyOf: (ref: string) => string | null | undefined,
  nameOf: (id: string) => string,
): { error: string } | { params: Record<string, ParamValue> } | null {
  if (!fixed.size) return null;
  if (kind === "transform") {
    if (params.copy?.t === "bool" && params.copy.v) return null;
    const hit = refsOf(params.bodies).map((r) => bodyOf(r)).filter((id): id is string => !!id && fixed.has(id));
    return hit.length ? { error: `${hit.map(nameOf).join(", ")} ${hit.length > 1 ? "are" : "is"} fixed. ${UNFIX}` } : null;
  }
  if (kind !== "mate") return null;
  const first = refsOf(params.first)[0];
  const second = refsOf(params.second)[0];
  const moving = second ? bodyOf(second) : null;
  if (!moving || !fixed.has(moving)) return null;
  const staying = first ? bodyOf(first) : null;
  if (staying && fixed.has(staying)) return { error: `${nameOf(staying)} and ${nameOf(moving)} are both fixed: unfix the one that should move.` };
  if (!staying || (params.type?.t === "choice" && params.type.v === "width")) return { error: `${nameOf(moving)} is fixed, so it can't be the part that moves. ${UNFIX}` };
  return { params: { ...params, first: params.second, second: params.first } };
}

/**
 * The part a ref is on, from a map built once over every face: thousands of
 * parts are looked up without walking them per ref. An edge or vertex is
 * named after the faces that meet there ("edge:A|B#2"), so its first face
 * finds its part.
 */
export function refOwner(bodies: readonly { id: string; faces?: readonly { ref: string }[] }[]): (ref: string) => string | undefined {
  const byFace = new Map<string, string>();
  for (const b of bodies) for (const f of b.faces ?? []) byFace.set(f.ref, b.id);
  return (ref) => {
    if (ref.startsWith("body:")) return ref.slice(5);
    const m = /^(?:edge|vertex):([^|#]+)/.exec(ref);
    return byFace.get(m ? `face:${m[1]}` : ref);
  };
}
