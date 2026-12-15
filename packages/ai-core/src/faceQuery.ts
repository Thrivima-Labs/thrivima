/**
 * The shared face-query engine (R7-D; a seam other tools reuse): predicates
 * over the rebuilt faces and the features recognised on them. Pure: it reads
 * BodyView (both hosts build it from the server's rebuild, where gc-features
 * regen/recognize.rs adds `class`, `group`, `role` and `rec` to each face).
 *
 * - `queryFaces` filters by kind (fillet, chamfer, hole, boss, planar,
 *   cylindrical), surface type, radius and diameter ranges, area range,
 *   facing direction, adjacency, feature and part, and sorts.
 * - `recognizedFeatures` groups the faces into holes, fillets, chamfers and
 *   bosses with their measures, as data.
 * - `adjacentFaces` reads adjacency from the edge refs ("edge:A|B").
 */
import { describeFaces, parseDirection, type FaceDescriptor } from "./geometry";
import type { BodyView, FaceInfo, RecognizedParams, Vec3 } from "./types";

export const FACE_KINDS = ["fillet", "chamfer", "hole", "boss", "planar", "cylindrical"] as const;
export type FaceKind = (typeof FACE_KINDS)[number];

export interface FacePredicate {
  /** Only this part (id or body:<id>). */
  body?: string;
  /** Only faces this feature made. */
  feature?: string;
  /** Surface type: plane, cylinder, cone, sphere, torus, bspline (planar, cylindrical accepted). */
  type?: string;
  /** What the face is part of: fillet, chamfer, hole, boss, or the surface words planar and cylindrical. */
  kind?: string;
  /** Its role in a recognised feature: bore, bottom, tip, counterbore, countersink, floor, side, top. */
  role?: string;
  /** A recognised feature id ("hole3"). */
  group?: string;
  /** Outward normal along a direction ("+Z", "top", [x, y, z]). `normal` is a synonym. */
  facing?: unknown;
  normal?: unknown;
  tolerance_deg?: number;
  min_area?: number;
  max_area?: number;
  /** Exact radius; for a fillet its radius, for a hole or boss half its diameter. */
  radius?: number;
  min_radius?: number;
  max_radius?: number;
  diameter?: number;
  min_diameter?: number;
  max_diameter?: number;
  /** Holes: through (true) or blind (false). */
  through?: boolean;
  /** Fillets: convex rounds (true) or concave fillets (false). */
  convex?: boolean;
  /** Faces that share an edge with this face ref. */
  adjacent_to?: string;
  /** "area" (largest first), "radius" (smallest first) or a direction ("+Z", furthest first). */
  sort?: string;
  limit?: number;
}

/** One face, described for a model, with what recognition says about it. */
export interface FaceRow extends FaceDescriptor {
  class?: string;
  group?: string;
  role?: string;
  rec?: RecognizedParams;
  sweep_deg?: number;
  concave?: boolean;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const bodyId = (b?: string) => b?.replace(/^body:/, "");

/** Every face of these bodies, with recognition fields, in body order. */
export function faceRows(bodies: readonly BodyView[]): FaceRow[] {
  const raw = new Map<string, FaceInfo>();
  for (const b of bodies) for (const f of b.faces) raw.set(f.ref, f);
  return describeFaces(bodies).map((d) => {
    const f = raw.get(d.ref);
    if (!f) return d;
    const row: FaceRow = { ...d };
    if (f.class) row.class = f.class;
    if (f.group) row.group = f.group;
    if (f.role) row.role = f.role;
    if (f.rec) row.rec = f.rec;
    if (f.sweep_deg != null) row.sweep_deg = r3(f.sweep_deg);
    if (f.concave != null) row.concave = f.concave;
    if (f.class) row.tags = [...row.tags, f.class === "hole" ? `hole Ø${r3(f.rec?.diameter ?? 0)}` : f.class === "fillet" ? `fillet r=${r3(f.rec?.radius ?? 0)}` : f.class];
    return row;
  });
}

/** Face refs that share an edge with `ref`, from the edge refs ("edge:A|B"). */
export function adjacentFaces(bodies: readonly BodyView[], ref: string): string[] {
  const name = ref.replace(/^face:/, "");
  const out = new Set<string>();
  for (const b of bodies) {
    for (const e of b.edges) {
      if (!e.ref.startsWith("edge:")) continue;
      // Duplicate edges carry "#2"; the face names never contain "|".
      const faces = e.ref.slice(5).replace(/#\d+$/, "").split("|");
      if (faces.includes(name)) for (const f of faces) if (f !== name) out.add(`face:${f}`);
    }
  }
  return [...out];
}

/** The size a predicate's radius/diameter tests: a fillet's radius, a hole's or boss's diameter, else the face's own. */
function radiusOf(f: FaceRow): number | undefined {
  if (f.rec?.kind === "fillet" && f.rec.radius != null) return f.rec.radius;
  if ((f.rec?.kind === "hole" || f.rec?.kind === "boss") && f.rec.diameter != null) return f.rec.diameter / 2;
  return f.radius_mm;
}

function matchesKind(f: FaceRow, kind: string): boolean {
  switch (kind) {
    case "planar":
    case "plane": return f.type === "plane";
    case "cylindrical":
    case "cylinder": return f.type === "cylinder";
    default: return f.class === kind;
  }
}

/** Check a predicate's words before running it; null when fine. */
export function predicateError(q: FacePredicate): string | null {
  if (q.kind && !(FACE_KINDS as readonly string[]).includes(q.kind)) return `kind must be one of ${FACE_KINDS.join(", ")}`;
  for (const k of ["facing", "normal"] as const) if (q[k] !== undefined && !parseDirection(q[k])) return `${k}: use "+Z", "-X", "top", "bottom" or [x, y, z]`;
  if (q.min_radius != null && q.max_radius != null && q.min_radius > q.max_radius) return "min_radius is larger than max_radius";
  if (q.min_diameter != null && q.max_diameter != null && q.min_diameter > q.max_diameter) return "min_diameter is larger than max_diameter";
  return null;
}

const EPS = (v: number) => 1e-3 + Math.abs(v) * 1e-4;

/** Faces matching every given predicate. */
export function queryFaces(bodies: readonly BodyView[], q: FacePredicate): FaceRow[] {
  const id = bodyId(q.body);
  let faces = faceRows(bodies.filter((b) => !id || b.id === id));
  if (q.feature) {
    const fid = q.feature.replace(/^feature:/, "");
    faces = faces.filter((f) => f.ref.startsWith(`face:${fid}.`));
  }
  if (q.type) faces = faces.filter((f) => matchesKind(f, q.type!) || f.type === q.type);
  if (q.kind) faces = faces.filter((f) => matchesKind(f, q.kind!));
  if (q.role) faces = faces.filter((f) => f.role === q.role);
  if (q.group) faces = faces.filter((f) => f.group === q.group);
  const dir = parseDirection(q.facing ?? q.normal);
  if (dir) {
    const cos = Math.cos(((q.tolerance_deg ?? 1) * Math.PI) / 180);
    faces = faces.filter((f) => f.normal && dot(unit(f.normal), dir) >= cos);
  }
  if (q.min_area != null) faces = faces.filter((f) => (f.area_mm2 ?? 0) >= q.min_area!);
  if (q.max_area != null) faces = faces.filter((f) => (f.area_mm2 ?? Infinity) <= q.max_area!);
  const rad = (f: FaceRow) => radiusOf(f);
  const within = (v: number | undefined, lo?: number, hi?: number, exact?: number) =>
    v != null && (exact == null || Math.abs(v - exact) <= EPS(exact)) && (lo == null || v >= lo - EPS(lo)) && (hi == null || v <= hi + EPS(hi));
  if (q.radius != null || q.min_radius != null || q.max_radius != null) faces = faces.filter((f) => within(rad(f), q.min_radius, q.max_radius, q.radius));
  if (q.diameter != null || q.min_diameter != null || q.max_diameter != null) {
    const d = (f: FaceRow) => (rad(f) != null ? rad(f)! * 2 : undefined);
    faces = faces.filter((f) => within(d(f), q.min_diameter, q.max_diameter, q.diameter));
  }
  if (q.through != null) faces = faces.filter((f) => f.rec?.kind === "hole" && f.rec.through === q.through);
  if (q.convex != null) faces = faces.filter((f) => f.rec?.convex === q.convex || (f.rec == null && f.concave === !q.convex));
  if (q.adjacent_to) {
    const near = new Set(adjacentFaces(bodies, q.adjacent_to));
    faces = faces.filter((f) => near.has(f.ref));
  }
  const sortDir = q.sort && q.sort !== "area" && q.sort !== "radius" ? parseDirection(q.sort) : dir;
  if (q.sort === "area") faces.sort((a, b) => (b.area_mm2 ?? 0) - (a.area_mm2 ?? 0));
  else if (q.sort === "radius") faces.sort((a, b) => (rad(a) ?? Infinity) - (rad(b) ?? Infinity));
  else if (sortDir) faces.sort((a, b) => (b.center_mm ? dot(b.center_mm, sortDir) : -Infinity) - (a.center_mm ? dot(a.center_mm, sortDir) : -Infinity));
  return faces.slice(0, Math.max(1, Math.min(500, q.limit ?? 40)));
}

/** A hole, fillet, chamfer or boss with its faces. */
export interface RecognizedFeature {
  /** Unique across bodies: "<body>/<group>". */
  id: string;
  body: string;
  kind: string;
  params: Omit<RecognizedParams, "kind" | "id">;
  faces: string[];
  /** Holes: the bore faces (resize these); fillets: all their faces. */
  main_faces: string[];
  /** Holes: what the diameter suits ("M3 clearance (normal)", "M4 tap drill"). */
  fits?: string;
}

// ISO 273 clearance (close, normal, loose) and coarse tap drills, mm.
const SCREWS: [string, number, number, number, number][] = [
  ["M1.6", 1.7, 1.8, 2.0, 1.25], ["M2", 2.2, 2.4, 2.6, 1.6], ["M2.5", 2.7, 2.9, 3.1, 2.05], ["M3", 3.2, 3.4, 3.6, 2.5],
  ["M4", 4.3, 4.5, 4.8, 3.3], ["M5", 5.3, 5.5, 5.8, 4.2], ["M6", 6.4, 6.6, 7.0, 5.0], ["M8", 8.4, 9.0, 10.0, 6.8],
  ["M10", 10.5, 11.0, 12.0, 8.5], ["M12", 13.0, 13.5, 14.5, 10.2],
];

/** What a hole of this diameter is for, by ISO 273 and tap-drill sizes; a printed part's Ø3 counts as an M3 clearance. */
export function holeFits(d: number): string | undefined {
  for (const [m, close, normal, loose, tap] of SCREWS) {
    const nominal = Number(m.slice(1));
    if (Math.abs(d - close) < 0.051) return `${m} clearance (close)`;
    if (Math.abs(d - normal) < 0.051) return `${m} clearance (normal)`;
    if (Math.abs(d - loose) < 0.051) return `${m} clearance (loose)`;
    if (Math.abs(d - tap) < 0.051) return `${m} tap drill`;
    if (Math.abs(d - nominal) < 0.051) return `${m} clearance (printed, nominal size)`;
  }
  return undefined;
}

export interface RecognizeQuery {
  body?: string;
  kind?: string;
  min_diameter?: number;
  max_diameter?: number;
  min_radius?: number;
  max_radius?: number;
}

/** The recognised features of these bodies, largest kinds first, as data. */
export function recognizedFeatures(bodies: readonly BodyView[], q: RecognizeQuery = {}): RecognizedFeature[] {
  const id = bodyId(q.body);
  const out = new Map<string, RecognizedFeature>();
  for (const b of bodies) {
    if (id && b.id !== id) continue;
    for (const f of b.faces) {
      if (!f.group || !f.rec) continue;
      const key = `${b.id}/${f.group}`;
      let g = out.get(key);
      if (!g) {
        const { kind, id: _id, ...params } = f.rec;
        g = { id: key, body: b.id, kind, params, faces: [], main_faces: [] };
        if (kind === "hole" && params.diameter != null) {
          const fits = holeFits(params.diameter);
          if (fits) g.fits = fits;
        }
        out.set(key, g);
      }
      g.faces.push(f.ref);
      if (g.kind !== "hole" || f.role === "bore") g.main_faces.push(f.ref);
    }
  }
  const size = (g: RecognizedFeature) => g.params.diameter ?? (g.params.radius != null ? g.params.radius * 2 : undefined);
  return [...out.values()].filter((g) => {
    if (q.kind && g.kind !== q.kind) return false;
    const d = size(g);
    if (q.min_diameter != null && !(d != null && d >= q.min_diameter - 1e-3)) return false;
    if (q.max_diameter != null && !(d != null && d <= q.max_diameter + 1e-3)) return false;
    if (q.min_radius != null && !(d != null && d / 2 >= q.min_radius - 1e-3)) return false;
    if (q.max_radius != null && !(d != null && d / 2 <= q.max_radius + 1e-3)) return false;
    return true;
  });
}

/** Counts by kind and size: "6 holes Ø3, 2 holes Ø5.5; 14 fillets r ≤ 1". */
export function recognitionSummary(features: readonly RecognizedFeature[]): string {
  const counts = new Map<string, number>();
  for (const g of features) {
    const size = g.params.diameter != null ? ` Ø${r3(g.params.diameter)}` : g.params.radius != null ? ` r${r3(g.params.radius)}` : "";
    const k = `${g.kind}${size}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts.entries()].map(([k, n]) => `${n} × ${k}`).join(", ") || "nothing recognised";
}
