/**
 * Feature tools generated from the gc-core feature catalogue. Every kind the
 * Component supports becomes an `add_<kind>` tool whose arguments are that
 * kind's parameters with their real types, units, allowed values and the
 * reference kinds they accept; the same schemas check `add_feature` and
 * `edit_feature`. Coercion turns validated arguments into document
 * ParamValues ("10" → "10 mm" for a length, "Through all" → "through_all").
 */
import { canonicalRef, acceptsRef, refHelp } from "./refs";
import { checkExpr, dimensionWords, exprText, lengthWithBareUnits, type Dimension, type Evaluator } from "./expr";
import type { LengthUnit } from "./units";
import { didYouMean, show, validate, type JsonSchema, type SchemaIssue } from "./schema";
import type { FeatureDef, ParamSpec, ParamValue } from "./types";
import { WELD_NOTES } from "./weld";

/** Kinds that have a dedicated, better tool: a sketch is `create_sketch`. */
export const NOT_GENERATED = new Set(["sketch"]);

/**
 * What the catalogue's one-line summary does not say but a model needs to
 * fill the fields right. Keyed by kind; unknown kinds simply have none.
 */
/** Thin walls (extrude, revolve, sweep): gc-features regen/thin.rs. */
const THIN_NOTE =
  "thin one_side | other_side | midplane | two_sides builds a wall of thickness (two_sides: thickness on side 1, thickness2 on side 2) instead of the full profile: side 1 is inside a closed region (its outside size stays) and left of an open chain looking down the sketch normal. thin_curves takes open sketch curves (sline:<sketch>:<entity>; chains join in any order): a wall from a line or a bent sheet from a polyline, with profiles empty. operation works as for a full profile.";

const KIND_NOTES: Record<string, string> = {
  mate: "A Component mate moves the part of `second` (it must be on a part); `first` stays (a face, edge, vertex, plane or sketch point). A planar face makes a connector at its centre along its outward normal, a round face on its axis, a circular edge (a hole's rim) at its centre, a straight edge at its middle, a vertex at the point: two faces meet face to face. To mate somewhere other than a face's centre (at a hole, an edge or a corner), mate_points lists a part's points with the ref for each. `type` is any assembly mate type; what it leaves free stays where the part is, and turn / slide drive that freedom. For parts that must move in an assembly, use the Assembly tools (add_mate) instead. layout.relative or get_relations names facing planar faces and coaxial round faces to use.",
  extrude: "profiles: region refs from create_sketch's result (or a planar face). operation new makes a separate part; add, remove and intersect act on existing parts (merge_scope empty = all parts). A pocket or cut-out is operation remove. flip false extrudes along the sketch plane's normal (create_sketch's frame.normal), true against it, the same for every operation; an unflipped remove or intersect whose normal side has no material goes to the other side. Extrudes listed without flip_rule 2 were saved under the old rule, where remove's flip meant along the normal. " + THIN_NOTE,
  revolve: "axis: a sketch line (sline:…), a straight edge or axis:x|y|z. end blind turns by angle (symmetric: half each way about the profile), full a whole turn, two_directions angle one way and angle2 the other (at most 360° in all), up_to until up_to: a plane or face through the axis stops on it, an edge, vertex (vertex:…) or sketch point (spoint:…) at its point, turning the right-hand way about the axis. " + THIN_NOTE,
  sweep: "profiles: one region; path: sketch curves or edges. twist turns the profile about the path by that angle in all, evenly along it; scale is the profile's size factor at the path's end (linear from 1), about where the path meets the profile; both need keep_orientation false. " + THIN_NOTE,
  loft: "profiles: two or more regions in order, usually on parallel planes. When every section region has matching inner hole loop(s) (e.g. hollow rings or multi-bore ducts) and thin is off, both the outer contour and each corresponding inner hole loop are lofted and subtracted cleanly. thin makes each section a wall and lofts it hollow (closed sections) or as a sheet (open sections in thin_curves, one sketch per section, in order); sections must be all closed or all open. " + THIN_NOTE,
  fillet: "edges: edge refs, or face refs to round every edge of those faces. type constant (radius) or variable: radius at each edge's start, radius2 at its end, radii optional in-between values as \"position: radius\" pairs separated by ; (position 0..1 from the start, e.g. \"0.5: 4 mm\"); a chain of tangent edges is one edge; flip starts from the other end. The rebuild's data.ends gives each edge's start and end points. corner_style controls where convex rounds meet a sharp inside edge: \"miter\" (default, sharp trimmed corner) or \"ball\" (smooth rolling-ball torus blend). skip_failing leaves out edges that do not take the radius (data.skipped).",
  chamfer: "edges: edge refs, or face refs to bevel every edge of those faces. type equal (distance on both faces), two (distance on the first face, distance2 on the other) or angle (distance on the first face; angle between the chamfer and that face, so the other setback is distance·tan(angle)). The first face is the picked face when a face ref selected the edge, else the edge's lower-indexed face; flip swaps it.",
  shell: "faces: the faces to remove (the opening); empty hollows the part closed.",
  hole: "points: sketch points (spoint:<sketch id>:<point id>) of a sketch drawn ON the face to drill, made with create_sketch first (or a whole sketch, circular edges, vertices). The hole goes into the part along that face's inward normal; flip reverses it, axis surface drills square to a curved face where the axis meets it, direction (an axis ref) gives an angled entry. Fastener heads: ISO 4762, ISO 7380, ISO 10642, ISO 4032, ASME B18.3. Hole options: type drilled (diameter) | clearance (size + fit: ISO 273 / ASME B18.2.8) | tapped | tapered_tapped (NPT/NPTF or Rc); standard iso | ansi_inch | bsp | npt; size as lookup_thread's hole_size (M8, M8x1, 1/4-20, #10-32, G1/4, Rc1/4, 1/8); style simple | counterbore | countersink | spotface | counterdrill, its head sized by fastener (auto, iso4762, iso7380, iso10642, iso4032, asme_shcs, asme_flat82) unless cbore_/csink_/spotface_ values are given. Tapped: depth is the drill depth and thread_depth the thread (both from the entry; thread_depth ≤ depth − relief), thread_class (ISO 965 6H/5H/6G…, unified 2B…; auto = the standard's), hand, thread_relief, tap cutting|forming, bottom point|flat; a thread is registered for drawings, BOM and PMI, its thread_representation cosmetic (default), modeled (the real thread cut from the hole's entry, vanishing at a blind bottom; a taper thread needs taper_bore reamed) or simplified (R8-B). end blind | through_all | up_to_face (up_to: a face or body:<id>) | up_to_next. series true cuts one concentric stack through every part on the axis: head + clearance in the first, clearance in the middle, the hole's type in the last. Each hole writes its callout (get_hole_callouts); breakout of a head or the drill comes back as a warning.",
  linear_pattern: "targets: features to repeat (feature:<id>; pattern the extrude or hole, not its sketch) or parts (body:<id>). direction: axis:x|y|z or a straight edge. count includes the original. A grid uses direction2, count2 and spacing2. skip leaves instances out: \"2, 4\" or \"3-5\" (1 is the original), on a grid column×row \"2x3\".",
  circular_pattern: "targets: features (feature:<id>) or parts (body:<id>). axis: axis:x|y|z or a straight edge. count includes the original; angle is the total sweep. skip leaves instances out: \"2, 4\" (1 is the original).",
  curve_pattern: "targets: features (feature:<id>) or parts (body:<id>). path: edges (edge:…), sketch curves (sline:<sketch>:<entity>) or 3D curves (curve:<feature>[:<curve>]), joined end to end. Instances are measured along the path from its start (reverse: from its other end) and the original stays where it is, each copy moved by the curve's displacement. count includes the original; distance_type fit spreads them over the whole curve (evenly round a closed one), spacing puts them that far apart along it. orientation fixed keeps the original's orientation, follow turns each copy with the curve's tangent. skip leaves instances out: \"2, 4\".",
  mirror: "targets: features (feature:<id>) or parts (body:<id>). plane: plane:right mirrors across X = 0, plane:front across Y = 0, plane:top across Z = 0, or any planar face.",
  boolean: "targets and tools are parts (body:<id>).",
  transform: "bodies: parts (body:<id>). Moves are in millimetres, rotations in degrees about the world axes. To move a part against another, read layout.relative or get_relations: facing.move_b_mm is the dx, dy, dz that makes b's face touch a's (negated, it moves a onto b); coaxial.move_b_mm lines round faces up.",
  plane: "method: offset (reference + offset + optional angle), angled (axis + reference + angle + flip), tangent (face: a curved face such as a cylinder, cone, sphere, torus or freeform surface; reference plane sets the 0° direction; angle rotates around the axis; flip jumps to the opposite side; optional tangent_point places tangency through a vertex or sketch point), mid (two planes in sides), three_point (three points), point_line, point_plane, or normal.",
  scad: "source: OpenSCAD code; the result is an exact body.",
  thread: "face: one cylindrical or conical face (find_faces kind cylinder, cone or hole). designation: any size lookup_thread accepts (M6x1, M8x1.25-6g, M8x1 LH, 1/4-20 UNC-2A, #10-32 UNF, G1/4, 1/8-27 NPT); others are refused naming the nearest sizes. class: ISO 965 or unified, checked against the side the face is on (empty or the default 6g takes the side's default). Cosmetic: the solid does not change; drawings show thin lines and the note (M6x1-6H ↧ 10), STEP export carries it as a PMI note. R8-B: representation cosmetic (default: the solid unchanged, drawings show the thread), modeled (real helical geometry: changes the solid and its mass, slower to rebuild; a taper thread such as 1/8 NPT or R1/4 needs a 1:16 cone) or simplified (no decoration); a part's own setting (set_thread_representation part) wins. hand left (or LH in the designation) also prints -LH. Modeled options: starts (1–8), start_angle, runout (auto = 2 pitches where the thread ends in material); flip measures length from the face's other end. get_thread_info reports what was built.",
  // R7-B: sheet metal.
  sheet_metal: "profiles: one closed region (create_sketch). material + gauge take thickness, bend radius and K from the gauge tables (sheet_metal_info gauges: true lists them); allowance bend_allowance or bend_deduction with allowance_value (a 90° value from a shop table) instead of a K-factor. Change the rules later with set_sheet_metal_rules; read bends, flat size and checks with sheet_metal_info.",
  flange: "edges: straight outer edges of the sheet (find_edges with the sheet's top face, e.g. face:<base id>.end). Several edges in one flange get corners: open, closed (the first flange overlaps) or mitred, with corner relief. position material_inside keeps the part's outer size; length is measured outside, from the virtual sharp. Results and bend checks: sheet_metal_info.",
  hem: "edges: as for flange. gap 0 gives a closed hem.",
  sketched_bend: "line: a sketch line (sline:<sketch id>:<entity id>) from create_sketch drawn ON a flat face of the sheet (plane: that face's ref), running across the whole face. The smaller side moves unless flip_side; flip bends away from the sketch side. Holes crossing the line fold with it.",
  jog: "line: as for sketched_bend. offset outside is between the two flats' outer faces.",
  convert_sheet_metal: "fixed_face: a planar face of a shelled or thin-walled solid (find_faces); thickness auto measures it. Wall joints not needed as bends are ripped open with corner relief; rips lists edges to rip as well.",
  unfold: "body: empty for the first sheet-metal part. Features after it see the flat part (sketch on face:<unfold id>.top to cut across bends); add_fold then folds it back with the cuts.",
  fold: "body: empty for the first unfolded part.",
  sheet_form: "Stamp louvers (hood vents) or lances (slit and bent-out tabs) on a planar face of a sheet-metal part while preserving flat_pattern and sheet_metal_info. form_type louver builds a thin-walled stamped hood with closed side cheeks and an open front mouth; lance cuts a rectangular through-slot and bends a tab out from the back edge at angle. face: planar face of the sheet (find_faces type plane). points: one or more sketch points (spoint:<sketch>:<point>) or a whole sketch (feature:<sketch>) so a whole row or array can be stamped in one feature. length runs along local X, width across local Y (mouth opens toward +Y), height is the raise above the sheet face, angle sets the lance bend angle or louver roof slope, direction_angle rotates the opening direction in the face plane, and flip stamps to the opposite side of the sheet.",
  // R7-G
  canvas: "image: content hash of an image uploaded to this document (in the app: list_attachments; over MCP: image_path uploads one); its pixel size is read for you. plane: a plane or planar face. x, y: the image centre in the plane's coordinates (what a sketch on that plane uses), width: its real width (then calibrate_canvas from two points of known distance), rotation counter-clockwise. view_canvas shows it; trace_canvas suggests sketch outlines.",
  decal: "faces: the faces to put the image on (projected along the first face's normal). image: as for canvas. x, y: the centre in the first face's sketch coordinates; width: real width; opacity 1 is opaque.",
  import: "blob: the content hash of a STEP, IGES or STL file already uploaded to this document (MCP import_file uploads one and builds the tabs); file_name: its name; unit: mm/cm/in/m for STL files (STEP/IGES carry their own unit). product: empty for the whole file, or a product id from analyze_file. placement instances places every instance as in the file; parts makes each distinct part once.",
  // R7-D: direct editing and dome.
  delete_face: "faces: every face of what should go (find_faces kind hole / fillet / chamfer / boss lists them; recognize_features groups them). mode heal grows the neighbours over the gap; when it cannot, the error names the faces, and partial true skips them with a warning. remove_features does this from recognised ids.",
  move_face: "faces: flat faces move along their normal (a sideways move does not change a flat face); round faces (a hole's bore and bottom, a boss) move as a whole and need a direction. method rotate turns them about axis by angle.",
  offset_face: "distance: positive adds material, negative removes it; a hole's bore at -0.2 mm makes the hole 0.4 mm wider (set_hole_diameter computes this).",
  replace_face: "faces: flat faces. target: a plane, a Plane feature (feature:<id>) or any face of another part or surface; offset is measured along the replaced face's normal and needs a flat target.",
  deform: "Prefer the deform tool (dry_run, a report) and inspect_face_uv first. face_cage: faces four-sided with no holes; grid [u, v]; moves [{u, v, dn}] with grid indices (the outer ring is the border, fixed while lock_border); continuity g1 keeps the border angle, g2 needs a tangent neighbour. body_cage: lattice [nx, ny, nz] over the part's box; lattice_moves [{i, j, k, xyz}]. The rebuild reports max_deviation_mm, border gaps and warnings.",
  dome: "face: one flat face (find_faces type plane). A round face gets a spherical cap of the given height (elliptical: a half-ellipsoid); other outlines get a smooth fill through the apex. reverse dents it into the part.",
  // R7-A: surface modelling. Every result carries `report` (the rebuild's data).
  surface_extrude: "Sketch arcs and splines become straight segments here; for smooth surfaces use boundary_surface.",
  knit: "surfaces: surface parts (body:<id>) and faces (face:…; faces of solids are copied). Surface parts given whole are replaced by the result, which keeps the first one's id. solid true makes a solid part when the knit closes. report: closed, free_edges (refs), gaps and suggested_tolerance_mm when edges almost meet. This is Stitch: the report counts open_edges_before, open_edges_after, seams_stitched and largest_gap_mm (a remaining gap a larger tolerance would close).",
  trim: "surfaces: surface parts to trim. tool_type surface (tool), plane (plane), curve (curves projected along direction, default the sketch normal) or mutual (the surfaces trim each other, then are knitted). keep front/back: side of the tool's normal; inside/outside: within a closed curve or closed tool; points/not_points: the piece nearest each of points [[x, y, z], …] in mm. report.pieces lists every piece with area_mm2, point_mm, side and kept: trim once, read it, then edit_feature keep points with the point_mm of the pieces you want.",
  offset_surface: "surfaces: surface parts or faces. distance goes along the face normals, negative the other way, 0 copies. Past the radius of curvature on that side it fails and says the largest distance that works (report max_distance_mm). The offset is measured (measured_error_mm); off by more than tolerance (default 0.01 mm) is refused. Thicken the result with add_thicken (faces).",
  surface_fillet: "side1, side2: surfaces or faces that cross each other. The round sits in front of both sides' normals; flip1/flip2 put it behind. trim true trims both and knits all three into one surface (keeping side1's id); false adds only the round.",
  boundary_surface: "direction1, direction2: curves; consecutive curves of one sketch are one section (a closed outline is one section). Only direction1 (two or more sections): a surface through them in order, straight (ruled) between two. Both: the first and last section of each direction bound a patch, the inner ones guide it; report deviation_mm. Exact arcs and splines. With 2–4 boundary curves in both directions (contact, no inner curves) the patch is an exact Coons patch: report mode coons and area_mm2; curves whose ends miss by more than tolerance (default 0.01 mm) are refused with the gap in mm, the two curves and where. Example: {direction1: [\"curve:s1:c\", \"curve:s2:c\"], direction2: [\"curve:s3:c\", \"curve:s4:c\"], tolerance: 0.01}.",
  fill: "edges: a closed loop of edges (surface_info open_loops, or find_edges free: true) or sketch curves. continuity tangent or curvature blends into the faces beside free edges; a flat loop in contact gives an exact plane. merge knits the patch into the surfaces around it. report: deviation_mm from the boundary, tangent_deviation_deg. per_edge: g0, g1 or g2 per boundary edge in order (e.g. \"g2, g0, g2, g0\"; g1/g2 only on open edges of a surface). points: [[x, y, z], …] the patch passes through. The report's guide_deviation_mm is the measured largest distance to guides and points; over 0.05 mm is refused.",
  extend_surface: "edges: open edges of a surface (find_edges free: true) that run along its own boundary (four-sided faces). shape same continues the curvature; linear goes on straight. end surface with target: [surfaces] grows the edge until it meets them (refused if it never does).",
  match_surface: "Moves one open edge of a surface onto another surface's open edge and makes the moved surface leave that edge in contact (G0), tangent (G1: normals within 0.1°) or curvature-continuous (G2: also within 5 %). edge: the edge to move (find_edges free: true); target: the edge to meet. The moved surface must be untrimmed and four-sided (a flat four-edged face is fine). The seam is measured after building (report.seam: tangent_deg, curvature_ratio_min/max, curvature_deviation_pct, gap_mm, k_per_mm); a seam that misses is an error naming the pair and the residual — G2 is never quietly downgraded. Example: {edge: \"edge:…\", target: \"edge:…\", continuity: \"curvature\", tolerance: 0.01}.",
  blend_surface: "A new surface bridging two open edges of two surfaces, G0, G1 or G2 to both (report.seam1/seam2 measured as for match; a miss is an error). tension1/2 scale how far it runs along each side (1 = the gap). knit true sews both sides and the blend into one surface. Example: {edge1: \"edge:…\", edge2: \"edge:…\", continuity: \"curvature\"}.",
  fair_surface: "Smooths surfaces (thin-plate flow on the control points) while staying within max_deviation (default 0.1 mm) of the input; keep position fixes the border, tangent also its tangents. Report per face: peak_curvature_before/after, peak_reduction_pct, max_deviation_mm, avg_deviation_mm. Example: {surfaces: [\"body:…\"], max_deviation: 0.1}.",
  // Top-down design.
  remove_parts: "bodies: parts (body:<id>), e.g. body:<derived id>.<source part id> for a Scaffold part brought in by add_derived. Place it after the features that sketch on or cut with those parts; they keep working, and later features and the result no longer have them. A part that does not exist at that point is an error naming it.",
  unstitch: "surfaces: whole surface parts (body:<id>); each face becomes its own surface part (the first keeps the id). The reverse of knit.",
  untrim: "surfaces: faces of surface parts. mode holes fills inner holes; natural grows the face back to its surface's own bounds (planes keep the face's extent). Report: area before and after.",
  reverse_normal: "surfaces: surface parts or faces; turns them over, so offsets and thicken go to the other side. Solids are refused (their faces always face out).",
  // R7-C: weldments.
  ...WELD_NOTES,
  // R7-E: form features.
  rib: "profiles: open sketch lines or arcs (sline:<sketch>:<entity>), or feature:<sketch id> for every line and arc in the sketch; each connected chain is one rib, merged into the part. direction parallel: draw the profile on a plane through the part (a gusset across a bracket's inside corner, on plane:front or a Plane feature) and the rib grows in that plane until it meets the part; normal: draw it on a plane over the part (a housing's top) and it grows down to the floor. It grows toward the part by itself; flip only when both sides meet material. With extend off, a parallel profile must touch the part at both ends (the error names the gap).",
  wrap: "face: one planar, cylindrical or conical face (find_faces). source regions: regions of a sketch on a plane that looks at the face (for a cylinder on the Z axis, plane:front or plane:right); the sketch's x = 0 lands on the face's front, lengths along the circumference are kept. source text: text, font, size (cap height), x/y (centre on the text plane, y is along a vertical cylinder's axis), plane (default plane:front). mode emboss raises by depth, deboss cuts in, scribe only splits the face. add_emboss is the same tool.",
  coil: "A solid coil in one feature. axis: axis:z or a round face (diameter 0 takes the face's). spec says which two of turns, height and pitch you give. section circle, square or triangle_out/triangle_in of section_size; position inside/center/outside of diameter (outside on a rod's face makes a coil wound on it). The result reports the turns, pitch and height.",
  spring: "A helical spring: type compression (free_length, ends closed_ground | closed | open_ground | open), extension (hooks loop | hook) or torsion (leg_length). Dimensions: wire_d, mean_d (OD − wire), active_coils. The result's properties give the rate (rate_n_per_mm, torsion rate_nmm_per_deg), solid height, pitch and stress at solid; spring_properties gives the same numbers without modelling and solves active_coils for a wanted rate. A library spring: insert_standard_part family compression-spring (custom: rate, wire_d, mean_d, free_length).",
  // Platform solid features.
  height_field_slab: "Builds a watertight closed B-Rep solid over [0, width] × [0, depth] with a planar bottom on plane (default plane:top), four planar side walls, and a smooth bicubic B-spline top interpolating the rectangular 2D JSON heights array (rows >= 2, cols >= 2, all values > 0 in mm; heights[r][c] is Z at x = width·c/(cols-1), y = depth·r/(rows-1), e.g. \"[[10,12,10],[12,18,12],[10,12,10]]\"). Supports operation new | add | remove | intersect with optional merge_scope.",
  full_round: "Replaces the middle face between side_a and side_b on the same part with a single exact full-round fillet tangent to all three faces (ideal for rounding the tops of straight or tapered ribs, bosses, and tabs without computing a radius). Select one face ref each for side_a, middle, and side_b (find_faces).",
  face_fillet: "Rolls a constant-radius ball of radius between face_a and face_b on the same part. Works both when face_a and face_b share an edge and when they are separated by an intermediate chamfer or blend strip (replacing the bridge with an exact tangent fillet of radius).",
};

const unitOf = (t: string): Dimension | null => (t === "length" ? "length" : t === "angle" ? "angle" : t === "count" || t === "scalar" ? "scalar" : null);

function defaultText(v: ParamValue): string {
  switch (v.t) {
    case "expr":
    case "text":
    case "choice": return show(v.v);
    case "bool": return String(v.v);
    case "refs": return v.v.length ? show(v.v) : "none";
    case "json": return "{}";
  }
}

/** The condition under which a parameter is used, in words. */
function whenText(spec: ParamSpec): string {
  if (!spec.visible_when) return "";
  const [key, values] = spec.visible_when;
  return ` Only used when ${key} is ${values.map((v) => show(v)).join(" or ")}.`;
}

/** The JSON Schema of one parameter, as tools hand it to models. */
/**
 * A thin wall may come from open curves alone (gc-features regen/thin.rs), so a feature with
 * `thin_curves` takes empty regions then, as the app's dialog does (apps/web partstudio/draft.ts).
 */
const takesOpenProfile = (spec: ParamSpec, def?: FeatureDef) => spec.key === "profiles" && !!def?.params.some((p) => p.key === "thin_curves");

function minRefs(spec: ParamSpec, def: FeatureDef, params: Record<string, ParamValue>): number {
  if (spec.kind.type !== "refs") return 0;
  if (takesOpenProfile(spec, def)) {
    const curves = def.params.find((p) => p.key === "thin_curves")!;
    const v = params.thin_curves;
    if (v?.t === "refs" && v.v.length > 0 && isVisible(curves, params, def)) return 0;
  }
  return spec.kind.min;
}

export function paramSchema(spec: ParamSpec, _def?: FeatureDef): JsonSchema {
  const k = spec.kind;
  const help = spec.help ? ` ${spec.help}` : "";
  const when = whenText(spec);
  const base = `${spec.label}.${help}`;
  switch (k.type) {
    case "length":
    case "angle":
    case "count":
    case "scalar": {
      const dim = unitOf(k.type)!;
      const unit = k.type === "length" ? "mm" : k.type === "angle" ? "deg" : undefined;
      // The tool list is the same for every document, so the words name the document unit: mm unless the document says otherwise.
      const bare = k.type === "length" ? "in the document unit (mm unless the document says otherwise)" : unit;
      const autoOk = spec.default.t === "expr" && spec.default.v === "auto";
      return {
        type: k.type === "count" ? ["integer", "string"] : ["number", "string"],
        format: "expression",
        unit,
        description: `${base} ${dimensionWords(dim)[0].toUpperCase()}${dimensionWords(dim).slice(1)}${bare ? `; a bare number is ${bare}` : ""}${autoOk ? '; "auto" picks the standard value' : ""}. Variables may be used. Default ${defaultText(spec.default)}.${when}`,
        ...(k.type === "count" ? { minimum: 1 } : {}),
      };
    }
    case "bool":
      return { type: "boolean", description: `${base} Default ${defaultText(spec.default)}.${when}` };
    case "text":
      return { type: "string", description: `${base} Default ${defaultText(spec.default)}.${when}` };
    case "choice":
      return {
        type: "string",
        enum: k.options.map(([id]) => id),
        description: `${base} One of ${k.options.map(([id, label]) => `${id} (${label})`).join(", ")}. Default ${defaultText(spec.default)}.${when}`,
      };
    case "refs": {
      const wholeSketch = _def?.kind === "sheet_form" && spec.key === "points";
      return {
        type: "array",
        items: { type: "string", format: "ref" },
        // The open-profile case is checked with the other params (minRefs), so the schema can't require regions.
        ...(k.min > 0 && !takesOpenProfile(spec, _def) ? { minItems: k.min } : {}),
        ...(k.max != null ? { maxItems: k.max } : {}),
        description: `${base} ${k.max === 1 ? "One of" : "A list of"}: ${refHelp(k.select)}${wholeSketch ? ' or a whole sketch ("feature:<sketch id>")' : ""}.${takesOpenProfile(spec, _def) ? ` Needs at least ${k.min}, unless thin is on and thin_curves gives open curves (then it may be empty).` : k.min > 0 ? ` Needs at least ${k.min}.` : " May be empty."}${spec.default.t === "refs" && spec.default.v.length ? ` Default ${show(spec.default.v)}.` : ""}${when}`,
      };
    }
    case "data":
      // A list-valued data field (R7-A trim's pick points) is an array of [x, y, z] points.
      if (spec.default.t === "json" && Array.isArray(spec.default.v)) {
        return { type: "array", items: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 }, description: `${base} A list of [x, y, z] points in millimetres.${when}` };
      }
      return { type: "object", description: `${base} A JSON object.${when}` };
  }
}

export interface FeatureSchemaOptions {
  /** Edit: nothing is required. */
  partial?: boolean;
  /** Fields left empty fall back to the selection (the in-app assistant). */
  selectionFallback?: boolean;
}

/**
 * Rule stamps: written with their catalogue default into every new feature
 * (coerceParams fills defaults), never offered as arguments. An extrude saved
 * without `flip_rule` reads `flip` the old way (gc-features regen.rs
 * `extrude_flip_legacy`), one without `draft_rule` tapers a draft against the
 * normal the old way, a plane without `plane_rule` offsets before it turns
 * (`rule_stamp`), and a sketch on a face without `region_rule` finds its regions
 * from its own curves alone (regen/project.rs `face_bounds`), so a caller must
 * not be able to set them.
 */
export const RULE_STAMPS: ReadonlySet<string> = new Set(["flip_rule", "draft_rule", "plane_rule", "region_rule"]);

/** Parameters a caller may give: all but sketch internals and rule stamps. */
export const offeredParams = (def: FeatureDef): ParamSpec[] =>
  def.params.filter((s) => !RULE_STAMPS.has(s.key) && (def.kind !== "sketch" || s.key === "plane"));

/** Arguments of `add_<kind>`: the kind's parameters plus an optional feature name. */
export function featureSchema(def: FeatureDef, opts: FeatureSchemaOptions = {}): JsonSchema {
  const properties: Record<string, JsonSchema> = {
    name: { type: "string", minLength: 1, description: `Name in the feature tree. Default "${def.label} <n>".` },
  };
  const required: string[] = [];
  for (const spec of offeredParams(def)) {
    properties[spec.key] = paramSchema(spec, def);
    // Conditional fields (up_to only for end "up_to_face") are checked after coercion, when the choices are known.
    if (!opts.partial && !opts.selectionFallback && !spec.visible_when && spec.kind.type === "refs" && spec.kind.min > 0 && !(spec.default.t === "refs" && spec.default.v.length)) {
      required.push(spec.key);
    }
  }
  return { type: "object", properties, required, additionalProperties: false };
}

/** Feature kinds whose `add_<kind>` would clash with another tool: the Component Mate is not the assembly's add_mate. */
const TOOL_NAME_OVERRIDES: Record<string, string> = { mate: "add_studio_mate" };

export function featureToolName(kind: string): string {
  return TOOL_NAME_OVERRIDES[kind] ?? `add_${kind}`;
}

export function featureToolDescription(def: FeatureDef): string {
  const notes = KIND_NOTES[def.kind];
  return `Add ${/^[aeiou]/i.test(def.label) ? "an" : "a"} ${def.label} feature: ${def.summary}${notes ? ` ${notes}` : ""} The rebuild is checked before the change is kept; a failure comes back with the kernel's message and nothing is added.`;
}

/** Compact catalogue entry for get_feature_catalog. */
export function catalogSummary(defs: readonly FeatureDef[]): { kind: string; label: string; category: string; summary: string; tool: string }[] {
  return defs.map((d) => ({
    kind: d.kind,
    label: d.label,
    category: d.category,
    summary: d.summary,
    tool: d.kind === "sketch" ? "create_sketch" : featureToolName(d.kind),
  }));
}

// ------------------------------------------------------------------ coercion

export interface CoerceContext {
  variables: Record<string, string>;
  evaluate?: Evaluator;
  /** The document's length unit: a bare number for a length is in it. Default mm. */
  unit?: LengthUnit;
  /** The selection, for refs fields left empty (in-app only). */
  selection?: readonly string[];
  /**
   * Whether a ref exists in the working model; return a message when it does
   * not ("face:e1.top does not exist; faces of Extrude 1: …"), null when it
   * does or cannot be known (no kernel).
   */
  checkRef?: (ref: string) => string | null;
}

export interface Coerced {
  params: Record<string, ParamValue>;
  issues: SchemaIssue[];
  /** Things the model should know that are not errors ("depth is ignored when end is through_all"). */
  notes: string[];
}

/**
 * Make loose spellings canonical before validation: a choice's label for its
 * id, a single ref for a list, "top" for "plane:top", a numeric string for a
 * boolean. Never guesses beyond that.
 */
export function prenormalize(def: FeatureDef, raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(raw)) {
    const spec = def.params.find((p) => p.key === key);
    if (!spec || v === undefined) {
      out[key] = v;
      continue;
    }
    const k = spec.kind;
    if (k.type === "choice" && typeof v === "string") {
      const low = v.trim().toLowerCase().replace(/[\s-]+/g, "_");
      const hit = k.options.find(([id, label]) => id === low || label.toLowerCase().replace(/[\s-]+/g, "_") === low);
      out[key] = hit ? hit[0] : v;
    } else if (k.type === "refs") {
      const list = typeof v === "string" ? [v] : v;
      out[key] = Array.isArray(list) ? list.map((r) => (typeof r === "string" ? canonicalRef(k.select, r) : r)) : v;
    } else if (k.type === "bool" && (v === "true" || v === "false")) {
      out[key] = v === "true";
    } else {
      out[key] = v;
    }
  }
  return out;
}

const isVisible = (spec: ParamSpec, values: Record<string, ParamValue>, def: FeatureDef): boolean => {
  if (!spec.visible_when) return true;
  const [key, allowed] = spec.visible_when;
  const v = values[key] ?? def.params.find((p) => p.key === key)?.default;
  return !!v && allowed.includes(String(v.v));
};

/**
 * Validate and convert a feature's arguments. With `partial` (edit) only the
 * given keys are returned; otherwise every parameter gets a value (given,
 * selection, or default). `existing` is the feature's current params, for
 * deciding which conditional fields an edit makes relevant.
 */
export function coerceParams(
  def: FeatureDef,
  rawIn: Record<string, unknown>,
  ctx: CoerceContext,
  opts: { partial?: boolean; existing?: Record<string, ParamValue> } = {},
): Coerced {
  const raw = prenormalize(def, rawIn);
  // "l_upper - 1" for a length: the bare 1 in the document unit, as the app reads typed values (R5F-07).
  for (const spec of def.params) {
    const v = raw[spec.key];
    if (spec.kind.type === "length" && typeof v === "string") raw[spec.key] = lengthWithBareUnits(v, ctx.variables, ctx.evaluate, ctx.unit) ?? v;
  }
  const schema = featureSchema(def, { partial: opts.partial, selectionFallback: !!ctx.selection?.length });
  const issues = validate(schema, raw, {
    formats: {
      expression: (v, path) => {
        if (typeof v === "number") return null;
        if (typeof v !== "string") return null;
        const spec = def.params.find((p) => p.key === path);
        const dim = spec ? unitOf(spec.kind.type) : null;
        return dim ? checkExpr(v, dim, ctx.variables, ctx.evaluate) : null;
      },
    },
  });
  const notes: string[] = [];
  const params: Record<string, ParamValue> = {};
  for (const spec of def.params) {
    const given = raw[spec.key];
    if (given === undefined) {
      if (opts.partial) continue;
      params[spec.key] = fromSelection(spec, ctx.selection) ?? spec.default;
      continue;
    }
    const value = toParam(spec, given, ctx.unit);
    if (value) params[spec.key] = value;
  }
  // Refs: accepted kinds and existence, after the schema has checked the shape.
  for (const spec of def.params) {
    const k = spec.kind;
    if (k.type !== "refs") continue;
    const v = params[spec.key];
    if (!v || v.t !== "refs") continue;
    const given = raw[spec.key] !== undefined;
    v.v.forEach((ref, i) => {
      const path = `${spec.key}[${i}]`;
      const wholeSketchOk = def.kind === "sheet_form" && spec.key === "points" && ref.startsWith("feature:");
      if (!acceptsRef(k.select, ref) && !wholeSketchOk) {
        issues.push({ path, message: `${show(ref)} is not accepted here; ${spec.label} takes ${refHelp(k.select)}${def.kind === "sheet_form" && spec.key === "points" ? ' or a whole sketch ("feature:<sketch id>")' : ""}` });
        return;
      }
      const missing = ctx.checkRef?.(ref);
      if (missing) issues.push({ path, message: missing });
    });
    const min = minRefs(spec, def, params);
    if (!opts.partial && v.v.length < min && isVisible(spec, params, def) && !issues.some((i) => i.path === spec.key)) {
      const open = takesOpenProfile(spec, def) ? " (or, with thin on, open curves in thin_curves)" : "";
      issues.push({
        path: spec.key,
        message: `needs at least ${min} reference${min === 1 ? "" : "s"}: ${refHelp(k.select)}${open}${given ? "" : " (nothing was given and nothing suitable is selected)"}`,
      });
    }
  }
  // Fields given but not used under the current choices.
  const merged = { ...(opts.existing ?? {}), ...params };
  for (const spec of def.params) {
    if (raw[spec.key] === undefined || !spec.visible_when) continue;
    if (!isVisible(spec, merged, def)) {
      const [key, values] = spec.visible_when;
      notes.push(`${spec.key} is ignored unless ${key} is ${values.join(" or ")}.`);
    }
  }
  return { params, issues, notes };
}

function fromSelection(spec: ParamSpec, selection: readonly string[] | undefined): ParamValue | null {
  const k = spec.kind;
  if (k.type !== "refs" || !selection?.length) return null;
  if (spec.default.t === "refs" && spec.default.v.length) return null;
  const picked = selection.filter((r) => acceptsRef(k.select, r));
  if (!picked.length) return null;
  return { t: "refs", v: k.max != null ? picked.slice(0, k.max) : picked };
}

function toParam(spec: ParamSpec, v: unknown, unit: LengthUnit = "mm"): ParamValue | null {
  const k = spec.kind;
  switch (k.type) {
    case "length":
    case "angle":
    case "count":
    case "scalar": {
      if (typeof v !== "number" && typeof v !== "string") return null;
      return { t: "expr", v: exprText(v, unitOf(k.type)!, unit) };
    }
    case "bool": return typeof v === "boolean" ? { t: "bool", v } : null;
    case "text": return typeof v === "string" ? { t: "text", v } : null;
    case "choice": return typeof v === "string" ? { t: "choice", v } : null;
    case "refs": return Array.isArray(v) ? { t: "refs", v: v.filter((x): x is string => typeof x === "string") } : null;
    case "data": return v && typeof v === "object" ? { t: "json", v } : null;
  }
}

/** A catalogue kind by name, with a hint when it is misspelt. */
export function findKind(defs: readonly FeatureDef[], kind: string): { def?: FeatureDef; error?: string } {
  const k = kind.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const def = defs.find((d) => d.kind === k) ?? defs.find((d) => d.label.toLowerCase().replace(/[\s-]+/g, "_") === k);
  if (def) return { def };
  const hint = didYouMean(k, defs.map((d) => d.kind));
  return { error: `Unknown feature kind ${show(kind)}${hint ? `; did you mean ${show(hint)}?` : ""}. Kinds: ${defs.map((d) => d.kind).join(", ")}.` };
}

/** A ParamValue as a model reads it back (get_feature, list_features). */
export function paramForModel(v: ParamValue | undefined): unknown {
  if (!v) return undefined;
  // A scalar (an extrude's flip_rule) says something; a sketch's geometry would flood the reply.
  return v.t === "json" ? (v.v !== null && typeof v.v === "object" ? "(data)" : v.v) : v.v;
}
