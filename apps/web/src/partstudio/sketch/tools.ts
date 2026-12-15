/**
 * The sketch tools: one definition feeds the toolbar, the context menus, the
 * command palette and the C4 commands agents call (UX-A, UX-D).
 */
import { MousePointer2 } from "lucide-react";
import type { IconComponent } from "../../ui/icons/types";
import { SketchArc, SketchChamfer, SketchCircle, SketchDimension, SketchFillet, SketchLine, SketchPoint, SketchProject, SketchRectangle, SketchTrim } from "./icons/tools";
import { ADVANCED_DRAWING, ADVANCED_TOOLS, type AdvancedTool } from "./tools/defs";
import { SketchPierce } from "./icons/depth";

export type Tool = "select" | "line" | "rect" | "circle" | "arc" | "point" | "project" | "pierce" | "dimension" | "trim" | "fillet" | "chamfer" | AdvancedTool;

/** Tools that draw new geometry: they show a rubber band and take typed values. */
export const DRAWING_TOOLS: ReadonlySet<Tool> = new Set(["line", "rect", "circle", "arc", "point", ...ADVANCED_DRAWING]);

export interface ToolDef {
  id: Tool;
  label: string;
  icon: IconComponent;
  /** The key that arms it (plan section 2.6). */
  shortcut: string;
  /** One sentence for tooltips, the palette and agents. */
  description: string;
  /** The status line before the first click. */
  hint: string;
}

export const TOOLS: readonly ToolDef[] = [
  { id: "select", label: "Select", icon: MousePointer2, shortcut: "S", description: "Select, move and edit sketch geometry", hint: "Click to select · double-click a curve for its whole outline · drag across to box-select · drag a point to move it" },
  { id: "line", label: "Line", icon: SketchLine, shortcut: "L", description: "Draw a chain of straight lines", hint: "Line: click the start point, or type the length · Tab angle, X, Y · or type 60, 15 to start there (@dx, dy · r<angle)" },
  // Sized tools take their sizes first before any click (readout.ts SIZE_THEN_XY), so the hint names
  // that order: "type X, Y" here made 60 Tab 15 a Ø60 circle at X = 15 (QA THR-003).
  { id: "rect", label: "Rectangle", icon: SketchRectangle, shortcut: "R", description: "Draw a rectangle from two opposite corners", hint: "Rectangle: click the first corner, or type the width · Tab height, X, Y · or type 60, 15 to place the corner" },
  { id: "circle", label: "Circle", icon: SketchCircle, shortcut: "C", description: "Draw a circle from its centre and a point on it", hint: "Circle: click the centre, or type the diameter · Tab X, Y · or type 60, 15 to place the centre" },
  { id: "arc", label: "Arc", icon: SketchArc, shortcut: "A", description: "Draw an arc from its centre, start and end, counter-clockwise", hint: "Arc: click the centre, or type X, Y" },
  { id: "point", label: "Point", icon: SketchPoint, shortcut: "P", description: "Place a sketch point", hint: "Point: click to place a point, or type X, Y (@dx, dy · r<angle)" },
  { id: "project", label: "Project", icon: SketchProject, shortcut: "U", description: "Project edges, faces or bodies onto this sketch plane", hint: "Project: click a face, edge or part in the model" },
  { id: "pierce", label: "Pierce point", icon: SketchPierce, shortcut: "Alt+Digit4", description: "Place a point where a model edge or a 3D curve passes through this sketch plane; it follows the curve", hint: "Pierce point: click an edge or curve that crosses this plane" },
  { id: "dimension", label: "Dimension", icon: SketchDimension, shortcut: "D", description: "Dimension a line, circle, arc, two points or two lines", hint: "Dimension: click a line, circle, arc or point" },
  { id: "trim", label: "Trim", icon: SketchTrim, shortcut: "T", description: "Remove the piece of a curve (line, arc, circle, ellipse or spline) between its crossings", hint: "Trim: click a piece to remove it, or drag across pieces to trim them all" },
  { id: "fillet", label: "Fillet", icon: SketchFillet, shortcut: "Shift+F", description: "Round a corner, or join two curves (lines, arcs, circles) with an arc of the radius you type", hint: "Fillet: click a corner, or click two curves (lines, arcs or circles) on the sides to keep, to join them with a tangent arc" },
  // Fillet's sibling (2d-c-13): the book's "CH 3x3", "C5" and "5 x 45°" corners in one click and a typed value.
  // V as in bevel: Shift+C is Circle's Caps Lock alias (commands.ts), so it can't pair with Shift+F.
  { id: "chamfer", label: "Chamfer", icon: SketchChamfer, shortcut: "V", description: "Cut a corner of two lines off with a straight bevel: equal distances, two distances, or a distance and an angle", hint: "Chamfer: click a corner where two lines meet, or click the two lines" },
  // S3b's tools (tools/defs.ts), after the basic ones.
  ...ADVANCED_TOOLS,
];

export const toolDef = (t: Tool): ToolDef => TOOLS.find((d) => d.id === t)!;
