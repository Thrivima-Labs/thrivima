/**
 * What a sketch selection is, in words, and the chain a double-click takes.
 *
 * - `selectionSummary`: "3 selected: 2 lines, 1 circle", for the status bar,
 *   so the selection reads without opening a menu.
 * - `chainOf`: the curves joined end to end with the one double-clicked (a
 *   rectangle's four sides, a slot's lines and arcs), through shared end
 *   points and coincident ones. A circle or ellipse is a chain of its own.
 *   Centres don't join: two arcs about one centre are not one outline.
 */
import { isRef, REF_ORIGIN, REF_X, REF_Y } from "./refs";
import { entityEnds, type SEntity, type Sketch } from "./sketchModel";

const NOUNS: Record<SEntity["type"] | "point", [string, string]> = {
  line: ["line", "lines"],
  circle: ["circle", "circles"],
  arc: ["arc", "arcs"],
  ellipse: ["ellipse", "ellipses"],
  elliptical_arc: ["elliptical arc", "elliptical arcs"],
  spline: ["spline", "splines"],
  point: ["point", "points"],
};

/** "3 selected: 2 lines, 1 circle", or null when nothing is selected. The origin and axes count by name. */
export function selectionSummary(s: Sketch, selected: ReadonlySet<string>): string | null {
  if (!selected.size) return null;
  const counts = new Map<string, number>();
  const named: string[] = [];
  const points = new Set(s.points.map((p) => p.id));
  for (const id of selected) {
    if (isRef(id)) {
      named.push(id === REF_ORIGIN ? "the origin" : id === REF_X ? "the X axis" : id === REF_Y ? "the Y axis" : "a reference");
      continue;
    }
    const e = s.entities.find((x) => x.id === id);
    const kind = e ? e.type : points.has(id) ? "point" : null;
    if (kind) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  const parts = [...counts].map(([k, n]) => `${n} ${NOUNS[k as keyof typeof NOUNS][n === 1 ? 0 : 1]}`);
  return `${selected.size} selected: ${[...parts, ...named].join(", ")}`;
}

/**
 * The ids of the curves joined end to end with `id`, `id` first; just `id` for a closed curve or an unknown id.
 * Curves in `skip` are neither taken nor walked through: Offset's hidden helpers join each original
 * point to its copy, so without this the outline grew into the copies (2d-c-11).
 */
export function chainOf(s: Sketch, id: string, skip?: ReadonlySet<string>): string[] {
  const start = s.entities.find((e) => e.id === id);
  if (!start || isRef(id)) return [id];
  // Points made coincident are one joint.
  const parent = new Map<string, string>();
  const find = (p: string): string => {
    let r = p;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  for (const c of s.constraints) {
    if (c.type !== "coincident" || isRef(c.a) || isRef(c.b)) continue;
    const a = find(c.a), b = find(c.b);
    if (a !== b) parent.set(a, b);
  }
  const atJoint = new Map<string, string[]>();
  for (const e of s.entities) {
    if (isRef(e.id) || skip?.has(e.id)) continue;
    for (const p of entityEnds(e)) {
      const j = find(p);
      atJoint.set(j, [...(atJoint.get(j) ?? []), e.id]);
    }
  }
  const byId = new Map(s.entities.map((e) => [e.id, e]));
  const out = [id];
  const seen = new Set(out);
  for (let i = 0; i < out.length; i++) {
    const e = byId.get(out[i]);
    if (!e) continue;
    for (const p of entityEnds(e)) {
      for (const next of atJoint.get(find(p)) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        out.push(next);
      }
    }
  }
  return out;
}
