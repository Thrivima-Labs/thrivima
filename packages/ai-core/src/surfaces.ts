/**
 * R7-A surface modelling for agents. The surface features (knit, trim,
 * offset_surface, surface_fillet, boundary_surface, fill, extend_surface)
 * come from the catalogue like every feature; this adds what a model needs
 * around them without clicking:
 *
 * - `surface_info`: a surface's area, faces and open edges chained into
 *   loops (ready for add_fill), and whether it is closed (ready for
 *   add_knit with solid: true);
 * - each surface feature's rebuild report (free edges and gaps, trim pieces
 *   with a point on each, patch deviation) in the tool result as `report`.
 */
import type { EngineHost, ToolDef } from "./engine";
import type { BodyView, Vec3 } from "./types";

const SURFACE_KINDS = new Set(["knit", "trim", "offset_surface", "surface_fillet", "boundary_surface", "fill", "extend_surface", "match_surface", "blend_surface", "fair_surface", "unstitch", "untrim", "reverse_normal"]);

/** The rebuild's structured report of a surface feature, for its tool result. */
export function surfaceReport(kind: string, st: { data?: unknown } | undefined): { report?: unknown } {
  return SURFACE_KINDS.has(kind) && st?.data ? { report: st.data } : {};
}

export interface FreeLoop {
  /** Edge refs in order around the loop. */
  edges: string[];
  closed: boolean;
  length_mm: number;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function ends(points: ArrayLike<number> | undefined): { a: Vec3; b: Vec3; length: number } | null {
  if (!points || points.length < 6) return null;
  const n = Math.floor(points.length / 3);
  const p = (i: number): Vec3 => [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]];
  let length = 0;
  for (let i = 1; i < n; i++) length += dist(p(i), p(i - 1));
  return { a: p(0), b: p(n - 1), length };
}

/** The open edges of a body chained end to end into loops (closed when they come back to the start). */
export function freeLoops(body: BodyView): FreeLoop[] {
  const free = body.edges.filter((e) => e.free).map((e) => ({ ref: e.ref, ...ends(e.points) })).filter((e): e is { ref: string; a: Vec3; b: Vec3; length: number } => !!e.a);
  const size = body.bbox ? dist(body.bbox.min, body.bbox.max) : 100;
  const tol = Math.max(1e-3, size * 1e-5);
  const used = new Set<number>();
  const loops: FreeLoop[] = [];
  for (let i = 0; i < free.length; i++) {
    if (used.has(i)) continue;
    used.add(i);
    const start = free[i];
    const chain = [start.ref];
    let length = start.length;
    const head = start.a;
    let tail = start.b;
    let closed = dist(head, tail) < tol && start.length > tol;
    while (!closed) {
      const j = free.findIndex((e, k) => !used.has(k) && (dist(e.a, tail) < tol || dist(e.b, tail) < tol));
      if (j < 0) break;
      used.add(j);
      const e = free[j];
      chain.push(e.ref);
      length += e.length;
      tail = dist(e.a, tail) < tol ? e.b : e.a;
      closed = dist(tail, head) < tol;
    }
    loops.push({ edges: chain, closed, length_mm: r3(length) });
  }
  return loops.sort((x, y) => y.length_mm - x.length_mm);
}

/** What surface_info says about one body. */
export function describeSurface(b: BodyView): Record<string, unknown> {
  const loops = freeLoops(b);
  const area = b.faces.reduce((s, f) => s + (f.area ?? 0), 0);
  const freeCount = b.edges.filter((e) => e.free).length;
  const ref = `body:${b.id}`;
  const closed = freeCount === 0;
  let next: string;
  if (b.kind === "solid") next = `A solid. Its faces can still be used as surfaces (face refs in add_knit, add_offset_surface).`;
  else if (closed) next = `Closed: add_knit {surfaces: ["${ref}"], solid: true} makes it a solid part.`;
  else if (loops.some((l) => l.closed)) next = `Open. Patch a closed loop with add_fill {edges: <that loop's edges>}, then knit the patch and this surface (add_knit with solid: true once nothing is open).`;
  else next = `Open with no closed loop: extend it (add_extend_surface) or trim it against another surface (add_trim) first.`;
  return {
    id: b.id,
    ref,
    name: b.name,
    kind: b.kind,
    faces: b.faces.length,
    face_refs: b.faces.slice(0, 24).map((f) => f.ref),
    area_mm2: r3(area),
    closed,
    free_edges: freeCount,
    open_loops: loops,
    next,
  };
}

export function surfaceTools(host: EngineHost): ToolDef[] {
  return [
    {
      name: "surface_info",
      description:
        "Describe surface parts: area, faces, and the open (free) edges chained into loops in order, each loop ready to pass to add_fill as edges; closed tells whether knitting with solid: true makes a solid. Without body, every surface part.",
      parameters: {
        type: "object",
        properties: { body: { type: "string", minLength: 1, description: "A part id or body:<id>; default every surface part" } },
        required: [],
        additionalProperties: false,
      },
      async run(args) {
        const regen = host.regen();
        if (!regen) return { ok: false, error: host.kernelReason?.() ?? "Nothing is rebuilt yet, so there are no surfaces." };
        const key = typeof args.body === "string" ? args.body.replace(/^body:/, "") : null;
        const bodies = key ? regen.bodies.filter((b) => b.id === key || b.name === key) : regen.bodies.filter((b) => b.kind === "surface");
        if (key && !bodies.length) {
          return { ok: false, error: `No part ${JSON.stringify(args.body)}; parts: ${regen.bodies.map((b) => `${b.name ?? b.id} (body:${b.id}, ${b.kind ?? "solid"})`).join(", ") || "none"}.` };
        }
        if (!bodies.length) return { ok: true, surfaces: [], note: "There are no surface parts. Make one with add_boundary_surface, add_surface_extrude or add_offset_surface." };
        return { ok: true, surfaces: bodies.map(describeSurface) };
      },
    },
  ];
}
