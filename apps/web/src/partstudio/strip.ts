/**
 * The Component tool strip's structure (docs/design/IA.md section 2): which
 * tools it names, which cluster holds the rest, and the one "next step" mark.
 * Data only, so the rule "no tool was lost and none moved" is a test.
 *
 * The strip is five clusters in a fixed order, named for intent: Sketch,
 * Create, Modify, Pattern, Insert, and Check at the end. Seven tools are
 * named on it; every other tool is one press away in its cluster's list and
 * in Find tool. A tool's place is a property of this table, never of how
 * wide the window is or which panel is open.
 */
import type { Feature } from "../doc/types";

/** The tools the strip names, in strip order. Seven is the limit (IA.md 2.2). */
export const STRIP_PRIMARY = ["sketch", "extrude", "revolve", "fillet", "chamfer", "hole", "linear_pattern"] as const;
export type StripPrimary = (typeof STRIP_PRIMARY)[number];
export const STRIP_PRIMARY_MAX = 7;

export type StripEntry =
  /** A feature kind: the command `feature.<kind>`. */
  | string
  /** Another command, by id. */
  | { command: string; label?: string }
  /** A caption above the entries that follow. */
  | { heading: string }
  /** A list inside the list. */
  | { submenu: string; label: string; entries: StripEntry[] };

export type StripClusterId = "sketch" | "create" | "modify" | "pattern" | "insert";

export interface StripCluster {
  id: StripClusterId;
  /** The group's name, and the word on its list button. */
  label: string;
  /** Named tools, in order. A tool with `family` is a split button holding those commands too. */
  primary: { kind: StripPrimary; family?: string[] }[];
  /** Everything else of this intent; empty when the named tools are all there is. */
  more: StripEntry[];
}

export const STRIP_CLUSTERS: readonly StripCluster[] = [
  { id: "sketch", label: "Sketch", primary: [{ kind: "sketch" }], more: [] },
  {
    id: "create",
    label: "Create",
    primary: [{ kind: "extrude", family: ["feature.extrude", "feature.extrude_cut"] }, { kind: "revolve" }],
    more: [
      { heading: "Solid" }, "sweep", "loft", "pipe", "thicken", "dome",
      { heading: "Form" }, "rib", "wrap", "coil", "spring",
      { heading: "Curve" }, "sketch3d", "helix", "composite_curve",
      { heading: "Frame" }, "frame", "trim_extend", "end_cap", "gusset", "weld_bead", { command: "weld.profiles", label: "Profiles…" }, { command: "frame.cutList" },
      { heading: "More" },
      { submenu: "sheet-metal", label: "Sheet metal", entries: ["sheet_metal", "convert_sheet_metal", "flange", "hem", "sketched_bend", "jog", "sheet_form", "unfold", "fold", { command: "sheet.flatPattern" }, { command: "sheet.rules" }] },
      { submenu: "surface", label: "Surface", entries: ["surface_extrude", "surface_loft", "boundary_surface", "fill", "offset_surface", "knit", "trim", "extend_surface", "surface_fillet", "match_surface", "blend_surface", "fair_surface", "untrim", "unstitch", "reverse_normal"] },
      { submenu: "code", label: "Code", entries: ["scad", "script"] },
    ],
  },
  {
    id: "modify",
    label: "Modify",
    primary: [{ kind: "fillet" }, { kind: "chamfer" }, { kind: "hole" }],
    more: [
      { heading: "Shape" }, "shell", "draft", "thread",
      { heading: "Direct edit" }, "offset_face", "move_face", "delete_face", "replace_face", "deform",
      // Boolean and Mate open a list of their own (their operations and types): StudioToolbar builds those.
      { heading: "Parts" }, "boolean", "transform", "mate", "split", "remove_parts",
    ],
  },
  { id: "pattern", label: "Pattern", primary: [{ kind: "linear_pattern", family: ["feature.linear_pattern", "feature.circular_pattern", "feature.curve_pattern", "feature.mirror"] }], more: [] },
  {
    id: "insert",
    label: "Insert",
    primary: [],
    more: [{ heading: "Reference" }, "plane", { command: "feature.tangent_plane" }, "canvas", { command: "canvas.trace" }, "decal", { heading: "Parts" }, "import", "derived", "library"],
  },
];

/**
 * The questions a model can be asked, in the order the Check list shows them:
 * a Component command, a dock panel (`panel:<id>`, opened where the rail would
 * open it) or an app command. The list names what the rail shows as icons.
 */
export const STRIP_CHECK = ["measure.selection", "panel:mass-properties", "panel:section", "panel:analysis", "analysis.fea", "panel:dfm", "panel:pmi", "generative.parametric", "generative.study"] as const;

/** Every command id the strip reaches, lists included. */
export function stripCommands(clusters: readonly StripCluster[] = STRIP_CLUSTERS): string[] {
  const out: string[] = [];
  const walk = (entries: readonly StripEntry[]) => {
    for (const e of entries) {
      if (typeof e === "string") out.push(`feature.${e}`);
      else if ("command" in e) out.push(e.command);
      else if ("submenu" in e) walk(e.entries);
    }
  };
  for (const c of clusters) {
    for (const p of c.primary) out.push(`feature.${p.kind}`, ...(p.family ?? []));
    walk(c.more);
  }
  return [...new Set(out)];
}

/**
 * Find tool's matcher (StudioToolbar), shared with the phone's Tools sheet:
 * every word in the label, keywords or description, ranked so typing a tool's
 * name and pressing Enter runs that tool: an exact name, then names starting
 * with the query, then names containing every word, then keyword or
 * description matches. List order within each rank.
 */
export function matchTools<T extends { label: string; keywords?: readonly string[]; description?: string }>(items: readonly T[], q: string): T[] {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const query = words.join(" ");
  const rank = (label: string) => (label === query ? 0 : label.startsWith(query) ? 1 : words.every((w) => label.includes(w)) ? 2 : 3);
  return items
    .filter((c) => {
      const hay = [c.label, ...(c.keywords ?? []), c.description ?? ""].join(" ").toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .map((c, i) => ({ c, i, r: rank(c.label.toLowerCase()) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.c);
}

// ---------------------------------------------------------------- the next step

export interface StripHint {
  /** The named tool that gets the mark, when the step is one of the seven. */
  tool: StripPrimary | null;
  /** What the hint says: "Next: Extrude". */
  label: string;
  /** Why, in a sentence: "Sketch 1 is not used yet. Extrude is the usual next step." */
  reason: string;
}

const isPrimary = (kind: string): kind is StripPrimary => (STRIP_PRIMARY as readonly string[]).includes(kind);

/** The strip tool a suggested command belongs to ("feature.extrude", "sketch.on.top"), or null. */
export function toolOfCommand(id: string): StripPrimary | null {
  if (id.startsWith("sketch.on")) return "sketch";
  const kind = id.startsWith("feature.") ? id.slice(8) : "";
  return isPrimary(kind) ? kind : null;
}

/**
 * The last sketch in the list, when nothing uses it: the one state of the
 * tree that has a usual next step of its own. `used` holds the sketches a
 * later feature builds on (references.ts consumedSketches).
 */
export function unusedLastSketch(features: readonly Feature[], used: ReadonlySet<string>): Feature | null {
  for (let i = features.length - 1; i >= 0; i--) {
    const f = features[i];
    if (f.suppressed) continue;
    return f.kind === "sketch" && !used.has(f.id) ? f : null;
  }
  return null;
}
