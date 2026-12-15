/**
 * Sketch constraint glyphs (plan section 2.4, the S3 set; owner S3), on the
 * CAD grid of createCadIcon: 24 px, 2 px stroke, round caps and joins. One
 * colour: they are read at 14 px beside the geometry, where a second hue is
 * noise. The parts serve two renderers: React components for toolbars and
 * menus, and `constraintGlyphSvg` for the labels in the canvas, which are
 * plain DOM.
 */
import { base, circle, createCadIcon, hidden, rect, type CadIcon, type CadPart } from "../../../ui/icons/createCadIcon";
import { alignmentOf, type SConstraint } from "../sketchModel";

export type ConstraintKind =
  | "coincident" | "horizontal" | "vertical" | "parallel" | "perpendicular" | "equal"
  | "tangent" | "curvature" | "curvature-g3" | "concentric" | "midpoint" | "on-curve" | "symmetric" | "fix";

export const CONSTRAINT_PARTS: Record<ConstraintKind, readonly CadPart[]> = {
  // A point on a point: a ring round a dot.
  coincident: base(circle(12, 12, 6.5), circle(12, 12, 1.5)),
  // A level line between two stops.
  horizontal: base("M4 12h16", "M4 8v8", "M20 8v8"),
  vertical: base("M12 4v16", "M8 4h8", "M8 20h8"),
  parallel: base("M4.5 19L11.5 5", "M12.5 19L19.5 5"),
  // A right angle with its square.
  perpendicular: base("M4 20h16", "M10 20V4", "M10 15h5v5"),
  equal: base("M5 9h14", "M5 15h14"),
  // A circle resting on a line.
  tangent: base(circle(12, 9.5, 6.5), "M3 16h18"),
  // A line easing into a curve, with the comb that shows its curvature growing from nothing.
  curvature: base("M3 18h8c4 0 7-3 10-9", "M14 17v-2.5", "M17.5 14.5l-1.5-2"),
  // As curvature, with a third, longer tooth: the curvature's rate matched too.
  "curvature-g3": base("M3 18h8c4 0 7-3 10-9", "M14 17v-2.5", "M17.5 14.5l-1.5-2", "M20.5 10l-2.5-1.5"),
  concentric: base(circle(12, 12, 3), circle(12, 12, 8.5)),
  // A line with a point at its middle.
  midpoint: base("M3.5 17.5L20.5 6.5", circle(12, 12, 2)),
  // A point riding on a curve.
  "on-curve": base("M3 18.5Q12 3 21 18.5", circle(12, 10.75, 2)),
  // Two marks mirrored about a dashed axis.
  symmetric: [...hidden("M12 3v18"), ...base("M3.5 8l4.5 4-4.5 4", "M20.5 8L16 12l4.5 4")],
  fix: base(rect(5.5, 11, 13, 9.5, 2), "M8.5 11V8a3.5 3.5 0 0 1 7 0v3"),
};

export const CONSTRAINT_NAMES: Record<ConstraintKind, string> = {
  coincident: "Coincident",
  horizontal: "Horizontal",
  vertical: "Vertical",
  parallel: "Parallel",
  perpendicular: "Perpendicular",
  equal: "Equal",
  tangent: "Tangent",
  curvature: "Curvature (G2)",
  "curvature-g3": "Curvature rate (G3)",
  concentric: "Concentric",
  midpoint: "Midpoint",
  "on-curve": "On curve",
  symmetric: "Symmetric",
  fix: "Fix",
};

/** The glyph of a geometric constraint; null for dimensions. */
export function constraintKind(c: SConstraint): ConstraintKind | null {
  const align = alignmentOf(c);
  if (align) return align;
  switch (c.type) {
    case "coincident":
    case "horizontal":
    case "vertical":
    case "parallel":
    case "perpendicular":
    case "equal":
    case "tangent":
    case "concentric":
    case "midpoint":
    case "symmetric":
    case "fix":
      return c.type;
    case "point_on_line":
    case "point_on_circle":
    case "point_on_curve":
      return "on-curve";
    case "curvature":
      return c.g3 ? "curvature-g3" : "curvature";
    case "equal_angle":
      return "equal";
    default:
      return null;
  }
}

// Pure, so the React glyphs drop out of the bundle until something renders them.
/* @__NO_SIDE_EFFECTS__ */
function icon(kind: ConstraintKind): CadIcon {
  return createCadIcon(`sk-${kind}`, CONSTRAINT_PARTS[kind]);
}

/** React glyphs for toolbars, menus and the constraint bar (S3 M2). */
export const ConstraintIcons: Record<ConstraintKind, CadIcon> = {
  coincident: icon("coincident"),
  horizontal: icon("horizontal"),
  vertical: icon("vertical"),
  parallel: icon("parallel"),
  perpendicular: icon("perpendicular"),
  equal: icon("equal"),
  tangent: icon("tangent"),
  curvature: icon("curvature"),
  "curvature-g3": icon("curvature-g3"),
  concentric: icon("concentric"),
  midpoint: icon("midpoint"),
  "on-curve": icon("on-curve"),
  symmetric: icon("symmetric"),
  fix: icon("fix"),
};

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * The glyph as an <svg> element, for labels built outside React. The stroke
 * is `strokePx` screen pixels at any size, like Lucide's absoluteStrokeWidth.
 */
export function constraintGlyphSvg(kind: ConstraintKind, size = 14, strokePx = 1.5): SVGSVGElement {
  const stroke = (strokePx * 24) / size;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", String(stroke));
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  for (const p of CONSTRAINT_PARTS[kind]) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", p.d);
    // The set's one dashed part is the symmetric axis, an 18-unit line: three dashes fit it.
    if (p.tone === "hidden" || p.tone === "removed") path.setAttribute("stroke-dasharray", "3.6 3.6");
    svg.appendChild(path);
  }
  return svg;
}
