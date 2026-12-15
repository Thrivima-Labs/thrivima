/**
 * 3D sketch editing (R6), the pure part: points placed on the model (on a
 * vertex: coincident; on an edge or curve: on that curve; on a face: free)
 * or typed, and the lines, arcs and splines that join them. The geometry is
 * the `sketch3d` feature's `geometry` (gc-features regen/curves.rs).
 *
 * Drawing follows SolidWorks' 3D sketch: each new point continues the chain
 * from the last one in the current mode (Line, Spline or Arc through three
 * points), until the user starts a new chain.
 */

export type V3 = [number, number, number];
export type Mode = "line" | "spline" | "arc";

export interface S3Point { id: string; x: number; y: number; z: number }
export interface S3Entity { id: string; type: "line" | "arc" | "spline"; points: string[]; closed?: boolean }
export interface S3Constraint { type: "coincident" | "on_curve"; p: string; ref: string; t?: number }
export interface S3Geometry {
  points: S3Point[];
  entities: S3Entity[];
  constraints: S3Constraint[];
  /** Round line-to-line corners with this radius (mm); 0 keeps them sharp. */
  bend_radius?: number;
  /** Editing state, kept with the geometry so undo restores it too. */
  mode?: Mode;
  /** The point the next one continues from; null starts a new chain. */
  last?: string | null;
  /** Arc mode: the through-point clicked, waiting for the end point. */
  pending?: string | null;
}

export const EMPTY: S3Geometry = { points: [], entities: [], constraints: [] };

export function asGeometry(v: unknown): S3Geometry {
  const g = (v ?? {}) as Partial<S3Geometry>;
  return {
    ...g,
    points: Array.isArray(g.points) ? g.points : [],
    entities: Array.isArray(g.entities) ? g.entities : [],
    constraints: Array.isArray(g.constraints) ? g.constraints : [],
  };
}

const nextId = (prefix: string, taken: readonly { id: string }[]) => {
  let n = taken.filter((t) => t.id.startsWith(prefix)).length + 1;
  const ids = new Set(taken.map((t) => t.id));
  while (ids.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
};

const r = (v: number) => Math.round(v * 1e4) / 1e4;

/** What a pick ties a new point to. */
export interface PointLink { type: "coincident" | "on_curve"; ref: string; t?: number }

/**
 * The link a viewport hit gives a 3D sketch point: a model vertex or a
 * sketch point is coincident; an edge, a curve of another curve feature or a
 * captured in-context edge is on-curve; a face or empty space is free.
 */
export function linkOf(hit: { kind: string; ref: string } | null, own: string): PointLink | null {
  if (!hit) return null;
  const kind = hit.ref.split(":")[0];
  if (kind === "vertex" || kind === "spoint") return { type: "coincident", ref: hit.ref };
  if (kind === "edge") return { type: "on_curve", ref: hit.ref };
  // Our own curves move with these points: a link to them would go round in a circle.
  if (kind === "curve") return hit.ref.startsWith(`curve:${own}:`) || hit.ref === `curve:${own}` ? null : { type: "on_curve", ref: hit.ref };
  if (kind === "ctx") return { type: "coincident", ref: hit.ref };
  return null;
}

/** Add a point at `at` (tied by `link`), joined to the chain in the current mode. */
export function addPoint(g: S3Geometry, at: readonly number[], link: PointLink | null = null): { geometry: S3Geometry; id: string } {
  const id = nextId("p", g.points);
  const points = [...g.points, { id, x: r(at[0]), y: r(at[1]), z: r(at[2]) }];
  const constraints = link ? [...g.constraints, { type: link.type, p: id, ref: link.ref, ...(link.t != null ? { t: link.t } : {}) }] : g.constraints;
  const mode = g.mode ?? "line";
  let entities = g.entities;
  let last: string | null = id;
  let pending: string | null = null;
  const from = g.last ?? null;
  if (from && g.points.some((p) => p.id === from)) {
    if (mode === "line") entities = [...entities, { id: nextId("l", entities), type: "line", points: [from, id] }];
    else if (mode === "spline") {
      const tail = entities.at(-1);
      entities = tail?.type === "spline" && tail.points.at(-1) === from
        ? [...entities.slice(0, -1), { ...tail, points: [...tail.points, id] }]
        : [...entities, { id: nextId("s", entities), type: "spline", points: [from, id] }];
    } else if (g.pending) {
      entities = [...entities, { id: nextId("a", entities), type: "arc", points: [from, g.pending, id] }];
    } else {
      // The arc's middle point: wait for its end.
      last = from;
      pending = id;
    }
  }
  return { geometry: { ...g, points, constraints, entities, last, pending }, id };
}

/** Remove a point with the curves that use it and its links. */
export function removePoint(g: S3Geometry, id: string): S3Geometry {
  const entities = g.entities.flatMap((e): S3Entity[] => {
    if (!e.points.includes(id)) return [e];
    // A spline keeps going without the point while it still has two.
    if (e.type === "spline" && e.points.length > 2) return [{ ...e, points: e.points.filter((p) => p !== id) }];
    return [];
  });
  return {
    ...g,
    points: g.points.filter((p) => p.id !== id),
    entities,
    constraints: g.constraints.filter((c) => c.p !== id),
    last: g.last === id ? g.points.filter((p) => p.id !== id).at(-1)?.id ?? null : g.last,
    pending: g.pending === id ? null : g.pending,
  };
}

/** Move a free point (typed coordinates). A linked point stays where its link puts it. */
export function setPoint(g: S3Geometry, id: string, at: readonly number[]): S3Geometry {
  return { ...g, points: g.points.map((p) => (p.id === id ? { id, x: r(at[0]), y: r(at[1]), z: r(at[2]) } : p)) };
}

/** Unlink a point, leaving it free where it is. */
export function unlinkPoint(g: S3Geometry, id: string): S3Geometry {
  return { ...g, constraints: g.constraints.filter((c) => c.p !== id) };
}

export const setMode = (g: S3Geometry, mode: Mode): S3Geometry => ({ ...g, mode, pending: null });
export const newChain = (g: S3Geometry): S3Geometry => ({ ...g, last: null, pending: null });

/** Join the chain's last point back to its first with a line (a closed path). */
export function closeChain(g: S3Geometry): S3Geometry {
  if (!g.last) return g;
  // The chain's first point: walk back along the curves that end at each point.
  let first = g.last;
  for (let guard = 0; guard < g.entities.length; guard++) {
    const e = g.entities.find((x) => x.points.at(-1) === first && x.points[0] !== first);
    if (!e) break;
    first = e.points[0];
  }
  if (first === g.last) return g;
  return { ...g, entities: [...g.entities, { id: nextId("l", g.entities), type: "line", points: [g.last, first] }], last: null, pending: null };
}

/** The constraint that ties a point, if any. */
export const linkFor = (g: S3Geometry, id: string) => g.constraints.find((c) => c.p === id) ?? null;

/** Where points are now: the kernel's resolved positions when it sent them, else as stored. */
export function resolvedPoints(g: S3Geometry, kernel: Record<string, [number, number, number]> | undefined): Map<string, V3> {
  const out = new Map<string, V3>();
  for (const p of g.points) out.set(p.id, kernel?.[p.id] ?? [p.x, p.y, p.z]);
  return out;
}

/** The geometry with linked points written where the kernel put them (so a later typed edit starts there). */
export function withResolved(g: S3Geometry, kernel: Record<string, [number, number, number]> | undefined): S3Geometry {
  if (!kernel) return g;
  let changed = false;
  const points = g.points.map((p) => {
    const k = kernel[p.id];
    if (!k || (Math.abs(k[0] - p.x) < 1e-6 && Math.abs(k[1] - p.y) < 1e-6 && Math.abs(k[2] - p.z) < 1e-6)) return p;
    changed = true;
    return { id: p.id, x: r(k[0]), y: r(k[1]), z: r(k[2]) };
  });
  return changed ? { ...g, points } : g;
}

/** "3 points, 2 lines, 1 spline". */
export function summary(g: S3Geometry): string {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const by = (t: S3Entity["type"]) => g.entities.filter((e) => e.type === t).length;
  const parts = [n(g.points.length, "point", "points")];
  if (by("line")) parts.push(n(by("line"), "line", "lines"));
  if (by("arc")) parts.push(n(by("arc"), "arc", "arcs"));
  if (by("spline")) parts.push(n(by("spline"), "spline", "splines"));
  return parts.join(", ");
}
