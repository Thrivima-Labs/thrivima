/**
 * mate_points: where a Component Mate can act on a part, each with the exact
 * ref add_studio_mate takes for it (matePoints.ts holds the rule, shared with
 * the Component's snap points). Read only.
 */
import { connectorAt, faceRefsOf, MATE_POINT_LABEL, matePoints, type MatePointKind } from "./matePoints";
import { show, type JsonSchema } from "./schema";
import type { EngineHost, ToolDef } from "./engine";
import type { BodyView } from "./types";
import { partStudio, withPartNames } from "./verify";

const KINDS = Object.keys(MATE_POINT_LABEL) as MatePointKind[];
const word = (k: MatePointKind) => MATE_POINT_LABEL[k].toLowerCase();
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const r4 = (n: number) => Math.round(n * 10000) / 10000 || 0;

/** Without `near`: holes and face centres first, the points mates use most; corners last. */
const ORDER: Record<MatePointKind, number> = { hole: 0, axis: 1, centre: 2, circle: 3, midpoint: 4, corner: 5 };

export function mateTools(host: EngineHost): ToolDef[] {
  const parameters: JsonSchema = {
    type: "object",
    properties: {
      part: { type: "string", minLength: 1, description: "The part: body:<id> or its id from list_bodies, or its name" },
      near: {
        type: ["string", "array"],
        description: "Nearest first to this: a face, edge or vertex ref (on any part), body:<id> (its centre), or [x, y, z] in mm",
      },
      kinds: { type: "array", items: { type: "string", enum: KINDS.map(word) }, description: "Only these kinds" },
      limit: { type: "integer", minimum: 1, maximum: 200, description: "Most points (default 24)" },
    },
    required: ["part"],
    additionalProperties: false,
  };
  return [
    {
      name: "mate_points",
      description:
        "Where a Component mate (add_studio_mate) can act on a part, nearest first: face centres, round faces' axes, hole and circle centres, edge midpoints and corners, each with the ref that puts the connector exactly there (pass it as first or second), its position (mm), its axis (dir), and the faces it sits on. Use it to mate at a hole, an edge or a corner instead of a face's centre.",
      parameters,
      async run(args) {
        const regen = host.regen();
        if (!regen) return { ok: false, error: host.kernelReason?.() ?? "Nothing is rebuilt yet, so there are no parts." };
        const bodies = withPartNames(regen.bodies, partStudio(host.doc(), host.tabId()));
        const key = String(args.part).replace(/^body:/, "");
        const body = bodies.find((b) => b.id === key) ?? bodies.find((b) => b.name?.toLowerCase() === key.toLowerCase());
        if (!body) return { ok: false, error: `No part ${show(args.part)}; parts: ${bodies.map((b) => `${b.name ?? b.id} (body:${b.id})`).join(", ") || "none yet"}.` };

        let near: number[] | null = null;
        if (args.near != null) {
          near = nearPoint(args.near, bodies);
          if (!near) return { ok: false, error: `near ${show(args.near)} is not a face, edge or vertex ref, a part, or [x, y, z].` };
        }
        const want = Array.isArray(args.kinds) && args.kinds.length ? new Set(args.kinds.map(String)) : null;
        const limit = Math.min(200, Math.max(1, Math.floor(Number(args.limit ?? 24)) || 24));
        const all = matePoints(body.faces, body.edges).filter((p) => !want || want.has(word(p.kind)));
        const dist = (at: number[]) => (near ? Math.hypot(at[0] - near[0], at[1] - near[1], at[2] - near[2]) : 0);
        all.sort((a, b) => (near ? dist(a.at) - dist(b.at) : ORDER[a.kind] - ORDER[b.kind]));
        // Capped: a big part has hundreds of corners and would fill the context.
        const points = all.slice(0, limit).map((p) => ({
          kind: word(p.kind),
          ref: p.ref,
          at_mm: p.at.map(r3),
          dir: p.dir.map(r4),
          on: faceRefsOf(p.ref),
          ...(near ? { distance_mm: r3(dist(p.at)) } : {}),
        }));
        return {
          ok: true,
          part: { id: body.id, ref: `body:${body.id}`, ...(body.name ? { name: body.name } : {}) },
          points,
          ...(all.length > points.length ? { total: all.length, note: `${all.length - points.length} more: give near (a ref or [x, y, z]) or kinds to see others.` } : {}),
        };
      },
    },
  ];
}

/** A point to sort by: given, a ref's connector, or a part's centre. */
function nearPoint(v: unknown, bodies: readonly BodyView[]): number[] | null {
  if (Array.isArray(v)) return v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n)) ? v : null;
  if (typeof v !== "string") return null;
  if (v.startsWith("body:")) {
    const b = bodies.find((x) => x.id === v.slice(5));
    const bb = b?.bbox;
    return bb ? [0, 1, 2].map((i) => (bb.min[i] + bb.max[i]) / 2) : b?.com ? [...b.com] : null;
  }
  for (const b of bodies) {
    const c = connectorAt(v, b.faces, b.edges);
    if (c) return c.at;
  }
  return null;
}
