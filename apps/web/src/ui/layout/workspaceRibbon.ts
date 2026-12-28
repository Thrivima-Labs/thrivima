/**
 * Declarative specification for the Part Studio Section Ribbon.
 *
 * Maps each CAD workspace preset (Atelier, SolidCraft/Inventor, Fusion,
 * Sculpt & Surface, Maker & 3D Print) to ordered sections, logical groups,
 * and tool entries. Every tile invokes the exact same underlying CommandIndex
 * command (`feature.<kind>` or explicit command / panel id) — presets only
 * tailor vocabulary, ordering, and section focus for zero functionality divergence.
 */
import type { RibbonPresetId, RibbonSectionId } from "./screenLayout";

export interface RibbonToolSpec {
  /** Feature kind resolved to command `feature.<kind>`. */
  kind?: string;
  /** Explicit command id (e.g. `measure.selection`, `sheet.flatPattern`, `panel:dfm`). */
  commandId?: string;
  /** Preset-specific friendly display name (e.g. "Combine", "Work Plane"). */
  alias?: string;
  /** Optional tooltip description override. */
  description?: string;
  /** Subtle visual prominence for primary workflow starting actions. */
  emphasis?: "primary" | "default";
}

export interface RibbonGroupSpec {
  id: string;
  label: string;
  tools: readonly RibbonToolSpec[];
}

export interface RibbonSectionSpec {
  id: RibbonSectionId;
  label: string;
  description: string;
  groups: readonly RibbonGroupSpec[];
}

export const RIBBON_SECTION_META: Readonly<Record<RibbonSectionId, { label: string; description: string }>> = {
  model: { label: "Model", description: "Solid creation, modification, patterns, direct edit, and references." },
  sketch: { label: "Sketch", description: "2D sketches, 3D curves, helices, planes, and reference canvases." },
  surface: { label: "Surface", description: "Lofted, boundary, Class-A blend/match/fair, stitch, and trim surfaces." },
  print3d: { label: "3D Print", description: "Snap fits, lip & groove, print-in-place hinges, vents, bosses, and print check." },
  sheet: { label: "Sheet Metal", description: "Base sheets, flanges, hems, bends, forms, unfold/fold, and flat patterns." },
  frame: { label: "Frame", description: "Structural weldment members, trims, end caps, gussets, and cut lists." },
  inspect: { label: "Inspect", description: "Measure, section views, curvature/zebra analysis, DFM, mass, and FEA." },
  custom: { label: "Custom", description: "OpenSCAD, FeatureScript code features, and your pinned Custom Tools." },
};

type AliasMap = Partial<Record<string, string>>;

const k = (kind: string, opts?: Omit<RibbonToolSpec, "kind" | "commandId">): RibbonToolSpec => ({ kind, ...opts });
const cmd = (commandId: string, opts?: Omit<RibbonToolSpec, "kind" | "commandId">): RibbonToolSpec => ({ commandId, ...opts });

/** Applies preset-specific friendly tool names without duplicating group structure. */
function applyAliases(groups: readonly RibbonGroupSpec[], aliases: AliasMap): RibbonGroupSpec[] {
  return groups.map((g) => ({
    ...g,
    tools: g.tools.map((t) => {
      const key = t.kind ?? t.commandId ?? "";
      const alias = aliases[key] ?? t.alias;
      return alias ? { ...t, alias } : t;
    }),
  }));
}

// ---------------------------------------------------------------- base section groups

const MODEL_GROUPS: readonly RibbonGroupSpec[] = [
  {
    id: "sketch",
    label: "Sketch",
    tools: [k("sketch", { emphasis: "primary" })],
  },
  {
    id: "create",
    label: "Create",
    tools: [
      k("extrude", { emphasis: "primary" }),
      k("revolve"),
      k("sweep"),
      k("loft"),
      k("pipe"),
      k("thicken"),
    ],
  },
  {
    id: "modify",
    label: "Modify",
    tools: [
      k("fillet"),
      k("chamfer"),
      k("shell"),
      k("draft"),
      k("hole"),
      k("thread"),
      k("full_round", { alias: "Full Round" }),
      k("face_fillet", { alias: "Face Fillet" }),
    ],
  },
  {
    id: "pattern",
    label: "Pattern",
    tools: [
      k("linear_pattern"),
      k("circular_pattern"),
      k("curve_pattern"),
      k("mirror"),
    ],
  },
  {
    id: "direct",
    label: "Direct & Form",
    tools: [
      k("boolean"),
      k("split"),
      k("transform"),
      k("rib"),
      k("dome"),
      k("deform"),
      k("offset_face"),
      k("move_face"),
      k("delete_face"),
    ],
  },
  {
    id: "reference",
    label: "Reference",
    tools: [
      k("plane"),
      k("canvas"),
      k("import"),
      k("derived"),
    ],
  },
];

const SKETCH_GROUPS: readonly RibbonGroupSpec[] = [
  {
    id: "new-sketch",
    label: "New Sketch",
    tools: [k("sketch", { emphasis: "primary" })],
  },
  {
    id: "curves-3d",
    label: "3D Curves",
    tools: [k("sketch3d"), k("helix"), k("composite_curve")],
  },
  {
    id: "sketch-ref",
    label: "Reference",
    tools: [k("plane"), k("canvas"), k("decal")],
  },
];

const SURFACE_GROUPS: readonly RibbonGroupSpec[] = [
  {
    id: "surface-create",
    label: "Create",
    tools: [
      k("surface_extrude", { emphasis: "primary" }),
      k("surface_loft"),
      k("boundary_surface"),
      k("fill"),
      k("offset_surface"),
      k("dome"),
    ],
  },
  {
    id: "surface-classa",
    label: "Class-A & Sculpt",
    tools: [
      k("blend_surface"),
      k("match_surface"),
      k("fair_surface"),
      k("surface_fillet"),
      k("deform"),
    ],
  },
  {
    id: "surface-stitch",
    label: "Stitch & Trim",
    tools: [
      k("knit"),
      k("trim"),
      k("extend_surface"),
      k("untrim"),
      k("unstitch"),
      k("reverse_normal"),
      k("thicken"),
    ],
  },
];

const SURFACE_ANALYZE_GROUP: RibbonGroupSpec = {
  id: "surface-analyze",
  label: "Analyze",
  tools: [
    cmd("panel:analysis", { alias: "Curvature & Zebra", description: "Inspect surface curvature combs, zebra stripes, and draft" }),
    cmd("panel:section", { alias: "Section", description: "Slice the model to inspect wall thickness and continuity" }),
  ],
};

const PRINT3D_GROUPS: readonly RibbonGroupSpec[] = [
  {
    id: "print-joints",
    label: "Fasteners & Joints",
    tools: [
      k("snap_fit", { alias: "Snap Fit", emphasis: "primary", description: "Cantilever snap-fit clip with print clearance" }),
      k("lip_groove", { alias: "Lip & Groove", description: "Mating enclosure lip and groove alignment seam" }),
      k("print_hinge", { alias: "Print Hinge", description: "Print-in-place knuckle hinge with clearance gap" }),
      k("screw_boss", { alias: "Screw Boss", description: "Heat-set insert or self-tapping screw boss" }),
    ],
  },
  {
    id: "print-bed",
    label: "Bed & Airflow",
    tools: [
      k("split_with_pins", { alias: "Split w/ Pins", description: "Split oversized parts with registration pins for smaller print beds" }),
      k("vent_grill", { alias: "Vent Grill", description: "Parametric slotted or honeycomb ventilation grill" }),
      k("lightening_window", { alias: "Lightening Window", description: "Weight-saving pocket and rib cutout" }),
      k("belt_pulley", { alias: "Belt Pulley", description: "Timing belt pulley with flange and bore" }),
    ],
  },
  {
    id: "print-prep",
    label: "Solid Prep",
    tools: [
      k("shell"),
      k("fillet"),
      k("chamfer"),
      k("hole"),
    ],
  },
  {
    id: "print-check",
    label: "Verify",
    tools: [
      cmd("panel:dfm", { alias: "Print Check", description: "Check overhangs, thin walls, and 3D printability" }),
      cmd("measure.selection", { alias: "Measure", description: "Measure clearances, gaps, and wall thickness" }),
    ],
  },
];

const SHEET_GROUPS: readonly RibbonGroupSpec[] = [
  {
    id: "sheet-base",
    label: "Base & Bends",
    tools: [
      k("sheet_metal", { emphasis: "primary" }),
      k("convert_sheet_metal"),
      k("flange"),
      k("hem"),
      k("sketched_bend"),
      k("jog"),
      k("sheet_form"),
      k("unfold"),
      k("fold"),
    ],
  },
  {
    id: "sheet-output",
    label: "Output",
    tools: [
      cmd("sheet.flatPattern", { alias: "Flat Pattern", description: "Preview and export the unfolded flat pattern" }),
      cmd("sheet.rules", { alias: "Sheet Rules", description: "Thickness, K-factor, and bend radius defaults" }),
    ],
  },
];

const FRAME_GROUPS: readonly RibbonGroupSpec[] = [
  {
    id: "frame-structure",
    label: "Structure",
    tools: [
      k("frame", { emphasis: "primary" }),
      k("trim_extend"),
      k("end_cap"),
      k("gusset"),
      k("weld_bead"),
    ],
  },
  {
    id: "frame-lists",
    label: "Lists",
    tools: [
      cmd("weld.profiles", { alias: "Profiles", description: "Browse structural tube and extrusion profiles" }),
      cmd("frame.cutList", { alias: "Cut List", description: "Inspect member lengths and miter angles" }),
    ],
  },
];

const INSPECT_GROUPS: readonly RibbonGroupSpec[] = [
  {
    id: "inspect-verify",
    label: "Measure & Verify",
    tools: [
      cmd("measure.selection", { alias: "Measure", emphasis: "primary", description: "Measure distance, angle, radius, and area" }),
      cmd("panel:section", { alias: "Section", description: "Cut an interactive cross-section through the model" }),
      cmd("panel:analysis", { alias: "Analysis", description: "Draft, curvature, zebra, and wall thickness analysis" }),
      cmd("panel:dfm", { alias: "Manufacturability", description: "Run DFM and 3D-printability checks" }),
      cmd("panel:mass-properties", { alias: "Mass", description: "Volume, mass, center of gravity, and inertia" }),
      cmd("analysis.fea", { alias: "FEA Stress", description: "Finite-element stress and deflection study" }),
    ],
  },
];

const CUSTOM_GROUPS: readonly RibbonGroupSpec[] = [
  {
    id: "custom-code",
    label: "Code & Scripts",
    tools: [
      k("scad", { alias: "OpenSCAD", description: "Parametric OpenSCAD geometry feature" }),
      k("script", { alias: "Script", description: "Procedural script feature" }),
    ],
  },
];

// ---------------------------------------------------------------- preset builders

interface PresetOverrides {
  order: readonly RibbonSectionId[];
  sectionLabels?: Partial<Record<RibbonSectionId, string>>;
  aliases?: AliasMap;
  extraSurfaceGroups?: readonly RibbonGroupSpec[];
}

function buildPreset(o: PresetOverrides): readonly RibbonSectionSpec[] {
  const aliases = o.aliases ?? {};
  const label = (id: RibbonSectionId) => o.sectionLabels?.[id] ?? RIBBON_SECTION_META[id].label;
  const byId: Record<RibbonSectionId, RibbonSectionSpec> = {
    model: {
      id: "model",
      label: label("model"),
      description: RIBBON_SECTION_META.model.description,
      groups: applyAliases(MODEL_GROUPS, aliases),
    },
    sketch: {
      id: "sketch",
      label: label("sketch"),
      description: RIBBON_SECTION_META.sketch.description,
      groups: applyAliases(SKETCH_GROUPS, aliases),
    },
    surface: {
      id: "surface",
      label: label("surface"),
      description: RIBBON_SECTION_META.surface.description,
      groups: applyAliases([...SURFACE_GROUPS, ...(o.extraSurfaceGroups ?? [])], aliases),
    },
    print3d: {
      id: "print3d",
      label: label("print3d"),
      description: RIBBON_SECTION_META.print3d.description,
      groups: applyAliases(PRINT3D_GROUPS, aliases),
    },
    sheet: {
      id: "sheet",
      label: label("sheet"),
      description: RIBBON_SECTION_META.sheet.description,
      groups: applyAliases(SHEET_GROUPS, aliases),
    },
    frame: {
      id: "frame",
      label: label("frame"),
      description: RIBBON_SECTION_META.frame.description,
      groups: applyAliases(FRAME_GROUPS, aliases),
    },
    inspect: {
      id: "inspect",
      label: label("inspect"),
      description: RIBBON_SECTION_META.inspect.description,
      groups: applyAliases(INSPECT_GROUPS, aliases),
    },
    custom: {
      id: "custom",
      label: label("custom"),
      description: RIBBON_SECTION_META.custom.description,
      groups: applyAliases(CUSTOM_GROUPS, aliases),
    },
  };
  return o.order.map((id) => byId[id]);
}

export const WORKSPACE_RIBBONS: Readonly<Record<RibbonPresetId, readonly RibbonSectionSpec[]>> = {
  atelier: buildPreset({
    order: ["model", "sketch", "surface", "print3d", "sheet", "frame", "inspect", "custom"],
    sectionLabels: { sheet: "Sheet" },
    aliases: {
      "panel:dfm": "Print & DFM",
    },
  }),
  solidcraft: buildPreset({
    order: ["model", "sketch", "surface", "sheet", "print3d", "frame", "inspect", "custom"],
    sectionLabels: {
      model: "3D Model",
      surface: "Surfaces",
      sheet: "Sheet Metal",
      frame: "Weldments",
      inspect: "Evaluate",
    },
    aliases: {
      extrude: "Extrude",
      boolean: "Combine",
      plane: "Work Plane",
      surface_extrude: "Extrude Surface",
      surface_loft: "Loft Surface",
      linear_pattern: "Rect Pattern",
      circular_pattern: "Circ Pattern",
      "panel:mass-properties": "Mass Props",
      "panel:dfm": "DFM Check",
      "analysis.fea": "Simulation",
    },
  }),
  fusion: buildPreset({
    order: ["model", "surface", "sheet", "print3d", "sketch", "frame", "inspect", "custom"],
    sectionLabels: {
      model: "Solid",
      surface: "Surface",
      sheet: "Sheet Metal",
      print3d: "3D Print",
      inspect: "Inspect",
    },
    aliases: {
      boolean: "Combine",
      plane: "Construct Plane",
      linear_pattern: "Rect Pattern",
      circular_pattern: "Circular Pattern",
      transform: "Move / Copy",
      offset_face: "Press Pull",
      knit: "Stitch",
      "panel:section": "Section Analysis",
      "panel:analysis": "Zebra & Curvature",
      "panel:dfm": "Print Check",
      "panel:mass-properties": "Properties",
    },
  }),
  surface: buildPreset({
    order: ["surface", "sketch", "model", "inspect", "print3d", "sheet", "frame", "custom"],
    sectionLabels: {
      surface: "Surface",
      model: "Solid",
      sheet: "Sheet",
    },
    aliases: {
      sketch3d: "3D Curve",
      composite_curve: "Join Curves",
      surface_loft: "Loft Surface",
      boundary_surface: "Patch",
      blend_surface: "Blend",
      match_surface: "Match",
      fair_surface: "Fair",
      deform: "Sculpt",
      knit: "Join",
      unstitch: "Explode",
      "panel:analysis": "Curvature & Zebra",
    },
    extraSurfaceGroups: [SURFACE_ANALYZE_GROUP],
  }),
  maker: buildPreset({
    order: ["print3d", "model", "sketch", "inspect", "surface", "sheet", "frame", "custom"],
    sectionLabels: {
      print3d: "3D Print",
      model: "Model",
      sheet: "Sheet",
    },
    aliases: {
      "panel:dfm": "Print Check",
      "panel:mass-properties": "Weight & Filament",
    },
  }),
};

/** Ordered ribbon sections for a preset, filtered to the user's visible sections. */
export function getRibbonSections(preset: RibbonPresetId, visibleSections?: readonly RibbonSectionId[]): readonly RibbonSectionSpec[] {
  const all = WORKSPACE_RIBBONS[preset] ?? WORKSPACE_RIBBONS.atelier;
  if (!visibleSections || !visibleSections.length) return all;
  const visible = new Set(visibleSections);
  const filtered = all.filter((s) => visible.has(s.id));
  return filtered.length ? filtered : all;
}

/** Looks up one section spec in a preset, falling back to the preset's first section. */
export function getRibbonSection(preset: RibbonPresetId, section: RibbonSectionId): RibbonSectionSpec {
  const all = WORKSPACE_RIBBONS[preset] ?? WORKSPACE_RIBBONS.atelier;
  return all.find((s) => s.id === section) ?? all[0];
}

/** Collects every resolved command id referenced by a preset's ribbon. */
export function allRibbonCommandIds(preset: RibbonPresetId = "atelier"): string[] {
  const out: string[] = [];
  for (const sec of WORKSPACE_RIBBONS[preset]) {
    for (const g of sec.groups) {
      for (const tool of g.tools) {
        if (tool.commandId) out.push(tool.commandId);
        else if (tool.kind) out.push(`feature.${tool.kind}`);
      }
    }
  }
  return [...new Set(out)];
}
