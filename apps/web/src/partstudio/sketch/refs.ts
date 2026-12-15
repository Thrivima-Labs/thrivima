/**
 * The sketch's origin and axes as reference geometry (plan 4.7 M4 task 13):
 * dimensions and constraints can refer to them like any other point or line.
 *
 * The solver and the server only know points and entities, so a constraint
 * that refers to the origin or an axis needs them in the sketch JSON. They are
 * added when the first such constraint is made and removed with the last one,
 * so sketches that never refer to them stay as they were. When present they
 * are fixed points and construction lines: they add no degrees of freedom and
 * make no profile. The session never draws or selects them as sketch
 * geometry; the overlay draws the axes, and picking maps them to these ids.
 */
import type { SConstraint, SEntity, Sketch, SPoint } from "./sketchModel";

export const REF_ORIGIN = "ref-o";
export const REF_X = "ref-x";
export const REF_Y = "ref-y";
/** The far points the axis lines run to: they only give each axis its direction. */
const REF_X_END = "ref-ox";
const REF_Y_END = "ref-oy";

const REF_POINTS: readonly SPoint[] = [
  { id: REF_ORIGIN, x: 0, y: 0, fixed: true },
  { id: REF_X_END, x: 1, y: 0, fixed: true },
  { id: REF_Y_END, x: 0, y: 1, fixed: true },
];
const REF_ENTITIES: readonly SEntity[] = [
  { type: "line", id: REF_X, p1: REF_ORIGIN, p2: REF_X_END },
  { type: "line", id: REF_Y, p1: REF_ORIGIN, p2: REF_Y_END },
];
const REF_IDS = new Set<string>([...REF_POINTS.map((p) => p.id), ...REF_ENTITIES.map((e) => e.id)]);

/** The axis lines: always construction, so they never make a region. */
export const REF_CONSTRUCTION: readonly string[] = [REF_X, REF_Y];

export const isRef = (id: string): boolean => REF_IDS.has(id);

/** What the user can pick: the origin and the two axes (the far points are internal). */
export const isPickableRef = (id: string): boolean => id === REF_ORIGIN || id === REF_X || id === REF_Y;

export const refLabel = (id: string): string | null => (id === REF_ORIGIN ? "Origin" : id === REF_X ? "X axis" : id === REF_Y ? "Y axis" : null);

export const hasRefs = (s: Sketch): boolean => s.points.some((p) => p.id === REF_ORIGIN);

// One derived object per sketch state, so caches keyed on the sketch (snaps.ts) keep working.
const withMemo = new WeakMap<Sketch, Sketch>();
const withoutMemo = new WeakMap<Sketch, Sketch>();

/** `s` with the reference geometry in it, for measuring and solving constraints that refer to it. */
export function withRefs(s: Sketch): Sketch {
  if (hasRefs(s)) return s;
  let out = withMemo.get(s);
  if (!out) withMemo.set(s, (out = { ...s, points: [...s.points, ...REF_POINTS], entities: [...s.entities, ...REF_ENTITIES] }));
  return out;
}

/** `s` without the reference geometry: what is drawn, counted and selected as the user's own. */
export function withoutRefs(s: Sketch): Sketch {
  if (!hasRefs(s)) return s;
  let out = withoutMemo.get(s);
  if (!out) withoutMemo.set(s, (out = { ...s, points: s.points.filter((p) => !REF_IDS.has(p.id)), entities: s.entities.filter((e) => !REF_IDS.has(e.id)) }));
  return out;
}

// Read field by field (not through sketchModel's constraintRefs, which imports
// this module for entity labels): every reference a constraint can hold.
const refersToRefs = (c: SConstraint) => {
  const o = c as Partial<Record<"a" | "b" | "p" | "line" | "circle", string>>;
  return [o.a, o.b, o.p, o.line, o.circle].some((r) => r != null && REF_IDS.has(r));
};

/**
 * The reference geometry exactly when a constraint, or an entity of the
 * user's, refers to it; the axes in `construction` when present. Applied to
 * every committed edit and to what Finish stores.
 */
export function normalizeRefs(s: Sketch, construction: Iterable<string>): { sketch: Sketch; construction: string[] } {
  const cons = [...construction].filter((id) => !REF_IDS.has(id));
  const used =
    s.constraints.some(refersToRefs) ||
    s.entities.some((e) => !REF_IDS.has(e.id) && entityUsesRef(e));
  if (!used) return { sketch: withoutRefs(s), construction: cons };
  // Fixed where they belong, whatever an edit did to them.
  const base = withoutRefs(s);
  return { sketch: { ...base, points: [...base.points, ...REF_POINTS], entities: [...base.entities, ...REF_ENTITIES] }, construction: [...cons, ...REF_CONSTRUCTION] };
}

function entityUsesRef(e: SEntity): boolean {
  // Listed here rather than through sketchModel's entityPoints: sketchModel imports this module.
  const ids =
    e.type === "line" ? [e.p1, e.p2]
    : e.type === "circle" ? [e.center]
    : e.type === "arc" ? [e.center, e.start, e.end]
    : e.type === "ellipse" ? [e.center, e.major, ...(e.minor ? [e.minor] : [])]
    : e.type === "elliptical_arc" ? [e.center, e.major, e.start, e.end]
    : e.points;
  return ids.some((p) => REF_IDS.has(p));
}

/** Ids the user may delete, toggle or move: never the reference geometry. */
export const ownIds = <T extends string>(ids: Iterable<T>): T[] => [...ids].filter((id) => !REF_IDS.has(id));
