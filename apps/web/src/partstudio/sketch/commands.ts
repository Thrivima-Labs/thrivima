/**
 * Every sketch action as a C4 command (UX-D): one stable id, a label, an
 * icon, a one-sentence description and, where it takes arguments, their
 * description. The toolbar, the menus, the palette, the keyboard and AI
 * agents all reach the sketch through these. A tool command with arguments
 * draws directly ("sketch.tool.rect" with a corner, width and height), so an
 * agent needs no pointer. The tier-1 suggestions of suggest.ts ride on the
 * commands they name (`suggest`, UX-C), so the palette, the status bar's
 * Next step chip and agents see them too.
 */
import { Check, CircleHelp, CornerUpLeft, Crosshair, Focus, ListTree, Move, PencilLine, Redo2, Scan, SquareDashedMousePointer, Trash2, Undo2, X } from "lucide-react";
import type { Command, CommandContext, CommandParams, ParamSchema, Suggestion as CommandSuggestion } from "../../ui/commands";
import { CONSTRAINT_ORDER, type ConstraintOption } from "./constraints";
import type { Pt } from "./draw";
import { CONSTRAINT_NAMES, ConstraintIcons, type ConstraintKind } from "./icons/constraints";
import { SketchCloseProfile, SketchConstruction, SketchGlyphs, SketchMirror } from "./icons/tools";
import type { Suggestion } from "./suggest";
import { Measure } from "../icons";
import { TOOLS, type Tool } from "./tools";

/** Sketch commands always say what they do. */
export type SketchCommand = Command & { description: string };

export type Shape =
  | { kind: "line"; from: Pt; to: Pt; length?: number }
  | { kind: "rect"; corner: Pt; width: number; height: number }
  | { kind: "circle"; center: Pt; diameter: number }
  | { kind: "arc"; center: Pt; start: Pt; end: Pt }
  | { kind: "point"; at: Pt };

/** What the commands act on: the session's state and actions. */
export interface SketchCommandApi {
  tool: Tool;
  setTool(t: Tool): void;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  undo(): void;
  redo(): void;
  backOut(): void;
  midOperation: boolean;
  requestFinish(): void;
  /** Enter with nothing to place: says how to finish instead of finishing. */
  enterIdle(): void;
  /** A drawing tool has clicks and the pointer is over the canvas: Enter places the next click there. */
  canPlaceShape: boolean;
  placeShape(): void;
  requestCancel(): void;
  openMirror(): void;
  canMirror: boolean;
  toggleConstruction(ids?: string[]): void;
  canConstruction: boolean;
  deleteSelection(): void;
  canDelete: boolean;
  selectAll(): void;
  select(ids: string[]): void;
  constraintOptions(ids?: Iterable<string>): ConstraintOption[];
  applyConstraint(kind: ConstraintKind, ids?: Iterable<string>): void;
  toggleGlyphs(): void;
  glyphsShown: boolean;
  /** Measure the model without leaving the sketch (the host picks the model); absent where it can't. */
  toggleMeasure?(): void;
  measuring?: boolean;
  normalTo(): void;
  contextMenu(): void;
  help(): void;
  draw(shape: Shape): void;
  dimension(ids: string[], value?: number | string): void;
  closeProfile(a: string, b: string): void;
  deleteIds(ids: string[]): void;
  /** The constraint (dimension or symbol) selected, for the commands on one. */
  selectedConstraint: number | null;
  isDimension(index: number): boolean;
  editDimension(index: number): void;
  resetDimension(index: number): void;
  selectConstrained(index: number): void;
  deleteConstraint(index: number): void;
  selectRegionBoundary(region: string): void;
  hasSelection: boolean;
  /** The tier-1 suggestions for a context's selection (suggest.ts), best first. */
  suggestFor(ctx: CommandContext): Suggestion[];
  /** Trim the piece of `entity` at plane point `at` (trim.ts); optional until every host passes it. */
  trim?(entity: string, at: Pt): void;
  /** The one point selected, for Edit point (R5F-11); null when the selection is not one point. */
  editablePoint?: string | null;
  /** Opens Edit point, or with `x` and `y` holds the point there at once (numbers or expressions). */
  editPoint?(id?: string, x?: string, y?: string): void;
}

const point = (description: string): ParamSchema => ({ type: "array", description, items: { type: "number" }, minItems: 2, maxItems: 2 });
const length = (description: string): ParamSchema => ({ type: "number", description, minimum: 0, unit: "mm" });
const ids = (description: string): ParamSchema => ({ type: "array", description, items: { type: "string", format: "id" } });

const vec = (v: unknown): Pt | null => (Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === "number" && Number.isFinite(n)) ? [v[0], v[1]] : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const strings = (v: unknown): string[] | null => (Array.isArray(v) && v.every((s) => typeof s === "string") ? (v as string[]) : null);

/** Arguments that draw a shape at once; null arms the tool instead. */
const SHAPES: Partial<Record<Tool, { params: CommandParams; parse(a: Record<string, unknown>): Shape | null }>> = {
  line: {
    params: { type: "object", properties: { from: point("Start point [x, y] in mm, sketch plane coordinates"), to: point("End point [x, y] in mm"), length: length("Optional: lock the length as a driving dimension") }, required: ["from", "to"] },
    parse: (a) => {
      const from = vec(a.from), to = vec(a.to);
      return from && to ? { kind: "line", from, to, length: num(a.length) ?? undefined } : null;
    },
  },
  rect: {
    params: { type: "object", properties: { corner: point("First corner [x, y] in mm"), width: { type: "number", unit: "mm", description: "Width along x; negative goes left" }, height: { type: "number", unit: "mm", description: "Height along y; negative goes down" } }, required: ["corner", "width", "height"] },
    parse: (a) => {
      const corner = vec(a.corner), w = num(a.width), h = num(a.height);
      return corner && w && h ? { kind: "rect", corner, width: w, height: h } : null;
    },
  },
  circle: {
    params: { type: "object", properties: { center: point("Centre [x, y] in mm"), diameter: length("Diameter, locked as a driving dimension") }, required: ["center", "diameter"] },
    parse: (a) => {
      const center = vec(a.center), d = num(a.diameter);
      return center && d && d > 0 ? { kind: "circle", center, diameter: d } : null;
    },
  },
  arc: {
    params: { type: "object", properties: { center: point("Centre [x, y] in mm"), start: point("Start point [x, y]; sets the radius"), end: point("Direction of the end point [x, y]; the arc runs counter-clockwise") }, required: ["center", "start", "end"] },
    parse: (a) => {
      const center = vec(a.center), start = vec(a.start), end = vec(a.end);
      return center && start && end ? { kind: "arc", center, start, end } : null;
    },
  },
  point: {
    params: { type: "object", properties: { at: point("Position [x, y] in mm") }, required: ["at"] },
    parse: (a) => {
      const at = vec(a.at);
      return at ? { kind: "point", at } : null;
    },
  },
};

/** The ids a context selects, for running a suggestion on exactly what it was made for. */
const selectionIds = (ctx: CommandContext): string[] => (ctx.selection ?? []).map((x) => x.ref).filter((r): r is string => typeof r === "string");

/** The suggestion of suggest.ts that `pick` names, as C4 wants it. */
function suggestion(api: SketchCommandApi, ctx: CommandContext, pick: (s: Suggestion) => boolean, args?: (s: Suggestion) => unknown): CommandSuggestion | null {
  const s = api.suggestFor(ctx).find(pick);
  return s ? { score: s.score, label: s.label, reason: s.description, args: args?.(s) } : null;
}

export function sketchCommands(api: SketchCommandApi): SketchCommand[] {
  const toolCommands = TOOLS.map((t): SketchCommand => {
    const shape = SHAPES[t.id];
    const letter = t.shortcut.length === 1 ? t.shortcut : null;
    return {
      id: `sketch.tool.${t.id}`,
      label: t.label,
      group: "sketch",
      icon: t.icon,
      description: shape ? `${t.description}. With arguments, draws it at once.` : t.id === "trim" ? `${t.description}. With { entity, at }, trims that piece at once.` : t.id === "select" ? `${t.description}. With { ids }, selects those entities and points.` : t.id === "dimension" ? `${t.description}. With { ids, value }, adds the dimension at once.` : t.description,
      shortcut: t.shortcut,
      // Caps Lock or a held Shift still arms the tool; Fillet is Shift+F itself, as F means Fit (D-18).
      keys: letter ? [`Shift+${letter}`] : undefined,
      params:
        shape?.params ??
        (t.id === "select"
          ? { type: "object", properties: { ids: ids("Entity and point ids to select") } }
          : t.id === "dimension"
            ? { type: "object", properties: { ids: ids("One or two entity or point ids; ref-o is the origin, ref-x and ref-y the axes"), value: { type: "string", description: "The value, e.g. 80, 80 mm or wall * 2; the measured value when absent" } }, required: ["ids"] }
            : t.id === "trim"
              ? { type: "object", properties: { entity: { type: "string", format: "id", description: "The line, arc or circle to trim" }, at: point("A point on the piece to remove [x, y] in mm") }, required: ["entity", "at"] }
              : undefined),
      // "2 DOF left: add a dimension" (UX-C); with one or two things selected, it dimensions them.
      suggest: t.id === "dimension" ? (ctx) => suggestion(api, ctx, (x) => x.action.kind === "dimension", () => {
        const ids = selectionIds(ctx);
        return ids.length && ids.length <= 2 ? { ids } : undefined;
      }) : undefined,
      run: (args) => {
        const a = obj(args);
        if (a && shape) {
          const s = shape.parse(a);
          if (s) return api.draw(s);
        }
        if (a && t.id === "select") {
          const list = strings(a.ids);
          if (list) return api.select(list);
        }
        if (a && t.id === "trim" && api.trim) {
          const at = vec(a.at);
          if (typeof a.entity === "string" && at) return api.trim(a.entity, at);
        }
        if (a && t.id === "dimension") {
          const list = strings(a.ids);
          const v = a.value;
          if (list) return api.dimension(list, typeof v === "number" || typeof v === "string" ? v : undefined);
        }
        api.setTool(t.id);
      },
    };
  });

  const constraintCommands = CONSTRAINT_ORDER.map((kind): SketchCommand => {
    const opt = () => api.constraintOptions().find((o) => o.kind === kind);
    return {
      id: `sketch.constraint.${kind}`,
      label: `${CONSTRAINT_NAMES[kind]} constraint`,
      group: "sketch",
      icon: ConstraintIcons[kind],
      keywords: ["constrain", CONSTRAINT_NAMES[kind].toLowerCase()],
      description: `Add a ${CONSTRAINT_NAMES[kind].toLowerCase()} constraint to the selection (${NEEDS_SHORT[kind]}).`,
      params: { type: "object", properties: { ids: ids("The entities and points to constrain; the selection when absent") } },
      enabled: () => !!opt()?.ok,
      disabledReason: () => (opt()?.ok ? null : (opt()?.needs ?? "Select geometry first")),
      // Nearly perpendicular lines suggest Perpendicular, two circles Equal or Concentric (UX-C).
      suggest: (ctx) => suggestion(api, ctx, (x) => x.action.kind === "constraint" && x.action.constraint === kind, () => ({ ids: selectionIds(ctx) })),
      run: (args) => {
        const list = strings(obj(args)?.ids);
        api.applyConstraint(kind, list ?? undefined);
      },
    };
  });

  return [
    {
      id: "edit.undo",
      label: api.undoLabel ? `Undo: ${api.undoLabel}` : "Undo",
      group: "edit",
      icon: Undo2,
      description: "Undo the last change to this sketch.",
      shortcut: "Mod+Z",
      enabled: () => api.canUndo,
      disabledReason: () => (api.canUndo ? null : "Nothing to undo in this sketch"),
      run: () => api.undo(),
    },
    {
      id: "edit.redo",
      label: api.redoLabel ? `Redo: ${api.redoLabel}` : "Redo",
      group: "edit",
      icon: Redo2,
      description: "Redo the change to this sketch that was undone last.",
      shortcut: "Mod+Shift+Z",
      keys: ["Mod+Y"],
      enabled: () => api.canRedo,
      disabledReason: () => (api.canRedo ? null : "Nothing to redo in this sketch"),
      run: () => api.redo(),
    },
    { id: "sketch.escape", label: "Back out one step", group: "sketch", icon: CornerUpLeft, description: "Cancel the current step, then the tool, then the selection, then ask whether to leave the sketch.", shortcut: "Escape", keys: ["Shift+Escape"], run: () => api.backOut() },
    {
      id: "sketch.finish",
      label: "Finish sketch",
      group: "sketch",
      icon: Check,
      description: "Keep the sketch and leave sketch mode.",
      // Never plain Enter: that Enter so often belongs to a value that went nowhere (a field that lost
      // focus, a tool put down by one Esc too many) that it threw away whole drawing runs (2d-c-06).
      shortcut: "Mod+Enter",
      enabled: () => !api.midOperation,
      disabledReason: () => (api.midOperation ? "Finish or cancel the current step first" : null),
      run: () => api.requestFinish(),
    },
    {
      id: "sketch.place",
      label: "Place at the pointer",
      group: "sketch",
      description: "While a shape is being drawn, place its next point where the pointer is. Enter never finishes the sketch: Ctrl+Enter does.",
      shortcut: "Enter",
      // A button focused from the keyboard takes its own Enter.
      enabled: () => (api.canPlaceShape || !api.midOperation) && !keyboardFocusOnControl(),
      disabledReason: () => (api.midOperation && !api.canPlaceShape ? "Finish or cancel the current step first" : null),
      run: () => (api.canPlaceShape ? api.placeShape() : api.enterIdle()),
    },
    { id: "sketch.cancel", label: "Cancel sketch", group: "sketch", icon: X, description: "Leave the sketch without keeping the changes (asks first when anything changed).", danger: true, run: () => api.requestCancel() },
    ...toolCommands,
    {
      id: "sketch.mirror",
      label: "Mirror",
      group: "sketch",
      icon: SketchMirror,
      keywords: ["symmetric", "copy", "reflect"],
      description: "Copy entities across a line, tied to the originals by symmetric constraints.",
      enabled: () => api.canMirror,
      disabledReason: () => (api.canMirror ? null : "Draw a line to mirror about first"),
      run: () => api.openMirror(),
    },
    {
      id: "sketch.closeProfile",
      label: "Close the profile",
      group: "sketch",
      icon: SketchCloseProfile,
      keywords: ["join", "open", "gap"],
      description: "Join the two open ends of a chain with a line, so it makes a region to extrude.",
      params: { type: "object", properties: { a: { type: "string", format: "id", description: "One open end point" }, b: { type: "string", format: "id", description: "The other open end point" } }, required: ["a", "b"] },
      suggest: (ctx) => suggestion(api, ctx, (x) => x.action.kind === "close-profile", (x) => (x.action.kind === "close-profile" ? { a: x.action.a, b: x.action.b } : undefined)),
      run: (args) => {
        const a = obj(args);
        if (a && typeof a.a === "string" && typeof a.b === "string") return api.closeProfile(a.a, a.b);
        const s = api.suggestFor({}).find((x) => x.action.kind === "close-profile");
        if (s?.action.kind === "close-profile") api.closeProfile(s.action.a, s.action.b);
      },
    },
    {
      id: "sketch.construction",
      label: "Construction geometry",
      group: "sketch",
      icon: SketchConstruction,
      keywords: ["reference", "helper"],
      description: "Turn the selected lines, circles and arcs into construction geometry, which makes no profile (or back).",
      shortcut: "Q",
      keys: ["Shift+Q"],
      params: { type: "object", properties: { ids: ids("The entities; the selection when absent") } },
      enabled: () => api.canConstruction,
      disabledReason: () => (api.canConstruction ? null : "Select lines, circles or arcs first"),
      run: (args) => api.toggleConstruction(strings(obj(args)?.ids) ?? undefined),
    },
    ...constraintCommands,
    {
      id: "sketch.point.edit",
      label: "Edit point",
      group: "sketch",
      icon: Crosshair,
      keywords: ["coordinates", "position", "x", "y", "place", "move point"],
      description: "Type the selected point's X and Y from the origin, as numbers or variables; dimensions hold it there.",
      params: {
        type: "object",
        properties: {
          id: { type: "string", format: "id", description: "The point; the selected point when absent" },
          x: { type: "string", description: "X from the origin: a number in mm or an expression such as \"#w / 2\"" },
          y: { type: "string", description: "Y from the origin, like x" },
        },
      },
      enabled: () => !!api.editPoint && !!api.editablePoint,
      disabledReason: () => (api.editPoint && api.editablePoint ? null : "Select one point first"),
      run: (args) => {
        const a = obj(args);
        api.editPoint?.(typeof a?.id === "string" ? a.id : undefined, typeof a?.x === "string" ? a.x : a?.x != null ? String(a.x) : undefined, typeof a?.y === "string" ? a.y : a?.y != null ? String(a.y) : undefined);
      },
    },
    {
      id: "edit.delete",
      label: "Delete",
      group: "edit",
      icon: Trash2,
      description: "Delete the selected sketch geometry or constraint.",
      shortcut: "Delete",
      keys: ["Backspace", "Shift+Delete", "Shift+Backspace"],
      danger: true,
      params: { type: "object", properties: { ids: ids("Entities and points to delete; the selection when absent") } },
      run: (args) => {
        const list = strings(obj(args)?.ids);
        if (list) api.deleteIds(list);
        else api.deleteSelection();
      },
    },
    ...constraintOnes(api),
    { id: "edit.selectAll", label: "Select all", group: "edit", icon: SquareDashedMousePointer, description: "Select every curve and loose point of the sketch.", shortcut: "Mod+A", run: () => api.selectAll() },
    { id: "sketch.glyphs", label: api.glyphsShown ? "Hide constraint symbols" : "Show constraint symbols", group: "sketch", icon: SketchGlyphs, description: "Show or hide the constraint symbols beside the geometry.", run: () => api.toggleGlyphs() },
    {
      id: "sketch.measure",
      label: api.measuring ? "Stop measuring" : "Measure the model",
      group: "sketch",
      icon: Measure,
      keywords: ["measure", "distance", "length", "diameter", "radius", "angle", "inspect", "reference"],
      description: "Read lengths, radii, diameters, distances and angles of the model's edges, faces and vertices without leaving the sketch. The tool and the shape under way wait; nothing measured joins the sketch.",
      shortcut: "M",
      enabled: () => !!api.toggleMeasure,
      disabledReason: () => (api.toggleMeasure ? null : "Measuring needs the Component's model"),
      run: () => api.toggleMeasure?.(),
    },
    { id: "view.normalTo", label: "Normal to sketch plane", group: "view", icon: Focus, description: "Turn the view to look straight at the sketch plane.", shortcut: "N", keys: ["Shift+N"], run: () => api.normalTo() },
    { id: "sketch.contextMenu", label: "Open the context menu", group: "sketch", icon: ListTree, description: "The right-click menu of the selection, or of the sketch when nothing is selected.", shortcut: "Shift+F10", keys: ["ContextMenu"], run: () => api.contextMenu() },
    { id: "app.help", label: "Help for sketching", group: "help", icon: CircleHelp, description: "Open the sketch help beside the document.", shortcut: "F1", allowInInput: true, run: () => api.help() },
  ];
}

/** Commands on one constraint or dimension: by `index`, else the one selected. */
function constraintOnes(api: SketchCommandApi): SketchCommand[] {
  const index = (args: unknown): number | null => {
    const i = num(obj(args)?.index);
    return i != null && Number.isInteger(i) ? i : api.selectedConstraint;
  };
  const one = { type: "object", properties: { index: { type: "integer", description: "The constraint's position in the sketch; the selected one when absent" } } } as const;
  const noneSelected = () => (api.selectedConstraint == null ? "Select a dimension or constraint symbol first" : null);
  const dimSelected = () => (api.selectedConstraint != null && api.isDimension(api.selectedConstraint) ? null : "Select a dimension first");
  return [
    {
      id: "sketch.dimension.edit",
      label: "Edit dimension value",
      group: "sketch",
      icon: PencilLine,
      description: "Open the value box of a dimension, at its value.",
      params: one,
      run: (args) => {
        const i = index(args);
        if (i != null) api.editDimension(i);
      },
      enabled: () => dimSelected() == null,
      disabledReason: dimSelected,
    },
    {
      id: "sketch.dimension.resetPosition",
      label: "Put the value back in place",
      group: "sketch",
      icon: Move,
      description: "Move a dragged dimension value back to its standard place outside the shape.",
      params: one,
      run: (args) => {
        const i = index(args);
        if (i != null) api.resetDimension(i);
      },
      enabled: () => dimSelected() == null,
      disabledReason: dimSelected,
    },
    {
      id: "sketch.constraint.selectGeometry",
      label: "Select constrained geometry",
      group: "sketch",
      icon: Crosshair,
      description: "Select the curves and points a constraint or dimension ties together.",
      params: one,
      run: (args) => {
        const i = index(args);
        if (i != null) api.selectConstrained(i);
      },
      enabled: () => noneSelected() == null,
      disabledReason: noneSelected,
    },
    {
      id: "sketch.constraint.delete",
      label: "Delete constraint",
      group: "sketch",
      icon: Trash2,
      description: "Delete a constraint or dimension; its geometry stays.",
      danger: true,
      params: one,
      run: (args) => {
        const i = index(args);
        if (i != null) api.deleteConstraint(i);
      },
      enabled: () => noneSelected() == null,
      disabledReason: noneSelected,
    },
    {
      id: "sketch.region.selectBoundary",
      label: "Select region boundary",
      group: "sketch",
      icon: Scan,
      description: "Select the curves around a region of the sketch.",
      params: { type: "object", properties: { region: { type: "string", format: "id", description: "The region's id" } }, required: ["region"] },
      run: (args) => {
        const r = obj(args)?.region;
        if (typeof r === "string") api.selectRegionBoundary(r);
      },
    },
  ];
}

const NEEDS_SHORT: Record<ConstraintKind, string> = {
  coincident: "two points",
  horizontal: "lines, or two points",
  vertical: "lines, or two points",
  parallel: "two lines",
  perpendicular: "two lines",
  equal: "two lines, or two circles or arcs",
  tangent: "a line and a circle or arc, or two circles",
  curvature: "a spline and a curve it meets",
  "curvature-g3": "a spline and a curve it meets",
  concentric: "two circles or arcs",
  midpoint: "a point and a line",
  "on-curve": "a point and a curve",
  symmetric: "two points and a line",
  fix: "points",
};

/** A button or similar control holds focus from the keyboard, so Enter is its own. */
export function keyboardFocusOnControl(): boolean {
  const el = document.activeElement;
  if (!el || el === document.body) return false;
  return el.matches("button, a[href], [role=button], [role=menuitem], [role=tab], [role=option], [role=checkbox], [role=switch]") && el.matches(":focus-visible");
}
