/**
 * The constraint palette: what the constraint bar offers for the selection,
 * in a fixed order per kind of selection, dimensions included. One line
 * gets Horizontal, Vertical and Length; two lines Parallel, Perpendicular,
 * Angle and Equal; a circle Radius and Diameter, and so on. Anything else
 * (two points, several lines, a point and a circle) gets every constraint
 * that applies plus the dimension the Dimension tool would infer.
 *
 * Constraints the selection already has, or that contradict it, are left
 * out (constraintOptions decides), and so are dimensions it already has.
 */
import { constraintOptions, hasConstraint, type ConstraintOption, type Selection } from "./constraints";
import { inferDimension, type DimPick } from "./dimensions";
import type { ConstraintKind } from "./icons/constraints";
import { isRef } from "./refs";
import { dimensionName, type SConstraint, type Sketch } from "./sketchModel";

export type DimensionKind = "length" | "angle" | "radius" | "diameter";

export type PaletteEntry =
  | { kind: "constraint"; option: ConstraintOption }
  /**
   * `dim` set: a dimension of that kind on the selection, `c` with value 0 (the
   * value box measures it). Unset: what the Dimension tool infers for the
   * selection, which may still need the pointer to place it.
   */
  | { kind: "dimension"; dim: DimensionKind | null; label: string; c: SConstraint };

export type SelectionShape = "line" | "two-lines" | "round" | "two-rounds" | "point-line" | "line-round" | "points-line" | "other";

/** The kind of selection, for the palette. */
export function selectionShape(sel: Selection): SelectionShape {
  const { pts, lines, rounds, curves, n } = sel;
  if (curves.length) return "other";
  if (n === 1 && lines.length === 1) return "line";
  if (n === 1 && rounds.length === 1) return "round";
  if (n === 2 && lines.length === 2) return "two-lines";
  if (n === 2 && rounds.length === 2) return "two-rounds";
  if (n === 2 && pts.length === 1 && lines.length === 1) return "point-line";
  if (n === 2 && lines.length === 1 && rounds.length === 1) return "line-round";
  if (n === 3 && pts.length === 2 && lines.length === 1) return "points-line";
  return "other";
}

const PLAN: Record<Exclude<SelectionShape, "other">, readonly (ConstraintKind | DimensionKind)[]> = {
  line: ["horizontal", "vertical", "length"],
  "two-lines": ["parallel", "perpendicular", "angle", "equal"],
  round: ["radius", "diameter"],
  "two-rounds": ["equal", "concentric", "tangent"],
  "point-line": ["on-curve", "midpoint"],
  "line-round": ["tangent"],
  "points-line": ["symmetric"],
};

const DIMENSION_KINDS: ReadonlySet<string> = new Set<DimensionKind>(["length", "angle", "radius", "diameter"]);

/** What the bar offers for `sel`, in order. */
export function paletteFor(sketch: Sketch, sel: Selection): PaletteEntry[] {
  const options = constraintOptions(sketch, sel);
  const usable = (k: ConstraintKind) => options.find((o) => o.kind === k && o.ok);
  const shape = selectionShape(sel);
  const out: PaletteEntry[] = [];
  if (shape === "other") {
    for (const o of options) if (o.ok) out.push({ kind: "constraint", option: o });
    const inferred = inferredDimension(sketch, sel);
    // Across, up or along between two points follows the pointer as the value is placed: just "Distance" here.
    const across = inferred && (inferred.type === "h_distance" || inferred.type === "v_distance");
    if (inferred && !hasDimension(sketch, inferred)) out.push({ kind: "dimension", dim: null, label: across ? "Distance" : dimensionName(inferred) ?? "Dimension", c: inferred });
    return out;
  }
  for (const k of PLAN[shape]) {
    if (DIMENSION_KINDS.has(k)) {
      const c = dimensionOf(sketch, sel, k as DimensionKind);
      if (c && !hasDimension(sketch, c)) out.push({ kind: "dimension", dim: k as DimensionKind, label: dimensionName(c) ?? "Dimension", c });
      continue;
    }
    const o = usable(k as ConstraintKind);
    if (o) out.push({ kind: "constraint", option: o });
  }
  return out;
}

/** A `kind` dimension on the selection, or null when it has no such measure (an axis's length, parallel lines' angle). */
function dimensionOf(sketch: Sketch, sel: Selection, kind: DimensionKind): SConstraint | null {
  const [a, b] = sel.ents;
  switch (kind) {
    case "length":
      return a && a.type === "line" && !isRef(a.id) ? { type: "length", line: a.id, d: 0 } : null;
    case "radius":
      return a && (a.type === "circle" || a.type === "arc") ? { type: "radius", circle: a.id, r: 0 } : null;
    case "diameter":
      return a && (a.type === "circle" || a.type === "arc") ? { type: "diameter", circle: a.id, d: 0 } : null;
    case "angle": {
      if (!a || !b) return null;
      // Parallel lines have no angle to set: the Dimension tool measures the gap between them instead.
      const r = inferDimension(sketch, [{ kind: "entity", id: a.id }, { kind: "entity", id: b.id }], [0, 0]);
      return r && "c" in r && r.c.type === "angle" ? r.c : null;
    }
  }
}

/** What the Dimension tool would make of the selection (at most two picks), or null. */
function inferredDimension(sketch: Sketch, sel: Selection): SConstraint | null {
  if (!sel.n || sel.n > 2) return null;
  const picks: DimPick[] = [...sel.pts.map((id): DimPick => ({ kind: "point", id })), ...sel.ents.map((e): DimPick => ({ kind: "entity", id: e.id }))];
  if (picks.length !== sel.n) return null;
  const r = inferDimension(sketch, picks, [0, 0]);
  return r && "c" in r ? r.c : null;
}

/** Radius and diameter are one size: either on a circle means it has its dimension. */
function hasDimension(sketch: Sketch, c: SConstraint): boolean {
  if (c.type === "radius" || c.type === "diameter") {
    const id = c.circle;
    return sketch.constraints.some((x) => (x.type === "radius" || x.type === "diameter") && x.circle === id);
  }
  return hasConstraint(sketch, c);
}
