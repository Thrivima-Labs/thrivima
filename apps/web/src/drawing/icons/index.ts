/**
 * Drawing glyphs (plan section 2.4; owner S5). Original drawings on Lucide's
 * 24 px grid with the two-tone rule: what a tool adds to the sheet is accent,
 * the model or view it works on is neutral. Standard Lucide icons cover the
 * rest of the drawing toolbar (Dimension, Note, BOM table, zoom, export).
 */
import { accent, added, arrow, base, circle, createCadIcon, rect, tint } from "../../ui/icons/createCadIcon";

/** Standard views: top, front and right views laid out on the sheet. */
export const StandardViews = createCadIcon("dt-standard-views", [added(rect(3, 3, 10, 6, 1.5), rect(3, 12, 10, 9, 1.5), rect(16, 12, 5, 9, 1.5))]);

/** Projected view: a new view unfolded beside the selected one. */
export const ProjectedView = createCadIcon("dt-projected-view", [base(rect(2, 6, 8, 12, 1.5)), accent(arrow(11.5, 12, 15, 12, 2)), added(rect(17, 6, 5, 12, 1.5))]);

/** Section view: a cut face, hatched. */
export const SectionView = createCadIcon("dt-section-view", [
  tint(rect(3, 6, 18, 12, 1.5)),
  accent("M3.5 13.5l7.5-7.5", "M8 18l12-12", "M15.5 18l5-5"),
  base(rect(3, 6, 18, 12, 1.5)),
]);

/** Detail view: a circled region drawn again, larger. */
export const DetailView = createCadIcon("dt-detail-view", [base(circle(6.5, 7.5, 4)), accent("M9.5 10.5l1.5 1.5"), added(circle(15.5, 15.5, 6))]);

/** Hole callout: a leader from a hole to its note. */
export const HoleCallout = createCadIcon("dt-hole-callout", [base(circle(8, 16, 5), "M8 14.5v3", "M6.5 16h3"), accent("M11.5 12.5 16 8h6")]);

/** Balloon: an item number on a bent leader that ends in a dot on the part (not a magnifier: no straight handle). */
export const Balloon = createCadIcon("dt-balloon", [
  added(circle(15, 8.5, 6)),
  accent("M13.5 7 15 6v5"),
  base("M9 8.5H6.5L4 17.5"),
  added(circle(4, 19.5, 1.5)),
]);

/** GD&T: a feature control frame. */
export const GdtFrame = createCadIcon("dt-gdt-frame", [base(rect(2, 7, 20, 10, 1.5), "M9 7v10", "M16 7v10"), accent(circle(5.5, 12, 2))]);

/** Datum: the datum feature symbol, a lettered box on a triangle. */
export const DatumSymbol = createCadIcon("dt-datum", [
  base(rect(7, 2, 10, 8, 1.5), "M12 10v6", "M3 21h18"),
  accent("M10 8l2-4 2 4", "M10.7 6.6h2.6"),
  added("M8.5 21 12 16l3.5 5z"),
]);

/** Surface finish: the surface texture symbol, material removal required. */
export const SurfaceFinish = createCadIcon("dt-surface-finish", [accent("M2.5 12.5 7 20l9.5-16H22", "M2.5 12.5h8.9")]);

/** Stepped section: a cutting line that jogs across the part to pass through two features (R6). */
export const SteppedSection = createCadIcon("dt-stepped-section", [base(rect(3, 5, 18, 14, 1.5)), accent("M2 9.5H11v5h11")]);

/** Aligned section: two arms through a centre, the second revolved into the first (R6). */
export const AlignedSection = createCadIcon("dt-aligned-section", [base(circle(12, 12, 9)), accent("M2 12h10l7-7"), added(circle(12, 12, 1.5))]);
