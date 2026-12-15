/**
 * Dragging a sketch with patterns, inside the 8 ms budget (CLAUDE.md).
 *
 * A pattern ties all its copies into one solver component, and gc-sketch's
 * cost per iteration grows with the component: a 100-entity pattern takes
 * about 40 ms a step in WASM. But the copies are fully determined by their
 * originals and the pattern's spacing, so a drag solves the sketch without
 * them and places them by the pattern's own translation or rotation. A drag
 * on a copy drags its original to the matching place. The session solves
 * the whole sketch once the drag ends, as it always does, so constraints
 * a user added to the copies themselves are honoured then.
 */
import { local } from "../../../kernel/local";
import { constraintRefs, pointMap, type SEntity, type Sketch, type SolveResult } from "../sketchModel";
import { add, mul, rotate, sub, unit, type P } from "./build";
import { patternsOf, tagsOf, type PatternDef } from "./meta";
import { directionVector } from "./pattern";

interface Placement {
  /** Where the copy at step (i, j) of a point at `src` goes. */
  place(src: P, i: number, j: number): P;
  /** The inverse: where the original of a copy at `at` would be. */
  back(at: P, i: number, j: number): P;
}

/** How pattern `def` places its copies in sketch `s` (positions `pos`). */
function placement(s: Sketch, def: PatternDef, pos: Map<string, P>): Placement | null {
  const sp = def.spec;
  if (sp.kind === "circular") {
    const c = pos.get(sp.center);
    if (!c) return null;
    const full = Math.abs(Math.abs(sp.angle) - 360) < 1e-9;
    // The step as the sketch has it now: its angle dimension may have been edited in place.
    const shownAngle = s.constraints.find((c) => tagsOf(c).pattern === def.id && tagsOf(c).show && c.type === "angle");
    const stepDeg = shownAngle?.type === "angle" ? shownAngle.deg : (full ? 360 / sp.count : sp.angle / (sp.count - 1)) * (sp.reverse ? -1 : 1);
    const step = (stepDeg * Math.PI) / 180;
    return { place: (q, k) => rotate(q, c, step * k), back: (q, k) => rotate(q, c, -step * k) };
  }
  // The spacing as the sketch has it now: the dimension may have been edited in place.
  const shown = (axis: 1 | 2) => s.constraints.find((c) => tagsOf(c).pattern === def.id && tagsOf(c).show && (tagsOf(c).axis ?? 1) === axis);
  const step = (axis: 1 | 2, count: number, spacing: number) => {
    const c = shown(axis);
    const v = c && c.type === "length" ? c.d : spacing;
    return c && tagsOf(c).extent && count > 1 ? v / (count - 1) : v;
  };
  const withPos: Sketch = { ...s, points: s.points.map((p) => ({ ...p, x: pos.get(p.id)?.[0] ?? p.x, y: pos.get(p.id)?.[1] ?? p.y })) };
  const d1 = directionVector(withPos, sp.dir, sp.reverse);
  if (!d1) return null;
  const t1 = mul(unit(d1), step(1, sp.count, sp.spacing));
  const d2 = sp.second ? directionVector(withPos, sp.second.dir, sp.second.reverse) : null;
  const t2: P = sp.second && d2 ? mul(unit(d2), step(2, sp.second.count, sp.second.spacing)) : [0, 0];
  const shift = (i: number, j: number) => add(mul(t1, i), mul(t2, j));
  return { place: (q, i, j) => add(q, shift(i, j)), back: (q, i, j) => sub(q, shift(i, j)) };
}

/**
 * `local.sketchDrag` for a sketch with patterns: the same result shape, its
 * copies placed rather than solved. Null when the sketch has no pattern, so
 * the caller drags as usual.
 */
export function patternDrag(s: Sketch, id: string, x: number, y: number): SolveResult | null {
  const pats = patternsOf(s);
  if (!pats.length) return null;
  const pos0 = new Map([...pointMap(s)].map(([k, p]) => [k, [p.x, p.y] as P]));

  // A copy drags its original (through nested patterns, innermost first).
  let target: P = [x, y];
  let pid = id;
  for (let guard = 0; guard < pats.length; guard++) {
    const def = pats.find((p) => p.made.pointOf?.[pid]);
    if (!def) break;
    const [src, i, j] = def.made.pointOf![pid];
    const pl = placement(s, def, pos0);
    if (!pl) return null;
    target = pl.back(target, i, j);
    pid = src;
  }

  // The sketch without any pattern's copies, helpers or inner constraints.
  const made = new Set(pats.flatMap((p) => [...p.made.entities, ...p.made.helpers, ...p.made.points]));
  const ids = new Set(pats.map((p) => p.id));
  const entities = s.entities.filter((e) => !made.has(e.id));
  const points = s.points.filter((p) => !made.has(p.id));
  const alive = new Set([...entities.map((e) => e.id), ...points.map((p) => p.id)]);
  const constraints = s.constraints.filter((c) => !ids.has(tagsOf(c).pattern ?? "") && constraintRefs(c).every((r) => alive.has(r)));
  if (!points.some((p) => p.id === pid)) return null;
  let r: SolveResult;
  try {
    r = local.sketchDrag<SolveResult>({ points, entities, constraints }, pid, target[0], target[1], false);
  } catch {
    return null;
  }

  const pos = new Map(pos0);
  for (const p of r.sketch.points) pos.set(p.id, [p.x, p.y]);
  const radius = new Map<string, number>();
  for (const e of s.entities) if (e.type === "circle") radius.set(e.id, e.r);
  for (const e of r.sketch.entities) if (e.type === "circle") radius.set(e.id, e.r);
  // In creation order, so a pattern of copies follows the pattern that made them.
  for (const def of pats) {
    const pl = placement(s, def, pos);
    if (!pl) continue;
    for (const [cp, [src, i, j]] of Object.entries(def.made.pointOf ?? {})) {
      const q = pos.get(src);
      if (q) pos.set(cp, pl.place(q, i, j));
    }
    for (const [ce, src] of Object.entries(def.made.entityOf ?? {})) {
      const rr = radius.get(src);
      if (rr != null) radius.set(ce, rr);
    }
  }
  const outPoints = s.points.map((p) => {
    const q = pos.get(p.id)!;
    return q[0] === p.x && q[1] === p.y ? p : { ...p, x: q[0], y: q[1] };
  });
  const outEntities = s.entities.map((e): SEntity => (e.type === "circle" && radius.get(e.id) !== e.r ? { ...e, r: radius.get(e.id)! } : e));
  return { ...r, sketch: { ...s, points: outPoints, entities: outEntities } };
}
