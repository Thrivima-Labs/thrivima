/**
 * The exported robot must move like the assembly. This parses the URDF and
 * the MJCF back, runs their forward kinematics, and compares where points of
 * each link land with where the mate solver puts the same points when the
 * assembly's joints are driven to the same values. Nothing here trusts the
 * writer: the files are read as a simulator would read them.
 */
import { matrixFromRpy, parseXml, urdfLinkPoses, type XmlNode } from "./urdf";
import { invRigid, type M16, type Vec3 } from "./model";

const mul = (a: readonly number[], b: readonly number[]): M16 => {
  const o = new Array<number>(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) o[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + a[r * 4 + 3] * b[12 + c];
  return o;
};
const apply = (m: readonly number[], p: readonly number[]): Vec3 =>
  [m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3], m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7], m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11]];
const nums = (s: string | undefined, n: number, dflt: number[]): number[] => {
  if (s == null) return dflt;
  const v = s.trim().split(/\s+/).map(Number);
  return v.length === n && v.every(Number.isFinite) ? v : dflt;
};

function quatMatrix(q: readonly number[], p: readonly number[]): M16 {
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  const [w, x, y, z] = q.map((v) => v / n);
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), p[0],
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), p[1],
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), p[2],
    0, 0, 0, 1,
  ];
}

function axisAngle(a: readonly number[], t: number): M16 {
  const n = Math.hypot(a[0], a[1], a[2]) || 1;
  const [x, y, z] = [a[0] / n, a[1] / n, a[2] / n];
  const c = Math.cos(t), s = Math.sin(t), k = 1 - c;
  return [k * x * x + c, k * x * y - s * z, k * x * z + s * y, 0, k * x * y + s * z, k * y * y + c, k * y * z - s * x, 0, k * x * z - s * y, k * y * z + s * x, k * z * z + c, 0, 0, 0, 0, 1];
}

/** Every body's world pose (row-major, metres) of an MJCF at joint values `q` (rad or m by joint name; 0 when absent). */
export function mjcfBodyPoses(xml: string, q: Record<string, number> = {}): Record<string, M16> {
  const doc = parseXml(xml);
  const world = doc.children.find((c) => c.name === "worldbody");
  const out: Record<string, M16> = {};
  const walk = (n: XmlNode, parent: M16) => {
    for (const b of n.children.filter((c) => c.name === "body")) {
      let m = mul(parent, quatMatrix(nums(b.attrs.quat, 4, [1, 0, 0, 0]), nums(b.attrs.pos, 3, [0, 0, 0])));
      for (const j of b.children.filter((c) => c.name === "joint")) {
        const v = q[j.attrs.name ?? ""] ?? 0;
        const axis = nums(j.attrs.axis, 3, [0, 0, 1]);
        const at = nums(j.attrs.pos, 3, [0, 0, 0]);
        const type = j.attrs.type ?? "hinge";
        if (type === "hinge") {
          m = mul(mul(mul(m, [1, 0, 0, at[0], 0, 1, 0, at[1], 0, 0, 1, at[2], 0, 0, 0, 1]), axisAngle(axis, v)), [1, 0, 0, -at[0], 0, 1, 0, -at[1], 0, 0, 1, -at[2], 0, 0, 0, 1]);
        } else if (type === "slide") {
          const n = Math.hypot(axis[0], axis[1], axis[2]) || 1;
          m = mul(m, [1, 0, 0, (axis[0] / n) * v, 0, 1, 0, (axis[1] / n) * v, 0, 0, 1, (axis[2] / n) * v, 0, 0, 0, 1]);
        }
      }
      if (b.attrs.name) out[b.attrs.name] = m;
      walk(b, m);
    }
  };
  if (world) walk(world, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  return out;
}

/** A link's points, where the assembly has them at the committed pose and at a sample. */
export interface Probe {
  /** The link's name in the exported files. */
  link: string;
  /** World points at the committed pose (mm). */
  points0: Vec3[];
  /** The same points with the assembly's joints driven to the sample's values (mm). */
  points: Vec3[];
}

/**
 * The largest distance (mm) between where the file's kinematics put each
 * probe point at `q` and where the assembly put it. `q0` are the committed
 * pose's joint values, `q` the sample's (SI, by exported joint name).
 */
export function fkDeviation(kind: "urdf" | "mjcf", xml: string, q0: Record<string, number>, q: Record<string, number>, probes: readonly Probe[]): number {
  const poses = (v: Record<string, number>) => (kind === "urdf" ? urdfLinkPoses(xml, v) : mjcfBodyPoses(xml, v));
  const mm = (m: M16): M16 => m.map((v, k) => (k === 3 || k === 7 || k === 11 ? v * 1000 : v));
  const p0 = poses(q0), p1 = poses(q);
  let worst = 0;
  for (const pr of probes) {
    const a = p0[pr.link], b = p1[pr.link];
    if (!a || !b) return Infinity;
    const move = mul(mm(b), invRigid(mm(a)));
    pr.points0.forEach((p, k) => {
      const w = apply(move, p);
      const t = pr.points[k];
      worst = Math.max(worst, Math.hypot(w[0] - t[0], w[1] - t[1], w[2] - t[2]));
    });
  }
  return worst;
}

/** `n` joint-value samples within the limits (seeded), in the assembly's units (deg or mm). */
export function randomPoses(joints: readonly { id: string; min: number | null; max: number | null; rotation: boolean }[], n = 5, seed = 7): Record<string, number>[] {
  let a = seed >>> 0;
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Array.from({ length: n }, () => Object.fromEntries(joints.map((j) => {
    const lo = j.min ?? (j.rotation ? -150 : -50), hi = j.max ?? (j.rotation ? 150 : 50);
    // Keep clear of the stops: a solver may stop a hair short of a limit.
    const m = (hi - lo) * 0.05;
    return [j.id, lo + m + (hi - lo - 2 * m) * rand()];
  })));
}

/** Check summary for the export dialog. */
export interface RoundTrip {
  samples: number;
  urdfMm: number;
  mjcfMm: number | null;
  /** The worst sample's joint values, for the report. */
  worst?: Record<string, number>;
}

/** The URDF rotation of `rpy`/`xyz` is shared with urdf.ts; re-exported for tests that build files by hand. */
export { matrixFromRpy };
