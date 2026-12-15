/**
 * Glyphs of the sketch tools added on feat/sketch-depth, on the CAD grid of
 * createCadIcon, by the rules of icons/advanced.ts: what a tool creates in
 * the accent, what it starts from in the neutral stroke, construction
 * dashed. Each is an original drawing that means one tool.
 */
import { accent, added, arc, base, circle, createCadIcon, hidden, poly, rect, removed, type CadIcon } from "../../../ui/icons/createCadIcon";

/** 2-point circle: a circle with its diameter's two ends. */
export const SketchCircle2Point: CadIcon = /* @__PURE__ */ createCadIcon("sk-circle-2pt", [
  added(circle(12, 12, 8)),
  ...hidden("M4 12h16"),
  ...base(circle(4, 12, 1.5), circle(20, 12, 1.5)),
]);

/** 3-point circle: a circle through three points. */
export const SketchCircle3Point: CadIcon = /* @__PURE__ */ createCadIcon("sk-circle-3pt", [
  added(circle(12, 12, 8)),
  ...base(circle(4.5, 9, 1.5), circle(16, 19, 1.5), circle(17.5, 6, 1.5)),
]);

/** Tangent circle: a circle touching two lines and a third. */
export const SketchCircleTangent: CadIcon = /* @__PURE__ */ createCadIcon("sk-circle-tangent", [
  ...base("M3 20.5h18", "M3.5 3v18", "M3 4.5l18 9"),
  added(circle(9, 14.5, 5.5)),
]);

/** Tangent line: a line touching two circles. */
export const SketchTangentLine: CadIcon = /* @__PURE__ */ createCadIcon("sk-tangent-line", [
  ...base(circle(7, 14, 4), circle(17, 14, 4)),
  added("M3.5 10h17"),
]);

/** Rounded rectangle: an outline with round corners. */
export const SketchRoundedRectangle: CadIcon = /* @__PURE__ */ createCadIcon("sk-rounded-rectangle", [
  added(rect(3.5, 6, 17, 12, 3.5)),
]);

/** Edge-centre rectangle: a rectangle placed by the middle of its bottom edge. */
export const SketchEdgeCenterRectangle: CadIcon = /* @__PURE__ */ createCadIcon("sk-edge-center-rectangle", [
  added(rect(3.5, 6, 17, 12, 0.5)),
  ...base(circle(12, 18, 1.75), circle(20.5, 18, 1.5)),
]);

/** Centre-point slot: a slot placed by its middle. */
export const SketchSlotCenter: CadIcon = /* @__PURE__ */ createCadIcon("sk-slot-center", [
  added("M7.5 7.5h9a4.5 4.5 0 0 1 0 9h-9a4.5 4.5 0 0 1 0-9z"),
  ...hidden("M7.5 12h9"),
  ...base(circle(12, 12, 1.5), circle(16.5, 12, 1.25)),
]);

/** 3-point arc slot: a bent slot through three points. */
export const SketchSlotArc3: CadIcon = /* @__PURE__ */ createCadIcon("sk-slot-arc3", [
  added("M4 17a9 9 0 0 1 16 0", "M7.5 17a5.5 5.5 0 0 1 9 0"),
  ...base(circle(5.75, 17, 1.25), circle(12, 9.75, 1.25), circle(18.25, 17, 1.25)),
]);

/** Polygon by edge: a hexagon grown from its bottom edge. */
export const SketchPolygonEdge: CadIcon = /* @__PURE__ */ createCadIcon("sk-polygon-edge", [
  added(poly([[8, 19.5], [16, 19.5], [20, 12.5], [16, 5.5], [8, 5.5], [4, 12.5]], true)),
  ...base(circle(8, 19.5, 1.5), circle(16, 19.5, 1.5)),
]);

/** Conic: a curve between two tangent lines meeting at the apex. */
export const SketchConic: CadIcon = /* @__PURE__ */ createCadIcon("sk-conic", [
  ...hidden("M3.5 19.5L12 4.5L20.5 19.5"),
  accent("M3.5 19.5Q12 4.5 20.5 19.5"),
  ...base(circle(12, 4.5, 1.25)),
]);

/** Insert curve: an airfoil and a wave, the generated curves. */
export const SketchInsertCurve: CadIcon = /* @__PURE__ */ createCadIcon("sk-insert-curve", [
  accent("M3 12c3-4.5 9-4.5 18 0c-9 2-15 2-18 0z"),
  ...base("M3 19c2-2.5 4-2.5 6 0s4 2.5 6 0s4-2.5 6 0"),
]);

/** Intersect: two lines cut back to their corner. */
export const SketchIntersect: CadIcon = /* @__PURE__ */ createCadIcon("sk-intersect", [
  added("M4 19.5h11.5V5"),
  removed("M15.5 19.5h5", "M15.5 5v-2"),
  ...base(circle(15.5, 19.5, 1.5)),
]);

/** Point divide: a line with equally spaced points. */
export const SketchDivide: CadIcon = /* @__PURE__ */ createCadIcon("sk-divide", [
  ...base("M3 12h18"),
  added(circle(7.5, 12, 1.5), circle(12, 12, 1.5), circle(16.5, 12, 1.5)),
]);

/** Break offset: a copy cut loose from its original. */
export const SketchBreakOffset: CadIcon = /* @__PURE__ */ createCadIcon("sk-break-offset", [
  ...base(rect(3, 8, 11, 11, 1)),
  added("M10 4h11v11"),
  removed("M13 9l3-3", "M16 9l-3-3"),
]);

/** Spline point: a curve gaining a point. */
export const SketchSplinePoint: CadIcon = /* @__PURE__ */ createCadIcon("sk-spline-point", [
  ...base("M3 17c4-12 9 6 18-9"),
  added(circle(11.5, 11.5, 2)),
]);

/** Reverse spline: a curve with its direction turned. */
export const SketchReverseSpline: CadIcon = /* @__PURE__ */ createCadIcon("sk-reverse-spline", [
  ...base("M3 17c4-12 9 6 18-9"),
  accent("M4 9l-1 4 4-1", arc(6, 12, 3, 200, 300)),
]);

/** Transform: a shape moved and turned. */
export const SketchTransform: CadIcon = /* @__PURE__ */ createCadIcon("sk-transform", [
  ...hidden(rect(3, 11, 9, 9, 0.5)),
  added(poly([[11, 9], [17.5, 3.5], [21, 9.5], [14.5, 15]], true)),
]);

/** Loose ends: an open profile with its gap marked. */
export const SketchLooseEnds: CadIcon = /* @__PURE__ */ createCadIcon("sk-loose-ends", [
  ...base("M14 4H4v16h16V10"),
  accent(circle(14, 4, 2), circle(20, 10, 2)),
]);

/** Auto-constrain: a corner and a level line with constraint marks. */
export const SketchAutoConstrain: CadIcon = /* @__PURE__ */ createCadIcon("sk-auto-constrain", [
  ...base("M3.5 20.5h12", "M3.5 20.5V8"),
  accent(rect(2, 19, 3, 3, 0.2), "M16.5 6l2 2 3.5-4"),
]);

/** Midpoint line: a line drawn out both ways from the point at its middle. */
export const SketchLineMid: CadIcon = /* @__PURE__ */ createCadIcon("sk-line-mid", [
  added("M3.5 18.5L20.5 5.5"),
  ...base(circle(12, 12, 2)),
]);

/** Pierce: a curve passing through the sketch plane, a point where it crosses. */
export const SketchPierce: CadIcon = /* @__PURE__ */ createCadIcon("sk-pierce", [
  ...base("M3 14l6-4h12l-6 4z", "M12 3c2 4-2 6 0 9", "M12 15c2 3 0 5 1 6"),
  added(circle(12, 12, 1.75)),
]);
