/**
 * The advanced sketch tools (S3b): their ids, toolbar entries, shortcuts and
 * hints. tools.ts appends them to TOOLS, so each one gets its C4 command,
 * palette entry and shortcut the way the basic tools do.
 *
 * Shortcuts: free letters for the main tools, Alt for a variant of a basic
 * tool (Alt+R the centre rectangle, Alt+A the 3-point arc). Shift+letter is
 * left alone: it arms the same tool with Caps Lock on, and the Component's
 * catalogue uses it (Shift+E extrude).
 */
import type { IconComponent } from "../../../ui/icons/types";
import {
  Sketch3PointArc, Sketch3PointRectangle, SketchArcSlot, SketchCenterRectangle, SketchCircularPattern, SketchExtend, SketchLinearPattern, SketchOffset,
  SketchEllipse, SketchEllipticalArc, SketchPolygon, SketchSlot, SketchSlotOverall, SketchSpline, SketchSplit, SketchTangentArc,
} from "../icons/advanced";
import {
  SketchAutoConstrain, SketchBreakOffset, SketchCircle2Point, SketchCircle3Point, SketchCircleTangent, SketchConic, SketchDivide, SketchEdgeCenterRectangle, SketchInsertCurve, SketchIntersect,
  SketchLineMid, SketchLooseEnds, SketchPolygonEdge, SketchReverseSpline, SketchRoundedRectangle, SketchSlotArc3, SketchSlotCenter, SketchSplinePoint, SketchTangentLine, SketchTransform,
} from "../icons/depth";

export type AdvancedTool =
  | "rect-center"
  | "rect-3pt"
  | "arc-3pt"
  | "arc-tangent"
  | "slot"
  | "slot-overall"
  | "slot-arc"
  | "polygon"
  | "offset"
  | "extend"
  | "split"
  | "pattern-linear"
  | "pattern-circular"
  | "ellipse"
  | "arc-ellipse"
  | "spline"
  // feat/sketch-depth
  | "circle-2pt"
  | "circle-3pt"
  | "circle-tangent"
  | "line-tangent"
  | "arc-circle"
  | "rect-rounded"
  | "rect-edge"
  | "slot-center"
  | "slot-arc3"
  | "polygon-edge"
  | "conic"
  | "insert-curve"
  | "intersect"
  | "divide"
  | "break-offset"
  | "spline-point"
  | "spline-reverse"
  | "transform"
  | "loose-ends"
  | "auto-constrain"
  // m1/sketchpat
  | "line-mid";

/** Same shape as tools.ts's ToolDef (kept structural so tools.ts can import this file without a cycle). */
export interface AdvancedToolDef {
  id: AdvancedTool;
  label: string;
  icon: IconComponent;
  shortcut: string;
  description: string;
  hint: string;
}

export const ADVANCED_TOOLS: readonly AdvancedToolDef[] = [
  { id: "rect-center", label: "Centre rectangle", icon: SketchCenterRectangle, shortcut: "Alt+R", description: "Draw a rectangle from its centre and a corner", hint: "Centre rectangle: click the centre, or type the width" },
  { id: "rect-3pt", label: "3-point rectangle", icon: Sketch3PointRectangle, shortcut: "Alt+Digit3", description: "Draw a rectangle at any angle: one edge, then its width", hint: "3-point rectangle: click the first corner" },
  { id: "arc-3pt", label: "3-point arc", icon: Sketch3PointArc, shortcut: "Alt+A", description: "Draw an arc through its start, its end and a point on it", hint: "3-point arc: click the start point" },
  { id: "arc-tangent", label: "Tangent arc", icon: SketchTangentArc, shortcut: "J", description: "Draw an arc that continues the end of a line or arc without a kink", hint: "Tangent arc: click the end of a line or arc" },
  { id: "slot", label: "Slot", icon: SketchSlot, shortcut: "K", description: "Draw a straight slot from its two centres and its width", hint: "Slot: click the first centre" },
  { id: "slot-overall", label: "Overall slot", icon: SketchSlotOverall, shortcut: "Alt+O", description: "Draw a straight slot from its two ends and its width, dimensioned end to end", hint: "Overall slot: click the first end" },
  { id: "slot-arc", label: "Arc slot", icon: SketchArcSlot, shortcut: "Alt+K", description: "Draw a slot bent round a centre, from the centre, the two ends and the width", hint: "Arc slot: click the centre of the arc" },
  { id: "ellipse", label: "Ellipse", icon: SketchEllipse, shortcut: "Alt+C", description: "Draw an ellipse from its centre, the end of its major axis and its width", hint: "Ellipse: click the centre" },
  { id: "arc-ellipse", label: "Elliptical arc", icon: SketchEllipticalArc, shortcut: "Alt+E", description: "Draw part of an ellipse: its centre, major axis, then the start and end of the arc", hint: "Elliptical arc: click the centre" },
  { id: "spline", label: "Spline", icon: SketchSpline, shortcut: "Y", description: "Draw a smooth curve through the points you click, or shaped by them as control points", hint: "Spline: click the first point" },
  { id: "polygon", label: "Polygon", icon: SketchPolygon, shortcut: "G", description: "Draw a regular polygon from its centre and a corner or the middle of a side", hint: "Polygon: click the centre" },
  { id: "offset", label: "Offset", icon: SketchOffset, shortcut: "Shift+O", description: "Copy a chain of lines and arcs, a circle, an ellipse or a spline at a distance; lines, arcs and circles stay tied to it by a dimension", hint: "Offset: click a curve (or select a chain first)" },
  { id: "extend", label: "Extend", icon: SketchExtend, shortcut: "X", description: "Run a line, an arc, an elliptical arc or an open spline on to the next curve it meets", hint: "Extend: click near the end of a curve" },
  { id: "split", label: "Split", icon: SketchSplit, shortcut: "B", description: "Split a line or arc in two at a point, keeping its constraints", hint: "Split: click a line or arc where it should break" },
  { id: "pattern-linear", label: "Linear pattern", icon: SketchLinearPattern, shortcut: "I", description: "Copy entities in a row or a grid, spaced by a dimension; the copies follow the originals", hint: "Linear pattern: click the entities to copy, then press Enter" },
  { id: "pattern-circular", label: "Circular pattern", icon: SketchCircularPattern, shortcut: "Alt+I", description: "Copy entities round a centre point, evenly spaced; the copies follow the originals", hint: "Circular pattern: click the entities to copy, then press Enter" },
  // feat/sketch-depth: more ways to draw, and more ways to change what is drawn.
  { id: "circle-2pt", label: "2-point circle", icon: SketchCircle2Point, shortcut: "Alt+Digit2", description: "Draw a circle from the two ends of a diameter", hint: "2-point circle: click one end of the diameter" },
  { id: "circle-3pt", label: "3-point circle", icon: SketchCircle3Point, shortcut: "Alt+H", description: "Draw a circle through three points", hint: "3-point circle: click the first point on it" },
  { id: "circle-tangent", label: "Tangent circle", icon: SketchCircleTangent, shortcut: "Alt+T", description: "Draw a circle tangent to two curves (its radius from the pointer or typed) or to three", hint: "Tangent circle: click the first line, circle or arc" },
  { id: "line-tangent", label: "Tangent line", icon: SketchTangentLine, shortcut: "Alt+N", description: "Draw a line tangent to two circles or arcs, or from a point to a circle, where you click them; no tangent points to work out", hint: "Tangent line: click a circle or arc near where the line should touch it" },
  { id: "arc-circle", label: "Arc to circle", icon: SketchTangentArc, shortcut: "W", description: "Draw an arc from a point that meets a circle or arc tangentially: where you point, or with a typed radius", hint: "Arc to circle: click the point the arc starts from" },
  { id: "rect-rounded", label: "Rounded rectangle", icon: SketchRoundedRectangle, shortcut: "Alt+Z", description: "Draw a rectangle with round corners of one radius, a dimension", hint: "Rounded rectangle: click the first corner, or type the width" },
  { id: "rect-edge", label: "Edge-centre rectangle", icon: SketchEdgeCenterRectangle, shortcut: "Alt+M", description: "Draw a rectangle from the middle of one edge, the end of that edge, then its width", hint: "Edge-centre rectangle: click the middle of the first edge" },
  { id: "slot-center", label: "Centre-point slot", icon: SketchSlotCenter, shortcut: "Alt+S", description: "Draw a straight slot from its centre, the centre of one end, then its width", hint: "Centre-point slot: click the centre of the slot" },
  { id: "slot-arc3", label: "3-point arc slot", icon: SketchSlotArc3, shortcut: "Alt+J", description: "Draw a slot bent along the arc through three points, then its width", hint: "3-point arc slot: click the start" },
  { id: "polygon-edge", label: "Polygon by edge", icon: SketchPolygonEdge, shortcut: "Alt+G", description: "Draw a regular polygon from one of its edges, on the side of the pointer", hint: "Polygon by edge: click the start of an edge" },
  { id: "conic", label: "Conic", icon: SketchConic, shortcut: "Alt+D", description: "Draw a conic between two points, its end tangents meeting at an apex; Rho sets how full it is", hint: "Conic: click the start" },
  { id: "insert-curve", label: "Insert curve", icon: SketchInsertCurve, shortcut: "Alt+V", description: "Insert an airfoil, an equation curve, text, an SVG drawing or the section of the model at this plane", hint: "Insert curve: choose what to insert in the panel" },
  { id: "intersect", label: "Intersect", icon: SketchIntersect, shortcut: "Alt+X", description: "Cut or extend two lines or arcs to where they meet, keeping the side of each you click", hint: "Intersect: click the first curve on the side to keep" },
  { id: "divide", label: "Point divide", icon: SketchDivide, shortcut: "Alt+P", description: "Divide a curve into equal pieces with points that stay equally spaced", hint: "Point divide: click a curve" },
  { id: "break-offset", label: "Break offset", icon: SketchBreakOffset, shortcut: "Alt+B", description: "Detach an offset copy from its original so it no longer follows it", hint: "Break offset: click an offset copy" },
  { id: "spline-point", label: "Spline point", icon: SketchSplinePoint, shortcut: "Alt+Y", description: "Add a point to a spline where you click on it, or click one of its points to remove it", hint: "Spline point: click a spline to add a point, or one of its points to remove it" },
  { id: "spline-reverse", label: "Reverse spline", icon: SketchReverseSpline, shortcut: "Alt+W", description: "Run a spline the other way: same curve, start and end swapped", hint: "Reverse spline: click a spline" },
  { id: "transform", label: "Move, rotate, scale", icon: SketchTransform, shortcut: "Alt+Q", description: "Move, rotate or scale the selection by typed values; pins move with it", hint: "Move, rotate, scale: select geometry, then set the values in the panel" },
  { id: "loose-ends", label: "Loose ends", icon: SketchLooseEnds, shortcut: "Alt+L", description: "Show the open ends of the profile and tie the ones closer than a tolerance", hint: "Loose ends: the open ends are marked; set a tolerance and tie them" },
  { id: "auto-constrain", label: "Auto-constrain", icon: SketchAutoConstrain, shortcut: "Alt+U", description: "Add the constraints the drawing shows but does not hold: coincident ends, level and upright lines, tangent joints", hint: "Auto-constrain: each constraint is tried with the solver and kept only if it fits" },
  { id: "line-mid", label: "Midpoint line", icon: SketchLineMid, shortcut: "Alt+F", description: "Draw a line from its middle out to one end; the first click stays its midpoint", hint: "Midpoint line: click the middle of the line" },
];

/** The click-by-click drawing tools: they snap, show a rubber band and take typed values like Line and Rectangle. */
export const ADVANCED_DRAWING: readonly AdvancedTool[] = ["rect-center", "rect-3pt", "arc-3pt", "arc-tangent", "slot", "slot-overall", "slot-arc", "polygon", "ellipse", "arc-ellipse", "spline", "circle-2pt", "circle-3pt", "rect-rounded", "rect-edge", "slot-center", "slot-arc3", "polygon-edge", "conic", "line-mid"];

/** The feat/sketch-depth tools with their own gesture or panel (useSketchDepth.tsx), not a run of clicks. */
export const DEPTH_TOOLS: readonly AdvancedTool[] = ["circle-tangent", "line-tangent", "arc-circle", "insert-curve", "intersect", "divide", "break-offset", "spline-point", "spline-reverse", "transform", "loose-ends", "auto-constrain"];

export const isAdvancedTool = (t: string): t is AdvancedTool => ADVANCED_TOOLS.some((d) => d.id === t);
