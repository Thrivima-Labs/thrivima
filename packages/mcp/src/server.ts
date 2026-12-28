/**
 * The MCP server: the tools from tools.ts over the official MCP TypeScript
 * SDK. Tool results are JSON text; a result with ok: false is marked as an
 * error so the client's model reads it as one and can correct its call.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, GetPromptRequestSchema, ListPromptsRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { getPrompt, MCP_PROMPTS } from "./prompts";
import { Rest, type RestConfig } from "./rest";
import { buildTools, type McpTools } from "./tools";
import { VERSION } from "./version";

export const INSTRUCTIONS = `Thrivima is a parametric CAD system. These tools read and change its documents on a Thrivima server.

- Start with list_documents or create_document, then get_document for the tabs, feature tree and variables.
- Model in Components: create_sketch (rectangles, circles, slots, polygons… with constraints and dimensions; solved before it is saved; returns region refs and point refs), then add_<kind> tools (add_extrude with a region, add_hole with sketch points, add_fillet, add_linear_pattern, add_mirror, …). get_feature_catalog lists every kind.
- See the model with find_faces (tags such as "top", "largest planar"), find_edges, measure, list_bodies; never guess refs.
- Every change is rebuilt and checked before it is saved; if a feature breaks, nothing is saved and you get the kernel's message: fix the arguments and try again.
- Make models parametric with set_variable and use the names in lengths ("width / 2").
- More Components: create_tab type part_studio, then pass tab to the modelling tools. tab is the argument for the tab a tool works on in every tool (studio, assembly and drawing still work where a tool used them). Insert a feature mid-tree with before/after; move_feature reorders. set_part names a part and sets its material.
- Assemblies: create_tab type assembly, insert_instance (parts, configurations, poses), insert_subassembly (another assembly, here or linked from another document at a version, as one rigid body; mate it by its faces or its children's connectors), add_mate (fastened, revolute, slider, cylindrical, planar, ball… on faces/edges by ref or by numbers, with limits), add_relation (gear, rack_pinion, screw, linear), add_cam_coupling / set_cam_profile / inspect_cam (a profile sketch pushing a follower: stroke, contact and pressure angles), add_motion_link (a joint along a recorded table), add_as_built_joint (from where two parts sit), drive_mate (holds the joints you do not name), reach_pose (lets them move), find_joint_limits (where a sweep jams), solve_assembly (DOF), check_interference, add_explode_step; get_assembly reads it all. Before moving or mating parts (in an assembly or a Component), get_relations says how two sit: the gap, contact or overlap per axis, the closest facing planar faces with the move that makes them touch, and coaxial round faces.
- Motion studies: run_motion_study (motors on revolute/slider joints with speed, acceleration, start or after, duration; returns cycle time, peak speeds, peak torque against rated, collisions; dry_run: true saves nothing), read_motion_results, export_motion_csv.
- Drawings: create_drawing (standard views of a part or an assembly, exploded or in a display state; auto-dimensions, hole callouts), add_drawing_sheet (multi-sheet drawings), add_drawing_view (including auxiliary views from edges), add_balloons (parts numbered from the assembly's BOM), auto_dimension, get_view_edges (the names a view shows), add_dimension (linear, angle, radius, diameter, ordinate, arc length, chamfer; baseline and chain runs; tolerances and fits), add_section_view (model plane, stepped offset path, or aligned revolved path), add_detail_view (circle or rectangle), add_view_break, add_broken_out_section (a region cut away to a depth and hatched), add_center_mark, add_centerline, add_bolt_circle, add_note, delete_annotation, add_gdt, add_datum_symbol, add_leader_note (attached to model faces), add_hole_table, add_bom_table, add_inspection_balloons (FAI numbering + CSV report), pmi_to_drawing (3D annotations onto the views, MBD), set_title_block, export_drawing (PDF/SVG/DXF; on the hosted endpoint the file comes back attached). Layout: get_drawing_layout (every view's box on the sheet, title block, revision table, tables, and overlaps), edit_drawing_view (move, rescale, hidden lines, crop to a region, explode an assembly view, delete with confirmed), arrange_annotations (crowded dimensions and notes to clear spots); new views find free space themselves. Before release run review_drawing (a deterministic ISO/ASME checker; each finding names the tool call that fixes it), fix the findings, and run it again until it is clean. BOMs: create_bom, get_bom (flatten true for totals across sub-assemblies, false for the tree), set_bom_properties, export_bom.
- Work on a branch (create_branch) for risky changes; create_version marks milestones; compare shows what changed; request_review, review_verdict, merge_review or merge_branch bring it back. export writes STEP/STL files.
- Electronics: import_board (STEP, or an outline DXF with a JSON sidecar; docs/electronics.md), list_boards, generate_enclosure (base and lid as ordinary sketches and extrudes; dry_run checks without saving), list_apertures, check_enclosure, export_panel_dxf (lid or front panel with a cut list).
- Weldments: add_frame (list_profiles for profiles and sizes, add_profile for your own), list_members, add_trim_extend, add_end_cap, add_gusset, add_weld_bead, then cut_list (CSV and weld table). Design tables: get_design_table, set_design_table (variables, "Feature.param", "Feature.suppressed" per configuration), add_configuration, import_design_table / export_design_table, set_active_configuration.
- CNC: auto_program programs a part in one step for review (setup if none, facing, adaptive roughing, contour finish, spot + drills by size, helical bores where no drill fits, optional chamfer) and simulates it; recognize_holes lists holes by size and how each would be made; import_tool_library reads a Fusion tool library (JSON) or a CSV; refine with add_cam_operation, then post_gcode.
- Cost: estimate_cost prices every part per process (laser, waterjet, plasma, CNC milling, FDM, SLS) at several quantities with lead times and the rates used; compare processes and materials with it.
- Hand-off to a shop: cut_list (flat parts, quantities from the assemblies), cut_preflight (laser/waterjet/plasma DXF checks a shop runs: minimum hole by thickness, webs, open contours, tiny parts), nest_sheets (part-in-part) (sheets, utilisation, DXF per sheet and per part, CSV, manifest; dry_run to preview), frame_cut_list, print_check (bed fit, orientation, overhang, mass), instructions_pdf (one page per explode step).
- Generative design: create_gen_study (the part is the design space; fixtures, loads in N, keep-out faces, material, target safety factor, mass reduction) then run_gen_study (bounded wait; a slow study answers with progress), list_gen_candidates (ranked: safe, then printable, then lighter; every flag has its number), compare_gen_candidates, explain_gen_candidate, apply_gen_candidate (a new tab with the mesh body, one undo step), export_gen_candidate (STL, re-read and checked watertight). Never call a candidate safe without quoting its safety factor.
- Multi-physics, 3D printing, Interop, Verification & Configurators (discoverable via search_tools): run_thermal_fea, run_modal_fea, run_buckling_fea, run_fatigue_fea, run_airflow_cfd, run_beam_fea, run_nonlinear_fea, run_drop_impact_fea; 3D-printing features (add_snap_fit, add_lip_groove, add_print_hinge, add_vent_grill, add_split_with_pins, add_screw_boss, add_lightening_window, add_belt_pulley, belt_pulley_calc, export_for_slicer); file interop (export_glb, import_kicad_pcb, import_mesh for .obj/.3mf, import_autodesk for .f3d/.f3z/.ipt/.iam, export_dwg); persistent design requirements & verification (add_requirement, check_requirements, analyze_impact before risky edits, create_tolerance_stackup, evaluate_tolerance_stackup); parametric configurators, selection-aware user custom tools & adaptive assembly (list_configurators, run_configurator, save_configurator, run_design_rules, create_custom_tool, list_custom_tools, edit_custom_tool, delete_custom_tool, run_custom_tool, project_assembly_reference, update_adaptive_references).
- Modeling Method Selection (pick the best geometry method BEFORE creating features — NEVER approximate curved, organic, or automotive forms with stacked boxes):
  - Prismatic / mechanical parts: add_extrude, add_revolve, add_hole, patterns.
  - Curved, tapered, aerodynamic or automotive bodies (cars, helmets, bottles, hulls, ergonomic shells): model half (+X) and add_mirror across plane:right; place station planes (add_plane), sketch smooth splines/arcs (call tool_schema(["create_sketch"]) for spline/ellipse/conic), and build with add_loft, add_sweep, or surfacing (search_tools({domain: "surface", include_schema: true}) for add_boundary_surface, add_surface_loft, add_blend_surface, add_fill, add_knit(solid: true), add_dome, add_sketch3d).
  - Compound curvature & organic sculpting (hood crown, domed roof, wheel-arch flares, bulges, tapered cabins): inspect_face_uv -> deform (mode: "face_cage" with moves [{u, v, dn}], falloff_mm, continuity: "g2"/"g1", symmetry; or mode: "body_cage" 3D FFD lattice over the whole part — preview with dry_run: true before saving) + curvature_analysis.
  - Designing from a reference photo / blueprint: set real-world proportions upfront (set_variables), optionally mount & scale blueprints (search_tools({query: "canvas trace", include_schema: true}) -> add_canvas / calibrate_canvas / trace_canvas), sculpt primary form first, add secondary details (openings, wheels, lights, trim) as distinct bodies/colours, and quarantine dress-up fillets last.
  - Direct editing, defeaturing & molding taper: search_tools({domain: "direct", include_schema: true}) for add_delete_face (heal/remove holes, fillets, bosses), add_offset_face / add_move_face / add_replace_face, add_offset (grow/shrink whole solid), add_draft (molding taper), add_thicken, and add_remove_parts.
- Efficiency & Resilient Modeling (RMS — human-adaptable trees with minimal calls):
  - Define master dimensions upfront in ONE call with set_variables (e.g. width, depth, wall, bolt_d) and reference them in sketch dimensions and feature lengths ("width / 2").
  - Pipeline multi-step builds in ONE atomic batch call using "as" step aliases + "$alias.path" / "$alias.points[*].ref" / "face:\${base.feature.id}.end" piping and return_mode: "summary" (cuts round-trips by 3–6x with automatic rollback).
  - Follow RMS order and group large trees with manage_feature_folder: 01_Skeleton_Datums (variables, add_plane datums, layout sketch) -> 02_Core_Bodies -> 03_Functional (holes, bosses, ribs, patterns/mirrors) -> 04_Shell -> 05_Dress_Up (quarantine fillets/chamfers at the bottom; never sketch on filleted faces). Keep sketches fully defined (DOF = 0) and give features descriptive names.
  - On large trees (>25 features), NEVER dump everything flat: use 3-Zoom navigation — list_features({view: "outline"}) (~250 tok) -> get_dependencies({target}) to see exact parents/children & blast radius -> get_feature on only the 1–2 edited nodes.
  - For follow-up edits touching base/fundamental features: edit #variables or the originating feature in-place (never hack band-aid extrudes on top); preview risky refactors first with batch(dry_run: true).
  - Verification: use inspect_geometry (60–120 tok) for numeric mechanical checks; for organic, aesthetic, or image-based designs, call capture_view (view: "side"/"front"/"iso", quality: "draft" while iterating, zebra: true for curvature fairness) after major stages, critique silhouette & proportions against the reference, and refine in-place before finishing. Run lint_feature_tree to confirm human adaptability.
- Lengths are millimetres, angles degrees. delete_feature needs confirmed: true, after the user agreed.`;

export function createServer(cfg: RestConfig, tools: McpTools = buildTools(new Rest(cfg)), instructions: string = INSTRUCTIONS): Server {
  const server = new Server({ name: "graphicad", version: VERSION }, { capabilities: { tools: {}, prompts: {} }, instructions });
  server.setRequestHandler(ListPromptsRequestSchema, async () => ({ prompts: [...MCP_PROMPTS] }));
  server.setRequestHandler(GetPromptRequestSchema, async (req) => {
    const p = getPrompt(req.params.name, req.params.arguments);
    if (!p) throw new Error(`Unknown prompt: ${req.params.name}`);
    return p;
  });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.parameters as { type: "object"; properties?: Record<string, object> },
      annotations: { readOnlyHint: !t.mutates, destructiveHint: !!t.destructive, idempotentHint: false, openWorldHint: false },
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const result = await tools.call(req.params.name, req.params.arguments ?? {});
    // R7-G: a tool that returns an image (view_canvas) gives it to the client as image content.
    const img = result.image as { media_type?: string; data?: string } | undefined;
    if (img?.data && img.media_type) {
      const { image: _image, ...rest } = result;
      void _image;
      return { content: [{ type: "text", text: JSON.stringify(rest) }, { type: "image", data: img.data, mimeType: img.media_type }], isError: !result.ok };
    }
    // A tool that returns a file where it cannot write one (export_drawing on the hosted endpoint) gives it as an embedded resource.
    const file = result.file as { name?: string; media_type?: string; data?: string } | undefined;
    if (file?.data && file.media_type) {
      const { file: _file, ...rest } = result;
      void _file;
      const name = file.name ?? "export";
      return {
        content: [
          { type: "text", text: JSON.stringify({ ...rest, file: { name, media_type: file.media_type } }) },
          { type: "resource", resource: { uri: `attachment:///${encodeURIComponent(name)}`, mimeType: file.media_type, blob: file.data } },
        ],
        isError: !result.ok,
      };
    }
    // Compact JSON on the wire saves ~15-22% of response tokens across every tool call with zero information loss.
    return { content: [{ type: "text", text: JSON.stringify(result) }], isError: !result.ok };
  });
  return server;
}
