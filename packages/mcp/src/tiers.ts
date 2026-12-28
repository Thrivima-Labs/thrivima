/**
 * The MCP server's everyday tool list (`--tools everyday`).
 *
 * An MCP client sends the server's whole tool list to its model on every
 * step, and the full list is 322 tools, ~750 KB of JSON Schema (~187k
 * tokens): 98% of what an agent's requests carried in the benchmark
 * (tools/mcp-bench/RESULTS.md), and enough by itself to put every request in
 * a model's long-prompt price tier. The in-app Assistant and Talk already
 * declare a core set and reach the rest on demand (ai-core's toolTiers.ts);
 * this is the same for MCP clients:
 *
 * - the tools most modelling uses are listed, in a compact form: repeated
 *   field descriptions said once, the two sketch tools with their everyday
 *   shapes, the sentences every tool repeats left to the server's
 *   instructions;
 * - search_tools finds any other tool by what it does, tool_schema gives its
 *   full parameters, and use_tool calls it through the same checked path.
 *
 * Every tool still exists and is validated against its full schema; only
 * what is listed changes. A client that calls an unlisted tool by name is
 * served too.
 */
import {
  compactDeclaration,
  everydayCreateSketch,
  everydayEditSketch,
  gist,
  schemaResult,
  SCHEMA_TOOL,
  signature,
  SIM_TOOL_NAMES,
  unwrapUse,
  USE_TOOL,
  type JsonSchema,
  type ToolDef,
  type ToolResult,
} from "@graphicad/ai-core";
import type { McpTools } from "./tools";

export const SEARCH_TOOL = "search_tools";

/**
 * Listed in full. Kept lean on purpose: a listed tool is paid for on every
 * step, an unlisted one costs one extra step when it is needed, so a large
 * tool earns its place only if most sessions use it (add_hole is 13 KB and
 * add_plane 4 KB: both are one use_tool away).
 */
export const MCP_CORE: ReadonlySet<string> = new Set([
  // documents and tabs
  "list_documents", "create_document", "get_document", "create_tab",
  // reading the model, visual critique & large-tree navigation (3-Zoom: outline -> DAG -> feature)
  "list_features", "get_feature", "get_dependencies", "lint_feature_tree", "inspect_geometry",
  "list_bodies", "find_faces", "find_edges", "measure", "capture_view",
  // atomic batching, bulk variables and undo (set_variables sets 1 or many in one call)
  "batch", "set_variables",
  "edit_feature", "delete_feature", "undo",
  // sketches
  "create_sketch", "edit_sketch", "sketch_vocabulary",
  // everyday & freeform/sculpting features (prismatic + loft + NURBS/FFD deform)
  "add_extrude", "add_revolve", "add_loft", "deform", "inspect_face_uv",
  "add_fillet", "add_chamfer", "add_shell",
  "add_linear_pattern", "add_circular_pattern", "add_mirror", "add_boolean",
  // files out
  "export",
]);

const EVERYDAY_CAPTURE_VIEW_KEYS = new Set(["document_id", "branch", "tab", "view", "quality", "perspective", "zebra", "focus", "width", "height"]);

function everydayCaptureView(d: ToolDef): ToolDef {
  const p = d.parameters as { properties?: Record<string, JsonSchema> };
  if (!p.properties) return d;
  const properties = Object.fromEntries(Object.entries(p.properties).filter(([k]) => EVERYDAY_CAPTURE_VIEW_KEYS.has(k)));
  return {
    ...d,
    description:
      "Render a PNG of the Component or Assembly (iso/front/back/top/left/right; perspective: true for photographic view; zebra: true for Class-A curvature stripes; quality: draft/standard/hero; focus: part names). Call tool_schema([\"capture_view\"]) for advanced framing/section/perf options.",
    parameters: { ...d.parameters, properties },
  };
}

function everydayDeform(d: ToolDef): ToolDef {
  const p = d.parameters as { properties?: Record<string, JsonSchema> };
  if (!p.properties) return d;
  const short: Record<string, string> = {
    mode: 'face_cage (default: push four-sided face cage) or body_cage (3D FFD lattice over whole body)',
    faces: 'Target face refs (find_faces; run inspect_face_uv first for face_cage)',
    grid: 'face_cage grid [u, v] (2–12, default [4, 4])',
    moves: 'face_cage moves: [{u, v, dn? (normal mm), xyz? ([x,y,z] mm), face?}]',
    falloff_mm: 'Smooth neighbor falloff radius in mm (default 0)',
    falloff_profile: 'Falloff curve: cosine (default) or cubic',
    continuity: 'Border continuity: g0, g1 (default), or g2 (needs tangent neighbor)',
    lock_border: 'true (default) keeps border fixed; false stretches neighbors',
    symmetry: 'Mirror moves across plane ref or {plane: "plane:right"}',
    lattice: 'body_cage 3D lattice [nx, ny, nz] (2–6, default [3, 3, 3])',
    lattice_moves: 'body_cage moves: [{i, j, k, xyz: [dx, dy, dz]}]',
    refit_tolerance_mm: 'Surface refit tolerance mm (default 0.05)',
    dry_run: 'true previews deviation/border gaps without saving',
    feature: 'Existing Deform feature id/name to edit in-place',
    name: 'Feature name',
  };
  const properties: Record<string, JsonSchema> = {};
  for (const [k, v] of Object.entries(p.properties)) {
    properties[k] = short[k] ? ({ ...v, description: short[k] } as JsonSchema) : v;
  }
  return {
    ...d,
    description:
      'Sculpt compound curvature (hood crown, domed roof, flared arches, organic bulges, body taper) via NURBS face_cage or 3D body_cage FFD lattice. Call inspect_face_uv first for face_cage; preview with dry_run: true. Example: {"faces":["face:F1.end"],"grid":[4,4],"moves":[{"u":1,"v":1,"dn":6},{"u":2,"v":1,"dn":6}],"continuity":"g2","dry_run":true}.',
    parameters: { ...d.parameters, properties },
  };
}

function everydayLoft(d: ToolDef): ToolDef {
  const p = d.parameters as { properties?: Record<string, JsonSchema> };
  if (!p.properties) return d;
  const keep = new Set([
    "document_id", "branch", "tab", "name", "before", "after",
    "profiles", "guides", "operation", "merge_scope", "closed",
    "start_condition", "end_condition", "start_magnitude", "end_magnitude",
  ]);
  const properties = Object.fromEntries(Object.entries(p.properties).filter(([k]) => keep.has(k)));
  return {
    ...d,
    description:
      'Loft a smooth solid through 2+ station profiles (sketch regions or planar faces on offset add_plane stations), optionally guided by guide curves. Ideal for tapered, curved, aerodynamic or automotive bodies (model +X half, then add_mirror). Call tool_schema(["add_loft"]) for thin-wall/advanced options.',
    parameters: { ...d.parameters, properties },
  };
}

function dropProps(d: ToolDef, drop: (k: string) => boolean, note: string): ToolDef {
  const p = d.parameters as { properties?: Record<string, JsonSchema> };
  if (!p.properties) return d;
  const properties = Object.fromEntries(Object.entries(p.properties).filter(([k]) => !drop(k)));
  return { ...d, description: `${d.description} ${note}`, parameters: { ...d.parameters, properties } };
}

const everydayExtrude = (d: ToolDef): ToolDef =>
  dropProps(
    d,
    (k) => k === "flip_rule" || k === "thin_curves" || k === "thickness2" || k.startsWith("second_"),
    'Call tool_schema(["add_extrude"]) for two-sided/thin-curve options.',
  );

const everydayRevolve = (d: ToolDef): ToolDef =>
  dropProps(
    d,
    (k) => k === "thin_curves" || k === "thickness2" || k.startsWith("second_"),
    'Call tool_schema(["add_revolve"]) for two-sided/thin-curve options.',
  );

const everydayLinearPattern = (d: ToolDef): ToolDef =>
  dropProps(
    d,
    (k) => k.startsWith("second_") || k === "skip_instances",
    'Call tool_schema(["add_linear_pattern"]) for 2D/skip_instances options.',
  );

const EVERYDAY: Record<string, (d: ToolDef) => ToolDef> = {
  create_sketch: everydayCreateSketch,
  edit_sketch: everydayEditSketch,
  capture_view: everydayCaptureView,
  deform: everydayDeform,
  add_loft: everydayLoft,
  add_extrude: everydayExtrude,
  add_revolve: everydayRevolve,
  add_linear_pattern: everydayLinearPattern,
};

/** Sentences the catalogue and the document wrapper add to every tool; the server's instructions say them once. */
const REPEATED = [
  " The rebuild is checked before the change is kept; a failure comes back with the kernel's message and nothing is added.",
  " The rebuild is checked before the change is kept.",
  " Saved straight to the document: each change is rebuilt and checked first, and a change that breaks a feature is not saved.",
  " Saved straight to the document as one change.",
];

const DOC_ARGS: Record<string, JsonSchema> = {
  document_id: { type: "string", description: "Document id" },
  branch: { type: "string", description: "Branch (default main)" },
  tab: { type: "string", description: "Tab id or name (default: the first Component)" },
};

/** Repeated feature-placement/scope fields shortened once across listed tools (full schemas stay in tool_schema). */
const SHARED_FEATURE_ARGS: Record<string, JsonSchema> = {
  before: { type: "string", description: "Insert before feature id/name" },
  after: { type: "string", description: "Insert after feature id/name" },
  compact: { type: "boolean", description: "Compact reply" },
  configuration: { type: "string", description: "Configuration id/name" },
  merge_scope: { type: "array", items: { type: "string" }, description: "Target body refs (empty = all)" },
};

/** Strip JSON Schema validation boilerplate enforced server-side anyway (saves ~12–15 KB on listed schemas without losing any field, type, enum, or constraint). */
function stripSchemaNoise(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(stripSchemaNoise);
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === "additionalProperties" && v === false) continue;
    if (k === "minLength" && v === 1) continue;
    out[k] = stripSchemaNoise(v);
  }
  return out;
}

/** A listed tool without what every tool repeats: the shared sentences, the long document arguments, the older spellings of `tab`. */
function lean(t: ToolDef): ToolDef {
  let description = t.description;
  for (const s of REPEATED) description = description.replace(s, "");
  const p = t.parameters as { properties?: Record<string, JsonSchema> };
  if (!p.properties) return { ...t, description };
  const properties: Record<string, JsonSchema> = {};
  for (const [k, v] of Object.entries(p.properties)) {
    // An alias (aliases.ts) is still accepted; it need not be listed.
    if (typeof v.description === "string" && v.description.startsWith("Same as ")) continue;
    properties[k] = (DOC_ARGS[k] ?? SHARED_FEATURE_ARGS[k] ?? stripSchemaNoise(v)) as JsonSchema;
  }
  const rest = stripSchemaNoise({ ...t.parameters, properties }) as JsonSchema;
  // Trim redundant multi-sentence legacy/thin-wall notes already discoverable via tool_schema.
  description = description
    .replace(/ Extrudes listed without flip_rule 2 were saved under the old rule, where remove's flip meant along the normal\./g, "")
    .replace(/ thin one_side \| other_side \| midplane \| two_sides builds a wall of thickness[\s\S]*?works as for a full profile\./g, " Supports thin walls via thin/thin_curves/thickness.");
  return { ...t, description, parameters: rest };
}

export const EVERYDAY_INSTRUCTIONS = `

This server lists its everyday tools only (prompt-cache stable). Every other tool exists too: ${SEARCH_TOOL} finds tools by intent or CAD synonyms (pass include_schema: true to get full parameters in the same call, avoiding a separate ${SCHEMA_TOOL} round-trip), ${SCHEMA_TOOL} gives full parameters, and ${USE_TOOL} calls any unlisted tool.`;

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
/** A tool answered here; its run is never reached. */
const meta = (name: string, description: string, parameters: JsonSchema, mutates: boolean): ToolDef => ({ name, description, parameters, mutates, run: async () => ({ ok: false, error: `${name} is answered by the server.` }) });

const asObject = (args: unknown): Record<string, unknown> => (args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {});

const STEM = (w: string) => (w.length > 4 && w.endsWith("ing") ? w.slice(0, -3) : w.length > 3 && w.endsWith("es") && !w.endsWith("ees") ? w.slice(0, -2) : w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w);

const tokenize = (s: string): string[] =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1)
    .map(STEM);

/**
 * CAD semantic concept clusters: bridges everyday engineering phrasing and
 * synonyms to Thrivima's canonical tool terminology (lightweight semantic layer
 * fused with BM25 via Reciprocal Rank Fusion).
 */
const CAD_CONCEPTS: readonly { triggers: readonly string[]; boost: readonly string[] }[] = [
  { triggers: ["vent", "cooling", "louver", "lance", "stamp", "punch", "dimple", "emboss"], boost: ["sheet_form", "emboss", "sheet_metal", "louver", "lance"] },
  { triggers: ["collide", "collision", "clash", "crash", "intersect", "overlap", "clearance", "gap"], boost: ["exact_interference", "check_interference", "get_relations", "interference", "ignore_interference"] },
  { triggers: ["raycast", "ray", "line of sight", "probe", "hit", "section area", "cross section", "area profile", "boundary normal", "outward normal", "crease", "sharp edge"], boost: ["raycast_part", "section_area", "boundary_normals", "exact_interference"] },
  { triggers: ["repro", "reproducer", "bug", "kernel", "failing", "diagnostic", "diagnose", "debug"], boost: ["capture_kernel_repro", "lint_feature_tree", "get_feature", "regenerate"] },
  { triggers: ["hollow", "cavity", "wall", "thin", "enclosure", "shell"], boost: ["add_shell", "thickness_analysis", "generate_enclosure"] },
  { triggers: ["gear", "ratio", "spin", "mesh", "rack", "pinion", "screw", "cam", "follower"], boost: ["add_relation", "add_cam_coupling", "set_cam_profile", "add_motion_link"] },
  { triggers: ["laser", "flatten", "unfold", "nest", "sheet", "bend", "brake", "flange", "hem", "jog", "cutlist"], boost: ["flat_pattern", "nest_sheets", "cut_preflight", "cut_list", "add_flange", "add_contour_flange", "add_sketched_bend", "add_hem", "add_jog", "add_sheet_metal", "add_unfold", "add_fold"] },
  { triggers: ["pareto", "optimize", "optimise", "inverse", "tradeoff", "lightest", "cheapest", "stiffest", "generative", "topology", "lattice"], boost: ["discover_parametric_vars", "create_parametric_study", "run_parametric_study", "list_parametric_candidates", "compare_parametric_candidates", "apply_parametric_candidate", "create_gen_study", "create_shape_study"] },
  { triggers: ["stress", "load", "deflection", "strength", "fea", "fem", "simulation", "safety", "factor", "yield", "von", "hold", "carry", "support", "kg", "withstand", "thermal", "heat", "temperature", "convection", "cfd", "airflow", "fan", "vibration", "modal", "frequency", "resonance", "buckling", "fatigue", "cycles", "beam", "truss", "nonlinear", "plastic", "drop", "impact", "shock"], boost: ["check_strength", "fea_material", "add_fea_fixture", "add_fea_load", "fea_setup", "run_fea", "fea_results", "capture_fea_view", "run_thermal_fea", "run_modal_fea", "run_buckling_fea", "run_fatigue_fea", "run_airflow_cfd", "run_beam_fea", "run_nonlinear_fea", "run_drop_impact_fea"] },
  { triggers: ["3d print", "print", "snap", "clip", "lip", "groove", "hinge", "print-in-place", "grill", "vent", "split", "bed", "dovetail", "pin", "boss", "lightening", "pulley", "timing", "belt", "gt2", "htd", "slicer", "bambu", "orca", "prusa"], boost: ["add_snap_fit", "add_lip_groove", "add_print_hinge", "add_vent_grill", "add_split_with_pins", "add_screw_boss", "add_lightening_window", "add_belt_pulley", "export_for_slicer", "belt_pulley_calc", "print_check", "print_orientation_study"] },
  { triggers: ["glb", "gltf", "kicad", "obj", "3mf", "fusion", "f3d", "f3z", "inventor", "ipt", "iam", "autodesk", "dwg", "import", "export"], boost: ["export_glb", "import_kicad_pcb", "import_mesh", "import_autodesk", "export_dwg", "export", "import_file", "analyze_file"] },
  { triggers: ["requirement", "spec", "criterion", "criteria", "pass", "fail", "impact", "blast", "stackup", "tolerance", "rss", "monte carlo", "cpk", "worst case"], boost: ["add_requirement", "edit_requirement", "delete_requirement", "list_requirements", "check_requirements", "analyze_impact", "create_tolerance_stackup", "evaluate_tolerance_stackup", "list_tolerance_stackups", "delete_tolerance_stackup"] },
  { triggers: ["configurator", "plugin", "generator", "gridfinity", "cabinet", "steel", "connection", "iclogic", "rule", "adaptive", "in-context", "project reference", "custom tool", "macro", "face pattern", "user tool", "toolbar"], boost: ["list_configurators", "get_configurator_schema", "run_configurator", "save_configurator", "run_design_rules", "create_custom_tool", "list_custom_tools", "edit_custom_tool", "delete_custom_tool", "run_custom_tool", "project_assembly_reference", "update_adaptive_references"] },
  { triggers: ["cnc", "mill", "toolpath", "gcode", "drill", "machinable", "dfm", "manufactur", "quote", "price", "cost"], boost: ["auto_program", "create_setup", "add_cam_operation", "generate_toolpaths", "simulate", "post_gcode", "recognize_holes", "run_dfm", "estimate_cost"] },
  { triggers: ["drawing", "blueprint", "2d", "section", "detail", "dimension", "balloon", "gdt", "datum", "callout", "bom", "title"], boost: ["create_drawing", "add_drawing_view", "add_section_view", "add_detail_view", "auto_dimension", "add_dimension", "add_balloons", "add_gdt", "add_datum_symbol", "add_bom_table", "add_hole_table", "review_drawing", "export_drawing"] },
  { triggers: ["depend", "impact", "parent", "child", "break", "blast", "graph", "dag", "outline", "large"], boost: ["get_dependencies", "list_features", "lint_feature_tree", "try_variables", "batch"] },
  { triggers: ["relationship", "scaffold", "master", "skeleton", "top-down", "upstream", "downstream", "linked", "outdated", "waive", "sideways", "dataflow"], boost: ["get_relationships", "get_dependencies", "mark_scaffold", "waive_relation_issue", "list_instance_versions", "set_instance_version"] },
  { triggers: ["clean", "readable", "human", "lint", "rms", "organize", "organise", "folder", "group", "health"], boost: ["lint_feature_tree", "verify_geometry", "manage_feature_folder", "list_features", "get_dependencies"] },
  { triggers: ["verify", "valid", "validity", "watertight", "manifold", "non-manifold", "open edge", "free edge", "brep", "b-rep", "topology", "betti", "genus", "cavity", "void", "inverted", "tolerance", "solid check", "corrupt", "broken", "health"], boost: ["verify_geometry", "inspect_geometry", "surface_info", "lint_feature_tree", "run_dfm"] },
  { triggers: ["pcb", "board", "kicad", "easyeda", "electronic", "aperture", "panel"], boost: ["import_board", "list_boards", "generate_enclosure", "list_apertures", "check_enclosure", "export_panel_dxf"] },
  { triggers: ["robot", "urdf", "joint", "motor", "torque", "kinematic", "motion", "teleop", "odometry", "keyboard", "rover", "ugv", "wheel", "drive"], boost: ["export_urdf", "run_motion_study", "read_motion_results", "drive_mate", "reach_pose", "find_joint_limits", "set_joints", "create_mobile_base", "configure_mobile_drive", "set_sim_keybindings"] },
  { triggers: ["bolt", "screw", "nut", "washer", "fastener", "thread", "tap", "counterbore", "countersink", "hole"], boost: ["add_hole", "add_thread", "insert_fasteners", "suggest_fasteners", "lookup_thread", "list_hole_sizes", "get_hole_callouts", "set_hole_diameter"] },
  { triggers: ["surface", "loft", "sweep", "patch", "fill", "knit", "trim", "thicken", "dome", "wrap", "helix", "spring", "coil", "class-a", "continuity", "boundary", "heightfield", "height field", "terrain", "topography", "relief", "slab", "elevation", "grid"], boost: ["add_height_field_slab", "add_sweep", "add_loft", "add_surface_extrude", "add_surface_loft", "add_boundary_surface", "add_blend_surface", "add_match_surface", "add_fair_surface", "add_fill", "add_knit", "add_trim", "add_thicken", "add_dome", "add_wrap", "add_helix", "add_spring", "add_coil", "add_sketch3d", "add_composite_curve", "curvature_analysis"] },
  { triggers: ["fillet", "round", "full round", "full-round", "face fillet", "rolling ball", "blend", "rib top", "tangent round", "bridge chamfer"], boost: ["add_full_round", "add_face_fillet", "add_fillet", "add_chamfer", "add_surface_fillet"] },
  { triggers: ["wire", "cable", "harness", "hose", "conduit", "tube", "piping", "tendon", "tether", "umbilical", "routing", "curvy", "flexible", "sag", "bend radius"], boost: ["add_cable", "add_sim_cable", "remove_sim_cable", "add_pipe", "add_sketch3d", "add_sweep", "add_composite_curve"] },
  { triggers: ["deform", "sculpt", "organic", "freeform", "ffd", "lattice", "cage", "bulge", "crown", "camber", "arch", "fender", "hood", "roof", "car", "vehicle", "bodywork", "helmet", "bottle", "ergonomic", "aerodynamic", "streamline", "taper", "flare", "curved", "smooth", "blend", "fair"], boost: ["deform", "inspect_face_uv", "add_deform", "add_loft", "add_boundary_surface", "add_surface_loft", "add_blend_surface", "add_fair_surface", "add_match_surface", "add_dome", "add_fill", "add_knit", "add_sweep", "add_plane", "add_sketch3d", "capture_view"] },
  { triggers: ["zebra", "curvature", "gaussian", "continuity", "fairness", "deviation", "draft angle", "undercut", "wall thickness"], boost: ["curvature_analysis", "edge_continuity", "deviation_analysis", "draft_analysis", "thickness_analysis", "surface_info", "capture_view", "add_fair_surface"] },
  { triggers: ["image", "photo", "picture", "reference", "blueprint", "canvas", "trace", "screenshot", "render", "view", "visual", "appearance", "color", "colour", "paint", "decal", "material"], boost: ["capture_view", "upload_image", "add_canvas", "calibrate_canvas", "view_canvas", "trace_canvas", "set_body_appearance", "set_feature_color", "add_decal", "set_part"] },
  { triggers: ["defeature", "direct", "heal", "delete", "remove", "strip", "unfillet", "unround", "unchamfer", "move", "push", "pull", "resize", "widen", "shrink", "grow", "offset", "clearance", "allowance", "replace"], boost: ["add_delete_face", "add_offset_face", "add_offset", "add_move_face", "add_replace_face", "add_remove_parts", "press_pull", "add_shell", "add_thicken"] },
  { triggers: ["draft", "taper", "mold", "mould", "cast", "casting", "injection", "parting", "release", "slope"], boost: ["add_draft", "draft_analysis", "add_extrude", "add_shell", "run_dfm"] },
  { triggers: ["branch", "version", "merge", "diff", "compare", "review", "history", "git"], boost: ["create_branch", "list_branches", "create_version", "get_history", "compare", "merge_branch", "request_review", "merge_review"] },
  { triggers: ["mate", "assembly", "instance", "subassembly", "explode", "rigid", "connector"], boost: ["insert_instance", "insert_subassembly", "add_mate", "add_mate_connector", "solve_assembly", "get_assembly", "add_explode_step", "create_rigid_group", "add_as_built_joint"] },
  {
    triggers: [
      "mujoco", "physics", "simulate", "simulation", "gravity", "drop",
      "grasp", "contact", "friction", "torque", "ramp", "table", "terrain", "mars", "lunar", "moon", "heightfield", "hfield", "scene", "environment",
      "camera", "sensor", "imu", "lidar", "rangefinder", "gyro", "accelerometer", "touch", "force",
      "usd", "openusd", "usda", "usdz", "isaac", "nvidia", "omniverse", "articulation",
      "factory", "conveyor", "belt", "bin", "pallet", "workcell", "pick", "place",
      "gymnasium", "ppo", "mjx", "jax", "domain randomization", "step", "reset", "session",
      "prop", "tip", "rover", "robot", "mjcf", "actuator", "rl", "policy", "waveform",
      "play", "toy", "push", "interactive", "try it", "playground", "scene",
      "closed loop", "tune", "optimize", "stale", "cad link", "sim to fea", "transfer load",
    ],
    boost: [
      "create_sim", "configure_sim", "run_physics_sim", "add_sim_prop", "set_sim_program", "read_sim_results",
      ...SIM_TOOL_NAMES,
    ],
  },
];

const SIM_TOOL_SET = new RegExp(`^(${SIM_TOOL_NAMES.join("|")})$`);

const DOMAIN_MATCH: Record<string, RegExp> = {
  sheet_metal: /sheet_metal|flange|hem|bend|jog|unfold|fold|sheet_form|emboss|flat_pattern|nest_sheets|cut_preflight|cut_list/,
  drawing: /drawing|dimension|section_view|detail_view|view_break|broken_out|balloon|gdt|datum_symbol|leader_note|hole_table|bom_table|title_block|center_mark|centerline|bolt_circle|pmi_to_drawing|note|annotation|export_dwg/,
  assembly: /assembly|instance|mate|relation|joint|pose|animation|rigid_group|interference|explode|fastener|path_drive|cam_coupling|motion|urdf|teleop|mobile_base|odometry|adaptive_reference/,
  cam: /setup|cam_operation|toolpath|simulate|post_gcode|tool_library|recognize_holes|auto_program/,
  fea: /fea|print_orientation|airflow_cfd/,
  print: /snap_fit|lip_groove|print_hinge|vent_grill|split_with_pins|screw_boss|lightening_window|belt_pulley|export_for_slicer|print_check|print_orientation/,
  interop: /export_glb|import_kicad_pcb|import_mesh|import_autodesk|export_dwg|import_file|analyze_file|^export$/,
  verification: /requirement|analyze_impact|tolerance_stackup|verify_geometry|lint_feature_tree|exact_interference/,
  configurator: /configurator|design_rules|custom_tool/,
  sim: SIM_TOOL_SET,
  parametric: /parametric|gen_study|gen_candidate|shape_study|shape_candidate|try_variables|design_table|configuration/,
  surface: /surface|loft|sweep|thicken|knit|trim|fill|dome|deform|height_field_slab|inspect_face_uv|curvature_analysis|raycast_part|section_area|boundary_normals|unstitch|untrim|reverse_normal|wrap|helix|pipe|composite_curve|sketch3d|add_plane/,
  direct: /delete_face|move_face|offset_face|replace_face|remove_parts|press_pull|add_offset$|add_draft|draft_analysis|add_shell|add_thicken|add_full_round|add_face_fillet/,
  electronics: /board|enclosure|aperture|panel_dxf|kicad_pcb/,
  tree: /feature|dependencies|lint|folder|variable|batch|undo|redo|inspect_geometry|verify_geometry|sketch|capture_kernel_repro|analyze_impact|requirement/,
  version: /branch|version|history|compare|merge|review/,
};

/**
 * Hybrid BM25 + CAD semantic concept search (fused via Reciprocal Rank Fusion).
 * Optionally returns compact parameter schemas in the same call (`include_schema: true`)
 * to collapse 3-hop discovery (`search_tools` → `tool_schema` → `use_tool`) into 2 hops.
 */
export function searchTools(all: readonly ToolDef[], declared: ReadonlySet<string>, args: Record<string, unknown>): ToolResult {
  const query = typeof args.query === "string" ? args.query.toLowerCase().trim() : "";
  const domain = typeof args.domain === "string" ? args.domain.toLowerCase().trim() : "";
  if (!query && !domain) {
    return { ok: false, error: 'Give query (e.g. "sheet metal flange", "defeature fillet", "molding draft", "collision", "mujoco physics") or domain ("sheet_metal", "drawing", "assembly", "cam", "fea", "sim", "parametric", "surface", "direct", "electronics", "tree", "version").' };
  }
  const pool = domain && DOMAIN_MATCH[domain] ? all.filter((t) => DOMAIN_MATCH[domain].test(t.name)) : all;
  const limit = Math.max(1, Math.min(40, typeof args.limit === "number" ? Math.floor(args.limit) : 8));
  const includeSchema = !!args.include_schema;

  // Build lightweight BM25 index over the tool pool
  const docs = pool.map((t) => {
    const p = t.parameters as { properties?: Record<string, JsonSchema> };
    const paramWords = Object.keys(p.properties ?? {}).filter((k) => !(k in DOC_ARGS)).flatMap(tokenize);
    const nameWords = tokenize(t.name);
    const descWords = tokenize(t.description);
    const tf = new Map<string, number>();
    for (const w of nameWords) tf.set(w, (tf.get(w) ?? 0) + 3);
    for (const w of paramWords) tf.set(w, (tf.get(w) ?? 0) + 1.5);
    for (const w of descWords) tf.set(w, (tf.get(w) ?? 0) + 1);
    const len = nameWords.length * 3 + paramWords.length * 1.5 + descWords.length;
    return { t, tf, len: Math.max(1, len), nameLower: t.name.toLowerCase(), textLower: t.description.toLowerCase() };
  });
  const avgLen = docs.reduce((s, d) => s + d.len, 0) / Math.max(1, docs.length);
  const df = new Map<string, number>();
  for (const d of docs) for (const w of d.tf.keys()) df.set(w, (df.get(w) ?? 0) + 1);

  const qWords = [...new Set(tokenize(query))];
  const rawWords = [...new Set(query.split(/[^a-z0-9]+/).filter((w) => w.length > 1))];

  // BM25 lexical scores
  const bm25Scores = docs.map((d) => {
    if (!query) return 1;
    let s = d.nameLower === query.replace(/\s+/g, "_") ? 25 : 0;
    const k1 = 1.4;
    const b = 0.65;
    for (const w of qWords) {
      const f = d.tf.get(w) ?? 0;
      if (f > 0) {
        const n = df.get(w) ?? 0;
        const idf = Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
        s += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (d.len / avgLen))));
      }
      if (d.nameLower.includes(w)) s += 1.5;
    }
    for (const w of rawWords) {
      if (d.textLower.includes(w)) s += 0.25;
    }
    return s;
  });

  // Semantic concept scores (CAD synonym/intent vectors)
  const semScores = docs.map(() => 0);
  let maxSemHits = 0;
  if (query) {
    const qAll = new Set([...qWords, ...rawWords]);
    for (const c of CAD_CONCEPTS) {
      let hits = 0;
      for (const trig of c.triggers) {
        const st = STEM(trig);
        const multiWord = trig.includes(" ");
        if (qAll.has(trig) || qAll.has(st) || (multiWord && query.includes(trig))) hits++;
      }
      if (hits === 0) continue;
      if (hits > maxSemHits) maxSemHits = hits;
      for (let i = 0; i < docs.length; i++) {
        const name = docs[i].nameLower;
        const desc = docs[i].textLower;
        for (let bIdx = 0; bIdx < c.boost.length; bIdx++) {
          const target = c.boost[bIdx];
          const weight = Math.max(1.5, 4.0 - bIdx * 0.12);
          if (name === target) semScores[i] += weight * 2.0 * hits;
          else if (name.includes(target)) semScores[i] += weight * hits;
          else if (desc.includes(target.replace(/_/g, " "))) semScores[i] += 0.35 * hits;
        }
      }
    }
  }

  // Reciprocal Rank Fusion (RRF) of BM25 + Semantic Concept rankings
  const rankOf = (arr: number[]) => {
    const idx = arr.map((v, i) => ({ v, i })).filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
    const m = new Map<number, number>();
    idx.forEach((x, r) => m.set(x.i, r + 1));
    return m;
  };
  const rBm = rankOf(bm25Scores);
  const rSem = rankOf(semScores);
  const K = 20;
  const semW = maxSemHits >= 2 ? 1.8 : 1.0;

  const scored = docs
    .map((d, i) => {
      const rb = rBm.get(i);
      const rs = rSem.get(i);
      if (!rb && !rs) return { t: d.t, score: 0 };
      const rrf = (rb ? 1.15 / (K + rb) : 0) + (rs ? semW / (K + rs) : 0);
      const exactBonus = query && d.nameLower === query.replace(/\s+/g, "_") ? 1 : 0;
      return { t: d.t, score: rrf + exactBonus };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.t.name.localeCompare(b.t.name));

  if (!scored.length) {
    return {
      ok: false,
      unbound: true,
      error: `No tool matches ${JSON.stringify(query || domain)}. Try other words ("thread", "sheet metal", "collision", "drawing view", "pareto", "mujoco physics") or a domain ("sheet_metal", "drawing", "assembly", "cam", "fea", "sim", "parametric", "surface", "electronics", "tree", "version").`,
    };
  }
  const own = (t: ToolDef): ToolDef => {
    const p = t.parameters as { properties?: Record<string, JsonSchema> };
    const properties = Object.fromEntries(Object.entries(p.properties ?? {}).filter(([k, v]) => !(k in DOC_ARGS) && !(typeof v.description === "string" && v.description.startsWith("Same as "))));
    return { ...t, parameters: { ...t.parameters, properties } };
  };
  const top = scored.slice(0, limit);
  const out: ToolResult = {
    ok: true,
    tools: top.map(({ t }) => `${signature(own(t), 6)}: ${gist(t.description, 130)}${declared.has(t.name) ? " (listed: call it directly)" : ""}`),
    every_tool: "also takes document_id and, optionally, branch and tab",
    ...(scored.length > limit ? { more: scored.length - limit } : {}),
  };
  if (includeSchema) {
    out.schemas = top.slice(0, 3).map(({ t }) => {
      const c = compactDeclaration(lean(t));
      return { name: c.name, parameters: c.parameters, ...(t.example ? { example: t.example } : {}) };
    });
    out.next = `Schemas included above for top ${Math.min(3, top.length)} match(es): call listed tools directly or unlisted ones via ${USE_TOOL}.`;
  } else {
    out.next = `Pass include_schema: true (or call ${SCHEMA_TOOL}) for full parameters; ${USE_TOOL} calls an unlisted tool.`;
  }
  return out;
}

/** The everyday list over a full tool set: what is listed, and a call path that answers the three tools above. */
export function everydayTools(all: McpTools): McpTools {
  const core = all.tools.filter((t) => MCP_CORE.has(t.name));
  const rest = all.tools.filter((t) => !MCP_CORE.has(t.name));
  const listed = core.map((t) => compactDeclaration(lean(EVERYDAY[t.name]?.(t) ?? t), 2));
  const declared = new Set(core.map((t) => t.name));
  // tool_schema answers for the unlisted tools and for the sketch tools' full forms.
  const more = new Map<string, ToolDef>([...rest, ...core.filter((t) => EVERYDAY[t.name])].map((t) => [t.name, t]));
  const others = `the ${rest.length} other tools (holes and threads, sweeps and lofts, planes, sheet metal, surfaces, assemblies and mates, drawings, BOMs, CAM, FEA, physics simulation (MuJoCo), branches and reviews…)`;
  const tools: ToolDef[] = [
    ...listed,
    meta(
      SEARCH_TOOL,
      `Hybrid BM25 + CAD-synonym search across ${others}. Pass include_schema: true to get full parameters for top 3 matches in the same call, or domain ("sheet_metal", "drawing", "assembly", "cam", "fea", "sim", "parametric", "surface", "electronics", "tree", "version").`,
      obj({
        query: { type: "string", description: 'Intent or CAD words, e.g. "sheet metal flange", "cooling vent", "collision", "pareto optimize", "mujoco drop test"' },
        domain: { type: "string", enum: ["sheet_metal", "drawing", "assembly", "cam", "fea", "sim", "parametric", "surface", "electronics", "tree", "version"], description: "Optional domain pack filter" },
        include_schema: { type: "boolean", description: "true: include compact schemas & examples for top 3 matches in this same reply (saves a tool_schema round-trip)" },
        limit: { type: "integer", minimum: 1, maximum: 40, description: "Most matches (default 8)" },
      }),
      false,
    ),
    meta(SCHEMA_TOOL, `The full parameters of tools that are not listed here (found with ${SEARCH_TOOL}), or the full create_sketch / edit_sketch. Up to 4 at once.`, obj({ names: { type: "array", items: { type: "string" }, description: "Tool names" } }, ["names"]), false),
    meta(USE_TOOL, `Call a tool that is not listed here. It runs exactly as a listed tool does: the same checks, the same result. If the arguments do not fit, its parameters come back with the error.`, obj({ name: { type: "string", description: "The tool's name" }, arguments: { type: "object", description: "Its arguments, as for a listed tool: document_id and the tool's own" } }, ["name", "arguments"]), true),
  ];
  // A use_tool call that does not fit gets the tool's parameters back, once a session, so the next call fits.
  const shown = new Set<string>();
  const call = async (name: string, args: unknown): Promise<ToolResult> => {
    if (name === SEARCH_TOOL) return searchTools(all.tools, declared, asObject(args));
    if (name === SCHEMA_TOOL) return schemaResult(more, declared, asObject(args)) as ToolResult;
    if (name !== USE_TOOL) return all.call(name, args);
    const u = unwrapUse(asObject(args));
    if ("error" in u) return { ok: false, error: u.error };
    const result = await all.call(u.name, u.args);
    const d = more.get(u.name);
    if (result.ok || !d || shown.has(u.name) || !/was not run|not valid JSON|must be a JSON object/.test(String(result.error ?? ""))) return result;
    shown.add(u.name);
    return { ...result, parameters: d.parameters, next: `These are ${u.name}'s full parameters: call ${USE_TOOL} again with arguments that fit them.` };
  };
  return { tools, call };
}
