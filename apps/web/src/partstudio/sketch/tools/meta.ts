/**
 * What the advanced tools keep beside a sketch's geometry, in the sketch
 * JSON itself:
 *
 * - `helpers`: construction lines and circles the user never sees, which let
 *   the solver express what it has no constraint for (a tangency at a shared
 *   end point, an offset distance, a pattern's spacing). Each names the
 *   entities it serves; when they go, it goes.
 * - `patterns`: each sketch pattern's definition, so "Edit pattern" can
 *   change its count and spacing and regenerate the copies.
 *
 * Why in the sketch JSON: gc-sketch's `Sketch`, `Entity` and `Constraint`
 * (serde, no `deny_unknown_fields`) ignore fields they don't know, as they
 * already do for a dimension's `expr` and label position, so the server and
 * the WASM solver read these sketches unchanged. Generated constraints carry
 * a `pattern` id (and `tangentOf` for a tangency drawn as one) the same way.
 *
 * Pure: the session calls `finishEdit` on every committed edit, and draws
 * through `visibleSketch` and `annotationSketch`.
 */
import { constraintRefs, dimensionValue, entityPoints, type SConstraint, type Sketch } from "../sketchModel";

/**
 * A hidden construction entity, alive while every one of its owners is
 * (with `any`, while one of them is). Owners are entity or point ids.
 */
export interface Helper {
  id: string;
  owners: string[];
  any?: boolean;
}

export type Direction =
  | { kind: "h" }
  | { kind: "v" }
  /** Along a sketch line, as it is drawn (p1 → p2), or against it. */
  | { kind: "line"; line: string }
  /** A fixed angle, degrees counter-clockwise from +x (a drag sets it). */
  | { kind: "free"; angle: number };

export interface LinearSpec {
  kind: "linear";
  dir: Direction;
  /** Copies along the direction, the original included (2 or more). */
  count: number;
  /** Between neighbours, or from the first to the last when `extent`. */
  spacing: number;
  extent?: boolean;
  /** Against the direction. */
  reverse?: boolean;
  /** A second direction makes a grid. */
  second?: { dir: Direction; count: number; spacing: number; extent?: boolean; reverse?: boolean } | null;
}

export interface CircularSpec {
  kind: "circular";
  /** The point the copies turn about. */
  center: string;
  count: number;
  /** Total angle, degrees: 360 spreads the copies round the full circle. */
  angle: number;
  /** Clockwise. */
  reverse?: boolean;
}

export type PatternSpec = LinearSpec | CircularSpec;

export interface PatternDef {
  id: string;
  sources: string[];
  spec: PatternSpec;
  /**
   * What generating it made: removed and made again by an edit. `pointOf`
   * and `entityOf` name each copy's original (and, for a point, its place in
   * the pattern: step i along the first direction or round the centre, step
   * j along the second), so a drag can place the copies without solving them.
   */
  made: {
    entities: string[];
    points: string[];
    helpers: string[];
    pointOf?: Record<string, [string, number, number]>;
    entityOf?: Record<string, string>;
  };
}

export interface SketchMeta {
  helpers?: Helper[];
  patterns?: PatternDef[];
}

export type MetaSketch = Sketch & SketchMeta;

/** Fields a generated constraint may carry; the solver ignores them. */
export interface ConstraintTags {
  /** The pattern that made it. */
  pattern?: string;
  /** A pattern constraint drawn as a dimension: the spacing the user edits in place. */
  show?: boolean;
  /** Which direction's spacing (1 or 2) a shown pattern dimension sets; `extent` when it spans the whole row. */
  axis?: 1 | 2;
  extent?: boolean;
  /** Drawn as a tangency between these two entities (it is the hidden form of one). */
  tangentOf?: [string, string];
  /** Part of a tool's inner workings (an offset's parallels): no symbol is drawn for it. */
  internal?: boolean;
}

export const tagsOf = (c: SConstraint): ConstraintTags => c as SConstraint & ConstraintTags;

export const helpersOf = (s: Sketch): Helper[] => ((s as MetaSketch).helpers ?? []).filter((h) => h && typeof h.id === "string" && Array.isArray(h.owners));
export const patternsOf = (s: Sketch): PatternDef[] => ((s as MetaSketch).patterns ?? []).filter((p) => p && typeof p.id === "string" && Array.isArray(p.sources) && p.spec && p.made);

/**
 * `s` with the metadata `m` gives replaced. A list given empty stays, so
 * finishEdit can tell "all removed" from "not touched" (code that rebuilds
 * the sketch object leaves the keys out).
 */
export function withMeta(s: Sketch, m: SketchMeta): Sketch {
  const out: MetaSketch = { ...s };
  if (m.helpers) out.helpers = m.helpers;
  if (m.patterns) out.patterns = m.patterns;
  return out;
}

/** Empty lists left out, so plain sketches stay plain JSON. */
function compact(s: Sketch): Sketch {
  const out: MetaSketch = { ...s };
  if (!out.helpers?.length) delete out.helpers;
  if (!out.patterns?.length) delete out.patterns;
  return out;
}

export function hiddenIds(s: Sketch): Set<string> {
  return new Set(helpersOf(s).map((h) => h.id));
}

/** The pattern an entity is a source or copy of. */
export function patternOf(s: Sketch, id: string): PatternDef | null {
  return patternsOf(s).find((p) => p.sources.includes(id) || p.made.entities.includes(id)) ?? null;
}

/**
 * The sketch as drawn and picked: without hidden helpers (and the points
 * only they use), and without construction geometry when `hideConstruction`
 * is given. Constraints stay as they are, so their indices still match.
 */
export function visibleSketch(s: Sketch, hideConstruction?: ReadonlySet<string> | null): Sketch {
  const hidden = hiddenIds(s);
  if (!hidden.size && !hideConstruction?.size) return s;
  const entities = s.entities.filter((e) => !hidden.has(e.id) && !hideConstruction?.has(e.id));
  const seen = new Set(entities.flatMap(entityPoints));
  const usedByHidden = new Set(s.entities.filter((e) => hidden.has(e.id)).flatMap(entityPoints));
  const points = s.points.filter((p) => seen.has(p.id) || !usedByHidden.has(p.id));
  return { ...s, entities, points };
}

/** Stands in for a constraint the annotations should not draw: no dimension, no symbol. */
const INERT = { type: "helper" } as unknown as SConstraint;

/**
 * The constraints as the annotations should draw them, index for index:
 * helpers' and patterns' inner constraints draw nothing, a pattern's spacing
 * draws as a dimension, and a tangency kept by a helper draws as Tangent.
 */
export function annotationSketch(s: Sketch): Sketch {
  const hidden = hiddenIds(s);
  if (!hidden.size && !s.constraints.some((c) => tagsOf(c).pattern || tagsOf(c).tangentOf || tagsOf(c).internal)) return s;
  let changed = false;
  const constraints = s.constraints.map((c): SConstraint => {
    const t = tagsOf(c);
    if (t.tangentOf) {
      changed = true;
      return { type: "tangent", a: t.tangentOf[0], b: t.tangentOf[1] };
    }
    const isDim = dimensionValue(c) != null;
    if ((t.pattern && !t.show) || (t.internal && !isDim) || (!isDim && constraintRefs(c).some((r) => hidden.has(r)))) {
      changed = true;
      return INERT;
    }
    return c;
  });
  return changed ? { ...s, constraints } : s;
}

/** Ids a constraint names that `alive` lacks: what makes it dangle. */
const dangles = (c: SConstraint, alive: Set<string>) => constraintRefs(c).some((r) => !alive.has(r));

/**
 * Tidies a committed edit (called by the session's commit for every edit):
 *
 * - metadata survives edits made by code that rebuilds the sketch object;
 * - helpers whose owners are gone go too, with the points only they used;
 * - a pattern whose originals are all gone is dissolved (its copies stay);
 * - helpers are always construction, so they never make a region;
 * - with construction mode on, new entities are construction.
 */
export function finishEdit(prev: Sketch, next: Sketch, construction: Iterable<string>, opts: { constructionMode?: boolean } = {}): { sketch: Sketch; construction: string[] } {
  const pm = prev as MetaSketch, nm = next as MetaSketch;
  let helpers = "helpers" in nm ? helpersOf(next) : helpersOf(prev);
  let patterns = "patterns" in nm ? patternsOf(next) : patternsOf(prev);
  if (!("helpers" in nm) && !("patterns" in nm) && !pm.helpers && !pm.patterns) {
    return { sketch: next, construction: withNew(prev, next, construction, opts) };
  }
  let entities = next.entities;
  let constraints = next.constraints;

  // Patterns whose originals are all gone dissolve: their helpers and inner constraints go.
  const ids = new Set(entities.map((e) => e.id));
  const dissolved = patterns.filter((p) => !p.sources.some((s) => ids.has(s)));
  if (dissolved.length) {
    const gone = new Set(dissolved.map((p) => p.id));
    const goneHelpers = new Set(dissolved.flatMap((p) => p.made.helpers));
    patterns = patterns.filter((p) => !gone.has(p.id));
    helpers = helpers.filter((h) => !goneHelpers.has(h.id));
    entities = entities.filter((e) => !goneHelpers.has(e.id));
    constraints = constraints.filter((c) => !gone.has(tagsOf(c).pattern ?? ""));
  }

  // Helpers outlive neither themselves nor their owners.
  const pointIds = new Set(next.points.map((p) => p.id));
  for (;;) {
    const alive = new Set([...entities.map((e) => e.id), ...pointIds]);
    const gone = (o: string) => !alive.has(o);
    const dead = helpers.filter((h) => !alive.has(h.id) || (h.any ? h.owners.every(gone) : h.owners.some(gone)));
    if (!dead.length) break;
    const d = new Set(dead.map((h) => h.id));
    helpers = helpers.filter((h) => !d.has(h.id));
    entities = entities.filter((e) => !d.has(e.id));
  }

  // Points the removed helpers held on to, which nothing else uses, go with them.
  const usedBefore = new Set(next.entities.flatMap(entityPoints));
  const usedNow = new Set(entities.flatMap(entityPoints));
  const points = next.points.filter((p) => usedNow.has(p.id) || !usedBefore.has(p.id));
  const alive = new Set([...points.map((p) => p.id), ...entities.map((e) => e.id)]);
  constraints = constraints.filter((c) => !dangles(c, alive));

  const entityIds = new Set(entities.map((e) => e.id));
  patterns = patterns.map((p) => ({
    ...p,
    sources: p.sources.filter((s) => entityIds.has(s)),
    made: {
      ...p.made,
      entities: p.made.entities.filter((e) => entityIds.has(e)),
      points: p.made.points.filter((q) => alive.has(q)),
      helpers: p.made.helpers.filter((h) => entityIds.has(h)),
    },
  }));

  const sketch = compact(withMeta({ ...next, points, entities, constraints }, { helpers, patterns }));
  const cons = new Set([...withNew(prev, sketch, construction, opts)].filter((id) => entityIds.has(id)));
  for (const h of helpers) cons.add(h.id);
  return { sketch, construction: [...cons] };
}

/** The construction set, with the edit's new entities added when construction mode is on. */
function withNew(prev: Sketch, next: Sketch, construction: Iterable<string>, opts: { constructionMode?: boolean }): string[] {
  const out = new Set(construction);
  if (opts.constructionMode) {
    const before = new Set(prev.entities.map((e) => e.id));
    for (const e of next.entities) if (!before.has(e.id)) out.add(e.id);
  }
  return [...out];
}
