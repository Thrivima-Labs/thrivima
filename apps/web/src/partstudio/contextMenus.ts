/**
 * Context menus for everything in the Component (plan principle 3,
 * addendum UX-B): faces, edges, vertices, parts, origin planes, sketches,
 * empty canvas, feature rows (one or several), part rows, the rollback bar
 * and status items. Order: on the canvas an identity row (what was clicked,
 * with its measurement), then a Suggested group (UX-C, at most 3), then the
 * object's own actions (Sketch on this face, Fillet, Chamfer, Move,
 * Properties, Ask assistant), then the generic ones (Rename, Copy name, Hide
 * or Show, How this tool works, Delete). Every row is a registered command run
 * with the object as its argument (commands.ts), so menus, the palette and
 * agents can never disagree.
 */
import { ChevronsUp, Download, FolderInput, FolderPlus, Eraser, Factory, Grid3x3, ImagePlus, Maximize2, PinOff, Rotate3d, RulerDimensionLine, Sparkles, Waves } from "lucide-react";
import { ASK_PRESETS } from "@graphicad/ai-core";
import { runCommand } from "../ui";
import type { Feature } from "../doc/types";
import type { LengthUnit, MenuItem } from "../ui";
import { commandItem, FILTERS, isPlanarRef, type CommandIndex, type StudioApi } from "./commands";
import { why } from "./disabled";
import { bodyOfRef, measure, measureSelection } from "./measure";
import { featureOfFace } from "./references";
import { suggest, type SuggestContext } from "./suggestions";
import { PART_COLOURS } from "./r6/partCommands";
import { directMenu } from "./r7/directCommands"; // R7-D
import { surfaceMenuItems } from "./r7surf/surfaceMenu";
import type { MemberView } from "@graphicad/ai-core/src/weld";
import { weldMenuItems } from "./weld/weldCommands";

export type MenuTarget =
  | { kind: "canvas" }
  | { kind: "refs"; refs: string[] }
  | { kind: "rollback" }
  | { kind: "folder"; id: string }
  | { kind: "status"; item: "rebuild" | "errors" | "selection" | "units" | "next" };

export interface MenuExtras {
  /** True when a plane or face ref can carry a sketch (sketchPlane.ts). */
  sketchable?(ref: string): boolean;
  finished?: SuggestContext["finished"];
  units: LengthUnit;
  setUnits(u: LengthUnit): void;
  /** View commands belong to the viewport (S1); these run them through its handle until they are commands. */
  view(name: "fit" | (typeof VIEWS)[number][0]): void;
  clearSelection(): void;
  /** Bodies a feature made: "<id>" or "<id>.<n>". */
  bodiesOf(featureId: string): string[];
  /** Frame members, end caps and gussets of the rebuild by part id (R7-C weldment rows). */
  members?(): Record<string, MemberView>;
  /** The Appearance submenu (opacity) for these parts (appearance/useAppearance.tsx). */
  appearance?(parts: string[]): MenuItem | null;
  /** A feature's own colour (featureColors.ts), if it has one. */
  featureColor?(id: string): readonly number[] | undefined;
  /** A fixed part (partProps.ts `fixed`) stays where it is. */
  fixed?(id: string): boolean;
}

const sep: MenuItem = { kind: "separator" };
const present = (items: (MenuItem | null | undefined | false | "")[]): MenuItem[] => items.filter((i): i is MenuItem => !!i);

/** Drops action items that repeat one already listed (a suggestion is not offered twice). */
function unique(items: MenuItem[]): MenuItem[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    if (i.kind && i.kind !== "item") return true;
    if (!i.id) return true;
    if (seen.has(i.id)) return false;
    seen.add(i.id);
    return true;
  });
}

/**
 * "Ask AI about this item": the four questions, each sent at once with a
 * picture of the view and the model context, and an open question.
 */
export function askAiMenu(cmds: CommandIndex, refs: readonly string[]): MenuItem | false {
  if (!cmds.get("assistant.askAbout")) return false;
  return {
    kind: "submenu",
    label: "Ask AI about this item",
    icon: Sparkles,
    items: [
      ...ASK_PRESETS.map((p) => commandItem(cmds, "assistant.askAbout", { refs: [...refs], preset: p.id }, { label: p.label })),
      { kind: "separator" },
      commandItem(cmds, "assistant.askAbout", { refs: [...refs] }, { label: "Ask your own question…" }),
    ].filter(Boolean) as MenuItem[],
  } as MenuItem;
}

/**
 * Export one part: the view mesh (STL, 3MF) at once, or the server's exact STEP and fine STL.
 * Several parts: each as its own file, STLs in a zip or objects in one 3MF.
 */
export function exportPartMenu(cmds: CommandIndex, part: string | readonly string[]): MenuItem | null {
  const ids = typeof part === "string" ? [part] : [...part];
  const items = present(
    ids.length === 1
      ? ["export.part.stl", "export.part.stlFine", "export.part.3mf", "export.part.step"].map((id) => commandItem(cmds, id, { part: ids[0] }, { label: cmds.get(id)?.menuLabel }))
      : ["export.parts.stlZip", "export.parts.3mf"].map((id) => commandItem(cmds, id, { part: ids }, { label: cmds.get(id)?.menuLabel })),
  );
  return items.length ? { kind: "submenu", id: "export.part", label: ids.length === 1 ? "Export" : `Export ${ids.length} parts`, icon: Download, items } : null;
}

/** The Suggested group: a label and up to `limit` commands that can run now, or nothing. */
export function suggestedItems(cmds: CommandIndex, ctx: SuggestContext, limit = 3): MenuItem[] {
  const items = suggest(ctx, limit + 2)
    .map((s) => commandItem(cmds, s.id, s.args, { label: s.label }))
    .filter((i): i is NonNullable<typeof i> => !!i && !i.disabled)
    .slice(0, limit);
  return items.length ? [{ kind: "label", label: "Suggested" }, ...items, sep] : [];
}

/** "Move to folder": a new folder, each other folder, and out of the folder they are in. */
function fileMenu(api: StudioApi, cmds: CommandIndex, fs: Feature[]): MenuItem | null {
  const ids = fs.map((f) => f.id);
  const here = new Set(fs.map((f) => api.folderOf.get(f.id)));
  const others = Object.entries(api.folders)
    .filter(([id]) => !(here.size === 1 && here.has(id)))
    .sort(([, a], [, b]) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const items = present([
    commandItem(cmds, "folder.new", { feature: ids }, { label: "New folder…", icon: FolderPlus }),
    others.length > 0 && sep,
    ...others.map(([id, f]) => commandItem(cmds, "folder.file", { feature: ids, folder: id }, { label: f.name })),
    fs.some((f) => api.folderOf.has(f.id)) && sep,
    fs.some((f) => api.folderOf.has(f.id)) && commandItem(cmds, "folder.unfile", { feature: ids }),
  ]);
  return items.length ? { kind: "submenu", id: "folder.menu", label: "Move to folder", icon: FolderInput, items } : null;
}

/** A folder row: its features at once, then the folder itself. */
function folderRows(api: StudioApi, cmds: CommandIndex, id: string): MenuItem[] {
  const folder = api.folders[id];
  if (!folder) return [];
  const fs = api.features.filter((f) => api.folderOf.get(f.id) === id);
  const allOff = fs.length > 0 && fs.every((f) => f.suppressed);
  const sketches = fs.filter((f) => api.sketchShown(f) !== undefined);
  const shown = sketches.filter((f) => api.sketchShown(f));
  return present([
    commandItem(cmds, "folder.suppress", { folder: [id], suppressed: !allOff }, { label: allOff ? "Unsuppress all" : "Suppress all" }),
    sketches.length > 0 &&
      (shown.length
        ? commandItem(cmds, "view.hide", { feature: shown.map((f) => f.id) }, { label: shown.length === 1 ? `Hide ${shown[0].name}` : `Hide ${shown.length} sketches` })
        : commandItem(cmds, "view.show", { feature: sketches.map((f) => f.id) }, { label: sketches.length === 1 ? `Show ${sketches[0].name}` : `Show ${sketches.length} sketches` })),
    sep,
    commandItem(cmds, "folder.rename", { folder: id }, { label: "Rename" }),
    commandItem(cmds, "folder.groupByType"),
    sep,
    commandItem(cmds, "folder.ungroup", { folder: [id] }, { label: "Ungroup (keep the features)" }),
    fs.length > 0 && commandItem(cmds, "edit.delete", { feature: fs.map((f) => f.id) }, { label: `Delete ${fs.length === 1 ? fs[0].name : `${fs.length} features`}`, danger: true }),
  ]);
}

function featureRows(api: StudioApi, cmds: CommandIndex, x: MenuExtras, fs: Feature[]): MenuItem[] {
  const ids = fs.map((f) => f.id);
  const arg = { feature: ids.length === 1 ? ids[0] : ids };
  if (fs.length > 1) {
    const allSuppressed = fs.every((f) => f.suppressed);
    const sketches = fs.filter((f) => f.kind === "sketch");
    return present([
      commandItem(cmds, "feature.suppress", { feature: ids, suppressed: !allSuppressed }, { label: `${allSuppressed ? "Unsuppress" : "Suppress"} ${fs.length} features` }),
      sketches.length > 0 && commandItem(cmds, "view.hide", { feature: sketches.map((f) => f.id) }, { label: `Hide ${sketches.length === 1 ? sketches[0].name : `${sketches.length} sketches`}` }),
      fileMenu(api, cmds, fs),
      sep,
      commandItem(cmds, "edit.copyName", { ref: ids.map((i) => `feature:${i}`) }, { label: "Copy names" }),
      sep,
      commandItem(cmds, "edit.delete", { feature: ids }, { label: `Delete ${fs.length} features`, danger: true }),
    ]);
  }
  const f = fs[0];
  const shown = api.sketchShown(f);
  const parts = x.bodiesOf(f.id);
  const plane = f.kind === "plane" ? `feature:${f.id}` : null;
  return present([
    commandItem(cmds, "feature.edit", arg, { label: f.kind === "sketch" ? "Edit sketch" : "Edit" }),
    plane && commandItem(cmds, "sketch.onSelection", { ref: plane }, { label: "Sketch on this plane" }),
    plane && commandItem(cmds, "view.normalTo", { ref: plane }),
    f.kind === "import" && commandItem(cmds, "import.replace", arg),
    f.kind === "import" && commandItem(cmds, "import.download", arg),
    commandItem(cmds, "edit.rename", { feature: f.id }),
    commandItem(cmds, "feature.suppress", { feature: f.id, suppressed: !f.suppressed }, { label: f.suppressed ? "Unsuppress" : "Suppress" }),
    commandItem(cmds, "rollback.to", arg),
    sep,
    commandItem(cmds, "feature.moveUp", arg),
    commandItem(cmds, "feature.moveDown", arg),
    fileMenu(api, cmds, fs),
    featureColourMenu(api, cmds, x, f),
    sep,
    shown !== undefined &&
      (shown
        ? commandItem(cmds, "view.hide", { feature: f.id }, { label: "Hide sketch" })
        : commandItem(cmds, "view.show", { feature: f.id }, { label: "Show sketch" })),
    parts.length > 0 && commandItem(cmds, "view.hide", { part: parts }, { label: parts.length === 1 ? "Hide its part" : "Hide its parts" }),
    parts.length > 0 && commandItem(cmds, "view.isolate", { part: parts }, { label: parts.length === 1 ? "Isolate its part" : "Isolate its parts" }),
    commandItem(cmds, "edit.copyName", { ref: `feature:${f.id}` }),
    askAiMenu(cmds, [`feature:${f.id}`]),
    commandItem(cmds, "help.tool", arg),
    sep,
    commandItem(cmds, "edit.delete", arg, { danger: true }),
  ]);
}

const VIEWS = [
  ["front", "Front"],
  ["back", "Back"],
  ["left", "Left"],
  ["right", "Right"],
  ["top", "Top"],
  ["bottom", "Bottom"],
  ["iso", "Isometric"],
] as const;

/** The menu for `target`; `refs` targets are what the user right-clicked (already selected). */
export function contextMenu(target: MenuTarget, api: StudioApi, cmds: CommandIndex, x: MenuExtras): MenuItem[] {
  return unique(build(target, api, cmds, x));
}

function build(target: MenuTarget, api: StudioApi, cmds: CommandIndex, x: MenuExtras): MenuItem[] {
  if (target.kind === "folder") return folderRows(api, cmds, target.id);
  if (target.kind === "rollback") {
    return present([
      commandItem(cmds, "rollback.end"),
      commandItem(cmds, "rollback.up"),
      commandItem(cmds, "rollback.down"),
      sep,
      {
        id: "rollback.start",
        label: "Roll back to the start",
        icon: ChevronsUp,
        ...why(api.rbIndex < 0 || !api.features.length ? "The bar is already at the top." : null),
        onSelect: () => api.rollbackTo(-1),
      },
    ]);
  }
  if (target.kind === "status") {
    switch (target.item) {
      case "units":
        return (["mm", "in"] as const).map((u): MenuItem => ({
          kind: "radio", id: `units.${u}`, group: "units", value: u, label: u === "mm" ? "Millimetres (mm)" : "Inches (in)", checked: x.units === u, onSelect: () => x.setUnits(u),
        }));
      case "errors": {
        const failing = api.features.filter((f) => api.status[f.id]?.status === "error");
        return present(failing.map((f) => commandItem(cmds, "feature.edit", { feature: f.id }, { label: `Edit ${f.name}` })));
      }
      case "selection": {
        const readout = measure(api.selection, api.bodies, x.units);
        return present([
          readout.length > 0 && { id: "copy-measure", label: "Copy measurement", icon: cmds.get("edit.copyName")?.icon, onSelect: () => api.copy(readout.map((r) => `${r.label} ${r.value}`).join(", ")) },
          commandItem(cmds, "edit.copyName"),
          commandItem(cmds, "view.zoomSelection"),
          sep,
          { id: "clear-selection", label: "Clear selection", icon: Eraser, shortcut: "Escape", ...why(api.selection.length ? null : "Nothing is selected."), onSelect: x.clearSelection },
        ]);
      }
      case "next":
        return suggestedItems(cmds, { api, refs: api.selection, finished: x.finished }, 5).filter((i) => i.kind !== "label" && i.kind !== "separator");
      default:
        return present([commandItem(cmds, "rollback.end"), commandItem(cmds, "view.showAll"), commandItem(cmds, "measure.selection")]);
    }
  }

  if (target.kind === "canvas") {
    return present([
      ...suggestedItems(cmds, { api, refs: [], finished: x.finished }),
      { id: "view.fit", label: "Fit", shortcut: "F", icon: Maximize2, onSelect: () => x.view("fit") },
      { kind: "submenu", id: "views", label: "Views", icon: Rotate3d, items: VIEWS.map(([v, label]): MenuItem => ({ id: `view.${v}`, label, onSelect: () => x.view(v) })) },
      commandItem(cmds, "view.zoomSelection"),
      commandItem(cmds, "view.showAll"),
      api.rbIndex < api.features.length - 1 && commandItem(cmds, "rollback.end"),
      sep,
      {
        kind: "submenu",
        id: "filter",
        label: "Selection filter",
        icon: Grid3x3,
        items: FILTERS.map((f): MenuItem => ({ kind: "radio", id: `filter.${f.id}`, group: "filter", value: f.id, label: `${f.label} (${f.key})`, checked: api.filter === f.id, onSelect: () => api.setFilter(f.id) })),
      },
      api.selection.length > 0 && { id: "clear-selection", label: "Clear selection", icon: Eraser, shortcut: "Escape", onSelect: x.clearSelection },
    ]);
  }

  // ------------------------------------------------ objects
  const refs = target.refs;
  const head = suggestedItems(cmds, { api, refs });
  const features = refs.filter((r) => r.startsWith("feature:")).map((r) => api.features.find((f) => f.id === r.slice(8))).filter((f): f is Feature => !!f);
  if (features.length && features.length === refs.length) return [...head, ...featureRows(api, cmds, x, features)];

  // A sketch entity on the canvas stands for its sketch.
  const sketchId = /^(?:region|spoint|sline):([^:]+):/.exec(refs[0] ?? "")?.[1];
  const sketch = sketchId ? api.features.find((f) => f.id === sketchId) : undefined;
  if (sketch && refs.length === 1) {
    return present([
      ...head,
      commandItem(cmds, "feature.edit", { feature: sketch.id }, { label: `Edit ${sketch.name}` }),
      commandItem(cmds, "view.hide", { feature: sketch.id }, { label: `Hide ${sketch.name}` }),
      commandItem(cmds, "edit.rename", { feature: sketch.id }, { label: `Rename ${sketch.name}` }),
      sep,
      commandItem(cmds, "edit.copyName", { ref: refs[0] }),
      askAiMenu(cmds, refs),
      commandItem(cmds, "help.tool", { feature: sketch.id }),
      sep,
      commandItem(cmds, "edit.delete", { feature: sketch.id }, { label: `Delete ${sketch.name}`, danger: true }),
    ]);
  }

  const bodies = refs.filter((r) => r.startsWith("body:"));
  const planes = refs.filter((r) => r.startsWith("plane:"));
  const geometry = refs.filter((r) => r.startsWith("face:") || r.startsWith("edge:") || r.startsWith("vertex:"));
  // The parts the picked geometry belongs to, for Rename, Hide and Isolate.
  const owners = [...new Set(geometry.map((r) => bodyOfRef(api.bodies, r)).filter((b): b is string => !!b))];
  const parts = bodies.length ? bodies.map((b) => b.slice(5)) : owners;
  const partName = parts.length === 1 ? (api.bodies.find((b) => b.id === parts[0])?.name ?? "part") : `${parts.length} parts`;
  const reading = measureSelection(api.bodies, refs, x.units);
  const readout = reading?.readouts ?? [];
  const face = planes[0] ?? geometry.find((r) => isPlanarRef(api, r));
  const planeName = planes.length === 1 ? api.describe(planes[0]) : `${planes.length} planes`;
  const sketchFace = refs.length === 1 && geometry.length === 1 && (x.sketchable?.(geometry[0]) ?? isPlanarRef(api, geometry[0])) ? geometry[0] : null;
  const curvedFace = refs.length === 1 && geometry.length === 1 && geometry[0].startsWith("face:") && !sketchFace ? geometry[0] : null;
  const edgesOrFaces = geometry.filter((r) => !r.startsWith("vertex:"));
  // Faces that one feature made: offer that feature's colour (it paints all of them, not only the picked one).
  const faceFeatures = new Set(geometry.filter((r) => r.startsWith("face:")).map(featureOfFace));
  const faceFeature = faceFeatures.size === 1 && geometry.every((r) => r.startsWith("face:")) ? api.features.find((f) => faceFeatures.has(f.id)) : undefined;
  const fixed = parts.filter((id) => x.fixed?.(id));
  const allFixed = parts.length > 0 && fixed.length === parts.length;
  const fixedNote = fixed.length === 1 && parts.length === 1 ? "Fixed" : "";
  const identity: MenuItem = { kind: "header", title: refs.length === 1 ? api.describe(refs[0]) : `${refs.length} selected`, subtitle: [fixedNote, reading?.text].filter(Boolean).join(" · ") || undefined };
  const move = parts.length > 0 && commandItem(cmds, "feature.transform", { params: { bodies: parts.map((id) => `body:${id}`) } }, { label: "Move" });

  return present([
    identity,
    ...head,
    planes.length === 1 && refs.length === 1 && commandItem(cmds, "sketch.onSelection", { ref: planes[0] }, { label: `Sketch on ${api.describe(planes[0])}` }),
    sketchFace && commandItem(cmds, "sketch.onSelection", { ref: sketchFace }, { label: "Sketch on this face" }),
    curvedFace && commandItem(cmds, "feature.tangent_plane", { params: { face: [curvedFace] } }),
    edgesOrFaces.length > 0 && edgesOrFaces.length === refs.length && commandItem(cmds, "feature.fillet", { params: { edges: edgesOrFaces } }),
    edgesOrFaces.length > 0 && edgesOrFaces.length === refs.length && commandItem(cmds, "feature.chamfer", { params: { edges: edgesOrFaces } }),
    geometry.length > 0 && geometry.every((r) => r.startsWith("face:")) && commandItem(cmds, "feature.deform", { params: { faces: geometry } }),
    geometry.length > 0 && geometry.every((r) => r.startsWith("face:")) && directMenu(cmds, geometry),
    ...weldMenuItems(cmds, parts, refs, x.members?.() ?? {}),
    move && (allFixed ? { ...move, ...why(`${partName} ${parts.length > 1 ? "are" : "is"} fixed. Unfix ${parts.length > 1 ? "them" : "it"} first.`) } : move),
    parts.length === 1 && orientMenu(cmds, parts[0], sketchFace),
    parts.length > 0 && commandItem(cmds, "part.fix", { part: parts, fixed: !allFixed }, { label: allFixed ? "Unfix" : "Fix", icon: allFixed ? PinOff : undefined }),
    // R7-A: Knit, Trim, Offset and Surface fillet on surfaces; Fill and Extend on open edges.
    ...surfaceMenuItems(cmds, api.bodies, refs, parts),
    parts.length > 0 && exportPartMenu(cmds, parts.length === 1 ? parts[0] : parts),
    parts.length === 1 && commandItem(cmds, "part.properties", { part: parts[0] }),
    // R7-B: a sheet-metal part's flat pattern and rules; flanges and hems on its edges.
    parts.length === 1 && api.bodies.find((b) => b.id === parts[0])?.kind === "sheet" && commandItem(cmds, "sheet.flatPattern", { part: parts[0] }),
    parts.length === 1 && api.bodies.find((b) => b.id === parts[0])?.kind === "sheet" && commandItem(cmds, "sheet.rules", { part: parts[0] }),
    sheetEdges(api, refs) && commandItem(cmds, "feature.flange", { params: { edges: refs } }),
    sheetEdges(api, refs) && commandItem(cmds, "feature.hem", { params: { edges: refs } }),
    parts.length > 0 && partColourMenu(cmds, parts),
    faceFeature && featureColourMenu(api, cmds, x, faceFeature, `Colour the faces of ${faceFeature.name}`),
    parts.length > 0 && x.appearance?.(parts),
    parts.length > 0 && commandItem(cmds, "part.split", { part: parts }, { label: parts.length === 1 ? "Split part" : "Split parts" }),
    parts.length > 1 && commandItem(cmds, "part.combine", { part: parts }, { label: `Combine ${parts.length} parts` }),
    parts.length > 0 && commandItem(cmds, "part.remove", { part: parts }, { label: parts.length === 1 ? "Remove part" : `Remove ${parts.length} parts` }),
    askAiMenu(cmds, refs),
    // Product pictures of the part for selling it, made with Nano Banana in the Assistant's chat (ai/ads).
    parts.length === 1 && { id: "ad-images", label: "Generate image", icon: ImagePlus, onSelect: () => runCommand("assistant.advertise", { part: parts[0] }) },
    // R7-F: analysis and 3D annotations on what was right-clicked (it is the selection by then).
    geometry.some((r) => r.startsWith("edge:")) && { id: "r7-continuity", label: "Edge continuity", icon: Waves, onSelect: () => runCommand("analysis.continuity") },
    edgesOrFaces.length > 0 && edgesOrFaces.length === refs.length && { id: "r7-annotate", label: "Add a 3D annotation", icon: RulerDimensionLine, onSelect: () => runCommand("pmi.annotate") },
    // R7-I: manufacturability of the right-clicked parts.
    parts.length > 0 && { id: "r7-dfm", label: parts.length === 1 ? "Check manufacturability" : `Check manufacturability of ${parts.length} parts`, icon: Factory, onSelect: () => runCommand("panel.dfm", { parts }) },
    sep,
    face && commandItem(cmds, "view.normalTo", { ref: face }),
    commandItem(cmds, "view.zoomSelection"),
    readout.length > 0 && { id: "copy-measure", label: `Copy ${readout.map((r) => r.value).join(" · ")}`, icon: cmds.get("edit.copyName")?.icon, onSelect: () => api.copy(readout.map((r) => `${r.label} ${r.value}`).join(", ")) },
    sep,
    parts.length === 1 && commandItem(cmds, "part.rename", { part: parts[0] }, { label: bodies.length ? "Rename part" : `Rename ${partName}` }),
    parts.length > 0 && (parts.every((id) => api.hiddenBodies.has(id))
      ? commandItem(cmds, "view.show", { part: parts }, { label: `Show ${partName}` })
      : commandItem(cmds, "view.hide", { part: parts }, { label: `Hide ${partName}` })),
    parts.length > 0 && commandItem(cmds, "view.isolate", { part: parts }, { label: `Isolate ${partName}` }),
    planes.length > 0 && planes.length === refs.length && (planes.every((r) => api.hiddenPlanes.has(r))
      ? commandItem(cmds, "view.show", { plane: planes }, { label: `Show ${planeName}` })
      : commandItem(cmds, "view.hide", { plane: planes }, { label: `Hide ${planeName}` })),
    commandItem(cmds, "view.showAll"),
    sep,
    commandItem(cmds, "edit.copyName", { ref: refs.length > 1 ? refs : refs[0] }, { label: refs.length > 1 ? "Copy names" : "Copy name" }),
    parts.length > 0 && sep,
    parts.length > 0 && commandItem(cmds, "part.delete", { part: parts }, { label: parts.length === 1 ? `Delete ${partName}` : `Delete ${parts.length} parts`, danger: true }),
  ]);
}

/** R7-B: every ref is an edge of a sheet-metal part (so Edge flange and Hem apply). */
function sheetEdges(api: StudioApi, refs: readonly string[]): boolean {
  return refs.length > 0 && refs.every((r) => r.startsWith("edge:") && api.bodies.some((b) => b.kind === "sheet" && !!b.edges?.some((e) => e.ref === r)));
}

/**
 * "Colour ▸ Grey, …, Clear colour" for the faces a feature made, offered
 * when it made faces (or still has a colour to clear).
 */
function featureColourMenu(api: StudioApi, cmds: CommandIndex, x: MenuExtras, f: Feature, label = "Colour"): MenuItem | null {
  const c = cmds.get("feature.color");
  const has = !!x.featureColor?.(f.id);
  const prefix = `face:${f.id}.`;
  if (!c || (!has && !api.bodies.some((b) => b.faces?.some((r) => r.ref.startsWith(prefix))))) return null;
  const items = [...PART_COLOURS.map((k) => k.label), ...(has ? ["Default"] : [])]
    .map((name) => commandItem(cmds, "feature.color", { feature: [f.id], color: name }, { label: name === "Default" ? "Clear colour" : name }))
    .filter((i): i is NonNullable<typeof i> => !!i);
  return items.length ? { kind: "submenu", id: `feature.color:${f.id}`, label, icon: c.icon, items } : null;
}

/**
 * "Orient ▸" for one part: quarter turns about its centre, and laying it flat
 * on a face, the right-clicked flat face when there is one, else one picked next.
 */
function orientMenu(cmds: CommandIndex, part: string, face: string | null): MenuItem | null {
  const c = cmds.get("part.orient");
  if (!c) return null;
  const turns = (["x", "y", "z"] as const).flatMap((axis) => [90, -90].map((deg) => commandItem(cmds, "part.orient", { part, axis, deg }, { label: `Turn ${deg > 0 ? "" : "−"}90° about ${axis.toUpperCase()}` })));
  const faces = face
    ? [commandItem(cmds, "part.orient", { part, face }, { label: "Lay flat on this face" }), ...(["up", "front", "right"] as const).map((toward) => commandItem(cmds, "part.orient", { part, face, toward }, { label: `Turn this face ${toward === "up" ? "up" : `to the ${toward}`}` }))]
    : [commandItem(cmds, "part.orient", { part }, { label: "Lay flat on a face…" })];
  const items = present([...faces, sep, ...turns]);
  return { kind: "submenu", id: "part.orient", label: "Orient", icon: c.icon, items };
}

/** "Colour ▸ Grey, Blue, …, Default" for parts (R6). */
function partColourMenu(cmds: CommandIndex, parts: string[]): MenuItem | null {
  const c = cmds.get("part.color");
  if (!c) return null;
  const items = [...PART_COLOURS.map((k) => k.label), "Default"].map((label) => commandItem(cmds, "part.color", { part: parts, color: label }, { label })).filter((i): i is NonNullable<typeof i> => !!i);
  return items.length ? { kind: "submenu", id: "part.color", label: "Colour", icon: c.icon, items } : null;
}
