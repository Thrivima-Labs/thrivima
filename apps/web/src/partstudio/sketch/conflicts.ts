/**
 * A value refused because it conflicts (plan 4.7 M3 task 11): while the
 * editor says so, the constraints it fights with, and what they tie
 * together, are drawn in red, so the user sees why before choosing "Keep
 * anyway". The sketch itself is not changed, so the profile is not distorted.
 */
import { CONSTRAINT_NAMES, constraintKind } from "./icons/constraints";
import { hitLabel } from "./pickName";
import { refLabel } from "./refs";
import { constraintRefs, dimensionName, entityLabel, type SConstraint, type Sketch } from "./sketchModel";

export interface RefusedConflict {
  /** Indices of the sketch's constraints the value fights with. */
  indices: Set<number>;
  /** Points and entities they reference, and the refused dimension's own. */
  refs: Set<string>;
}

const NONE: RefusedConflict = { indices: new Set(), refs: new Set() };

/**
 * `unsatisfied` are the solver's indices into the trial sketch: the user's
 * constraints, then (for a new dimension) the refused one at the end.
 */
export function refusedConflict(s: Sketch, refused: SConstraint | null, unsatisfied: readonly number[] | undefined): RefusedConflict {
  if (!refused || !unsatisfied?.length) return NONE;
  const indices = new Set(unsatisfied.filter((i) => i < s.constraints.length));
  const refs = new Set(constraintRefs(refused));
  for (const i of indices) for (const r of constraintRefs(s.constraints[i])) refs.add(r);
  return { indices, refs };
}

/** The constraint to drop to clear a conflict, named for the status bar. */
export interface Culprit {
  index: number;
  /** "Horizontal on Line 3", "Length of Line 2", "Parallel on Line 1 and Line 4". */
  label: string;
}

/** Trials this many constraints at most, newest first: a sketch with more than that is shown, not diagnosed. */
const MAX_TRIALS = 24;

/**
 * Which constraint to drop when the sketch is over-defined: the newest one
 * whose removal clears the problem (most likely the one just added), else
 * the newest the solver reports unsatisfied. `trial` solves a sketch and
 * returns its status; without it, a conflict falls back to the newest
 * unsatisfied constraint and redundancy has no culprit.
 *
 * A redundant sketch reports no unsatisfied constraints, so every
 * constraint is a candidate; dropping the culprit must keep the degrees of
 * freedom, since a redundant constraint removes none.
 */
export function conflictCulprit(
  s: Sketch,
  analysis: { status: string; dof: number; unsatisfied: readonly number[] },
  trial?: (s: Sketch) => { status: string; dof: number },
): Culprit | null {
  const conflicting = analysis.status === "conflicting";
  if (!conflicting && analysis.status !== "redundant") return null;
  const named = (index: number): Culprit | null => (s.constraints[index] ? { index, label: describeConstraint(s, s.constraints[index]) } : null);
  const candidates = conflicting
    ? [...new Set(analysis.unsatisfied)].filter((i) => i >= 0 && i < s.constraints.length).sort((a, b) => b - a)
    : s.constraints.map((_, i) => i).reverse();
  if (trial) {
    for (const i of candidates.slice(0, MAX_TRIALS)) {
      const r = trial({ ...s, constraints: s.constraints.filter((_, k) => k !== i) });
      const fixed = conflicting ? r.status !== "conflicting" : r.status !== "redundant" && r.status !== "conflicting" && r.dof === analysis.dof;
      if (fixed) return named(i);
    }
  }
  return conflicting && candidates.length ? named(candidates[0]) : null;
}

/** A constraint in words, with what it ties: "Horizontal on Line 3", "Radius of Arc 2". */
export function describeConstraint(s: Sketch, c: SConstraint): string {
  const refs = constraintRefs(c).map((r) => refName(s, r));
  const dim = dimensionName(c);
  if (dim) return refs.length ? `${dim} of ${refs.join(" and ")}` : dim;
  const kind = constraintKind(c);
  const name = kind ? CONSTRAINT_NAMES[kind] : "Constraint";
  return refs.length ? `${name} on ${refs.join(" and ")}` : name;
}

function refName(s: Sketch, id: string): string {
  const ref = refLabel(id);
  if (ref) return ref;
  const e = s.entities.find((x) => x.id === id);
  if (e) return entityLabel(e);
  // "End of Line 3", without the coordinates the pick list adds.
  return hitLabel(s, { kind: "point", id }).replace(/ \([^)]*\)$/, "");
}
