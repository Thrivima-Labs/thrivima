/** Core CAD glyphs: surfaces and thicken (plan section 2.4). */
import { accent, added, base, createCadIcon, tint } from "../../createCadIcon";

/** Surface extrude: an open curve pulled up into a surface. */
export const SurfaceExtrude = createCadIcon("surface-extrude", [
  tint("M3 9c2.5-2.5 5.5-2.5 9 0s6.5 2.5 9 0v10c-2.5 2.5-5.5 2.5-9 0s-6.5-2.5-9 0z"),
  accent("M3 9c2.5-2.5 5.5-2.5 9 0s6.5 2.5 9 0", "M3 9v10", "M21 9v10"),
  base("M3 19c2.5-2.5 5.5-2.5 9 0s6.5 2.5 9 0"),
]);

/** Boundary / loft surface: a surface spanning two different curves. */
export const BoundarySurface = createCadIcon("boundary-surface", [
  tint("M6 5c3-2 9-2 12 0l4 14c-3-3-7 3-10 0s-7-3-10 0z"),
  accent("M6 5 2 19", "M18 5l4 14"),
  base("M6 5c3-2 9-2 12 0", "M2 19c3-3 7 3 10 0s7-3 10 0"),
]);

/** Thicken: a surface given thickness to make a solid. */
export const Thicken = createCadIcon("thicken", [added("M3 18Q12 9 21 18v-5Q12 4 3 13z"), base("M3 18Q12 9 21 18")]);
