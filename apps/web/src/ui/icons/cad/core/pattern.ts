/** Core CAD glyphs: patterns and mirror (plan section 2.4). */
import { added, base, circle, createCadIcon, hidden } from "../../createCadIcon";

/** Linear pattern: copies of a seed along a direction. */
export const LinearPattern = createCadIcon("linear-pattern", [
  base(circle(5, 19, 2.75)),
  added(circle(12, 12, 2.75), circle(19, 5, 2.75)),
]);

/** Circular pattern: copies of a seed around an axis. */
export const CircularPattern = createCadIcon("circular-pattern", [
  base(circle(12, 4.25, 2.25)),
  added(
    circle(12 + 7.75 * Math.sin((2 * Math.PI) / 5), 12 - 7.75 * Math.cos((2 * Math.PI) / 5), 2.25),
    circle(12 + 7.75 * Math.sin((4 * Math.PI) / 5), 12 - 7.75 * Math.cos((4 * Math.PI) / 5), 2.25),
    circle(12 - 7.75 * Math.sin((4 * Math.PI) / 5), 12 - 7.75 * Math.cos((4 * Math.PI) / 5), 2.25),
    circle(12 - 7.75 * Math.sin((2 * Math.PI) / 5), 12 - 7.75 * Math.cos((2 * Math.PI) / 5), 2.25),
  ),
  base(circle(12, 12, 1)),
]);

/** Curve pattern: copies of a seed along a curve, turned with it. */
export const CurvePattern = createCadIcon("curve-pattern", [
  hidden("M3 20C7 8 15 4 21 4"),
  base(circle(4.5, 16.5, 2.25)),
  added(circle(10, 9.5, 2.25), circle(17, 5.25, 2.25)),
]);

/** Mirror: a body reflected across a plane. */
export const Mirror = createCadIcon("mirror", [
  hidden("M12 2v20"),
  base("M8 19H3.5a1 1 0 0 1-1-1v-6.5L8 5.5z"),
  added("M16 19h4.5a1 1 0 0 0 1-1v-6.5L16 5.5z"),
]);
