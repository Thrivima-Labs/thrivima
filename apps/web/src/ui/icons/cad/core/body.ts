/** Core CAD glyphs: body operations (plan section 2.4). */
import { accent, added, arrow, base, circle, createCadIcon, rect, removed } from "../../createCadIcon";

// Two overlapping bodies: A at the top left, B at the bottom right. Each
// constant is the part of a body's outline that lies outside the other one.
const A_OUTSIDE = "M8 16H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v4";
const B_OUTSIDE = "M16 8h4a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2v-4";

/** Boolean union: two bodies merged into one. */
export const BooleanUnion = createCadIcon("boolean-union", [
  added("M4 2h10a2 2 0 0 1 2 2v4h4a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2v-4H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z"),
]);

/** Boolean subtract: one body cut away from another. */
export const BooleanSubtract = createCadIcon("boolean-subtract", [
  base(A_OUTSIDE),
  accent("M16 8h-6a2 2 0 0 0-2 2v6"),
  removed(B_OUTSIDE),
]);

/** Boolean intersect: only the volume two bodies share is kept. */
export const BooleanIntersect = createCadIcon("boolean-intersect", [removed(A_OUTSIDE), removed(B_OUTSIDE), added(rect(8, 8, 8, 8, 2))]);

/** Split: one body cut into two along a plane. */
export const SplitBody = createCadIcon("split-body", [base("M5 3h13L3 18V5a2 2 0 0 1 2-2z"), added("M21 6v13a2 2 0 0 1-2 2H6z")]);

/** Transform: move or rotate bodies along the three axes. */
export const Transform = createCadIcon("transform", [
  accent(arrow(12, 10.5, 12, 2.5), arrow(14.2, 14.1, 21, 17.5), arrow(9.8, 14.1, 3, 17.5)),
  base(circle(12, 13, 2)),
]);
