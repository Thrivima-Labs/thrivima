/**
 * Core CAD glyphs added in Round 6: curves (3D sketch, helix, composite
 * curve), Pipe, Frame and Derived. Original drawings on Lucide's grid;
 * neutral = existing geometry, accent = what the tool creates.
 */
import { accent, added, arrow, base, circle, createCadIcon, ellipse, rect } from "../../createCadIcon";

/** 3D sketch: a path through points in space, over the three axes. */
export const Sketch3d = createCadIcon("sketch-3d", [
  base("M4 20h7", "M4 20V12", "M4 20l-1.5 1.5"),
  accent("M7 16 12 9l5 3 4-8"),
  base(circle(7, 16, 1.25), circle(12, 9, 1.25), circle(17, 12, 1.25)),
]);

/** Helix: a coil wound round an axis. */
export const Helix = createCadIcon("helix", [
  base("M12 2v20"),
  accent("M6 4h12a2 1.5 0 0 1 0 3H6a2 1.5 0 0 0 0 3h12a2 1.5 0 0 1 0 3H6a2 1.5 0 0 0 0 3h12a2 1.5 0 0 1 0 3H8"),
]);

/** Composite curve: two curves joined end to end into one path. */
export const CompositeCurve = createCadIcon("composite-curve", [
  base("M3 20c2-5 5-8 9-8"),
  accent("M12 12c4 0 7-3 9-8"),
  accent(circle(12, 12, 1.5)),
]);

/** Pipe: a round tube that follows a bent path. */
export const Pipe = createCadIcon("pipe", [
  added("M3 21v-9a9 9 0 0 1 9-9h9v5h-9a4 4 0 0 0-4 4v9z"),
  accent(ellipse(5.5, 21, 2.5, 1)),
]);

/** Frame: structural members round a rectangle, mitred at the corners. */
export const FrameMembers = createCadIcon("frame-members", [
  added("M3 5h18v14H3z"),
  base(rect(7, 9, 10, 6, 0)),
  accent("M3 5l4 4", "M21 5l-4 4", "M3 19l4-4", "M21 19l-4-4"),
]);

/** Derived: a part brought in from another Component, still linked to it. */
export const DerivedPart = createCadIcon("derived-part", [
  base(rect(2.5, 2.5, 8, 8, 1.5)),
  accent(arrow(9, 9, 15, 15, 2.5)),
  added(rect(13.5, 13.5, 8, 8, 1.5)),
]);
