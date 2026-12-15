/**
 * Edges as a user tells them apart and picks them several at a time (R5F-12,
 * R5F-13): where an edge is (its midpoint) and which faces meet there, and the
 * tangent chain an edge belongs to, so Shift-click in a Fillet or Chamfer takes
 * a whole rounded run at once (Fusion 360's "tangent chain").
 */

export type Vec3 = readonly [number, number, number];
type EdgeLike = { ref: string; points: ArrayLike<number> };

function end(points: ArrayLike<number>, last: boolean): Vec3 {
  const i = last ? Math.floor(points.length / 3) * 3 - 3 : 0;
  return [points[i], points[i + 1], points[i + 2]];
}

/** Unit direction leaving the edge at that end, pointing away from the edge's interior. */
function tangentOut(points: ArrayLike<number>, last: boolean): Vec3 | null {
  const n = Math.floor(points.length / 3);
  if (n < 2) return null;
  const a = last ? (n - 1) * 3 : 0;
  const b = last ? (n - 2) * 3 : 3;
  const d1 = unit([points[a] - points[b], points[a + 1] - points[b + 1], points[a + 2] - points[b + 2]]);
  if (!d1 || n < 3) return d1;
  // A tessellated arc's end chord is off its tangent by half a step; extrapolating the turn from the next chord takes it out.
  const c = last ? (n - 3) * 3 : 6;
  const d2 = unit([points[b] - points[c], points[b + 1] - points[c + 1], points[b + 2] - points[c + 2]]);
  return d2 ? unit([1.5 * d1[0] - 0.5 * d2[0], 1.5 * d1[1] - 0.5 * d2[1], 1.5 * d1[2] - 0.5 * d2[2]]) ?? d1 : d1;
}

function unit(d: Vec3): Vec3 | null {
  const l = Math.hypot(d[0], d[1], d[2]);
  return l > 1e-12 ? [d[0] / l, d[1] / l, d[2] / l] : null;
}

/** The point halfway along the edge's polyline. */
export function edgeMidpoint(points: ArrayLike<number>): Vec3 | null {
  const n = Math.floor(points.length / 3);
  if (n < 1) return null;
  if (n === 1) return [points[0], points[1], points[2]];
  const seg: number[] = [];
  let total = 0;
  for (let i = 1; i < n; i++) {
    const l = Math.hypot(points[i * 3] - points[i * 3 - 3], points[i * 3 + 1] - points[i * 3 - 2], points[i * 3 + 2] - points[i * 3 - 1]);
    seg.push(l);
    total += l;
  }
  let want = total / 2;
  for (let i = 1; i < n; i++) {
    const l = seg[i - 1];
    if (want <= l || i === n - 1) {
      const t = l > 0 ? Math.min(1, want / l) : 0;
      return [
        points[i * 3 - 3] + (points[i * 3] - points[i * 3 - 3]) * t,
        points[i * 3 - 2] + (points[i * 3 + 1] - points[i * 3 - 2]) * t,
        points[i * 3 - 1] + (points[i * 3 + 2] - points[i * 3 - 1]) * t,
      ];
    }
    want -= l;
  }
  return null;
}

/**
 * Every edge joined to `start` end to end with no kink (within `angleDeg`),
 * `start` first. Ends closer than `tol` meet.
 */
export function tangentChain(edges: readonly EdgeLike[], start: string, { tol = 1e-3, angleDeg = 2 } = {}): string[] {
  const byRef = new Map(edges.map((e) => [e.ref, e]));
  if (!byRef.has(start)) return [];
  const cos = Math.cos((angleDeg * Math.PI) / 180);
  const ends = edges.flatMap((e) => (Math.floor(e.points.length / 3) >= 2 ? [false, true].map((last) => ({ ref: e.ref, at: end(e.points, last), out: tangentOut(e.points, last) })) : []));
  const out = [start];
  const seen = new Set(out);
  for (let k = 0; k < out.length; k++) {
    const e = byRef.get(out[k])!;
    if (Math.floor(e.points.length / 3) < 2) continue;
    for (const last of [false, true]) {
      const at = end(e.points, last);
      const t = tangentOut(e.points, last);
      if (!t) continue;
      for (const o of ends) {
        if (seen.has(o.ref) || !o.out) continue;
        if (Math.hypot(o.at[0] - at[0], o.at[1] - at[1], o.at[2] - at[2]) > tol) continue;
        // Smooth when the two edges leave the shared point in opposite directions.
        const dot = -(t[0] * o.out[0] + t[1] * o.out[1] + t[2] * o.out[2]);
        if (dot < cos) continue;
        seen.add(o.ref);
        out.push(o.ref);
      }
    }
  }
  return out;
}

const AXES = ["X", "Y", "Z"] as const;

/**
 * "at (12.0, −4.0, 20.0)": where the edge's midpoint is, to tell apart edges of
 * the same length and direction. Values are rounded to 0.1 in the unit given.
 */
export function edgePosition(points: ArrayLike<number> | undefined, scale = 1, unit = ""): string | null {
  const m = points ? edgeMidpoint(points) : null;
  if (!m) return null;
  const f = (v: number) => {
    const r = Math.round((v / scale) * 10) / 10;
    return (Object.is(r, -0) || r === 0 ? "0" : r.toFixed(1)).replace("-", "−");
  };
  return `at (${m.map(f).join(", ")}${unit ? ` ${unit}` : ""})`;
}

/** The axis an edge's chord runs along, if any (within 1°). */
export function edgeAxis(points: ArrayLike<number>): (typeof AXES)[number] | null {
  const n = Math.floor(points.length / 3);
  if (n < 2) return null;
  const l = (n - 1) * 3;
  const c = [points[l] - points[0], points[l + 1] - points[1], points[l + 2] - points[2]];
  const len = Math.hypot(c[0], c[1], c[2]);
  if (len < 1e-9) return null;
  const i = c.findIndex((v) => Math.abs(v) / len > Math.cos(Math.PI / 180));
  return i >= 0 ? AXES[i] : null;
}

type FeatureLike = { id: string; name: string; kind: string; suppressed?: boolean; params: Record<string, { t: string; v?: unknown } | undefined> };
const EDGE_FEATURES = new Set(["fillet", "chamfer"]);

/**
 * Edges of `refs` that another fillet or chamfer already takes: ref → that
 * feature's name. Rounding an edge twice usually fails or is a slip (R5F-13),
 * so the dialog says so instead of accepting it silently.
 */
export function edgeReuse(features: readonly FeatureLike[], draftId: string | null, refs: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  const want = new Set(refs.filter((r) => r.startsWith("edge:")));
  if (!want.size) return out;
  for (const f of features) {
    if (f.id === draftId || f.suppressed || !EDGE_FEATURES.has(f.kind)) continue;
    const v = f.params.edges;
    if (v?.t !== "refs" || !Array.isArray(v.v)) continue;
    for (const r of v.v as string[]) if (want.has(r) && !out.has(r)) out.set(r, f.name);
  }
  return out;
}

/**
 * "Start face × Side face": the two faces that meet at an edge ref
 * ("edge:<face>|<face>[#n]"), named by `faceName` ("Start face of Extrude 1").
 * The owner is left out when both faces share it; the edge's own label says it.
 */
export function edgeFaces(ref: string, faceName: (faceRef: string) => string): string | null {
  if (!ref.startsWith("edge:")) return null;
  const parts = ref.slice(5).split("#")[0].split("|");
  if (parts.length !== 2) return null;
  const names = parts.map((f) => faceName(`face:${f}`));
  const owner = (n: string) => / of (.+)$/.exec(n)?.[1] ?? null;
  const same = owner(names[0]) != null && owner(names[0]) === owner(names[1]);
  const short = names.map((n) => (same ? n.replace(/ of .+$/, "") : n));
  return `${short[0]} × ${short[1]}`;
}

type FaceInfoLike = { ref: string; type: string; normal?: readonly number[] };
const faceIndex = new WeakMap<readonly unknown[], Map<string, FaceInfoLike>>();

/** "+Y face", "−X face", "Round face": a side face named by where it looks, for edge names. */
export function faceDirection(bodies: readonly { faceInfo?: readonly FaceInfoLike[] }[], faceRef: string): string | null {
  let m = faceIndex.get(bodies);
  if (!m) {
    m = new Map();
    for (const b of bodies) for (const f of b.faceInfo ?? []) m.set(f.ref, f);
    faceIndex.set(bodies, m);
  }
  const f = m.get(faceRef);
  if (!f) return null;
  if (f.type.startsWith("plan") && f.normal) {
    const i = [0, 1, 2].find((k) => Math.abs(f.normal![k]) > Math.cos(Math.PI / 180));
    return i === undefined ? "Slanted face" : `${f.normal[i] > 0 ? "+" : "−"}${AXES[i]} face`;
  }
  if (f.type.startsWith("cyl")) return "Round face";
  return null;
}
