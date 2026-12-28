/**
 * Reusable MCP workflow prompts (ListPrompts / GetPrompt).
 *
 * Prompts cost ZERO tokens on normal tool calls — they are only loaded when a
 * client or user explicitly invokes them — and give any connected AI model an
 * expert, token-efficient CAD methodology for organic, automotive, freeform,
 * and reference-image designs.
 */
import type { GetPromptResult, Prompt } from "@modelcontextprotocol/sdk/types.js";

export const MCP_PROMPTS: readonly Prompt[] = [
  {
    name: "design_from_reference_image",
    description:
      "Turn a reference photo, sketch, or blueprint (e.g. a car, helmet, consumer product, or organic form) into a high-craft parametric CAD model using freeform lofts, NURBS/FFD deform sculpting, symmetry mirroring, and multi-angle visual critique.",
    arguments: [
      { name: "subject", description: "What to design (e.g. 'classic Mini Cooper car', 'ergonomic mouse', 'bike helmet')", required: true },
      { name: "length_mm", description: "Overall length in mm (optional; defaults to realistic scale)", required: false },
      { name: "document_id", description: "Existing document id (optional; omit to create one)", required: false },
    ],
  },
  {
    name: "sculpt_organic_form",
    description:
      "Sculpt compound curvature (hood crown, domed roof, flared arches, ergonomic bulges, tapered bodies) using inspect_face_uv + deform (face_cage G1/G2 & body_cage 3D FFD lattice) with dry_run verification and zebra curvature checks.",
    arguments: [
      { name: "goal", description: "Sculpting goal (e.g. 'crown the hood by 12 mm and flare the wheel arches')", required: true },
      { name: "document_id", description: "Target document id", required: false },
    ],
  },
  {
    name: "surface_freeform_body",
    description:
      "Build a smooth Class-A multi-patch surface body (boundary surfaces, surface lofts, blends, fills, knit to solid, mirror) when prismatic extrudes or simple lofts cannot capture the form.",
    arguments: [
      { name: "subject", description: "Surface body to construct (e.g. 'streamlined fuselage half-shell', 'organic bottle')", required: true },
      { name: "document_id", description: "Target document id", required: false },
    ],
  },
  {
    name: "engineering_drawing_to_cad",
    description:
      "Convert a dimensioned multi-view engineering drawing (image or PDF) into an exact parametric B-Rep solid using a 2-stage cross-view JSON specification extraction and deterministic B-Rep volume/bbox verification loop.",
    arguments: [
      { name: "part_name", description: "Name of the part on the drawing (e.g. 'stepped mounting bracket')", required: true },
      { name: "units", description: "Drawing units (default: mm)", required: false },
      { name: "document_id", description: "Existing document id (optional; omit to create one)", required: false },
    ],
  },
];

const str = (args: Record<string, string> | undefined, key: string, fallback: string) =>
  args?.[key]?.trim() || fallback;

export function getPrompt(name: string, args?: Record<string, string>): GetPromptResult | null {
  switch (name) {
    case "design_from_reference_image": {
      const subject = str(args, "subject", "the reference object");
      const lengthNote = args?.length_mm ? ` Target overall length: ${args.length_mm} mm.` : "";
      const docNote = args?.document_id ? ` Work in document ${args.document_id}.` : " Start with create_document.";
      return {
        description: `Industrial-design CAD workflow for ${subject}`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Design "${subject}" in Thrivima with industrial-design craft — NEVER approximate curved/organic bodies as stacked boxes or plain rectangles.${lengthNote}${docNote}`,
                "",
                "Follow this token-efficient workflow:",
                "1. **Proportions & Master Variables (1 call):** Analyze the reference image's silhouette, wheelbase/height/width ratios, overhangs, and key character lines. Set all master dimensions upfront with `set_variables`.",
                "2. **Optional Blueprint Canvas:** If orthographic blueprints/photos are uploaded, mount them with `search_tools({ query: 'canvas trace', include_schema: true })` (`add_canvas` → `calibrate_canvas` → `trace_canvas`).",
                "3. **Half-Body Sculptural Primary Volume (Batch):** Model the +X half and mirror at the end (`add_mirror` across `plane:right`), keeping sketches clean and symmetric:",
                "   - Create station planes (`add_plane`) along the main axis, sketch smooth profiles (call `tool_schema(['create_sketch'])` to use `spline`, `ellipse`, `arc`), and loft (`add_loft`) or surface-patch (`search_tools({ domain: 'surface', include_schema: true })` → `add_boundary_surface` / `add_surface_loft` / `add_fill` → `add_knit` with `solid: true`).",
                "   - Pipeline independent setup steps (planes + sketches + loft) inside `batch` with `return_mode: 'summary'`.",
                "4. **Sculpt Compound Curvature (`deform`):** Use `inspect_face_uv` on key four-sided panels (hood, roof, fenders, flanks), then apply `deform` (`mode: 'face_cage'`, `continuity: 'g2'` or `'g1'`, `symmetry: { plane: 'plane:right' }`, or `mode: 'body_cage'` 3D FFD lattice over the body) — preview with `dry_run: true` first to verify low `max_deviation_mm` and smooth borders. Use `add_dome` for rounded caps/headlights.",
                "5. **Secondary Volumes & Cutouts:** Carve wheel arches, greenhouse/window recesses, grille, intake openings, and build separate crisp parts (`operation: 'new'`) for wheels, tires, headlights, bumpers, mirrors, trim, and colour/material (`set_part`, `set_feature_color`, `set_body_appearance`).",
                "6. **Visual Self-Critique Loop (`capture_view`):** After primary sculpting and again after secondary details, call `capture_view` (`view: 'side'`, `'front'`, `'iso'`, `quality: 'draft'` while iterating, `zebra: true` to inspect surface fairness). Compare silhouette, stance, and curvature directly against the reference image; refine variables, sketches, or `deform` cages in-place before finishing.",
                "7. **Dress-Up Last:** Add variable/blended fillets (`add_fillet`), chamfers (`add_chamfer`), and final `capture_view` (`quality: 'standard'`, `perspective: true`).",
              ].join("\n"),
            },
          },
        ],
      };
    }
    case "sculpt_organic_form": {
      const goal = str(args, "goal", "sculpt smooth compound curvature on the active model");
      const docNote = args?.document_id ? ` Target document: ${args.document_id}.` : "";
      return {
        description: `NURBS & FFD deform sculpting workflow`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Sculpt goal: ${goal}.${docNote}`,
                "",
                "Follow this exact `deform` workflow:",
                "1. Locate candidate faces with `find_faces` (filter by body/tags) or inspect the whole part with `list_bodies`.",
                "2. **Face-cage sculpting** (local panel crown, bulge, fender flare, roof camber):",
                "   - Call `inspect_face_uv` with `grid: [4, 4]` or `[5, 5]` to verify `cage_ok: true`, read `u_runs_along`/`v_runs_along` world directions, and check `g2_possible` per border.",
                "   - Call `deform` with `dry_run: true` first (`mode: 'face_cage'`, `moves: [{ u, v, dn }]` on interior points, `falloff_mm` + `falloff_profile: 'cosine'` for smooth blending, `continuity: 'g2'` where tangent else `'g1'`, `lock_border: true`, `symmetry: { plane: 'plane:right' }` if symmetric). Inspect `max_deviation_mm`, `worst_border_gap_deg`, and `warnings`.",
                "   - Once clean, save with `dry_run: false`.",
                "3. **Body-cage FFD** (global taper, cabin pinch, wheel-base arch, twist, or multi-face organic reshape when faces have holes/trims):",
                "   - Call `deform` with `mode: 'body_cage'`, `lattice: [3, 3, 3]` (or `[4, 3, 3]`), `lattice_moves: [{ i, j, k, xyz }]`, `dry_run: true` first, then save.",
                "4. Verify visual fairness with `capture_view` (`view: 'iso'`, `zebra: true`) and refine the existing deform feature in-place (`feature` arg) rather than stacking extra deforms.",
              ].join("\n"),
            },
          },
        ],
      };
    }
    case "surface_freeform_body": {
      const subject = str(args, "subject", "the freeform surface body");
      const docNote = args?.document_id ? ` Target document: ${args.document_id}.` : "";
      return {
        description: `Class-A multi-patch surfacing workflow for ${subject}`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Build "${subject}" using Class-A surfacing in Thrivima.${docNote}`,
                "",
                "1. Fetch surfacing schemas in one call: `search_tools({ domain: 'surface', include_schema: true, limit: 12 })`, plus `tool_schema(['create_sketch'])` for `spline`/`conic`/`ellipse` curves.",
                "2. Define master dimensions (`set_variables`), build station planes (`add_plane`) and 2D/3D guide curves (`create_sketch`, `add_sketch3d`, `add_composite_curve`) for half the body (+X).",
                "3. Build clean four-sided primary patches (`add_boundary_surface`, `add_surface_loft`, `add_surface_extrude`), join transitions smoothly (`add_blend_surface`, `add_match_surface`, `add_fair_surface`, `add_surface_fillet`), trim intersections (`add_trim`), close openings (`add_fill` with tangent/curvature continuity), and sew into a watertight solid (`add_knit` with `solid: true`, or `add_thicken`).",
                "4. Mirror across the symmetry plane (`add_mirror`), refine subtle crown with `deform` if needed, and verify continuity with `curvature_analysis` and `capture_view` (`zebra: true`).",
              ].join("\n"),
            },
          },
        ],
      };
    }
    case "engineering_drawing_to_cad": {
      const partName = str(args, "part_name", "the engineering drawing part");
      const units = str(args, "units", "mm");
      const docNote = args?.document_id ? ` Work in document ${args.document_id}.` : " Start with create_document.";
      return {
        description: `2-stage drawing-to-CAD workflow for ${partName}`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Reconstruct "${partName}" from the attached dimensioned engineering drawing in ${units}.${docNote}`,
                "",
                "Follow this 2-stage deterministic CAD workflow (do NOT guess coordinates or rely only on visual renders):",
                "1. **Stage 1 — Cross-View Geometric Spec Extraction (before calling CAD tools):**",
                "   - Establish one explicit world coordinate frame (`plane:top` = XY/+Z, `plane:front` = XZ/-Y, `plane:right` = YZ/+X) and datum origin (typically base bottom at Z = 0, footprint centred in XY).",
                "   - Cross-check Top, Front, and Right/Section views for 100% agreement (overall X/Y/Z extents, step/boss datum heights, hidden lines for blind vs through bores, hole pitch circles, symmetry, and selective fillets/chamfers).",
                "   - Compute the closed-form target bounding box `[dX, dY, dZ]` and expected solid volume (`mm³`) from elementary volumes.",
                "2. **Stage 2 — Parametric Build with Deterministic B-Rep Verification:**",
                "   - Define key driven dimensions upfront with `set_variables` when the part is parametric.",
                "   - Build base solid → secondary bosses/shells → cuts/holes (`flip: true` for blind cuts down into a `+Z` face) → targeted fillets/chamfers LAST.",
                "   - After every mutating call, inspect `delta` (`bodies_before/after`, `volume_delta_mm3`, `warnings`) and `kernel_feedback`. If a cut reports 0 volume delta, flip direction or fix the sketch plane immediately.",
                "3. **Mandatory Verify-Before-Finish Gate:**",
                "   - Call `list_bodies` (and `verify_geometry` for complex/shelled solids) to confirm: single solid (`parts.length === 1`), exact `size_mm` matching your target OBB, and `volume_mm3` matching your closed-form volume within 0.5%.",
                "   - If measured geometry disagrees with your closed-form check, diagnose and fix with `edit_sketch`/`edit_feature` (never rebuild from scratch) and re-verify before finishing.",
              ].join("\n"),
            },
          },
        ],
      };
    }
    default:
      return null;
  }
}
