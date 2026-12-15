/**
 * R7-A surface modelling glyphs (knit, trim, offset, fillet, boundary, fill,
 * extend). Kept out of the core index: only the catalogue map uses them.
 */
import { accent, added, base, createCadIcon, removed, tint } from "../../createCadIcon";

/** Knit: two surfaces stitched along their shared edge. */
export const KnitSurface = createCadIcon("knit-surface", [
  base("M3 8l8-3v13l-8 3z", "M13 5l8 3v13l-8-3z"),
  accent("M10 8.5h4", "M10 12h4", "M10 15.5h4"),
]);

/** Trim surface: a surface cut by a tool, one side removed. */
export const TrimSurface = createCadIcon("trim-surface", [
  tint("M3 9c3-3 6-3 9 0v10c-3-3-6-3-9 0z"),
  base("M3 9c3-3 6-3 9 0", "M3 19c3-3 6-3 9 0", "M3 9v10"),
  removed("M12 9c3 3 6 3 9 0v10c-3 3-6 3-9 0"),
  accent("M12 5v17"),
]);

/** Offset surface: a copy of a curved surface moved along its normals. */
export const OffsetSurface = createCadIcon("offset-surface", [
  base("M3 20Q12 11 21 20"),
  accent("M3 12Q12 3 21 12", "M12 14v-5", "M10 11l2-2 2 2"),
]);

/** Surface fillet: a round blending two surfaces that meet at a corner. */
export const SurfaceFillet = createCadIcon("surface-fillet", [
  base("M4 3v11", "M10 20h11"),
  accent("M4 14a6 6 0 0 0 6 6"),
]);

/** Boundary surface: a patch spanning curves in two directions. */
export const BoundaryPatch = createCadIcon("boundary-patch", [
  tint("M4 6c5-2 11-2 16 0l-1 13c-5 2-9 2-14 0z"),
  base("M4 6c5-2 11-2 16 0", "M5 19c5 2 9 2 14 0"),
  accent("M4 6l1 13", "M20 6l-1 13", "M12 4.5v16"),
]);

/** Fill: a patch closing a hole in a surface. */
export const FillSurface = createCadIcon("fill-surface", [
  base("M2 5h20v14H2z"),
  added("M7 12c0-3 2-4 5-4s5 1 5 4-2 4-5 4-5-1-5-4z"),
]);

/** Extend surface: a surface grown past its edge. */
export const ExtendSurface = createCadIcon("extend-surface", [
  base("M3 9l9-3v12l-9 3z"),
  added("M12 6l9-3v12l-9 3z"),
]);
