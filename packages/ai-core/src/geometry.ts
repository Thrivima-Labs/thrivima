/**
 * What a model can see of the rebuilt geometry: parts with bounding box,
 * volume and mass; faces with semantic descriptors ("planar, normal +Z, the
 * top face, the largest planar face"); edges by the faces that meet there;
 * and measurements between two refs. Everything works on BodyView, which
 * both hosts build from their rebuild result.
 */
import { colorFields } from "./colorName";
import type { BodyView, EdgeInfo, FaceInfo, MeshQuality, MeshShape, MeshStats, Vec3 } from "./types";

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const rv = (v: Vec3 | undefined): Vec3 | undefined => (v ? [r3(v[0]), r3(v[1]), r3(v[2])] : undefined);
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: Vec3): Vec3 => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** "+Z", "-X", or null when the vector is not along an axis. */
export function axisName(v: Vec3 | undefined, tol = 1e-3): string | null {
  if (!v) return null;
  const n = norm(v);
  const names = ["X", "Y", "Z"];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(Math.abs(n[i]) - 1) < tol) return `${n[i] > 0 ? "+" : "-"}${names[i]}`;
  }
  return null;
}

/** Parse "+Z", "-x", "z", "top", "bottom" or [x, y, z] into a unit vector. */
export function parseDirection(d: unknown): Vec3 | null {
  if (Array.isArray(d) && d.length === 3 && d.every((x) => typeof x === "number" && Number.isFinite(x))) {
    const v = d as Vec3;
    return len(v) > 1e-12 ? norm(v) : null;
  }
  if (typeof d !== "string") return null;
  const s = d.trim().toLowerCase();
  if (s === "top" || s === "up") return [0, 0, 1];
  if (s === "bottom" || s === "down") return [0, 0, -1];
  const m = /^([+-]?)([xyz])$/.exec(s);
  if (!m) return null;
  const v: Vec3 = [0, 0, 0];
  v["xyz".indexOf(m[2])] = m[1] === "-" ? -1 : 1;
  return v;
}

export function bboxOfPositions(p: ArrayLike<number> | undefined): { min: Vec3; max: Vec3 } | undefined {
  if (!p || p.length < 3) return undefined;
  const min: Vec3 = [p[0], p[1], p[2]];
  const max: Vec3 = [p[0], p[1], p[2]];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = p[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max };
}

export interface FaceDescriptor {
  ref: string;
  body: string;
  type: string;
  area_mm2?: number;
  /** Centroid (planar faces: also the origin of a sketch placed on it). */
  center_mm?: Vec3;
  normal?: Vec3;
  /** "+Z" etc. when the normal is along an axis. */
  facing?: string;
  radius_mm?: number;
  axis?: { origin: Vec3; dir: Vec3 };
  /** Words: "top", "bottom", "largest planar", "highest +Z" … */
  tags: string[];
}

/** Every face of these bodies with descriptors, tags computed per body. */
export function describeFaces(bodies: readonly BodyView[]): FaceDescriptor[] {
  const out: FaceDescriptor[] = [];
  for (const b of bodies) {
    const faces = b.faces;
    const planar = faces.filter((f) => f.type === "plane");
    const largest = planar.reduce<FaceInfo | null>((a, f) => (!a || (f.area ?? 0) > (a.area ?? 0) ? f : a), null);
    // Per facing direction, the face furthest along it is the "top", "bottom", "+X-most" face.
    const extreme = new Map<string, FaceInfo>();
    for (const f of planar) {
      const name = axisName(f.normal);
      if (!name || !f.origin || !f.normal) continue;
      const cur = extreme.get(name);
      if (!cur || dot(f.origin, f.normal) > dot(cur.origin!, cur.normal!) + 1e-6) extreme.set(name, f);
    }
    for (const f of faces) {
      const facing = f.type === "plane" ? axisName(f.normal) : null;
      const tags: string[] = [];
      if (f.type === "plane") tags.push("planar");
      if (f.type === "cylinder") tags.push(f.radius != null ? `cylindrical r=${r3(f.radius)}` : "cylindrical");
      if (facing) {
        tags.push(`faces ${facing}`);
        if (extreme.get(facing) === f) {
          tags.push(facing === "+Z" ? "top" : facing === "-Z" ? "bottom" : `outermost ${facing}`);
        }
      }
      if (f === largest) tags.push("largest planar");
      out.push({
        ref: f.ref,
        body: b.id,
        type: f.type,
        area_mm2: f.area != null ? Math.round(f.area * 100) / 100 : undefined,
        center_mm: rv(f.origin),
        normal: rv(f.normal),
        facing: facing ?? undefined,
        radius_mm: f.radius != null ? r3(f.radius) : undefined,
        axis: f.axis ? { origin: rv(f.axis.origin)!, dir: rv(f.axis.dir)! } : undefined,
        tags,
      });
    }
  }
  return out;
}

export interface FaceQuery {
  body?: string;
  /** Faces this feature made ("face:<feature>.…"). */
  feature?: string;
  type?: string;
  /** "+Z", "top", [0, 0, 1]: the outward normal points this way (within `tolerance_deg`). */
  facing?: unknown;
  tolerance_deg?: number;
  min_area?: number;
  radius?: number;
  /** "area" (largest first), or an axis such as "+Z" (furthest along it first). */
  sort?: string;
  limit?: number;
}

export function findFaces(bodies: readonly BodyView[], q: FaceQuery): FaceDescriptor[] {
  let faces = describeFaces(bodies.filter((b) => !q.body || b.id === q.body.replace(/^body:/, "")));
  if (q.feature) {
    const fid = q.feature.replace(/^feature:/, "");
    faces = faces.filter((f) => f.ref.startsWith(`face:${fid}.`));
  }
  if (q.type) faces = faces.filter((f) => f.type === q.type || (q.type === "planar" && f.type === "plane") || (q.type === "cylindrical" && f.type === "cylinder"));
  const dir = q.facing !== undefined ? parseDirection(q.facing) : null;
  if (dir) {
    const cos = Math.cos(((q.tolerance_deg ?? 1) * Math.PI) / 180);
    faces = faces.filter((f) => f.normal && dot(norm(f.normal), dir) >= cos);
  }
  if (q.min_area != null) faces = faces.filter((f) => (f.area_mm2 ?? 0) >= q.min_area!);
  if (q.radius != null) faces = faces.filter((f) => f.radius_mm != null && Math.abs(f.radius_mm - q.radius!) < 1e-3 + q.radius! * 1e-4);
  const sortDir = q.sort ? parseDirection(q.sort) : dir;
  if (q.sort === "area") faces.sort((a, b) => (b.area_mm2 ?? 0) - (a.area_mm2 ?? 0));
  else if (sortDir) faces.sort((a, b) => (b.center_mm ? dot(b.center_mm, sortDir) : -Infinity) - (a.center_mm ? dot(a.center_mm, sortDir) : -Infinity));
  return faces.slice(0, Math.max(1, Math.min(200, q.limit ?? 40)));
}

export interface EdgeDescriptor {
  ref: string;
  body: string;
  /** The two faces that meet there. */
  faces: string[];
  length_mm?: number;
  start_mm?: Vec3;
  end_mm?: Vec3;
  /** "line" when straight, "circle" when closed, else "curve". */
  shape?: string;
  /** Unit direction of a straight edge, and its axis name ("+Z") when along one. */
  direction?: Vec3;
  along?: string;
  /**
   * A closed surface's own seam (a hole wall's or a boss's straight line where the kernel joins the
   * cylinder to itself): one face on both sides. Never a corner to fillet or chamfer.
   */
  seam?: true;
  /** R7-A: an open edge of a surface (what Fill and Extend surface take). */
  free?: true;
}

function edgeShape(points: ArrayLike<number> | undefined): Pick<EdgeDescriptor, "length_mm" | "start_mm" | "end_mm" | "shape" | "direction" | "along"> {
  if (!points || points.length < 6) return {};
  const n = Math.floor(points.length / 3);
  const p = (i: number): Vec3 => [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]];
  let total = 0;
  for (let i = 1; i < n; i++) total += len(sub(p(i), p(i - 1)));
  const a = p(0);
  const b = p(n - 1);
  const chord = len(sub(b, a));
  const closed = chord < 1e-6 * Math.max(1, total);
  let straight = !closed;
  if (straight) {
    const d = norm(sub(b, a));
    for (let i = 1; i < n - 1 && straight; i++) {
      const v = sub(p(i), a);
      const off = len(sub(v, [d[0] * dot(v, d), d[1] * dot(v, d), d[2] * dot(v, d)]));
      if (off > 1e-4 * Math.max(1, total)) straight = false;
    }
  }
  const out: ReturnType<typeof edgeShape> = { length_mm: r3(total), start_mm: rv(a), end_mm: rv(b), shape: closed ? "circle" : straight ? "line" : "curve" };
  if (straight) {
    out.direction = rv(norm(sub(b, a)));
    out.along = axisName(out.direction) ?? undefined;
  }
  return out;
}

export interface EdgeQuery {
  body?: string;
  /** Edges bounding this face. */
  face?: string;
  /** Edges on faces this feature made. */
  feature?: string;
  /** "line", "circle", "curve". */
  shape?: string;
  /** Straight edges along this axis ("z", "+X"). */
  along?: unknown;
  /** R7-A: only open edges of surfaces (true) or only shared ones (false). */
  free?: boolean;
  /**
   * Seams of closed surfaces are left out unless this is true: in the MCP benchmark they came back
   * among a plate's corner edges (a hole wall's seam is a straight line along Z, like the corners).
   */
  seams?: boolean;
  limit?: number;
}

export function edgeFaces(ref: string): string[] {
  return ref.startsWith("edge:") ? ref.slice(5).split("|").map((f) => `face:${f}`) : [];
}

export function findEdges(bodies: readonly BodyView[], q: EdgeQuery): EdgeDescriptor[] {
  const out: EdgeDescriptor[] = [];
  const dir = q.along !== undefined ? parseDirection(q.along) : null;
  const fid = q.feature?.replace(/^feature:/, "");
  for (const b of bodies) {
    if (q.body && b.id !== q.body.replace(/^body:/, "")) continue;
    for (const e of b.edges as EdgeInfo[]) {
      const faces = edgeFaces(e.ref);
      if (q.face && !faces.includes(q.face)) continue;
      if (fid && !faces.some((f) => f.startsWith(`face:${fid}.`))) continue;
      const seam = !e.free && faces.length === 1;
      if (seam && !q.seams) continue;
      const d: EdgeDescriptor = { ref: e.ref, body: b.id, faces, ...edgeShape(e.points), ...(e.free ? { free: true as const } : {}), ...(seam ? { seam: true as const } : {}) };
      if (q.shape && d.shape !== q.shape) continue;
      if (q.free !== undefined && !!e.free !== q.free) continue;
      if (dir && !(d.direction && Math.abs(dot(d.direction, dir)) > 0.9999)) continue;
      out.push(d);
    }
  }
  return out.slice(0, Math.max(1, Math.min(300, q.limit ?? 60)));
}

export interface BodySummary {
  id: string;
  ref: string;
  name?: string;
  kind?: string;
  /** "#e53935" and its everyday name ("red"): how people point at a part. */
  color?: string;
  color_name?: string;
  volume_mm3?: number;
  area_mm2?: number;
  mass_g?: number;
  bbox_mm?: { min: Vec3; max: Vec3 };
  size_mm?: Vec3;
  center_mm?: Vec3;
  faces: number;
  edges: number;
}

export function summarizeBodies(bodies: readonly BodyView[], density?: (bodyId: string) => number | undefined): BodySummary[] {
  return bodies.map((b) => {
    const bb = b.bbox;
    const d = density?.(b.id);
    return {
      id: b.id,
      ref: `body:${b.id}`,
      name: b.name,
      kind: b.kind,
      ...colorFields(b.color),
      volume_mm3: b.volume != null ? Math.round(b.volume * 1000) / 1000 : undefined,
      area_mm2: b.area != null ? Math.round(b.area * 100) / 100 : undefined,
      mass_g: b.volume != null && d ? Math.round(b.volume * 0.001 * d * 1000) / 1000 : undefined,
      bbox_mm: bb ? { min: rv(bb.min)!, max: rv(bb.max)! } : undefined,
      size_mm: bb ? rv(sub(bb.max, bb.min)) : undefined,
      center_mm: bb ? rv([(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2]) : undefined,
      faces: b.faces.length,
      edges: b.edges.length,
    };
  });
}

// ------------------------------------------------------------------ measure

interface Located {
  kind: "face" | "edge" | "body" | "point";
  point: Vec3;
  normal?: Vec3;
  planar?: boolean;
  dir?: Vec3;
  describe: Record<string, unknown>;
}

function locate(bodies: readonly BodyView[], ref: string, points?: (ref: string) => Vec3 | null): Located | string {
  if (ref.startsWith("face:")) {
    for (const b of bodies) {
      const f = b.faces.find((x) => x.ref === ref);
      if (f?.origin) {
        return {
          kind: "face",
          point: f.origin,
          normal: f.normal ? norm(f.normal) : undefined,
          planar: f.type === "plane",
          dir: f.axis?.dir ? norm(f.axis.dir) : undefined,
          describe: describeFaces([{ ...b, faces: [f] }])[0] as unknown as Record<string, unknown>,
        };
      }
    }
    return `${ref} is not on any part`;
  }
  if (ref.startsWith("edge:")) {
    for (const b of bodies) {
      const e = b.edges.find((x) => x.ref === ref);
      if (e) {
        const d = edgeShape(e.points);
        const mid = d.start_mm && d.end_mm ? ([(d.start_mm[0] + d.end_mm[0]) / 2, (d.start_mm[1] + d.end_mm[1]) / 2, (d.start_mm[2] + d.end_mm[2]) / 2] as Vec3) : null;
        if (!mid) return `${ref} has no geometry`;
        return { kind: "edge", point: mid, dir: d.direction, describe: { ref, ...d } };
      }
    }
    return `${ref} is not on any part`;
  }
  if (ref.startsWith("body:")) {
    const b = bodies.find((x) => x.id === ref.slice(5));
    if (!b?.bbox) return `${ref} is not a part`;
    const s = summarizeBodies([b])[0];
    return { kind: "body", point: s.center_mm!, describe: s as unknown as Record<string, unknown> };
  }
  const p = points?.(ref);
  if (p) return { kind: "point", point: p, describe: { ref, at_mm: rv(p) } };
  return `${ref} cannot be measured (use face:, edge:, body: or a sketch point)`;
}

/** Distance and angle between two refs, plus what each one is. */
export function measure(bodies: readonly BodyView[], a: string, b: string | undefined, points?: (ref: string) => Vec3 | null): Record<string, unknown> {
  const A = locate(bodies, a, points);
  if (typeof A === "string") return { ok: false, error: A };
  if (!b) return { ok: true, a: A.describe };
  const B = locate(bodies, b, points);
  if (typeof B === "string") return { ok: false, error: B };
  const out: Record<string, unknown> = { ok: true, a: A.describe, b: B.describe };
  const delta = sub(B.point, A.point);
  out.center_distance_mm = r3(len(delta));
  out.delta_mm = rv(delta);
  if (A.normal && B.normal) {
    const c = Math.max(-1, Math.min(1, dot(A.normal, B.normal)));
    out.angle_between_normals_deg = r3((Math.acos(c) * 180) / Math.PI);
    if (A.planar && B.planar && Math.abs(Math.abs(c) - 1) < 1e-6) {
      out.plane_distance_mm = r3(Math.abs(dot(delta, A.normal)));
      out.note = "The faces are parallel; plane_distance_mm is the gap between their planes (a wall thickness or a step height).";
    }
  }
  if (A.dir && B.dir) {
    const c = Math.max(-1, Math.min(1, Math.abs(dot(A.dir, B.dir))));
    out.angle_between_axes_deg = r3((Math.acos(c) * 180) / Math.PI);
  }
  return out;
}

/**
 * What the display meshes are, for a reply: the quality and, per part and in
 * total, triangles, sliver share (aspect > 10) and p95 aspect over the curved
 * faces (where thin triangles show in the shading) and over all faces. The
 * total's p95 is the worst part's (percentiles do not add up). Null when the
 * server sent no mesh stats (an older server).
 */
export function meshReport(bodies: readonly BodyView[]): MeshReport | null {
  const withStats = bodies.filter((b) => b.meshStats);
  if (!withStats.length) return null;
  const total = (pick: (s: MeshStats) => MeshShape): MeshShape => {
    const tri = withStats.reduce((n, b) => n + pick(b.meshStats!).triangles, 0);
    const sl = withStats.reduce((n, b) => n + pick(b.meshStats!).triangles * pick(b.meshStats!).sliver_pct, 0);
    return { triangles: tri, sliver_pct: tri ? Math.round((sl / tri) * 10) / 10 : 0, p95_aspect: Math.max(...withStats.map((b) => pick(b.meshStats!).p95_aspect)) };
  };
  return {
    quality: withStats[0].meshStats!.quality,
    curved: total((s) => s.curved),
    all: total((s) => s.all),
    parts: withStats.map((b) => ({ name: b.name ?? b.id, linear_mm: b.meshStats!.linear_mm, angular_rad: b.meshStats!.angular_rad, curved: b.meshStats!.curved, all: b.meshStats!.all })),
  };
}

export interface MeshReport {
  quality: MeshQuality;
  curved: MeshShape;
  all: MeshShape;
  parts: { name: string; linear_mm: number; angular_rad: number; curved: MeshShape; all: MeshShape }[];
}
