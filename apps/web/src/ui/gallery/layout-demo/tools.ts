/**
 * Shared demo data for the layout gallery sections: a Component toolbar
 * shaped like plan W2 (about 30 tools in 8 groups) drawn with the core CAD
 * glyphs, and the sketch toolbar of W3. Sketch tools are S3's glyph set
 * (src/partstudio/sketch/icons/); Lucide stands in for those here, and for
 * the curve pattern, which has no core glyph.
 */
import { ArrowDownToLine, CircleDot, Circle, LocateFixed, MirrorRectangular, MousePointer2, Pill, RectangleHorizontal, RulerDimensionLine, Scissors, Slash, Spline, SplinePointer, SquareDashed, SquareRoundCorner } from "lucide-react";
import type { DisabledProps } from "../../components/inactive";
import type { ToolbarGroup } from "../../components/Toolbar";
import {
  BooleanIntersect,
  BooleanSubtract,
  BooleanUnion,
  BoundarySurface,
  Chamfer,
  CircularPattern,
  CosmeticThread,
  CustomFeature,
  Draft,
  EdgeFlange,
  Extrude,
  ExtrudeCut,
  Fillet,
  Hem,
  Hole,
  LinearPattern,
  Loft,
  MateConnector,
  Mirror,
  OpenScadFeature,
  ReferenceAxis,
  ReferencePlane,
  ReferencePoint,
  Revolve,
  SheetMetalBase,
  ShellBody,
  Sketch,
  SplitBody,
  SurfaceExtrude,
  Sweep,
  Thicken,
  Transform,
} from "../../icons/cad/core";

const LOCAL_ONLY = "Requires a Thrivima server";

/** The Component row of W2. `log` receives the label of every tool run. */
export function partStudioGroups(log: (what: string) => void, opts: { local?: boolean } = {}): ToolbarGroup[] {
  const run = (what: string) => () => log(what);
  const server: DisabledProps = opts.local ? { disabled: true, disabledReason: LOCAL_ONLY } : {};
  return [
    {
      id: "sketch",
      label: "Sketch",
      items: [{ id: "sketch", label: "Sketch", icon: Sketch, shortcut: "Shift+S", priority: 1, keepLabel: true, description: "Draw a profile on a plane or face", onClick: run("Sketch") }],
    },
    {
      id: "create",
      label: "Create",
      items: [
        {
          id: "extrude",
          label: "Extrude",
          icon: Extrude,
          shortcut: "Shift+E",
          priority: 1,
          kind: "split",
          description: "Add or remove material along a direction",
          onClick: run("Extrude"),
          items: [
            { id: "extrude", label: "Extrude", icon: Extrude, shortcut: "Shift+E", onSelect: run("Extrude") },
            { id: "extrude-cut", label: "Extrude cut", icon: ExtrudeCut, onSelect: run("Extrude cut") },
          ],
        },
        { id: "revolve", label: "Revolve", icon: Revolve, priority: 1, description: "Spin a profile around an axis", onClick: run("Revolve") },
        { id: "sweep", label: "Sweep", icon: Sweep, shortcut: "Shift+W", priority: 2, onClick: run("Sweep"), ...server },
        { id: "loft", label: "Loft", icon: Loft, priority: 3, onClick: run("Loft"), ...server },
        { id: "thicken", label: "Thicken", icon: Thicken, priority: 3, onClick: run("Thicken"), ...server },
      ],
    },
    {
      id: "detail",
      label: "Detail",
      items: [
        { id: "fillet", label: "Fillet", icon: Fillet, shortcut: "Shift+F", priority: 1, description: "Round edges with a radius", onClick: run("Fillet") },
        { id: "chamfer", label: "Chamfer", icon: Chamfer, priority: 1, onClick: run("Chamfer") },
        { id: "shell", label: "Shell", icon: ShellBody, priority: 2, onClick: run("Shell"), ...server },
        { id: "draft", label: "Draft", icon: Draft, priority: 3, onClick: run("Draft"), ...server },
        { id: "hole", label: "Hole", icon: Hole, shortcut: "Shift+H", priority: 1, description: "Drilled, counterbored or countersunk holes", onClick: run("Hole") },
        { id: "thread", label: "Cosmetic thread", icon: CosmeticThread, priority: 4, onClick: run("Cosmetic thread"), ...server },
      ],
    },
    {
      id: "pattern",
      label: "Pattern",
      items: [
        {
          id: "pattern",
          label: "Linear pattern",
          icon: LinearPattern,
          priority: 2,
          kind: "split",
          menuLabel: "Pattern options",
          onClick: run("Linear pattern"),
          items: [
            { id: "pattern", label: "Linear pattern", icon: LinearPattern, onSelect: run("Linear pattern") },
            { id: "circular-pattern", label: "Circular pattern", icon: CircularPattern, onSelect: run("Circular pattern") },
            { id: "curve-pattern", label: "Curve pattern", icon: SplinePointer, onSelect: run("Curve pattern") },
          ],
        },
        { id: "mirror", label: "Mirror", icon: Mirror, priority: 2, onClick: run("Mirror") },
      ],
    },
    {
      id: "body",
      label: "Body",
      priority: 3,
      items: [
        {
          id: "boolean",
          label: "Boolean",
          icon: BooleanUnion,
          kind: "menu",
          items: [
            { label: "Union", icon: BooleanUnion, onSelect: run("Union") },
            { label: "Subtract", icon: BooleanSubtract, onSelect: run("Subtract") },
            { label: "Intersect", icon: BooleanIntersect, onSelect: run("Intersect") },
          ],
        },
        { id: "split", label: "Split", icon: SplitBody, onClick: run("Split"), ...server },
        { id: "transform", label: "Transform", icon: Transform, onClick: run("Transform") },
      ],
    },
    {
      id: "reference",
      label: "Reference",
      priority: 3,
      items: [
        {
          id: "plane",
          label: "Plane",
          icon: ReferencePlane,
          kind: "split",
          menuLabel: "Reference geometry options",
          onClick: run("Plane"),
          items: [
            { id: "plane", label: "Plane", icon: ReferencePlane, onSelect: run("Plane") },
            { id: "axis", label: "Axis", icon: ReferenceAxis, onSelect: run("Axis") },
            { id: "point", label: "Point", icon: ReferencePoint, onSelect: run("Point") },
            { id: "mate-connector", label: "Connector", icon: MateConnector, onSelect: run("Connector") },
          ],
        },
      ],
    },
    {
      id: "sheet",
      label: "Sheet metal",
      priority: 4,
      items: [
        {
          id: "sheet-metal",
          label: "Sheet metal",
          icon: SheetMetalBase,
          kind: "menu",
          items: [
            { label: "Sheet-metal base", icon: SheetMetalBase, onSelect: run("Sheet-metal base"), ...server },
            { label: "Edge flange", icon: EdgeFlange, onSelect: run("Edge flange"), ...server },
            { label: "Hem", icon: Hem, onSelect: run("Hem"), ...server },
          ],
        },
        {
          id: "surface",
          label: "Surface",
          icon: SurfaceExtrude,
          kind: "menu",
          items: [
            { label: "Extrude surface", icon: SurfaceExtrude, onSelect: run("Extrude surface") },
            { label: "Boundary surface", icon: BoundarySurface, onSelect: run("Boundary surface"), ...server },
          ],
        },
      ],
    },
    {
      id: "code",
      label: "Code",
      priority: 4,
      items: [
        {
          id: "code",
          label: "OpenSCAD",
          icon: OpenScadFeature,
          kind: "split",
          menuLabel: "Code feature options",
          onClick: run("OpenSCAD"),
          items: [
            { id: "code", label: "OpenSCAD", icon: OpenScadFeature, onSelect: run("OpenSCAD") },
            { id: "custom-feature", label: "Custom feature", icon: CustomFeature, onSelect: run("Custom feature") },
          ],
        },
      ],
    },
  ];
}

/** The sketch row of W3: Select pinned at the start, Finish and Cancel at the end. */
export function sketchGroups(log: (what: string) => void, state: { construction: boolean; toggleConstruction: () => void }): ToolbarGroup[] {
  const run = (what: string) => () => log(what);
  return [
    {
      id: "draw",
      label: "Draw",
      items: [
        { id: "line", label: "Line", icon: Slash, shortcut: "L", priority: 1, onClick: run("Line") },
        {
          id: "rect",
          label: "Corner rectangle",
          icon: RectangleHorizontal,
          shortcut: "R",
          priority: 1,
          kind: "split",
          menuLabel: "Rectangle options",
          onClick: run("Corner rectangle"),
          items: [
            { id: "rect", label: "Corner rectangle", icon: RectangleHorizontal, shortcut: "R", onSelect: run("Corner rectangle") },
            { id: "rect-center", label: "Centre rectangle", icon: RectangleHorizontal, onSelect: run("Centre rectangle") },
          ],
        },
        {
          id: "circle",
          label: "Circle",
          icon: Circle,
          shortcut: "C",
          priority: 1,
          kind: "split",
          menuLabel: "Circle options",
          onClick: run("Circle"),
          items: [
            { id: "circle", label: "Circle", icon: Circle, shortcut: "C", onSelect: run("Circle") },
            { id: "circle-3pt", label: "3-point circle", icon: Circle, onSelect: run("3-point circle") },
          ],
        },
        { id: "arc", label: "Arc", icon: Spline, shortcut: "A", priority: 1, onClick: run("Arc") },
        { id: "point", label: "Point", icon: CircleDot, shortcut: "P", priority: 2, onClick: run("Point") },
        { id: "slot", label: "Slot", icon: Pill, priority: 3, onClick: run("Slot") },
      ],
    },
    {
      id: "modify",
      label: "Modify",
      items: [
        { id: "trim", label: "Trim", icon: Scissors, shortcut: "T", priority: 1, onClick: run("Trim") },
        { id: "sk-fillet", label: "Sketch fillet", icon: SquareRoundCorner, shortcut: "Shift+F", priority: 2, onClick: run("Sketch fillet") },
        { id: "sk-mirror", label: "Mirror", icon: MirrorRectangular, priority: 3, onClick: run("Sketch mirror") },
        {
          id: "construction",
          label: "Construction",
          icon: SquareDashed,
          shortcut: "Q",
          priority: 2,
          pressed: state.construction,
          onClick: state.toggleConstruction,
        },
        { id: "use", label: "Use", icon: ArrowDownToLine, shortcut: "U", priority: 3, description: "Project model edges into the sketch", onClick: run("Use") },
      ],
    },
    {
      id: "constrain",
      label: "Constrain",
      items: [
        { id: "dimension", label: "Dimension", icon: RulerDimensionLine, shortcut: "D", priority: 1, onClick: run("Dimension") },
        {
          id: "constraints",
          label: "Constraints",
          icon: LocateFixed,
          priority: 2,
          kind: "menu",
          items: [
            { label: "Coincident", onSelect: run("Coincident") },
            { label: "Horizontal", shortcut: "H", onSelect: run("Horizontal") },
            { label: "Vertical", shortcut: "V", onSelect: run("Vertical") },
            { label: "Parallel", onSelect: run("Parallel") },
            { label: "Perpendicular", onSelect: run("Perpendicular") },
            { label: "Tangent", onSelect: run("Tangent") },
            { label: "Equal", onSelect: run("Equal") },
            { kind: "separator" },
            { label: "Fix", onSelect: run("Fix") },
          ],
        },
      ],
    },
  ];
}

export { MousePointer2 as SelectIcon };
