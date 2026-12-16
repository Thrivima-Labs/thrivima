/**
 * B-rep vertices of a body, from its edges (C1 "vertex:<…>" refs). The
 * kernel sends faces and edges, not vertices: a vertex is where edges end,
 * so every vertex the user can see is the end of an edge polyline. Pure, so
 * the Component's view, measure and Mate snap points (apps/web) and the
 * assistants' mate_points (matePoints.ts) name a corner the same way.
 *
 * Naming follows the kernel's edge names (gc-features `edge_names`): an edge
 * is the sorted names of the faces that meet there, "A|B", made unique by
 * position with "#2", "#3". A vertex is the sorted names of every face of
 * the edges that end there, "A|B|C", made unique the same way. Like edge
 * names, they survive rebuilds that keep the faces' names, and they never
 * contain an internal index.
 */

/** A vertex: its ref and where it is, in the body's own coordinates (mm). */
export interface BodyVertex {
  ref: string;
  point: [number, number, number];
}

/** Ends closer than this (mm) are the same vertex; the kernel's tessellation repeats ends exactly. */
const SAME_POINT_MM = 1e-4;

const key = (x: number, y: number, z: number) => `${Math.round(x / SAME_POINT_MM)},${Math.round(y / SAME_POINT_MM)},${Math.round(z / SAME_POINT_MM)}`;

/** Split an edge ref with optional `<instance>/` prefix and `~<subpath>` suffix. */
function splitEdgeRef(ref: string): { prefix: string; body: string; suffix: string } | null {
  const idx = ref.startsWith("edge:") ? 0 : ref.indexOf("/edge:");
  if (idx < 0) return null;
  const prefix = idx === 0 ? "" : ref.slice(0, idx + 1);
  const rest = ref.slice(idx === 0 ? 5 : idx + 6);
  const tilde = rest.indexOf("~");
  const body = tilde >= 0 ? rest.slice(0, tilde) : rest;
  const suffix = tilde >= 0 ? rest.slice(tilde) : "";
  return { prefix, body, suffix };
}

/** The face names an edge ref is made of: "edge:A|B#2" → ["A", "B"], "i1/edge:A|B~sub" → ["A", "B"]. */
export function facesOfEdgeRef(ref: string): string[] {
  const parsed = splitEdgeRef(ref);
  const name = parsed ? parsed.body : ref.startsWith("edge:") ? ref.slice(5) : ref;
  return name.split("#")[0].split("|").filter(Boolean);
}

interface Gathered {
  point: [number, number, number];
  faces: Set<string>;
  /** An open edge with two faces ends here: a real corner, not only a seam's or a circle's own start. */
  corner: boolean;
}

/**
 * The vertices of a body with these edges, in a stable order (by name).
 * Cosmetic curves (`thread:`) and edges without refs are not edges of the
 * solid. A closed edge on its own (a full circle, the rim of a hole) has no
 * vertex the user would pick: its start is where the kernel happened to
 * close it, and picking it would be picking a random point of the circle.
 * Such starts are left out unless an open edge also ends there.
 */
export function bodyVertices(edges: readonly { ref: string; points?: ArrayLike<number> }[] | undefined): BodyVertex[] {
  if (!edges?.length) return [];
  let prefix = "";
  let suffix = "";
  const at = new Map<string, Gathered>();
  const visit = (x: number, y: number, z: number, faces: string[], corner: boolean) => {
    const k = key(x, y, z);
    let g = at.get(k);
    if (!g) at.set(k, (g = { point: [x, y, z], faces: new Set(), corner: false }));
    for (const f of faces) g.faces.add(f);
    if (corner) g.corner = true;
  };
  for (const e of edges) {
    const parsed = splitEdgeRef(e.ref);
    if (!parsed) continue;
    if (!prefix && parsed.prefix) prefix = parsed.prefix;
    if (!suffix && parsed.suffix) suffix = parsed.suffix;
    const p = e.points;
    if (!p) continue;
    const n = Math.floor(p.length / 3);
    if (n < 2) continue;
    const faces = parsed.body.split("#")[0].split("|").filter(Boolean);
    if (!faces.length) continue;
    const l = (n - 1) * 3;
    const closed = Math.abs(p[0] - p[l]) < SAME_POINT_MM && Math.abs(p[1] - p[l + 1]) < SAME_POINT_MM && Math.abs(p[2] - p[l + 2]) < SAME_POINT_MM;
    // A seam (one face on both sides) or a closed edge ends where the kernel cut it, not at a corner.
    const corner = !closed && faces.length >= 2;
    visit(p[0], p[1], p[2], faces, corner);
    if (!closed) visit(p[l], p[l + 1], p[l + 2], faces, corner);
  }
  const named: { name: string; g: Gathered }[] = [];
  for (const g of at.values()) if (g.corner) named.push({ name: [...g.faces].sort().join("|"), g });
  // Same faces at several places (the two ends of a seam-split rim, a slot's corners): "#2", "#3" by position.
  named.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : comparePoints(a.g.point, b.g.point)));
  const seen = new Map<string, number>();
  return named.map(({ name, g }) => {
    const nth = (seen.get(name) ?? 0) + 1;
    seen.set(name, nth);
    const base = nth > 1 ? `vertex:${name}#${nth}` : `vertex:${name}`;
    return { ref: `${prefix}${base}${suffix}`, point: g.point };
  });
}

function comparePoints(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < 3; i++) {
    const d = Math.round(a[i] / SAME_POINT_MM) - Math.round(b[i] / SAME_POINT_MM);
    if (d) return d;
  }
  return 0;
}
