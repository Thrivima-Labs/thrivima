/**
 * Sketch patterns: linear (a row, or a grid with a second direction) and
 * circular. The copies are tied to the originals by constraints, so moving
 * or resizing an original moves its copies, and the definition is kept in
 * the sketch (meta.ts) so "Edit pattern" can change the count and spacing.
 *
 * How the copies are held, with gc-sketch's constraints only and exactly one
 * equation per freedom (nothing redundant):
 *
 * - Linear: each copied point hangs off the same point of the copy before
 *   it by a hidden line that is parallel and equal to the spine, the hidden
 *   line from the first original point to its first copy. The spine has the
 *   direction (horizontal, vertical, along a sketch line, or a fixed angle)
 *   and carries the spacing as a real dimension, drawn and edited in place:
 *   change it and every copy moves. In "total extent" mode a second hidden
 *   line to the last copy carries the extent instead.
 * - Circular: each copied point has a hidden spoke from the centre, equal to
 *   the original's spoke, at the pattern's angle from the spoke before it.
 * - A copied circle keeps its original's radius (Equal). A copied arc's end
 *   takes one equation only, because the arc itself keeps it on its radius.
 *
 * Constraints a pattern makes carry its id (`pattern`), so editing it can
 * remove them, and the annotations draw only the spacing.
 */
import { constraintRefs, entityPoints, pointMap, type SConstraint, type SEntity, type Sketch } from "../sketchModel";
import { add, cross, degOf, dirOf, dot, len, mul, rotate, SketchEdit, sub, unit, type P } from "./build";
import { hiddenIds, patternsOf, type CircularSpec, type Direction, type LinearSpec, type PatternDef, type PatternSpec } from "./meta";

/** More copies than this make the sketch slow to drag (plan: 8 ms with 100 entities). */
export const MAX_INSTANCES = 200;

export type PatternResult = { ok: true; sketch: Sketch; construction: string[]; def: PatternDef } | { ok: false; error: string };

/** The unit direction a spec's direction stands for now. */
export function directionVector(s: Sketch, d: Direction, reverse = false): P | null {
  let v: P | null;
  switch (d.kind) {
    case "h":
      v = [1, 0];
      break;
    case "v":
      v = [0, 1];
      break;
    case "free":
      v = dirOf(d.angle);
      break;
    case "line": {
      const e = s.entities.find((x) => x.id === d.line);
      if (e?.type !== "line") return null;
      const P0 = pointMap(s);
      const a = P0.get(e.p1), b = P0.get(e.p2);
      if (!a || !b) return null;
      const w: P = [b.x - a.x, b.y - a.y];
      v = len(w) > 1e-12 ? unit(w) : null;
      break;
    }
  }
  return v && reverse ? mul(v, -1) : v;
}

/** The spacing between neighbours a spec asks for. */
const stepOf = (spacing: number, count: number, extent?: boolean) => (extent && count > 1 ? spacing / (count - 1) : spacing);

/** Why `spec` can't be used, or null. */
export function specProblem(s: Sketch, sources: readonly string[], spec: PatternSpec): string | null {
  if (!sources.length) return "Select the entities to copy.";
  const count = Math.round(spec.count);
  if (!(count >= 2)) return "Make at least 2 copies (the original counts as one).";
  if (spec.kind === "linear") {
    if (!(spec.spacing > 1e-9)) return "Enter a spacing greater than zero.";
    if (!directionVector(s, spec.dir)) return "Pick a line for the direction.";
    const m = spec.second ? Math.round(spec.second.count) : 1;
    if (spec.second) {
      if (!(m >= 1)) return "Enter a count of 1 or more in the second direction.";
      if (!(spec.second.spacing > 1e-9)) return "Enter a spacing greater than zero in the second direction.";
      const d2 = directionVector(s, spec.second.dir);
      const d1 = directionVector(s, spec.dir);
      if (!d2) return "Pick a line for the second direction.";
      if (d1 && Math.abs(cross(d1, d2)) < 1e-6) return "The two directions run the same way: pick a second direction across the first.";
    }
    if (count * m - 1 > MAX_INSTANCES) return `That is ${count * m} copies: use ${MAX_INSTANCES + 1} or fewer.`;
  } else {
    if (!s.points.some((p) => p.id === spec.center)) return "Pick the centre point.";
    if (!(Math.abs(spec.angle) > 1e-6) || Math.abs(spec.angle) > 360 + 1e-9) return "Enter an angle between 0° and 360°.";
    if (count - 1 > MAX_INSTANCES) return `That is ${count} copies: use ${MAX_INSTANCES + 1} or fewer.`;
  }
  return null;
}

/** The points of `sources` in a stable order: each entity's points, then loose points. */
function sourcePoints(s: Sketch, sources: readonly string[]): string[] {
  const out: string[] = [];
  for (const id of sources) {
    const e = s.entities.find((x) => x.id === id);
    const pts = e ? entityPoints(e) : s.points.some((p) => p.id === id) ? [id] : [];
    for (const p of pts) if (!out.includes(p)) out.push(p);
  }
  return out;
}

/** Arcs among `ents` whose end is `p`: each keeps that end on its radius, so `p` needs one equation fewer. */
const arcEndsAt = (ents: SEntity[], p: string) => ents.filter((e) => e.type === "arc" && e.end === p) as Extract<SEntity, { type: "arc" }>[];

function copyEntity(ed: SketchEdit, e: SEntity, map: (p: string) => string): string {
  switch (e.type) {
    case "line":
      return ed.line(map(e.p1), map(e.p2));
    case "circle":
      return ed.circle(map(e.center), e.r);
    case "arc":
      return ed.arc(map(e.center), map(e.start), map(e.end));
    case "ellipse":
      return ed.entity({ ...e, center: map(e.center), major: map(e.major), ...(e.minor ? { minor: map(e.minor) } : {}) });
    case "elliptical_arc":
      return ed.entity({ ...e, center: map(e.center), major: map(e.major), start: map(e.start), end: map(e.end) });
    case "spline":
      return ed.entity({ ...e, points: e.points.map(map) });
  }
}

/** Builds pattern `def` (its copies are not in `s` yet). */
export function generate(s: Sketch, id: string, sources: readonly string[], spec: PatternSpec, construction: ReadonlySet<string> = new Set()): PatternResult {
  const problem = specProblem(s, sources, spec);
  if (problem) return { ok: false, error: problem };
  const hidden = hiddenIds(s);
  const srcEnts = sources.map((x) => s.entities.find((e) => e.id === x)).filter((e): e is SEntity => !!e && !hidden.has(e.id));
  const ed = new SketchEdit(s);
  const tag = { pattern: id };
  const add1 = (c: SConstraint) => ed.add({ ...c, ...tag } as SConstraint);
  const r = spec.kind === "linear" ? linear(ed, s, sources, srcEnts, spec, add1) : circular(ed, s, sources, srcEnts, spec, add1);
  if (typeof r === "string") return { ok: false, error: r };
  const cons = r.copies.filter((c) => construction.has(c.from)).map((c) => c.id);
  const def: PatternDef = {
    id,
    sources: [...sources],
    spec,
    made: {
      entities: r.copies.map((c) => c.id),
      points: [...ed.madePoints],
      helpers: [...ed.madeHelpers],
      pointOf: r.pointOf,
      entityOf: Object.fromEntries(r.copies.map((c) => [c.id, c.from])),
    },
  };
  ed.patterns = [...ed.patterns.filter((p) => p.id !== id), def];
  return { ok: true, sketch: ed.done(), construction: cons, def };
}

type Copies = { copies: { from: string; id: string }[]; pointOf: Record<string, [string, number, number]> } | string;

function linear(ed: SketchEdit, s: Sketch, sources: readonly string[], srcEnts: SEntity[], spec: LinearSpec, add1: (c: SConstraint) => void): Copies {
  const n = Math.round(spec.count);
  const m = spec.second ? Math.round(spec.second.count) : 1;
  const d1 = directionVector(s, spec.dir, spec.reverse)!;
  const d2 = spec.second ? directionVector(s, spec.second.dir, spec.second.reverse)! : ([0, 0] as P);
  const t1 = mul(d1, stepOf(spec.spacing, n, spec.extent));
  const t2 = spec.second ? mul(d2, stepOf(spec.second.spacing, m, spec.second.extent)) : ([0, 0] as P);
  const pts = sourcePoints(s, sources);
  // The spine sets two equations on the anchor's copy, so the anchor is a point no arc ends at.
  const anchor = pts.find((q) => !arcEndsAt(srcEnts, q).length) ?? pts[0];
  const P0 = pointMap(s);
  const key = (i: number, j: number) => `${i},${j}`;
  const maps = new Map<string, Map<string, string>>();
  const copies: { from: string; id: string }[] = [];
  const placed: Record<string, [string, number, number]> = {};
  const pointOf = (i: number, j: number, q: string) => (i === 0 && j === 0 ? q : maps.get(key(i, j))!.get(q)!);

  // The copies themselves.
  for (let j = 0; j < m; j++) {
    for (let i = 0; i < n; i++) {
      if (i === 0 && j === 0) continue;
      const shift = add(mul(t1, i), mul(t2, j));
      const map = new Map<string, string>();
      for (const q of pts) {
        const p = P0.get(q)!;
        const id = ed.point(add([p.x, p.y], shift));
        map.set(q, id);
        placed[id] = [q, i, j];
      }
      maps.set(key(i, j), map);
      for (const e of srcEnts) {
        const id = copyEntity(ed, e, (p) => map.get(p)!);
        copies.push({ from: e.id, id });
        if (e.type === "circle") add1({ type: "equal", a: e.id, b: id });
      }
    }
  }

  // What uses each copied point: its helpers live while one of these does.
  const usersOf = (pid: string) => {
    const users = ed.entities.filter((e) => copies.some((c) => c.id === e.id) && entityPoints(e).includes(pid)).map((e) => e.id);
    return users.length ? users : [pid];
  };

  // The spines: anchor → its first copy along each direction.
  const spine = ed.hiddenLine(anchor, pointOf(1, 0, anchor), usersOf(pointOf(1, 0, anchor)), true);
  const spine2 = m > 1 ? ed.hiddenLine(anchor, pointOf(0, 1, anchor), usersOf(pointOf(0, 1, anchor)), true) : null;
  const extent1 = !!spec.extent && n > 2;
  const extent2 = !!spec.second?.extent && m > 2;
  const allCopies = () => copies.map((c) => c.id);
  // In extent mode a hidden line to the last copy takes the direction and the dimension; the equal steps share it out.
  const span1 = extent1 ? ed.hiddenLine(anchor, pointOf(n - 1, 0, anchor), allCopies(), true) : spine;
  directionOf(ed, span1, spec.dir, d1, spec.spacing, add1, allCopies);
  add1({ type: "length", line: span1, d: extent1 ? spec.spacing : stepOf(spec.spacing, n, spec.extent), show: true, axis: 1, ...(extent1 ? { extent: true } : {}) } as SConstraint);
  if (spine2 && spec.second) {
    const span2 = extent2 ? ed.hiddenLine(anchor, pointOf(0, m - 1, anchor), allCopies(), true) : spine2;
    directionOf(ed, span2, spec.second.dir, d2, spec.second.spacing, add1, allCopies);
    add1({ type: "length", line: span2, d: extent2 ? spec.second.spacing : stepOf(spec.second.spacing, m, spec.second.extent), show: true, axis: 2, ...(extent2 ? { extent: true } : {}) } as SConstraint);
  }

  // Every other copied point hangs off its neighbour.
  for (let j = 0; j < m; j++) {
    for (let i = 0; i < n; i++) {
      if (i === 0 && j === 0) continue;
      for (const q of pts) {
        if (q === anchor && ((i === 1 && j === 0) || (i === 0 && j === 1))) continue;
        const here = pointOf(i, j, q);
        const prev = j > 0 ? pointOf(i, j - 1, q) : pointOf(i - 1, 0, q);
        const ref = j > 0 ? spine2! : spine;
        const step = j > 0 ? t2 : t1;
        const ends = arcEndsAt(srcEnts, q);
        const need = Math.max(0, 2 - ends.length);
        if (!need) continue;
        const h = ed.hiddenLine(prev, here, usersOf(here), true);
        if (need === 2) {
          add1({ type: "parallel", a: h, b: ref });
          add1({ type: "equal", a: h, b: ref });
          continue;
        }
        // One equation: the arc keeps the end on its radius. Pick the one that meets it squarely.
        const c = P0.get(ends[0].center)!, p = P0.get(q)!;
        const v = unit([p.x - c.x, p.y - c.y]), t = unit(step);
        add1(Math.abs(dot(v, t)) >= Math.abs(cross(v, t)) ? { type: "parallel", a: h, b: ref } : { type: "equal", a: h, b: ref });
      }
    }
  }
  return { copies, pointOf: placed };
}

/** Points a pattern spine (or extent line) in its direction. */
function directionOf(ed: SketchEdit, line: string, d: Direction, v: P, length: number, add1: (c: SConstraint) => void, owners: () => string[]) {
  switch (d.kind) {
    case "h":
      return add1({ type: "horizontal", line });
    case "v":
      return add1({ type: "vertical", line });
    case "line":
      return add1({ type: "parallel", a: line, b: d.line });
    case "free": {
      // An angle needs a second line: a hidden level one from the same point, of fixed length.
      const from = ed.entities.find((e) => e.id === line) as Extract<SEntity, { type: "line" }>;
      const o = ed.at(from.p1);
      const x = ed.point([o[0] + Math.max(1, length), o[1]]);
      const level = ed.hiddenLine(from.p1, x, owners(), true);
      add1({ type: "horizontal", line: level });
      add1({ type: "length", line: level, d: Math.max(1, length) });
      add1({ type: "angle", a: level, b: line, deg: degOf(v) });
      return;
    }
  }
}

function circular(ed: SketchEdit, s: Sketch, sources: readonly string[], srcEnts: SEntity[], spec: CircularSpec, add1: (c: SConstraint) => void): Copies {
  const n = Math.round(spec.count);
  const full = Math.abs(Math.abs(spec.angle) - 360) < 1e-9;
  const step = ((full ? 360 / n : spec.angle / (n - 1)) * (spec.reverse ? -1 : 1));
  const P0 = pointMap(s);
  const c0 = P0.get(spec.center)!;
  const C: P = [c0.x, c0.y];
  const pts = sourcePoints(s, sources);
  const copies: { from: string; id: string }[] = [];
  const placed: Record<string, [string, number, number]> = {};
  const maps: Map<string, string>[] = [];
  for (let k = 1; k < n; k++) {
    const map = new Map<string, string>();
    for (const q of pts) {
      if (q === spec.center) {
        map.set(q, q);
        continue;
      }
      const p = P0.get(q)!;
      const id = ed.point(rotate([p.x, p.y], C, (step * k * Math.PI) / 180));
      map.set(q, id);
      placed[id] = [q, k, 0];
    }
    maps.push(map);
    for (const e of srcEnts) {
      const id = copyEntity(ed, e, (p) => map.get(p)!);
      copies.push({ from: e.id, id });
      if (e.type === "circle") add1({ type: "equal", a: e.id, b: id });
    }
  }
  const usersOf = (pid: string) => {
    const users = ed.entities.filter((e) => copies.some((c) => c.id === e.id) && entityPoints(e).includes(pid)).map((e) => e.id);
    return users.length ? users : [pid];
  };
  const all = copies.map((c) => c.id);
  // The first step between spokes is the pattern's angle, drawn as a dimension
  // the user edits in place; every other step is held equal to it.
  let shown: [string, string] | null = null;
  const stepAngle = (prev: string, sp: string) => {
    if (!shown) {
      shown = [prev, sp];
      add1({ type: "angle", a: prev, b: sp, deg: step, show: true } as SConstraint);
    } else add1({ type: "equal_angle", a: prev, b: sp, c: shown[0], d: shown[1] });
  };
  for (const q of pts) {
    if (q === spec.center) continue;
    const p = P0.get(q)!;
    const off = sub([p.x, p.y], C);
    if (len(off) < 1e-9) {
      // A point on the centre stays there.
      for (const map of maps) add1({ type: "coincident", a: q, b: map.get(q)! });
      continue;
    }
    const ends = arcEndsAt(srcEnts, q);
    const need = Math.max(0, 2 - ends.length);
    if (!need) continue;
    const spokes = [ed.hiddenLine(spec.center, q, all.length ? all : [q], true)];
    maps.forEach((map, k) => {
      const here = map.get(q)!;
      const sp = ed.hiddenLine(spec.center, here, usersOf(here), true);
      spokes.push(sp);
      const prev = spokes[k];
      if (need === 2) {
        add1({ type: "equal", a: sp, b: spokes[0] });
        stepAngle(prev, sp);
        return;
      }
      // One equation: on the spoke's ray, unless the ray only grazes the arc's circle.
      const ac = P0.get(ends[0].center)!;
      const u = unit(off), v = unit([p.x - ac.x, p.y - ac.y]);
      if (Math.abs(dot(u, v)) >= Math.abs(cross(u, v))) stepAngle(prev, sp);
      else add1({ type: "equal", a: sp, b: spokes[0] });
    });
  }
  return { copies, pointOf: placed };
}

/** A new pattern of `sources`: its id is the next free "pat<n>". */
export function createPattern(s: Sketch, sources: readonly string[], spec: PatternSpec, construction?: ReadonlySet<string>): PatternResult {
  const used = new Set(patternsOf(s).map((p) => p.id));
  let i = 1;
  while (used.has(`pat${i}`)) i++;
  return generate(s, `pat${i}`, sources, spec, construction);
}

/** `s` without what pattern `id` made (its copies, their points, helpers and constraints); with `keepDef`, its definition stays. */
export function removeMade(s: Sketch, id: string, keepDef = false): Sketch {
  const def = patternsOf(s).find((p) => p.id === id);
  if (!def) return s;
  const gone = new Set([...def.made.entities, ...def.made.helpers, ...def.made.points]);
  const entities = s.entities.filter((e) => !gone.has(e.id));
  const points = s.points.filter((p) => !gone.has(p.id));
  const alive = new Set([...entities.map((e) => e.id), ...points.map((p) => p.id)]);
  const constraints = s.constraints.filter((c) => (c as { pattern?: string }).pattern !== id && constraintAlive(c, alive));
  const ed = new SketchEdit({ ...s, entities, points, constraints });
  ed.helpers = ed.helpers.filter((h) => !gone.has(h.id));
  if (!keepDef) ed.patterns = ed.patterns.filter((p) => p.id !== id);
  return ed.done();
}

const constraintAlive = (c: SConstraint, alive: Set<string>) => constraintRefs(c).every((r) => alive.has(r));

/** Pattern `id` made again with `spec` (and `sources`, when given): Edit pattern. */
export function editPattern(s: Sketch, id: string, spec: PatternSpec, construction?: ReadonlySet<string>, sources?: readonly string[]): PatternResult {
  const def = patternsOf(s).find((p) => p.id === id);
  if (!def) return { ok: false, error: "That pattern no longer exists." };
  const cleared = removeMade(s, id);
  return generate(cleared, id, sources ?? def.sources, spec, construction);
}

/** Pattern `id`'s copies made independent: its constraints and helpers go, its copies stay. */
export function dissolvePattern(s: Sketch, id: string): Sketch {
  const def = patternsOf(s).find((p) => p.id === id);
  if (!def) return s;
  const helpers = new Set(def.made.helpers);
  const ed = new SketchEdit({
    ...s,
    entities: s.entities.filter((e) => !helpers.has(e.id)),
    constraints: s.constraints.filter((c) => (c as { pattern?: string }).pattern !== id),
  });
  // The hidden points the helpers used (a free direction's reference) go too.
  const used = new Set(ed.entities.flatMap(entityPoints));
  ed.points = ed.points.filter((p) => !def.made.points.includes(p.id) || used.has(p.id));
  ed.helpers = ed.helpers.filter((h) => !helpers.has(h.id));
  ed.patterns = ed.patterns.filter((p) => p.id !== id);
  return ed.done();
}

/** The copies a spec would make, as polylines, for the live preview. */
export function patternPreview(s: Sketch, sources: readonly string[], spec: PatternSpec, sample: (e: SEntity, sk: Sketch) => P[]): P[][] | { error: string } {
  const r = generate(s, "preview", sources, spec);
  if (!r.ok) return { error: r.error };
  const ids = new Set(r.def.made.entities);
  return r.sketch.entities.filter((e) => ids.has(e.id)).map((e) => sample(e, r.sketch));
}

/** A one-line summary: "Linear pattern · 4 × 20 mm", "Circular pattern · 6 × 60°". */
export function describePattern(def: PatternDef, fmt: (mm: number) => string): string {
  const sp = def.spec;
  if (sp.kind === "circular") {
    const full = Math.abs(Math.abs(sp.angle) - 360) < 1e-9;
    const step = full ? 360 / sp.count : sp.angle / Math.max(1, sp.count - 1);
    return `Circular pattern · ${sp.count} × ${+step.toFixed(2)}°`;
  }
  const one = `${sp.count} × ${fmt(stepOf(sp.spacing, sp.count, sp.extent))}`;
  return sp.second && sp.second.count > 1 ? `Linear pattern · ${one} by ${sp.second.count} × ${fmt(stepOf(sp.second.spacing, sp.second.count, sp.second.extent))}` : `Linear pattern · ${one}`;
}
