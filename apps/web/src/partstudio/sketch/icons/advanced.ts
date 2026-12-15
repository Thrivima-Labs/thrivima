/**
 * Glyphs of the advanced sketch tools (S3b, plan section 2.4's S3 set), on
 * the CAD grid of createCadIcon. Same rules as icons/tools.ts: what a tool
 * creates is drawn in the accent, what it starts from in the neutral stroke,
 * construction dashed. Each is an original drawing that means one tool.
 */
import { accent, added, arc, arrowHead, base, circle, createCadIcon, ellipse, hidden, poly, rect, removed, type CadIcon } from "../../../ui/icons/createCadIcon";

/** Centre rectangle: an outline about its centre, with a dashed diagonal. */
export const SketchCenterRectangle: CadIcon = /* @__PURE__ */ createCadIcon("sk-center-rectangle", [
  added(rect(3.5, 6, 17, 12, 0.5)),
  ...hidden("M3.5 18L20.5 6"),
  ...base(circle(12, 12, 1.75)),
]);

/** 3-point rectangle: a turned outline from an edge and its width. */
export const Sketch3PointRectangle: CadIcon = /* @__PURE__ */ createCadIcon("sk-3point-rectangle", [
  added(poly([[3.5, 15], [13, 4.5], [20.5, 11.5], [11, 21]], true)),
  ...base(circle(3.5, 15, 1.5), circle(13, 4.5, 1.5), circle(20.5, 11.5, 1.5)),
]);

/** 3-point arc: a curve through its start, a point on it and its end. */
export const Sketch3PointArc: CadIcon = /* @__PURE__ */ createCadIcon("sk-3point-arc", [
  accent(arc(12, 19, 8.5, 180, 360)),
  ...base(circle(3.5, 19, 1.5), circle(12, 10.5, 1.5), circle(20.5, 19, 1.5)),
]);

/** Tangent arc: a curve that leaves the end of a line without a kink. */
export const SketchTangentArc: CadIcon = /* @__PURE__ */ createCadIcon("sk-tangent-arc", [
  ...base("M3 19.5h9", circle(12, 19.5, 1.5)),
  accent("M13.5 19.5a7 7 0 0 0 7-7v-3"),
  ...hidden("M12 18V12.5"),
]);

/** Slot: two half circles joined by straight sides, about a dashed centre line. */
export const SketchSlot: CadIcon = /* @__PURE__ */ createCadIcon("sk-slot", [
  added("M7.5 7.5h9a4.5 4.5 0 0 1 0 9h-9a4.5 4.5 0 0 1 0-9z"),
  ...hidden("M7.5 12h9"),
  ...base(circle(7.5, 12, 1.25), circle(16.5, 12, 1.25)),
]);

/** Overall slot: a slot measured end to end. */
export const SketchSlotOverall: CadIcon = /* @__PURE__ */ createCadIcon("sk-slot-overall", [
  added("M7.5 9h9a3 3 0 0 1 0 6h-9a3 3 0 0 1 0-6z"),
  ...base("M4.5 5v3", "M19.5 5v3"),
  accent("M6 6.5h12", arrowHead(6, 6.5, -1, 0, 2.25), arrowHead(18, 6.5, 1, 0, 2.25)),
  ...base(circle(4.5, 18.5, 1.25), circle(19.5, 18.5, 1.25)),
]);

/** Arc slot: a slot bent round a centre. */
export const SketchArcSlot: CadIcon = /* @__PURE__ */ createCadIcon("sk-arc-slot", [
  added("M4 17a8 8 0 0 1 16 0a2.5 2.5 0 0 1-5 0a3 3 0 0 0-6 0a2.5 2.5 0 0 1-5 0z"),
  ...base(circle(12, 17, 1.25)),
]);

/** Polygon: a hexagon in its dashed construction circle. */
export const SketchPolygon: CadIcon = /* @__PURE__ */ createCadIcon("sk-polygon", [
  ...hidden(circle(12, 12, 9.5)),
  added(poly([[12, 2.5], [20.2, 7.25], [20.2, 16.75], [12, 21.5], [3.8, 16.75], [3.8, 7.25]], true)),
  ...base(circle(12, 12, 1.5)),
]);

/** Offset: a curve and its copy at a distance. */
export const SketchOffset: CadIcon = /* @__PURE__ */ createCadIcon("sk-offset", [
  ...base("M3 20V10a6 6 0 0 1 6-6h12"),
  accent("M8 20v-9a2 2 0 0 1 2-2h11"),
]);

/** Extend: a line run on to the curve it meets. */
export const SketchExtend: CadIcon = /* @__PURE__ */ createCadIcon("sk-extend", [
  ...base("M19.5 3v18", "M3 12h7", circle(4, 12, 1.5)),
  accent("M10 12h8", arrowHead(18, 12, 1, 0, 2.75)),
]);

/** Split: one curve becomes two at a new point. */
export const SketchSplit: CadIcon = /* @__PURE__ */ createCadIcon("sk-split", [
  ...base("M3 17L9.5 13", "M14.5 10L21 6"),
  added(circle(12, 11.5, 2.5)),
  ...removed("M10.5 8.5l3 6"),
]);

/** Linear pattern: copies of a shape in a row, spaced along an arrow. */
export const SketchLinearPattern: CadIcon = /* @__PURE__ */ createCadIcon("sk-linear-pattern", [
  ...base(rect(2.5, 5, 5, 5, 0.5)),
  added(rect(9.5, 5, 5, 5, 0.5), rect(16.5, 5, 5, 5, 0.5)),
  accent("M3 17h17", arrowHead(20, 17, 1, 0, 2.75)),
]);

/** Circular pattern: copies of a shape round a centre. */
export const SketchCircularPattern: CadIcon = /* @__PURE__ */ createCadIcon("sk-circular-pattern", [
  ...hidden(circle(12, 12, 7)),
  ...base(circle(12, 5, 2.25)),
  added(circle(19, 12, 2.25), circle(12, 19, 2.25), circle(5, 12, 2.25)),
  ...base(circle(12, 12, 1)),
]);

/** Ellipse: a wide ellipse about its centre, its major axis dashed. */
export const SketchEllipse: CadIcon = /* @__PURE__ */ createCadIcon("sk-ellipse", [
  added(ellipse(12, 12, 9, 5.5)),
  ...hidden("M3 12h18"),
  ...base(circle(12, 12, 1.5)),
]);

/** Elliptical arc: the upper half of an ellipse, from end to end of its dashed major axis. */
export const SketchEllipticalArc: CadIcon = /* @__PURE__ */ createCadIcon("sk-elliptical-arc", [
  accent("M3.5 16a8.5 6.5 0 0 1 17 0"),
  ...hidden("M5.5 16h13"),
  ...base(circle(3.5, 16, 1.5), circle(20.5, 16, 1.5), circle(12, 16, 1.25)),
]);

/** Spline: a smooth S-curve through three points. */
export const SketchSpline: CadIcon = /* @__PURE__ */ createCadIcon("sk-spline", [
  accent("M3.5 18C5 9 9.5 6.5 12 12S19 15 20.5 6"),
  ...base(circle(3.5, 18, 1.5), circle(12, 12, 1.5), circle(20.5, 6, 1.5)),
]);
