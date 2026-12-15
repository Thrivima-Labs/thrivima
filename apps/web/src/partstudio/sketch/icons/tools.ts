/**
 * Sketch tool glyphs (plan section 2.4, the S3 set), on the CAD grid of
 * createCadIcon: what a tool creates is drawn in the accent, the geometry it
 * starts from in the neutral stroke, and what it removes dashed. Each is an
 * original drawing and means one tool only; select, finish and cancel are
 * generic actions and use Lucide.
 */
import { accent, added, arrowHead, base, circle, createCadIcon, hidden, rect, removed, type CadIcon } from "../../../ui/icons/createCadIcon";

/** Line: a segment between two clicked points. */
export const SketchLine: CadIcon = /* @__PURE__ */ createCadIcon("sk-line", [accent("M5.9 18.1L18.1 5.9"), ...base(circle(4.5, 19.5, 2), circle(19.5, 4.5, 2))]);

/** Rectangle: an outline from two opposite corners. */
export const SketchRectangle: CadIcon = /* @__PURE__ */ createCadIcon("sk-rectangle", [added(rect(4, 6.5, 16, 11, 0.5)), ...base(circle(4, 17.5, 2), circle(20, 6.5, 2))]);

/** Circle: from its centre and a point on it. */
export const SketchCircle: CadIcon = /* @__PURE__ */ createCadIcon("sk-circle", [added(circle(12, 12, 8.5)), ...base(circle(12, 12, 1.5), "M13 11l5-5")]);

/** Arc: a curve about a centre, from a start to an end. */
export const SketchArc: CadIcon = /* @__PURE__ */ createCadIcon("sk-arc", [accent("M4.5 18a7.5 7.5 0 0 1 15 0"), ...base(circle(12, 18, 1.5)), ...hidden("M12 16v-5.5")]);

/** Point: a lone sketch point with its crosshair. */
export const SketchPoint: CadIcon = /* @__PURE__ */ createCadIcon("sk-point", [added(circle(12, 12, 3.25)), ...base("M12 3v5", "M12 16v5", "M3 12h5", "M16 12h5")]);

/** Dimension: an arrowed measure between two extension lines. */
export const SketchDimension: CadIcon = /* @__PURE__ */ createCadIcon("sk-dimension", [
  ...base("M4 5v14", "M20 5v14"),
  accent("M5.5 12h13", arrowHead(5.5, 12, -1, 0, 3), arrowHead(18.5, 12, 1, 0, 3)),
]);

/** Length: the measure of one line, along it. */
export const SketchDimLength: CadIcon = /* @__PURE__ */ createCadIcon("sk-dim-length", [
  ...base("M4 18h16", "M4 9v11", "M20 9v11"),
  accent("M5.5 12h13", arrowHead(5.5, 12, -1, 0, 3), arrowHead(18.5, 12, 1, 0, 3)),
]);

/** Angle: the opening between two lines. */
export const SketchDimAngle: CadIcon = /* @__PURE__ */ createCadIcon("sk-dim-angle", [...base("M4 20h16", "M4 20L15 5"), accent("M12 20A8 8 0 0 0 8.7 13.5")]);

/** Radius: centre to rim. */
export const SketchDimRadius: CadIcon = /* @__PURE__ */ createCadIcon("sk-dim-radius", [
  ...base(circle(12, 12, 8.5), circle(12, 12, 1.25)),
  accent("M12 12L17.5 6.5", arrowHead(17.5, 6.5, 1, -1, 3)),
]);

/** Diameter: rim to rim through the centre. */
export const SketchDimDiameter: CadIcon = /* @__PURE__ */ createCadIcon("sk-dim-diameter", [
  ...base(circle(12, 12, 8.5)),
  accent("M6.5 17.5L17.5 6.5", arrowHead(6.5, 17.5, -1, 1, 3), arrowHead(17.5, 6.5, 1, -1, 3)),
]);

/** Trim: the piece between two crossings goes. */
export const SketchTrim: CadIcon = /* @__PURE__ */ createCadIcon("sk-trim", [...base("M7 4v16", "M17 4v16", "M3 12h4", "M17 12h4"), ...removed("M7 12h10")]);

/** Sketch fillet: a sharp corner rounded off. */
export const SketchFillet: CadIcon = /* @__PURE__ */ createCadIcon("sk-fillet", [...base("M4 21v-9", "M12 4h8"), accent("M4 12a8 8 0 0 1 8-8"), ...removed("M4 12V4h8")]);

/** Sketch chamfer: a sharp corner cut off by a straight bevel. */
export const SketchChamfer: CadIcon = /* @__PURE__ */ createCadIcon("sk-chamfer", [...base("M4 21v-9", "M12 4h8"), accent("M4 12L12 4"), ...removed("M4 12V4h8")]);

/** Sketch mirror: curves copied across a dashed line. */
export const SketchMirror: CadIcon = /* @__PURE__ */ createCadIcon("sk-mirror", [...hidden("M12 3v18"), ...base("M8.5 5.5L3.5 12l5 6.5"), accent("M15.5 5.5l5 6.5-5 6.5")]);

/** Project: model edges dropped onto the sketch plane. */
export const SketchProject: CadIcon = /* @__PURE__ */ createCadIcon("sk-project", [
  ...base(rect(3, 16, 18, 5, 0.5), "M7 5h10v8H7z"),
  accent("M12 13V8", arrowHead(12, 16, 0, 1, 2.5)),
]);

/** Construction: a dashed helper line that makes no profile. */
export const SketchConstruction: CadIcon = /* @__PURE__ */ createCadIcon("sk-construction", [...hidden("M6.2 17.8L17.8 6.2"), ...base(circle(4.5, 19.5, 2), circle(19.5, 4.5, 2))]);

/** Constraints: two entities tied by a relation. */
export const SketchConstraints: CadIcon = /* @__PURE__ */ createCadIcon("sk-constraints", [...base(rect(3, 3, 8, 8, 1), circle(17, 17, 4)), accent("M10 10l4.2 4.2")]);

/** Constraint symbols on or off: badges over a line. */
export const SketchGlyphs: CadIcon = /* @__PURE__ */ createCadIcon("sk-glyphs", [...base("M3 19h18"), added(rect(4, 6, 6.5, 7.5, 1.5), rect(13.5, 6, 6.5, 7.5, 1.5))]);

/** Typed values: a measure being typed. */
export const SketchTypeValue: CadIcon = /* @__PURE__ */ createCadIcon("sk-type-value", [...base(rect(3, 7, 18, 10, 2)), accent("M7 10v4", "M10.5 10v4h2.5")]);

/** Close the profile: an open outline, its missing side drawn in. */
export const SketchCloseProfile: CadIcon = /* @__PURE__ */ createCadIcon("sk-close-profile", [...base("M5 18V6h14v12"), accent("M5 18h14")]);
