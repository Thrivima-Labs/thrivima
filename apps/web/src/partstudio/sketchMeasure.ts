/**
 * Measure inside a sketch: which model references (edges, faces, vertices)
 * the measurement holds, and what to measure while the pointer moves. The
 * numbers come from the Component's quick measure (measure.ts, distance.ts),
 * which reads the kernel's face records and edge polylines; nothing here
 * touches the sketch.
 */
import type { PickKind } from "../viewport/types";

/** What Measure picks in a sketch: the model's own geometry, never the sketch's curves, planes or whole parts. */
export const SKETCH_MEASURE_PICK: ReadonlySet<PickKind> = new Set<PickKind>(["face", "edge", "vertex"]);

/**
 * The references after a click on `ref` (null: empty space). Two make a
 * distance; a click on one already held lets it go; a third starts a new
 * measurement (with Shift, it keeps the last one and adds). Empty space
 * clears, unless Shift is held.
 */
export function nextMeasureRefs(refs: readonly string[], ref: string | null, add: boolean): string[] {
  if (!ref) return add ? [...refs] : [];
  if (refs.includes(ref)) return refs.filter((r) => r !== ref);
  if (refs.length < 2) return [...refs, ref];
  return add ? [refs[refs.length - 1], ref] : [ref];
}

/**
 * What to read now: the references, plus what the pointer is over while the
 * measurement has room for it, so pointing at a second edge previews the
 * distance before the click.
 */
export function measureSubject(refs: readonly string[], hover: string | null, active: boolean): string[] {
  if (active && hover && refs.length < 2 && !refs.includes(hover)) return [...refs, hover];
  return [...refs];
}
