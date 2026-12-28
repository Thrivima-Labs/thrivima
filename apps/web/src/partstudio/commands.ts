/**
 * Every Component action as a C4 command (plan §4.2 C4, addendum UX-D): a
 * stable id, a label, a one-sentence description, an icon, a shortcut where
 * there is one, and `params`, a JSON-schema-like description of the
 * arguments `run(args)` takes. The toolbar, the context menus, the selection
 * mini-toolbar, the palette and agents (`runCommand(id, args)`) all go
 * through this one list, so an action never exists only as an onClick.
 *
 * `when`, `suggest`, `description` and `params` are the fields S0 adds to
 * `Command` for UX-C; until they land they ride along on the same objects
 * (the registry keeps commands as they are given).
 */
import { phrase, t, t as tr } from "../i18n";
import {
  ArrowDownToLine, ArrowUpToLine, Folder, FolderInput, FolderMinus, FolderPlus, FolderTree, ChevronDown, ChevronsDown, ChevronUp, CircleHelp, Copy, Eye, EyeOff, FileBox, FileDown, Focus, MousePointerClick, PencilLine,
  Download, FileUp, Library, Palette, ScanLine, SlidersHorizontal, Sparkles, SquareMenu, Trash2, View,
} from "lucide-react";
import type { Feature, ParamValue } from "../doc/types";
import type { Command, MenuActionItem, ObjectParamSchema, ParamSchema } from "../ui";
import { effectiveShortcut } from "../ui/commands/keymap";
import { ExtrudeCut, featureKindIcon, Sketch } from "../ui/icons/cad/core";
import type { IconComponent } from "../ui/icons/types";
import { DRAWING_ACCEPT, IMPORT_LOCAL_REASON, importDocument, requestImport } from "../import/bus";
import { requestLibrary } from "../library/bus";
import { setMediaMode } from "../media/mode";
import { downloadBlob } from "../import/upload";
import { catalog, featureDef, type FeatureDef, type ParamSpec } from "./catalog";
import { VIEW_ONLY, why } from "./disabled";
import { canMeshExport, type BodyExportKind } from "./exportBody";
import { Isolate, Measure, RollbackBar, SelectAuto, SelectBody, SelectEdge, SelectFace, SelectVertex, Suppress } from "./icons";
import { locate } from "./measure";
import { NEEDS_SERVER, type ExportFormat, type FeatureStatus, type RegenBody } from "./regen";
import { notInKernel } from "./draft";

export interface StudioCommand extends Command {
  description: string;
  icon: IconComponent;
  params?: ObjectParamSchema;
  /** Targeted availability (a context menu's object); `enabled` is the no-argument form. */
  reasonFor?: (args: unknown) => string | null;
  /** A key shown in menus that a focused list handles itself (Enter in the feature list), never bound globally. */
  hint?: string;
  /** The shorter label a submenu shows it under ("STL" under Export). */
  menuLabel?: string;
}

export type SelectionFilter = "auto" | "vertex" | "edge" | "face" | "body";

export const FILTERS: { id: SelectionFilter; label: string; icon: IconComponent; key: string }[] = [
  { id: "auto", label: "Auto", icon: SelectAuto, key: "1" },
  { id: "vertex", label: "Vertex", icon: SelectVertex, key: "2" },
  { id: "edge", label: "Edge", icon: SelectEdge, key: "3" },
  { id: "face", label: "Face", icon: SelectFace, key: "4" },
  { id: "body", label: "Body", icon: SelectBody, key: "5" },
];

/** What a new feature starts with: parameter values (expressions, choices, refs) by key, and whether to add it at once. */
export interface FeatureArgs {
  name?: string;
  params?: Record<string, string | number | boolean | string[]>;
  /** Add the feature without opening its dialog (agents); it must be complete. */
  commit?: boolean;
  /** Refs for the first selection field that takes them; defaults to the selection. */
  refs?: string[];
}

/** What the commands act on and with: built by the Component on every render. */
export interface StudioApi {
  tab: string;
  readOnly: boolean;
  /** No exact kernel (local mode): kernel tools open to explore but cannot add a feature. */
  local: boolean;
  sketching: boolean;
  /** The open feature dialog's name, or null. */
  dialog: string | null;
  features: Feature[];
  status: Record<string, FeatureStatus>;
  bodies: RegenBody[];
  hiddenBodies: ReadonlySet<string>;
  /** Origin planes the user hid ("plane:top", "plane:front", "plane:right"). */
  hiddenPlanes: ReadonlySet<string>;
  selection: readonly string[];
  /** Index of the last feature that rebuilds (features.length - 1: nothing rolled back). */
  rbIndex: number;
  filter: SelectionFilter;
  sketchShown(f: Feature): boolean | undefined;
  describe(ref: string): string;
  createFeature(kind: string, args?: FeatureArgs): void;
  editFeature(id: string): void;
  startRename(target: { feature: string } | { part: string }): void;
  renameFeature(id: string, name: string): void;
  renamePart(id: string, name: string): void;
  setSuppressed(ids: string[], suppressed: boolean): void;
  /** Feature folders (ai-core featureFolders.ts): by id, and feature id → its folder. */
  folders: Record<string, FeatureFolder>;
  folderOf: ReadonlyMap<string, string>;
  /** A new folder with these features (maybe none); its name is edited in place unless given. */
  createFolder(featureIds: string[], name?: string): void;
  /** Files features into a folder, or out of every folder (null). */
  fileFeatures(ids: string[], folder: string | null): void;
  /** One typed folder per feature type with two or more features; returns how many were made. */
  groupByType(): number;
  renameFolder(id: string, name: string): void;
  startRenameFolder(id: string): void;
  ungroup(ids: string[]): void;
  setFolderSuppressed(ids: string[], suppressed: boolean): void;
  deleteFeatures(ids: string[]): void;
  /** Delete parts with the features that only they need (ai-core partDelete.ts). */
  deleteParts(ids: string[]): void;
  /** Why these parts cannot be deleted that way, or null. */
  partDeleteBlocked(ids: string[]): string | null;
  moveFeature(id: string, dir: -1 | 1): void;
  rollbackTo(index: number): void;
  setSketchShown(id: string, shown: boolean): void;
  setBodiesHidden(ids: string[], hidden: boolean): void;
  setPlanesHidden(refs: string[], hidden: boolean): void;
  isolate(ids: string[]): void;
  showAll(): void;
  sketchOn(ref: string): void;
  setSelection(refs: string[]): void;
  setFilter(f: SelectionFilter): void;
  /** Opens the context menu for the selection, from the keyboard (Shift+F10, the Menu key). */
  openMenu(): void;
  normalTo(ref: string): void;
  zoomTo(refs: string[]): void;
  exportAs(format: ExportFormat): void;
  canExport: boolean;
  /** Whether exporting any geometry (including client-side STL/3MF/ZIP meshes) is allowed; defaults to true. */
  exportAllowed?: boolean;
  /** Why exporting is blocked (e.g. view-only permission without export). */
  exportBlockedReason?: string | null;
  /** One part as a file: STL and 3MF from the view mesh, STEP and a fine STL from the server. */
  exportPart(id: string, kind: BodyExportKind): void;
  /** Several parts, each its own file: STLs in a zip, or one 3MF with an object per part. */
  exportParts(ids: string[], kind: "stl-zip" | "3mf"): void;
  /** Why the server exports of one part (STEP, high-quality STL) cannot run: no server, no permission. */
  exactExportReason: string | null;
  help(kind: string): void;
  copy(text: string): void;
  /** Opens a part's Properties (material, density, colour, mass). */
  openProperties(id: string): void;
  /** Opens the Assistant with these refs named in its composer. */
  ask(refs: string[]): void;
  /**
   * "Ask AI about this item": opens the Assistant with a picture of the view
   * (the selection outlined) and the model context for `refs`; a preset asks
   * its question at once, without one the user writes it. Explicit only.
   */
  askAbout(refs: string[], preset?: AskPreset): void;
}

import { ASK_PRESETS, type AskPreset, type FeatureFolder } from "@graphicad/ai-core";

const str = (description: string): ParamSchema => ({ type: "string", description });
const strs = (description: string): ParamSchema => ({ type: "array", items: { type: "string", format: "ref" }, description });
const schema = (properties: Record<string, ParamSchema>, required?: string[]): ObjectParamSchema => ({ type: "object", properties, required });

/** Why nothing in the model can be changed now, or null. */
export function editReason(api: StudioApi): string | null {
  if (api.readOnly) return VIEW_ONLY;
  if (api.sketching) return "Finish or cancel the sketch first.";
  return null;
}

/** Tools that build solids: everything but Sketch needs the exact kernel. */
export const needsKernel = (kind: string) => kind !== "sketch";

/** A feature by id, or by name (agents and the palette may say "Extrude 1"). */
export function findFeature(api: StudioApi, idOrName: unknown): Feature | undefined {
  if (typeof idOrName !== "string") return undefined;
  const key = idOrName.startsWith("feature:") ? idOrName.slice(8) : idOrName;
  return api.features.find((f) => f.id === key) ?? api.features.find((f) => f.name.toLowerCase() === key.toLowerCase());
}

/** A part by id, "body:<id>" or name. */
export function findPart(api: StudioApi, idOrName: unknown): RegenBody | undefined {
  if (typeof idOrName !== "string") return undefined;
  const key = idOrName.startsWith("body:") ? idOrName.slice(5) : idOrName;
  return api.bodies.find((b) => b.id === key) ?? api.bodies.find((b) => (b.name ?? "").toLowerCase() === key.toLowerCase());
}

const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : typeof v === "string" ? [v] : []);

/** A plane, a plane feature, or a face the kernel says is planar: what Normal to and Sketch on face take. */
export function isPlanarRef(api: Pick<StudioApi, "bodies"> & { features?: readonly Feature[] }, ref: string): boolean {
  if (ref.startsWith("plane:")) return true;
  if (ref.startsWith("feature:")) return api.features?.find((f) => f.id === ref.slice(8))?.kind === "plane";
  return ref.startsWith("face:") && /^plan/i.test(locate(ref, api.bodies)?.face?.type ?? "");
}

const ORIGIN_PLANES = new Set(["plane:top", "plane:front", "plane:right"]);

/** Origin planes named by `args.plane`, else the selected ones. */
export function targetPlanes(api: StudioApi, args: unknown): string[] {
  const named = list((args as { plane?: unknown } | undefined)?.plane).map((r) => (r.startsWith("plane:") ? r : `plane:${r.toLowerCase()}`));
  return (named.length ? named : api.selection).filter((r) => ORIGIN_PLANES.has(r));
}

/** Features named by `args.feature` (id, name or a list), else the selected ones. */
export function targetFeatures(api: StudioApi, args: unknown): Feature[] {
  const named = list((args as { feature?: unknown } | undefined)?.feature);
  const ids = named.length ? named : api.selection.filter((r) => r.startsWith("feature:"));
  return ids.map((x) => findFeature(api, x)).filter((f): f is Feature => !!f);
}

/** A folder by id or name (case-insensitive). */
export function findFolder(api: Pick<StudioApi, "folders">, idOrName: unknown): string | undefined {
  if (typeof idOrName !== "string") return undefined;
  const key = idOrName.startsWith("folder:") ? idOrName.slice(7) : idOrName;
  if (api.folders[key]) return key;
  return Object.entries(api.folders).find(([, f]) => f.name.toLowerCase() === key.toLowerCase())?.[0];
}

/** Folders named by `args.folder`, else the folders whose every member is selected. */
export function targetFolders(api: StudioApi, args: unknown): string[] {
  const named = list((args as { folder?: unknown } | undefined)?.folder);
  if (named.length) return named.map((x) => findFolder(api, x)).filter((x): x is string => !!x);
  const sel = new Set(api.selection);
  return Object.keys(api.folders).filter((id) => {
    const members = api.features.filter((f) => api.folderOf.get(f.id) === id);
    return members.length > 0 && members.every((f) => sel.has(`feature:${f.id}`));
  });
}

/** Parts named by `args.part`, else the selected ones. */
export function targetParts(api: StudioApi, args: unknown): RegenBody[] {
  const named = list((args as { part?: unknown } | undefined)?.part);
  const ids = named.length ? named : api.selection.filter((r) => r.startsWith("body:"));
  return ids.map((x) => findPart(api, x)).filter((b): b is RegenBody => !!b);
}

/** The schema of a feature command's arguments, from the catalogue (UX-D): agents can fill every parameter. */
export function featureParams(def: FeatureDef): ObjectParamSchema {
  const values: Record<string, ParamSchema> = {};
  for (const p of def.params) if (p.kind.type !== "data") values[p.key] = paramSchema(p);
  return schema({
    name: str(`Feature name; defaults to "${def.label} <n>".`),
    commit: { type: "boolean", description: "Add the feature at once instead of opening its dialog. Every required selection must be given.", default: false },
    refs: strs("Refs for the first selection field that accepts them; defaults to the current selection"),
    params: { type: "object", description: `${def.label} parameters by key; anything left out keeps its default.`, properties: values },
  });
}

function paramSchema(p: ParamSpec): ParamSchema {
  const k = p.kind;
  const description = p.help ? `${p.label}. ${p.help}` : p.label;
  switch (k.type) {
    case "refs":
      return { type: "array", items: { type: "string", format: "ref" }, minItems: k.min, ...(k.max != null ? { maxItems: k.max } : {}), description: `${description}: ${k.select.replace("_", " ")} refs` };
    case "choice": return { type: "string", enum: k.options.map(([v]) => v), description: `${description}: ${k.options.map(([v, l]) => `${v} (${l})`).join(", ")}` };
    case "bool": return { type: "boolean", description };
    case "length": return { type: "string", format: "expression", unit: "mm", description: `${description}: a length, e.g. "10 mm" or "width / 2"` };
    case "angle": return { type: "string", format: "expression", unit: "deg", description: `${description}: an angle, e.g. "30 deg"` };
    case "count": return { type: "string", format: "expression", description: `${description}: a whole number or an expression` };
    default: return { type: "string", description };
  }
}

/** Turns command arguments into feature parameter values. */
export function argsToParams(def: FeatureDef, given: FeatureArgs["params"]): Record<string, ParamValue> {
  const out: Record<string, ParamValue> = {};
  for (const [key, v] of Object.entries(given ?? {})) {
    const spec = def.params.find((p) => p.key === key);
    if (!spec) continue;
    const k = spec.kind.type;
    if (k === "refs") out[key] = { t: "refs", v: list(v) };
    else if (k === "bool") out[key] = { t: "bool", v: v === true || v === "true" };
    else if (k === "choice") out[key] = { t: "choice", v: String(v) };
    else if (k === "text") out[key] = { t: "text", v: String(v) };
    // R7-G: data (a sketch's geometry from Trace canvas) is passed as it is.
    else if (k === "data") out[key] = { t: "json", v };
    else out[key] = { t: "expr", v: typeof v === "number" ? `${v}${k === "length" ? " mm" : k === "angle" ? " deg" : ""}` : String(v) };
  }
  return out;
}

const plural = (n: number, one: string, other: string) => `${n} ${n === 1 ? one : other}`;

/** Every command the Component registers in its tab scope. */
export function studioCommands(api: StudioApi): StudioCommand[] {
  const edit = () => editReason(api);
  const out: StudioCommand[] = [];
  const add = (c: Omit<StudioCommand, "enabled" | "disabledReason"> & { reason?: () => string | null }) => {
    const { reason, ...rest } = c;
    out.push({ ...rest, enabled: () => !reason?.(), disabledReason: () => reason?.() ?? null });
  };

  // ------------------------------------------------ features (one per catalogue kind)
  for (const def of catalog()) {
    if (def.kind === "import") {
      // Import is a file first: the import dialog uploads it and adds the feature.
      add({
        id: "feature.import",
        label: def.label,
        group: "feature",
        icon: featureKindIcon("import"),
        keywords: [def.category, "step", "stp", "iges", "igs", "stl", "mesh", "cad", "file", "upload"],
        description: def.summary,
        reason: () => edit() ?? (api.local ? IMPORT_LOCAL_REASON : null),
        run: () => void requestImport({ target: { kind: "studio", tabId: api.tab } }),
      });
      add({
        id: "import.dxf",
        label: "Import DXF as sketch",
        group: "feature",
        icon: FileUp,
        keywords: ["dxf", "dwg", "drawing", "2d", "autocad", "outline", "profile", "sketch", "import"],
        description: "Reads a 2D DXF into sketches on a plane of this Component, one per layer, ready to extrude",
        reason: () => edit() ?? (api.local ? IMPORT_LOCAL_REASON : null),
        run: () => {
          // A picker of its own: the model import dialog would first ask for a STEP file.
          const input = document.createElement("input");
          input.type = "file";
          input.accept = DRAWING_ACCEPT;
          input.onchange = () => {
            const file = input.files?.[0];
            if (file) requestImport({ target: { kind: "studio", tabId: api.tab }, file });
          };
          input.click();
        },
      });
      add({
        id: "feature.library",
        label: "Standard part",
        group: "feature",
        icon: Library,
        keywords: ["library", "standard content", "hardware", "motor", "nema", "bearing", "screw", "pulley", "gear", "extrusion"],
        description: "Adds a motor, bearing, screw, pulley or other standard part here as features, made to the size you pick",
        reason: edit,
        run: () => void requestLibrary({ target: { kind: "studio", tabId: api.tab } }),
      });
      continue;
    }
    add({
      id: `feature.${def.kind}`,
      label: def.label,
      group: "feature",
      icon: featureKindIcon(def.kind),
      shortcut: def.shortcut,
      keywords: [def.category, ...(def.kind === "hole" ? ["drill", "tap", "counterbore"] : def.kind === "plane" ? ["datum", "construction", "tangent", "offset", "midplane"] : [])],
      // Built from translated pieces: the joined sentence would match no phrase as a whole.
      description: api.local && needsKernel(def.kind) ? `${phrase(def.summary)} ${t("editor.localOpensSettings", { needs: t("common.needsServer") })}` : def.summary,
      params: featureParams(def),
      // A catalog entry the kernel does not build stays visible, off, with what to use instead (QA THR-007).
      reason: () => edit() ?? notInKernel(def.kind),
      run: (args) => api.createFeature(def.kind, args as FeatureArgs | undefined),
    });
  }
  add({
    id: "feature.extrude_cut", label: "Extrude cut", group: "feature", icon: ExtrudeCut, keywords: ["cut", "pocket", "remove"],
    description: "Remove material by extruding sketch regions through the part.",
    params: schema({ params: { type: "object", description: "Extrude parameters, as for feature.extrude" } }),
    reason: edit,
    run: (args) => {
      const a = (args ?? {}) as FeatureArgs;
      api.createFeature("extrude", { ...a, params: { operation: "remove", end: "through_all", ...a.params } });
    },
  });
  add({
    id: "feature.tangent_plane", label: "Tangent plane", group: "feature", icon: featureKindIcon("plane"),
    keywords: ["tangent", "plane", "cylinder", "curved", "datum", "construction", "reference"],
    description: "Create a construction plane tangent to a cylindrical, conical, spherical, toroidal or freeform curved face.",
    params: schema({ params: { type: "object", description: "Plane parameters, as for feature.plane with method: 'tangent'" } }),
    reason: edit,
    run: (args) => {
      const a = (args ?? {}) as FeatureArgs;
      api.createFeature("plane", { ...a, params: { method: "tangent", ...a.params } });
    },
  });

  // R7-G: trace a canvas's outlines into a sketch (media/MediaLayer.tsx shows them for review first).
  const canvasOf = (a: unknown) => {
    const picked = targetFeatures(api, a).find((f) => f.kind === "canvas");
    return picked ?? (a ? undefined : api.features.filter((f) => f.kind === "canvas" && !f.suppressed).at(-1));
  };
  add({
    id: "canvas.trace", label: "Trace canvas", group: "feature", icon: ScanLine,
    keywords: ["auto trace", "outline", "edges", "photo", "image", "canvas", "vectorize"],
    description: "Finds the outlines in a canvas image (a part on a plain background) and shows them as a sketch to review, then insert and constrain",
    params: schema({ feature: str("Canvas feature id or name; defaults to the selected canvas, else the last one") }),
    reason: () => editReason(api) ?? (api.local ? NEEDS_SERVER : null) ?? (canvasOf(undefined) ? null : "Add a canvas first (Reference › Canvas)."),
    reasonFor: (a) => editReason(api) ?? (api.local ? NEEDS_SERVER : null) ?? (canvasOf(a) ? null : "Pick a canvas feature."),
    run: (args) => {
      const f = canvasOf(args);
      if (f) setMediaMode((m) => ({ ...m, trace: undefined, traceRequest: { feature: f.id } }));
    },
  });

  // ------------------------------------------------ feature list
  const oneFeature = (args: unknown) => targetFeatures(api, args)[0];
  const featureArg = schema({ feature: str("Feature id or name; defaults to the selected feature") });
  const someFeatures = (args: unknown) => (targetFeatures(api, args).length ? null : "Select a feature in the list first.");
  add({
    id: "feature.edit", label: "Edit feature", group: "edit", icon: SlidersHorizontal, hint: "Enter",
    description: "Open the feature's dialog (a sketch opens in the sketcher).", params: featureArg,
    reason: () => (api.sketching ? "Finish or cancel the sketch first." : null) ?? someFeatures(undefined),
    reasonFor: (a) => (api.sketching ? "Finish or cancel the sketch first." : someFeatures(a)),
    run: (args) => {
      const f = oneFeature(args);
      if (f) api.editFeature(f.id);
    },
  });
  // An import feature's file: a new upload in its place, or the original back.
  const importOf = (a: unknown) => {
    const f = oneFeature(a);
    return f?.kind === "import" ? f : undefined;
  };
  add({
    id: "import.replace", label: "Replace file…", group: "edit", icon: FileUp,
    description: "Upload a new version of an import feature's file; parts keep their ids where the structure matches.", params: featureArg,
    reason: () => editReason(api) ?? (api.local ? IMPORT_LOCAL_REASON : null),
    reasonFor: (a) => editReason(api) ?? (api.local ? IMPORT_LOCAL_REASON : importOf(a) ? null : "Select an import feature first."),
    run: (args) => {
      const f = importOf(args);
      if (f) requestImport({ target: { kind: "replace", tabId: api.tab, featureId: f.id } });
    },
  });
  add({
    id: "import.download", label: "Download original", group: "export", icon: Download,
    description: "Save the STEP, IGES or STL file an import feature was made from.", params: featureArg,
    reason: () => (importDocument() ? null : IMPORT_LOCAL_REASON),
    reasonFor: (a) => (!importDocument() ? IMPORT_LOCAL_REASON : importOf(a) ? null : "Select an import feature first."),
    run: (args) => {
      const f = importOf(args);
      const doc = importDocument();
      const v = (k: string) => (f?.params[k]?.t === "text" ? (f.params[k].v as string) : "");
      if (f && doc && v("blob")) downloadBlob(doc.docId, v("blob"), v("file_name"));
    },
  });
  add({
    id: "edit.rename", label: "Rename", group: "edit", icon: PencilLine, shortcut: "F2",
    description: "Rename the selected feature or part in place.",
    params: schema({ feature: str("Feature id or name"), part: str("Part id or name"), name: str("The new name; without it the name opens for editing") }),
    reason: () => editReason(api) ?? (targetFeatures(api, undefined).length || targetParts(api, undefined).length ? null : "Select a feature or a part first."),
    run: (args) => {
      const a = (args ?? {}) as { name?: string };
      const part = targetParts(api, args)[0];
      const f = (args as { part?: unknown } | undefined)?.part ? undefined : oneFeature(args);
      if (f) return typeof a.name === "string" ? api.renameFeature(f.id, a.name) : api.startRename({ feature: f.id });
      if (part) return typeof a.name === "string" ? api.renamePart(part.id, a.name) : api.startRename({ part: part.id });
    },
  });
  add({
    id: "part.rename", label: "Rename part", group: "edit", icon: PencilLine, keywords: ["name", "part", "body"],
    description: "Give a part a name; the BOM, assemblies and drawings use it.",
    params: schema({ part: str("Part id or name; defaults to the selected part"), name: str("The new name; without it the name opens for editing") }, ["part"]),
    reason: () => editReason(api) ?? (targetParts(api, undefined).length ? null : api.bodies.length ? "Select a part first." : "There are no parts yet: model one first."),
    reasonFor: (a) => editReason(api) ?? (targetParts(api, a).length ? null : "Select a part first."),
    run: (args) => {
      const part = targetParts(api, args)[0];
      const name = (args as { name?: unknown } | undefined)?.name;
      if (!part) return;
      if (typeof name === "string") api.renamePart(part.id, name);
      else api.startRename({ part: part.id });
    },
  });
  add({
    id: "part.properties", label: "Properties", group: "edit", icon: Palette, keywords: ["material", "density", "colour", "color", "mass", "weight"],
    description: "Set a part's material, density and colour, and see its mass.",
    params: schema({ part: str("Part id or name; defaults to the selected part") }),
    reason: () => (api.sketching ? "Finish or cancel the sketch first." : api.dialog ? `Finish or cancel ${api.dialog} first.` : targetParts(api, undefined).length ? null : api.bodies.length ? "Select a part first." : "There are no parts yet: model one first."),
    reasonFor: (a) => (api.sketching ? "Finish or cancel the sketch first." : api.dialog ? `Finish or cancel ${api.dialog} first.` : targetParts(api, a).length ? null : "Select a part first."),
    run: (args) => {
      const part = targetParts(api, args)[0];
      if (part) api.openProperties(part.id);
    },
  });
  add({
    id: "assistant.ask", label: "Ask assistant", group: "panel", icon: Sparkles, keywords: ["ai", "chat", "help"],
    description: "Open the Assistant with the selected faces, edges or parts named in its message.",
    params: schema({ refs: strs("Refs to name; defaults to the selection") }),
    run: (args) => {
      const given = (args as { refs?: unknown } | undefined)?.refs;
      api.ask(given != null ? list(given) : [...api.selection]);
    },
  });
  add({
    id: "assistant.askAbout", label: "Ask AI about this item", group: "panel", icon: Sparkles, keywords: ["ai", "explain", "improve", "slow", "dfm", "screenshot", "context"],
    description: "Open the Assistant with a picture of the view, the selection outlined, and the model context: what is picked, the feature tree, variables, units and camera. Captured only when you choose this.",
    params: schema({ refs: strs("Refs to ask about; defaults to the selection"), preset: { type: "string", enum: ASK_PRESETS.map((p) => p.id), description: "explain, improve, slow or dfm: asks that question at once" } }),
    reason: () => (api.sketching ? "Finish or cancel the sketch first." : null),
    run: (args) => {
      const a = args as { refs?: unknown; preset?: AskPreset } | undefined;
      api.askAbout(a?.refs != null ? list(a.refs) : [...api.selection], a?.preset);
    },
  });
  // ------------------------------------------------ feature folders (rows grouped in the list; the rebuild order is unchanged)
  const someFolder = (a: unknown) => (targetFolders(api, a).length ? null : Object.keys(api.folders).length ? "Name a folder, or select one in the list first." : "There are no folders yet.");
  add({
    id: "folder.new", label: "New folder", group: "edit", icon: FolderPlus, keywords: ["group", "organize", "organise"],
    description: "Make a folder in the feature list, holding the selected features. Folders group rows only; the rebuild order stays as it is.",
    params: schema({ feature: strs("Feature ids or names to put in it; defaults to the selected features"), name: str("The folder's name; edited in place when left out") }),
    reason: edit,
    run: (args) => {
      const name = (args as { name?: unknown } | undefined)?.name;
      api.createFolder(targetFeatures(api, args).map((f) => f.id), typeof name === "string" ? name : undefined);
    },
  });
  add({
    id: "folder.groupByType", label: "Group by type", group: "edit", icon: FolderTree, keywords: ["folders", "organize", "organise", "sketches", "fillets", "tidy"],
    description: "Put every type of feature that appears twice or more in its own folder (Sketches, Fillets, ...). Each folder also takes the features of its type added later.",
    reason: () => edit() ?? (api.features.length ? null : "There are no features yet."),
    run: () => {
      api.groupByType();
    },
  });
  add({
    id: "folder.file", label: "Move to folder", group: "edit", icon: FolderInput,
    description: "Put features into a folder. A feature is in one folder at a time.",
    params: schema({ feature: strs("Feature ids or names; defaults to the selection"), folder: str("Folder id or name") }, ["folder"]),
    reason: () => edit() ?? someFeatures(undefined),
    reasonFor: (a) => edit() ?? someFeatures(a) ?? (findFolder(api, (a as { folder?: unknown } | undefined)?.folder) ? null : "No such folder."),
    run: (args) => {
      const folder = findFolder(api, (args as { folder?: unknown } | undefined)?.folder);
      const fs = targetFeatures(api, args);
      if (folder && fs.length) api.fileFeatures(fs.map((f) => f.id), folder);
    },
  });
  add({
    id: "folder.unfile", label: "Remove from folder", group: "edit", icon: FolderMinus,
    description: "Take features out of their folder; they stay where they are in the rebuild order.",
    params: schema({ feature: strs("Feature ids or names; defaults to the selection") }),
    reason: () => edit() ?? someFeatures(undefined),
    reasonFor: (a) => edit() ?? (targetFeatures(api, a).some((f) => api.folderOf.has(f.id)) ? null : "It is not in a folder."),
    run: (args) => api.fileFeatures(targetFeatures(api, args).map((f) => f.id), null),
  });
  add({
    id: "folder.rename", label: "Rename folder", group: "edit", icon: PencilLine,
    description: "Rename a folder in the feature list.",
    params: schema({ folder: str("Folder id or name"), name: str("The new name; edited in place when left out") }, ["folder"]),
    reason: () => edit() ?? someFolder(undefined),
    reasonFor: (a) => edit() ?? someFolder(a),
    run: (args) => {
      const id = targetFolders(api, args)[0];
      const name = (args as { name?: unknown } | undefined)?.name;
      if (!id) return;
      if (typeof name === "string") api.renameFolder(id, name);
      else api.startRenameFolder(id);
    },
  });
  add({
    id: "folder.suppress", label: "Suppress folder", group: "edit", icon: Suppress,
    description: "Switch every feature in a folder off, or back on. A configuration can do the same from the design table (\"<folder>.suppressed\").",
    params: schema({ folder: { type: "array", items: { type: "string" }, description: "Folder ids or names" }, suppressed: { type: "boolean", description: "true to suppress, false to unsuppress; toggles when absent" } }, ["folder"]),
    reason: () => edit() ?? someFolder(undefined),
    reasonFor: (a) => edit() ?? someFolder(a),
    run: (args) => {
      const ids = targetFolders(api, args);
      if (!ids.length) return;
      const want = (args as { suppressed?: unknown } | undefined)?.suppressed;
      const members = api.features.filter((f) => ids.includes(api.folderOf.get(f.id) ?? ""));
      api.setFolderSuppressed(ids, typeof want === "boolean" ? want : !(members.length > 0 && members.every((f) => f.suppressed)));
    },
  });
  add({
    id: "folder.ungroup", label: "Ungroup", group: "edit", icon: Folder,
    description: "Remove folders from the list; their features stay, in the same rebuild order.",
    params: schema({ folder: { type: "array", items: { type: "string" }, description: "Folder ids or names; \"*\" for every folder" } }, ["folder"]),
    reason: () => edit() ?? someFolder(undefined),
    reasonFor: (a) => edit() ?? (list((a as { folder?: unknown } | undefined)?.folder).includes("*") ? (Object.keys(api.folders).length ? null : "There are no folders yet.") : someFolder(a)),
    run: (args) => {
      const all = list((args as { folder?: unknown } | undefined)?.folder).includes("*");
      const ids = all ? Object.keys(api.folders) : targetFolders(api, args);
      if (ids.length) api.ungroup(ids);
    },
  });
  add({
    id: "feature.suppress", label: "Suppress", group: "edit", icon: Suppress,
    description: "Switch features off without deleting them, or back on.",
    params: schema({ feature: strs("Feature ids or names; defaults to the selection"), suppressed: { type: "boolean", description: "true to suppress, false to unsuppress; toggles when absent" } }),
    reason: () => editReason(api) ?? someFeatures(undefined),
    reasonFor: (a) => editReason(api) ?? someFeatures(a),
    run: (args) => {
      const fs = targetFeatures(api, args);
      if (!fs.length) return;
      const want = (args as { suppressed?: unknown } | undefined)?.suppressed;
      api.setSuppressed(fs.map((f) => f.id), typeof want === "boolean" ? want : !fs.every((f) => f.suppressed));
    },
  });
  // Selected parts (and no features) are deleted with their history: part.delete.
  const partsOnly = (a: unknown) => (targetFeatures(api, a).length ? [] : targetParts(api, a).map((b) => b.id));
  const partDeleteReason = (ids: string[]) => (ids.length ? api.partDeleteBlocked(ids) : api.bodies.length ? "Select a part first." : "There are no parts yet.");
  add({
    id: "edit.delete", label: "Delete", group: "edit", icon: Trash2, shortcut: "Delete",
    description: "Delete the selected features, or the selected parts with the features that made them; Undo brings them back.",
    params: schema({ feature: strs("Feature ids or names; defaults to the selection") }),
    reason: () => editReason(api) ?? (partsOnly(undefined).length ? partDeleteReason(partsOnly(undefined)) : someFeatures(undefined)),
    reasonFor: (a) => editReason(api) ?? (partsOnly(a).length ? partDeleteReason(partsOnly(a)) : someFeatures(a)),
    run: (args) => {
      const fs = targetFeatures(api, args);
      if (fs.length) api.deleteFeatures(fs.map((f) => f.id));
      else if (partsOnly(args).length) api.deleteParts(partsOnly(args));
    },
  });
  add({
    id: "part.delete", label: "Delete part", group: "edit", icon: Trash2, keywords: ["delete", "remove", "part", "body", "solid"],
    description: "Delete parts with the features that made them, and the sketches and planes nothing else uses. Features that other parts need stay. Undo brings it all back.",
    params: schema({ part: strs("Part ids or names; defaults to the selected parts") }, ["part"]),
    reason: () => editReason(api) ?? partDeleteReason(targetParts(api, undefined).map((b) => b.id)),
    reasonFor: (a) => editReason(api) ?? partDeleteReason(targetParts(api, a).map((b) => b.id)),
    run: (args) => {
      const ids = targetParts(api, args).map((b) => b.id);
      if (ids.length) api.deleteParts(ids);
    },
  });
  const at = (f: Feature | undefined) => (f ? api.features.indexOf(f) : -1);
  add({
    id: "feature.moveUp", label: "Move up", group: "edit", icon: ChevronUp, shortcut: "Alt+Shift+ArrowUp",
    description: "Move the feature one place earlier in the rebuild order.", params: featureArg,
    reason: () => editReason(api) ?? someFeatures(undefined),
    reasonFor: (a) => editReason(api) ?? (at(oneFeature(a)) > 0 ? null : at(oneFeature(a)) === 0 ? "It is already first." : "Select a feature first."),
    run: (args) => {
      const f = oneFeature(args);
      if (f && at(f) > 0) api.moveFeature(f.id, -1);
    },
  });
  add({
    id: "feature.moveDown", label: "Move down", group: "edit", icon: ChevronDown, shortcut: "Alt+Shift+ArrowDown",
    description: "Move the feature one place later in the rebuild order.", params: featureArg,
    reason: () => editReason(api) ?? someFeatures(undefined),
    reasonFor: (a) => {
      const i = at(oneFeature(a));
      return editReason(api) ?? (i < 0 ? "Select a feature first." : i === api.features.length - 1 ? "It is already last." : null);
    },
    run: (args) => {
      const f = oneFeature(args);
      if (f && at(f) < api.features.length - 1) api.moveFeature(f.id, 1);
    },
  });

  // ------------------------------------------------ rollback bar
  const rollReason = () => (api.dialog ? `Finish or cancel ${api.dialog} first.` : api.sketching ? "Finish or cancel the sketch first." : !api.features.length ? "There are no features yet." : null);
  add({
    id: "rollback.to", label: "Roll back to here", group: "edit", icon: RollbackBar,
    description: "Rebuild the model only up to this feature; new features go in at the bar.", params: featureArg,
    reason: () => rollReason() ?? someFeatures(undefined),
    reasonFor: (a) => rollReason() ?? (at(oneFeature(a)) < 0 ? "Select a feature first." : at(oneFeature(a)) === api.rbIndex ? "The model already stops here." : null),
    run: (args) => {
      const i = at(oneFeature(args));
      if (i >= 0) api.rollbackTo(i);
    },
  });
  add({
    id: "rollback.up", label: "Roll back one feature", group: "edit", icon: ArrowUpToLine, shortcut: "Alt+ArrowUp",
    description: "Move the rollback bar up one feature.",
    reason: () => rollReason() ?? (api.rbIndex < 0 ? "The bar is already at the top." : null),
    run: () => api.rollbackTo(api.rbIndex - 1),
  });
  add({
    id: "rollback.down", label: "Roll forward one feature", group: "edit", icon: ArrowDownToLine, shortcut: "Alt+ArrowDown",
    description: "Move the rollback bar down one feature.",
    reason: () => rollReason() ?? (api.rbIndex >= api.features.length - 1 ? "Nothing is rolled back." : null),
    run: () => api.rollbackTo(api.rbIndex + 1),
  });
  add({
    id: "rollback.end", label: "Roll to end", group: "edit", icon: ChevronsDown,
    description: "Rebuild every feature again.",
    reason: () => rollReason() ?? (api.rbIndex >= api.features.length - 1 ? "Nothing is rolled back." : null),
    run: () => api.rollbackTo(api.features.length - 1),
  });

  // ------------------------------------------------ visibility
  const hideable = (a: unknown) =>
    targetParts(api, a).length || targetFeatures(api, a).some((f) => f.kind === "sketch") || targetPlanes(api, a).length ? null : "Select a part, a sketch or an origin plane first.";
  const visibility = schema({
    part: strs("Part ids or names"),
    feature: strs("Sketch feature ids or names"),
    plane: { type: "array", items: { type: "string", enum: ["plane:top", "plane:front", "plane:right"] }, description: "Origin planes" },
  });
  const setShown = (args: unknown, shown: boolean) => {
    const parts = targetParts(api, args);
    if (parts.length) api.setBodiesHidden(parts.map((b) => b.id), !shown);
    for (const f of targetFeatures(api, args)) if (f.kind === "sketch") api.setSketchShown(f.id, shown);
    const planes = targetPlanes(api, args);
    if (planes.length) api.setPlanesHidden(planes, !shown);
  };
  add({
    id: "view.hide", label: "Hide", group: "view", icon: EyeOff,
    description: "Hide the selected parts, sketches or origin planes.",
    params: visibility,
    reason: () => hideable(undefined),
    reasonFor: hideable,
    run: (args) => setShown(args, false),
  });
  add({
    id: "view.show", label: "Show", group: "view", icon: Eye,
    description: "Show the selected hidden parts, sketches or origin planes again.",
    params: visibility,
    reason: () => hideable(undefined),
    reasonFor: hideable,
    run: (args) => setShown(args, true),
  });
  add({
    id: "view.isolate", label: "Isolate", group: "view", icon: Isolate,
    description: "Show only the selected parts; Show all brings the rest back.",
    params: schema({ part: strs("Part ids or names; defaults to the selection") }),
    reason: () => (targetParts(api, undefined).length ? null : "Select a part first."),
    reasonFor: (a) => (targetParts(api, a).length ? null : "Select a part first."),
    run: (args) => {
      const parts = targetParts(api, args);
      if (parts.length) api.isolate(parts.map((b) => b.id));
    },
  });
  add({
    id: "view.showAll", label: "Show all", group: "view", icon: Eye,
    description: "Show every part again.",
    reason: () => (api.hiddenBodies.size ? null : "Nothing is hidden."),
    run: () => api.showAll(),
  });
  add({
    id: "view.zoomSelection", label: "Zoom to selection", group: "view", icon: Focus, shortcut: "Shift+Z",
    description: "Frame the selected parts, faces or edges.",
    reason: () => (api.selection.length ? null : "Select something first."),
    run: () => api.zoomTo([...api.selection]),
  });
  const planarIn = (args: unknown) => {
    const ref = (args as { ref?: unknown } | undefined)?.ref;
    return typeof ref === "string" ? (isPlanarRef(api, ref) ? ref : null) : api.selection.find((x) => isPlanarRef(api, x)) ?? null;
  };
  add({
    id: "view.normalTo", label: "Normal to", group: "view", icon: View, shortcut: "N",
    description: "Look straight at the selected plane or planar face.",
    params: schema({ ref: str("A plane or planar face ref") }),
    reason: () => (planarIn(undefined) ? null : "Select a plane or a flat face first."),
    reasonFor: (a) => (planarIn(a) ? null : "Pick a plane or a flat face: this one is curved."),
    run: (args) => {
      const r = planarIn(args);
      if (r) api.normalTo(r);
    },
  });

  // ------------------------------------------------ sketching and selection
  const PICK_ONLY: Record<string, string> = { vertex: "Pick only vertices.", edge: "Pick only edges.", face: "Pick only faces.", body: "Pick only bodies." };
  for (const [plane, label] of [["top", "Top"], ["front", "Front"], ["right", "Right"]] as const) {
    add({
      id: `sketch.on.${plane}`, label: tr("cmd.sketchOnPlane", { plane: phrase(label) }), group: "feature", icon: Sketch, keywords: ["sketch", "plane", plane, `Sketch on ${label} plane`],
      description: tr("cmd.sketchOnPlaneHint", { plane: phrase(label) }),
      reason: edit,
      run: () => api.sketchOn(`plane:${plane}`),
    });
  }
  add({
    id: "sketch.onSelection", label: "Sketch on face", group: "feature", icon: Sketch, keywords: ["sketch", "face", "plane"],
    description: "Start a sketch on the selected planar face or plane.",
    params: schema({ ref: str("A plane or planar face ref") }),
    reason: () => edit() ?? (planarIn(undefined) ? null : "Select a flat face or a plane first."),
    reasonFor: (a) => edit() ?? (planarIn(a) ? null : "Sketches go on planes and flat faces."),
    run: (args) => {
      const r = planarIn(args);
      if (r) api.sketchOn(r);
    },
  });
  for (const f of FILTERS) {
    add({
      id: `select.filter.${f.id}`, label: tr("cmd.selectFilter", { name: phrase(f.label) }), group: "select", icon: f.icon, shortcut: f.key,
      // "Pick only faces.": whole sentences per kind ("vertices", "bodies"), not "+s".
      description: f.id === "auto" ? "Pick whatever is under the cursor." : phrase(PICK_ONLY[f.id] ?? `Pick only ${f.label.toLowerCase()}s.`),
      reason: () => (api.sketching ? "The sketch has its own selection." : null),
      run: () => api.setFilter(f.id),
    });
  }
  add({
    id: "select.refs", label: "Select", group: "select", icon: MousePointerClick,
    description: "Select model references (faces, edges, parts, features, planes) by ref.",
    params: schema({ refs: strs('Refs such as "body:<id>", "face:<name>", "feature:<id>", "plane:top"') }, ["refs"]),
    run: (args) => api.setSelection(list((args as { refs?: unknown } | undefined)?.refs)),
  });
  add({
    id: "edit.copyName", label: "Copy name", group: "edit", icon: Copy,
    description: "Copy the name of the selected feature, part or reference.",
    params: schema({ ref: strs("Refs to name; defaults to the selection") }),
    reason: () => (api.selection.length ? null : "Select something first."),
    run: (args) => {
      const ref = (args as { ref?: unknown } | undefined)?.ref;
      const refs = ref != null ? list(ref) : [...api.selection];
      if (refs.length) api.copy(refs.map(api.describe).join(", "));
    },
  });
  add({
    id: "help.tool", label: "How this tool works", group: "help", icon: CircleHelp, hint: "F1",
    description: "Open help for the selected feature's tool.", params: featureArg,
    reason: () => someFeatures(undefined),
    run: (args) => {
      const f = oneFeature(args);
      api.help(f ? `tool:${f.kind}` : "");
    },
  });
  add({
    id: "edit.contextMenu", label: "Open the context menu", group: "edit", icon: SquareMenu, shortcut: "Shift+F10", keys: ["ContextMenu"],
    description: "Show the actions for the selection, as a right-click would.",
    // Disabled while focus is on a control outside the Component (the dock rail, the header): the
    // dispatcher then leaves the key alone, and the browser opens that control's own menu.
    reason: () => (api.sketching ? "The sketch has its own menus." : focusOutsideStudio() ? "Focus is outside the Component." : null),
    run: () => api.openMenu(),
  });
  add({
    id: "measure.selection", label: "Measure", group: "view", icon: Measure,
    description: "Select faces, edges or parts: the status bar shows area, length, size and the distance between two.",
    run: () => api.setFilter("auto"),
  });

  // ------------------------------------------------ export (C6, D-17)
  const blockedExportReason = () =>
    api.exportAllowed === false ? (api.exportBlockedReason ?? "You don't have permission to export this document.") : (api.exportBlockedReason ?? null);
  const exportReason = (format: ExportFormat) => {
    const blocked = blockedExportReason();
    if (blocked) return blocked;
    if (!api.canExport) return NEEDS_SERVER;
    if (!api.bodies.length) return "Nothing to export yet: model a part first.";
    if (format === "dxf" && !api.bodies.some((b) => b.kind === "sheet")) return "Needs a sheet-metal part (Sheet metal base).";
    return null;
  };
  for (const [format, label, description] of [
    ["step", "STEP (AP214)", "Exact geometry for other CAD tools."],
    ["stl", "STL", "A triangle mesh for 3D printing."],
    ["glb", "glTF Binary (.glb)", "PBR 3D mesh for web, AR QuickLook, and presentations."],
    ["dxf", "DXF (flat pattern)", "The sheet-metal flat pattern with bend lines."],
  ] as const) {
    add({
      id: `export.${format}`, label, group: "export", icon: FileDown, description,
      // The palette finds "export stl" by these: the label alone ("STL") reads well only inside the Export menu.
      keywords: ["export", "download", "all parts", format],
      reason: () => exportReason(format),
      run: () => {
        if (!exportReason(format)) api.exportAs(format);
      },
    });
  }

  // ------------------------------------------------ export one part (the canvas and Parts menus)
  const partArg = schema({ part: str("Part id or name; defaults to the selected part, or to the only one") });
  // With one part there is nothing to choose: asking to select it first was a riddle on a phone, where nothing says how.
  const partToExport = (args: unknown) => targetParts(api, args)[0] ?? ((args as { part?: unknown } | undefined)?.part == null && api.bodies.length === 1 ? api.bodies[0] : undefined);
  const partExportReason = (kind: BodyExportKind, args: unknown) => {
    const blocked = blockedExportReason();
    if (blocked) return blocked;
    const part = partToExport(args);
    if (!part) return api.bodies.length ? "Select a part first." : "Nothing to export yet: model a part first.";
    if (kind === "stl" || kind === "3mf") return canMeshExport(part) ? null : "This part has no mesh to export yet.";
    return api.exactExportReason;
  };
  for (const [kind, id, label, menuLabel, description] of [
    ["stl", "export.part.stl", "Export part as STL", "STL", "The part's view mesh as STL, at once: quick, but round holes look faceted."],
    ["stl-fine", "export.part.stlFine", "Export part as high-quality STL", "STL (high quality)", "The part tessellated finely by the server's exact kernel, for 3D printing."],
    ["3mf", "export.part.3mf", "Export part as 3MF", "3MF", "The part's view mesh as a 3MF package, with its name."],
    ["step", "export.part.step", "Export part as STEP", "STEP", "The part's exact geometry as STEP (AP214), from the server."],
  ] as const) {
    add({
      id, label, group: "export", icon: kind === "step" ? FileBox : FileDown, description, params: partArg,
      keywords: ["export", "download", "part", "body", menuLabel.toLowerCase()],
      menuLabel,
      reason: () => partExportReason(kind, undefined),
      reasonFor: (a) => partExportReason(kind, a),
      run: (args) => {
        const part = partToExport(args);
        if (part && !partExportReason(kind, args)) api.exportPart(part.id, kind);
      },
    });
  }
  // ------------------------------------------------ each part as its own file (the canvas and Parts menus, the Export menu)
  const partsArg = schema({ part: { type: "array", items: str("Part id or name"), description: "Parts to export; defaults to the selected parts, or every part" } as never });
  const exportSet = (args: unknown) => {
    const picked = targetParts(api, args);
    return (picked.length ? picked : api.bodies).filter((b) => b.kind !== "surface" && !b.ghost && canMeshExport(b));
  };
  const partsExportReason = (args: unknown) => {
    const blocked = blockedExportReason();
    if (blocked) return blocked;
    return exportSet(args).length ? null : "Nothing to export yet: model a part first.";
  };
  for (const [kind, id, label, menuLabel, description] of [
    ["stl-zip", "export.parts.stlZip", "Export each part as STL (zip)", "Each part as STL (.zip)", "One STL per part, each in its own frame and named after the part: the selected parts, or every part."],
    ["3mf", "export.parts.3mf", "Export each part into one 3MF", "Each part in one 3MF", "One 3MF with an object per part, laid out side by side for the slicer: the selected parts, or every part."],
  ] as const) {
    add({
      id, label, group: "export", icon: FileDown, description, params: partsArg,
      keywords: ["export", "download", "parts", "separate", "individual", "each", "print", kind === "3mf" ? "3mf" : "stl", "zip"],
      menuLabel,
      reason: () => partsExportReason(undefined),
      reasonFor: (a) => partsExportReason(a),
      run: (args) => {
        if (partsExportReason(args)) return;
        const set = exportSet(args);
        if (set.length) api.exportParts(set.map((b) => b.id), kind);
      },
    });
  }
  return out;
}

/** Commands by id, for menus that show a command with arguments. */
export type CommandIndex = ReadonlyMap<string, StudioCommand>;

/** Why a command cannot run with `args` now, or null. */
export function commandReason(c: StudioCommand, args?: unknown): string | null {
  return c.reasonFor ? c.reasonFor(args) : c.enabled?.() === false ? (c.disabledReason?.() ?? "Not available right now.") : null;
}

/** One menu item for a command run with `args`; its state comes from the command (UX-C: one registry). */
export function commandItem(cmds: CommandIndex, id: string, args?: unknown, over: { label?: string; danger?: boolean; icon?: IconComponent } = {}): MenuActionItem | null {
  const c = cmds.get(id);
  if (!c) return null;
  return {
    id: `${id}:${JSON.stringify(args ?? null)}`,
    label: over.label ?? c.label,
    icon: over.icon ?? c.icon,
    shortcut: effectiveShortcut(c.id, c.shortcut ?? c.hint),
    danger: over.danger,
    ...why(commandReason(c, args)),
    onSelect: () => c.run(args),
  };
}

export { plural, featureDef };

/** Whether keyboard focus is on something outside the Component (nothing focused counts as inside). */
function focusOutsideStudio(): boolean {
  if (typeof document === "undefined") return false;
  const el = document.activeElement;
  return !!el && el !== document.body && !el.closest(".studio");
}
