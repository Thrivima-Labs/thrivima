//! Feature catalogue: the single schema for every Component feature.
//!
//! The UI renders feature dialogs from it, the regeneration engine validates
//! parameters against it, the server uses it for history summaries, and the
//! Learn centre generates tool pages from its descriptions.

use crate::model::ParamValue;
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ParamKind {
    Length,
    Angle,
    Count,
    Scalar,
    Bool,
    Text,
    Choice {
        options: Vec<(String, String)>,
    },
    /// Topology references; `select` says what may be picked.
    Refs {
        select: Select,
        min: usize,
        max: Option<usize>,
    },
    /// Free-form data owned by the feature (sketch geometry, SCAD overrides).
    Data,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Select {
    Faces,
    PlanarFaces,
    Edges,
    Vertices,
    Bodies,
    Features,
    SketchRegions,
    SketchPoints,
    /// A sketch line, straight edge or a principal axis.
    Axis,
    /// A plane, planar face or principal plane.
    Plane,
    /// A sketch curve chain or edge chain (sweep paths).
    Path,
    /// R7-A: surface bodies (every face) or single faces.
    Surfaces,
    /// A connector: a face, edge, vertex, plane or sketch point (its
    /// frame is inferred as the Assembly tab infers a connector's).
    Connector,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ParamSpec {
    pub key: &'static str,
    pub label: &'static str,
    pub kind: ParamKind,
    pub default: ParamValue,
    #[serde(skip_serializing_if = "str::is_empty")]
    pub help: &'static str,
    /// Show only when another parameter has one of these values: (key, values).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub visible_when: Option<(&'static str, Vec<&'static str>)>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FeatureDef {
    pub kind: &'static str,
    pub label: &'static str,
    pub category: &'static str,
    /// One-line purpose (tooltip and Learn page lead).
    pub summary: &'static str,
    pub params: Vec<ParamSpec>,
    /// Keyboard shortcut in the Component.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shortcut: Option<&'static str>,
}

fn expr(v: &str) -> ParamValue {
    ParamValue::Expr(v.to_string())
}
const LOFT_CONTINUITY: &[(&str, &str)] = &[
    ("auto", "As before"),
    ("g0", "G0: may crease"),
    ("g1", "G1: tangent"),
    ("g2", "G2: curvature"),
];
const LOFT_CONTINUITY_HELP: &str = "How the loft passes through its inner sections. G2 keeps curvature continuous (zebra stripes run on unbroken), G1 keeps the tangent, G0 lofts each stretch on its own and may crease. With G1 or G2 a closed sketch spline is refitted to close smoothly, so the loft has no crease where it starts and ends. As before: ruled or smooth as set, sections as drawn.";
const LOFT_JOINTS_HELP: &str = "Optional: g0, g1 or g2 for each inner section in order, comma separated (e.g. g2, g0, g2), over the continuity above.";

fn choice(v: &str) -> ParamValue {
    ParamValue::Choice(v.to_string())
}
fn opts(list: &[(&str, &str)]) -> ParamKind {
    ParamKind::Choice {
        options: list
            .iter()
            .map(|(a, b)| (a.to_string(), b.to_string()))
            .collect(),
    }
}
fn refs(select: Select, min: usize, max: Option<usize>) -> ParamKind {
    ParamKind::Refs { select, min, max }
}
fn p(key: &'static str, label: &'static str, kind: ParamKind, default: ParamValue) -> ParamSpec {
    ParamSpec {
        key,
        label,
        kind,
        default,
        help: "",
        visible_when: None,
    }
}
impl ParamSpec {
    fn help(mut self, h: &'static str) -> Self {
        self.help = h;
        self
    }
    fn when(mut self, key: &'static str, values: &[&'static str]) -> Self {
        self.visible_when = Some((key, values.to_vec()));
        self
    }
}

/// R8-B: how a thread is represented (Thread feature, tapped Hole, and a part's override).
pub const THREAD_REPRESENTATIONS: &[(&str, &str)] = &[
    ("cosmetic", "Cosmetic"),
    ("modeled", "Modeled"),
    ("simplified", "Simplified"),
];

const BODY_OPS: &[(&str, &str)] = &[
    ("new", "New body"),
    ("add", "Add"),
    ("remove", "Remove"),
    ("intersect", "Intersect"),
];
const FILLET_TYPES: &[(&str, &str)] = &[("constant", "Constant"), ("variable", "Variable")];
const FILLET_CORNER_STYLES: &[(&str, &str)] = &[("miter", "Miter"), ("ball", "Rolling ball")];
const VARIABLE: &[&str] = &["variable"];
const CHAMFER_TYPES: &[(&str, &str)] = &[
    ("equal", "Equal distance"),
    ("two", "Two distances"),
    ("angle", "Distance and angle"),
];
const PATTERN_DISTANCE: &[(&str, &str)] = &[("spacing", "Spacing"), ("extent", "Extent")];
const END_TYPES: &[(&str, &str)] = &[
    ("blind", "Blind"),
    ("symmetric", "Symmetric"),
    ("through_all", "Through all"),
    ("through_all_both", "Through all, both sides"),
    ("up_to_face", "Up to face"),
];

// Thin walls (extrude, revolve, sweep): side 1 is inside a closed profile and
// left of an open one. Help text is in the app (catalog.ts CLIENT_HELP) and
// the AI notes (ai-core catalog.ts), not here: gc_wasm is at its size budget.
const THIN: &[(&str, &str)] = &[
    ("off", "Off"),
    ("one_side", "One side"),
    ("other_side", "Other side"),
    ("midplane", "Midplane"),
    ("two_sides", "Two thicknesses"),
];
const THIN_ON: &[&str] = &["one_side", "other_side", "midplane", "two_sides"];

/// `params` with the thin-wall options after them.
fn with_thin(mut params: Vec<ParamSpec>) -> Vec<ParamSpec> {
    params.extend([
        p("thin", "Thin", opts(THIN), choice("off")),
        p("thickness", "Thickness", ParamKind::Length, expr("2 mm")).when("thin", THIN_ON),
        p("thickness2", "Thickness 2", ParamKind::Length, expr("2 mm"))
            .when("thin", &["two_sides"]),
        p(
            "thin_curves",
            "Open profile",
            refs(Select::Path, 0, None),
            empty_refs(),
        )
        .when("thin", THIN_ON),
    ]);
    params
}

const REVOLVE_ENDS: &[(&str, &str)] = &[
    ("blind", "Blind"),
    ("full", "Full"),
    ("two_directions", "Two directions"),
    ("up_to", "Up to face or vertex"),
];

// R7-B: where a sketched bend's line sits in the bend.
const BEND_POSITIONS: &[(&str, &str)] = &[
    ("centerline", "Centreline"),
    ("material_inside", "Material inside"),
    ("material_outside", "Material outside"),
    ("bend_outside", "Bend outside"),
];

const SCRIPT_SAMPLE: &str = "// GraphiScript: declare parameters, return geometry.\nconst params = [\n  { key: \"count\", label: \"Spokes\", type: \"count\", default: \"6\" },\n  { key: \"radius\", label: \"Radius\", type: \"length\", default: \"30 mm\" },\n  { key: \"thickness\", label: \"Thickness\", type: \"length\", default: \"5 mm\" },\n];\n\nfunction feature(p) {\n  const hub = cylinder({ r: p.radius * 0.25, h: p.thickness });\n  const rim = difference(cylinder({ r: p.radius, h: p.thickness }), translate([0, 0, -1], cylinder({ r: p.radius * 0.85, h: p.thickness + 2 })));\n  const spokes = range(p.count).map((i) => rotate(i * 360 / p.count, translate([0, -2, 0], cube([p.radius * 0.9, 4, p.thickness]))));\n  return union(hub, rim, ...spokes);\n}\n";

fn empty_refs() -> ParamValue {
    ParamValue::Refs(vec![])
}

/// Every feature the Component supports.
pub fn catalog() -> Vec<FeatureDef> {
    vec![
        FeatureDef {
            kind: "sketch",
            label: "Sketch",
            category: "Sketch",
            summary: "Draw constrained 2D geometry on a plane or planar face.",
            shortcut: Some("Shift+S"),
            params: vec![
                p("plane", "Plane", refs(Select::Plane, 1, Some(1)), ParamValue::Refs(vec!["plane:top".into()])),
                p("geometry", "Geometry", ParamKind::Data, ParamValue::Json(serde_json::json!({"points":[],"entities":[],"constraints":[]}))),
                p("construction", "Construction entities", ParamKind::Data, ParamValue::Json(serde_json::json!([]))),
                // Saved-document behaviour: without this stamp a sketch on a face finds its regions
                // from its own curves alone; with 2 the face's edges bound them too, so a line across
                // the face splits it (gc-features regen/project.rs `face_bounds`). The app writes it
                // to new ones.
                p("region_rule", "Region rule", ParamKind::Data, ParamValue::Json(2.into())),
            ],
        },
        FeatureDef {
            kind: "extrude",
            label: "Extrude",
            category: "Solid",
            summary: "Add or remove material by extruding sketch regions or planar faces.",
            shortcut: Some("Shift+E"),
            params: with_thin(vec![
                p("profiles", "Regions or faces", refs(Select::SketchRegions, 1, None), empty_refs()),
                p("operation", "Operation", opts(BODY_OPS), choice("new")),
                p("end", "End type", opts(END_TYPES), choice("blind")),
                p("depth", "Depth", ParamKind::Length, expr("10 mm")).when("end", &["blind", "symmetric"]),
                p("up_to", "Up to face", refs(Select::Faces, 1, Some(1)), empty_refs()).when("end", &["up_to_face"]),
                p("flip", "Opposite direction", ParamKind::Bool, ParamValue::Bool(false)),
                p("start_offset", "Start offset", ParamKind::Length, expr("0 mm"))
                    .help("Measured from the sketch plane along its normal (not from the origin): + starts the extrude on the side the normal points to. Opposite direction turns the extrude; it does not change this offset."),
                // Saved-document behaviour: without this stamp the start offset moves along the
                // extrude, so Opposite direction flipped its sign (gc-features regen.rs). The app
                // and the MCP tools write it to new ones.
                p("offset_rule", "Offset rule", ParamKind::Data, ParamValue::Json(2.into())),
                // Saved-document behaviour: an extrude without this stamp is read with the
                // old rule, where Remove's `flip` meant the opposite of the other operations'
                // (gc-features regen.rs, `extrude_flip_rule`). The app writes it to new ones.
                p("flip_rule", "Flip rule", ParamKind::Data, ParamValue::Json(2.into())),
                // Saved-document behaviour: without this stamp a draft against the sketch
                // normal tapers the old, inverted way (gc-features regen.rs `rule_stamp`).
                p("draft_rule", "Draft rule", ParamKind::Data, ParamValue::Json(2.into())),
                p("draft", "Draft angle", ParamKind::Angle, expr("0 deg")).help("Tapers the side faces; positive narrows."),
                p("merge_scope", "Merge with", refs(Select::Bodies, 0, None), empty_refs())
                    .when("operation", &["add", "remove", "intersect"])
                    .help("Empty = all bodies."),
            ]),
        },
        FeatureDef {
            kind: "revolve",
            label: "Revolve",
            category: "Solid",
            summary: "Rotate sketch regions around an axis.",
            shortcut: Some("Shift+W"),
            params: with_thin(vec![
                p("profiles", "Regions or faces", refs(Select::SketchRegions, 1, None), empty_refs()),
                p("axis", "Axis", refs(Select::Axis, 1, Some(1)), empty_refs()),
                p("operation", "Operation", opts(BODY_OPS), choice("new")),
                p("end", "End type", opts(REVOLVE_ENDS), choice("blind")),
                p("angle", "Angle", ParamKind::Angle, expr("360 deg")).when("end", &["blind", "two_directions"]),
                p("symmetric", "Symmetric", ParamKind::Bool, ParamValue::Bool(false)).when("end", &["blind"]),
                p("angle2", "Angle 2", ParamKind::Angle, expr("90 deg")).when("end", &["two_directions"]),
                p("up_to", "Up to", refs(Select::Connector, 1, Some(1)), empty_refs()).when("end", &["up_to"]),
                p("merge_scope", "Merge with", refs(Select::Bodies, 0, None), empty_refs())
                    .when("operation", &["add", "remove", "intersect"])
                    .help("Empty = all bodies."),
            ]),
        },
        FeatureDef {
            kind: "sweep",
            label: "Sweep",
            category: "Solid",
            summary: "Move a profile along a path.",
            shortcut: None,
            params: with_thin(vec![
                p("profiles", "Profile", refs(Select::SketchRegions, 1, Some(1)), empty_refs()),
                p("path", "Path", refs(Select::Path, 1, None), empty_refs()),
                p("operation", "Operation", opts(BODY_OPS), choice("new")),
                p("keep_orientation", "Keep profile orientation", ParamKind::Bool, ParamValue::Bool(false)),
                p("twist", "Twist", ParamKind::Angle, expr("0 deg")),
                p("scale", "End scale", ParamKind::Scalar, expr("1")),
                p("merge_scope", "Merge with", refs(Select::Bodies, 0, None), empty_refs())
                    .when("operation", &["add", "remove", "intersect"])
                    .help("Empty = all bodies."),
            ]),
        },
        FeatureDef {
            kind: "loft",
            label: "Loft",
            category: "Solid",
            summary: "Blend between two or more profiles.",
            shortcut: None,
            params: with_thin(vec![
                p("profiles", "Profiles (in order)", refs(Select::SketchRegions, 2, None), empty_refs()),
                p("path", "Path (optional)", refs(Select::Path, 0, None), empty_refs()).help("Blend the profiles along these curves, each where it crosses them."),
                p("operation", "Operation", opts(BODY_OPS), choice("new")),
                p("ruled", "Ruled (straight) sides", ParamKind::Bool, ParamValue::Bool(false)),
                p("continuity", "Continuity at sections", opts(LOFT_CONTINUITY), choice("auto")).help(LOFT_CONTINUITY_HELP),
                p("joints", "Per section", ParamKind::Text, ParamValue::Text(String::new())).help(LOFT_JOINTS_HELP),
                p("merge_scope", "Merge with", refs(Select::Bodies, 0, None), empty_refs())
                    .when("operation", &["add", "remove", "intersect"])
                    .help("Empty = all bodies."),
            ]),
        },
        FeatureDef {
            kind: "fillet",
            label: "Fillet",
            category: "Solid",
            summary: "Round edges with a constant or variable radius.",
            shortcut: Some("Shift+F"),
            // Longer help for the sizing fields is in apps/web catalog.ts CLIENT_HELP (wasm budget).
            params: vec![
                p("edges", "Edges or faces", refs(Select::Edges, 1, None), empty_refs()),
                p("type", "Type", opts(FILLET_TYPES), choice("constant")),
                p("radius", "Radius", ParamKind::Length, expr("2 mm")),
                p("radius2", "End radius", ParamKind::Length, expr("4 mm")).when("type", VARIABLE),
                p("radii", "Radii along edge", ParamKind::Text, ParamValue::Text(String::new())).when("type", VARIABLE),
                p("flip", "Flip", ParamKind::Bool, ParamValue::Bool(false)).when("type", VARIABLE),
                p("corner_style", "Inside corner", opts(FILLET_CORNER_STYLES), choice("miter"))
                    .help("Where convex rounds meet a sharp inside edge: Miter trims them cleanly against each other; Rolling ball swings a smooth torus blend around the edge."),
                p("skip_failing", "Skip edges that fail", ParamKind::Bool, ParamValue::Bool(false))
                    .help("Fillet the edges that take the radius and skip the others (a warning names them), instead of failing the whole feature."),
            ],
        },
        FeatureDef {
            kind: "chamfer",
            label: "Chamfer",
            category: "Solid",
            summary: "Bevel edges by one or two distances, or a distance and an angle.",
            shortcut: None,
            params: vec![
                p("edges", "Edges", refs(Select::Edges, 1, None), empty_refs()),
                p("type", "Type", opts(CHAMFER_TYPES), choice("equal")),
                p("distance", "Distance", ParamKind::Length, expr("1 mm")),
                p("distance2", "Distance 2", ParamKind::Length, expr("2 mm")).when("type", &["two"]),
                p("angle", "Angle", ParamKind::Angle, expr("45 deg")).when("type", &["angle"]),
                p("flip", "Flip", ParamKind::Bool, ParamValue::Bool(false)).when("type", &["two", "angle"]),
            ],
        },
        FeatureDef {
            kind: "shell",
            label: "Shell",
            category: "Solid",
            summary: "Hollow a body, removing the selected faces.",
            shortcut: None,
            params: vec![
                p("faces", "Faces to remove", refs(Select::Faces, 0, None), empty_refs()),
                p("thickness", "Thickness", ParamKind::Length, expr("1.5 mm")),
                p("outward", "Thicken outward", ParamKind::Bool, ParamValue::Bool(false)),
            ],
        },
        FeatureDef {
            kind: "draft",
            label: "Draft",
            category: "Solid",
            summary: "Taper faces relative to a neutral plane (for moulding).",
            shortcut: None,
            params: vec![
                p("faces", "Faces", refs(Select::Faces, 1, None), empty_refs()),
                p("neutral", "Neutral plane", refs(Select::Plane, 1, Some(1)), empty_refs()),
                p("angle", "Angle", ParamKind::Angle, expr("3 deg")),
            ],
        },
        FeatureDef {
            kind: "hole",
            label: "Hole",
            category: "Solid",
            summary: "Standard holes for a fastener: drilled, clearance, tapped or taper-tapped, with a counterbore, countersink, spotface or counterdrill; through stacked parts as a hole series. Each hole writes its callout.",
            shortcut: Some("Shift+H"),
            params: vec![
                p("points", "Locations", refs(Select::SketchPoints, 1, None), empty_refs()).help("Sketch points, a whole sketch (its points and circle centres), circular edges or vertices."),
                p("style", "Style", opts(&[("simple", "Simple"), ("counterbore", "Counterbore"), ("countersink", "Countersink"), ("spotface", "Spotface"), ("counterdrill", "Counterdrill")]), choice("simple")),
                p("type", "Type", opts(&[("drilled", "Drilled"), ("clearance", "Clearance"), ("tapped", "Tapped"), ("tapered_tapped", "Tapered tapped")]), choice("clearance")).help("Tapered tapped takes NPT/NPTF or Rc (BSPT) sizes."),
                p("standard", "Standard", opts(&[("iso", "ISO metric"), ("ansi_inch", "Unified inch (UNC/UNF/UNEF)"), ("bsp", "BSP pipe (G, Rc, Rp)"), ("npt", "NPT / NPTF pipe"), ("ba", "BA (British Association)"), ("bsf", "BSF (British Standard Fine)")]), choice("iso")),
                p("size", "Size", ParamKind::Text, ParamValue::Text("M5".into())).when("type", &["clearance", "tapped", "tapered_tapped"]).help("M8 (coarse), M8x1 (fine), 1/4-20, #10-32 UNF, G1/4, Rc1/4, 1/8 (NPT). lookup_thread and list_hole_sizes list what the tables cover."),
                p("fit", "Fit", opts(&[("close", "Close"), ("normal", "Normal"), ("loose", "Loose")]), choice("normal")).when("type", &["clearance"]).help("ISO 273 fine / medium / coarse; ASME B18.2.8 close / normal / loose."),
                p("diameter", "Diameter", ParamKind::Length, expr("5 mm")).when("type", &["drilled"]),
                p("end", "Termination", opts(&[("blind", "Blind"), ("through_all", "Through all"), ("up_to_face", "Up to face or part"), ("up_to_next", "Up to next")]), choice("through_all")),
                p("depth", "Depth", ParamKind::Length, expr("10 mm")).when("end", &["blind"]).help("Drill depth from the entry (below a hole series' last part)."),
                p("thread_depth", "Thread depth", ParamKind::Length, expr("8 mm")).when("type", &["tapped", "tapered_tapped"]).help("From the entry face, like Depth. Must be at most the drill depth minus the thread relief. \"auto\": 1.5 × d, or the effective length of a taper thread."),
                p("thread_class", "Thread class", ParamKind::Text, ParamValue::Text("auto".into())).when("type", &["tapped", "tapered_tapped"]).help("ISO 965 internal class (6H, 5H, 6G, 5H6H) or unified 1B/2B/3B; empty or auto takes the standard's default. Pipe threads take none (NPTF: 1 or 2)."),
                // R8-B: supersedes R8-A's `modeled_thread` Bool; a document that still has
                // `modeled_thread: true` and no representation builds modeled (regen/thread_model.rs).
                p("thread_representation", "Thread", opts(THREAD_REPRESENTATIONS), choice("cosmetic")).when("type", &["tapped", "tapered_tapped"]).help("Cosmetic: tap drill only, the thread shown on drawings (fast). Modeled: real thread geometry in the solid and its mass (a taper thread needs the reamed bore). Simplified: tap drill, no decoration. A part's own setting wins."),
                p("cbore_diameter", "Counterbore Ø", ParamKind::Length, expr("auto")).when("style", &["counterbore"]),
                p("cbore_depth", "Counterbore depth", ParamKind::Length, expr("auto")).when("style", &["counterbore"]),
                p("csink_diameter", "Countersink Ø", ParamKind::Length, expr("auto")).when("style", &["countersink"]),
                p("csink_angle", "Countersink angle", ParamKind::Angle, expr("auto")).when("style", &["countersink"]).help("auto: the fastener's (90° ISO 10642, 82° ASME flat head)."),
                p("tip_angle", "Drill tip angle", ParamKind::Angle, expr("118 deg")).when("end", &["blind"]),
                // R8-A: the Hole wizard.
                p("fastener", "Fastener", opts(&[("auto", "Auto (by style)"), ("iso4762", "ISO 4762 socket head"), ("iso7380", "ISO 7380 button head"), ("iso10642", "ISO 10642 countersunk"), ("iso4032", "ISO 4032 hex nut"), ("asme_shcs", "ASME socket head"), ("asme_flat82", "ASME flat head 82°")]), choice("auto")).when("style", &["counterbore", "countersink", "spotface"]).help("Sizes the head: auto takes the socket head (counterbore), flat head (countersink) or nut (spotface) of the hole's standard. Explicit Ø and depth values override it."),
                p("spotface_diameter", "Spotface Ø", ParamKind::Length, expr("auto")).when("style", &["spotface"]),
                p("spotface_depth", "Spotface depth", ParamKind::Length, expr("1 mm")).when("style", &["spotface"]).help("Below where the axis meets the face; on a curved face the flat is seated there."),
                p("cdrill_diameter", "Counterdrill Ø", ParamKind::Length, expr("10 mm")).when("style", &["counterdrill"]),
                p("cdrill_depth", "Counterdrill depth", ParamKind::Length, expr("3 mm")).when("style", &["counterdrill"]),
                p("cdrill_angle", "Counterdrill angle", ParamKind::Angle, expr("118 deg")).when("style", &["counterdrill"]),
                p("up_to", "Up to", refs(Select::Faces, 1, Some(1)), empty_refs()).when("end", &["up_to_face"]).help("A face or a part: the hole stops at that face, or through that part."),
                p("flip", "Opposite direction", ParamKind::Bool, ParamValue::Bool(false)).help("Drill the other way along the axis."),
                p("axis", "Axis", opts(&[("sketch", "Sketch normal"), ("surface", "Surface normal")]), choice("sketch")).help("Surface normal drills square to a curved face where the axis meets it, and seats the head there."),
                p("direction", "Angled entry", refs(Select::Axis, 0, Some(1)), empty_refs()).help("Optional: drill along this axis (a sketch line, straight edge or principal axis) instead of the normal, into the material; Opposite direction reverses it. The head seats square to the axis."),
                p("thread_through", "Thread through", ParamKind::Bool, ParamValue::Bool(true)).when("type", &["tapped", "tapered_tapped"]).help("For a through or up-to hole: thread its whole length. Off: thread only Thread depth."),
                p("hand", "Hand", opts(&[("right", "Right"), ("left", "Left")]), choice("right")).when("type", &["tapped", "tapered_tapped"]),
                p("thread_relief", "Thread relief", ParamKind::Bool, ParamValue::Bool(false)).when("type", &["tapped"]).help("An undercut below a blind thread (DIN 76-1: d + 0.3 mm, 3 pitches long)."),
                p("tap", "Tap", opts(&[("cutting", "Cutting"), ("forming", "Thread forming")]), choice("cutting")).when("type", &["tapped"]).help("Thread-forming taps drill near the pitch diameter (d − P/2)."),
                p("bottom", "Bottom", opts(&[("point", "Drill point"), ("flat", "Flat")]), choice("point")).when("end", &["blind"]).help("Drill point uses Drill tip angle (118° or 135°)."),
                p("taper_bore", "Taper bore", opts(&[("drill", "Straight tap drill"), ("reamed", "Reamed 1:16 taper")]), choice("drill")).when("type", &["tapered_tapped"]),
                p("series", "Hole series", ParamKind::Bool, ParamValue::Bool(false)).help("One hole through every part the axis meets: the head and clearance in the first, clearance in the middle ones, and the hole's type (tapped or clearance) in the last."),
            ],
        },
        FeatureDef {
            kind: "thread",
            label: "Cosmetic thread",
            category: "Solid",
            summary: "Mark a cylindrical face as threaded for drawings and BOM.",
            shortcut: None,
            params: vec![
                p("face", "Cylindrical face", refs(Select::Faces, 1, Some(1)), empty_refs()),
                p("designation", "Designation", ParamKind::Text, ParamValue::Text("M6x1".into())).help("M6x1, M8x1.25-6g, M8x1 LH, 1/4-20 UNC-2A, #10-32 UNF, G1/4, R1/4, 1/8-27 NPT. Sizes outside ISO 261, ASME B1.1, ISO 228-1, ISO 7-1 and ASME B1.20.1 are rejected with the nearest sizes (lookup_thread)."),
                p("length", "Length", ParamKind::Length, expr("10 mm")).help("Along the face from one end. A longer value covers the whole face."),
                p("class", "Class", ParamKind::Text, ParamValue::Text("6g".into())).help("ISO 965 (6g on a shaft, 6H in a hole, 4h6h …) or unified 2A/2B; validated against the side the face is on. Empty takes the standard's default."),
                // R8-B: representation level and the modeled thread's options.
                p("representation", "Representation", opts(THREAD_REPRESENTATIONS), choice("cosmetic")).help("Cosmetic: the solid is unchanged and drawings show the thin-line thread (fast). Modeled: real helical geometry that changes the solid and its mass. Simplified: no decoration. A part's own setting wins."),
                p("flip", "Start from the other end", ParamKind::Bool, ParamValue::Bool(false)).help("Measure the length from the face's other end."),
                p("hand", "Hand", opts(&[("right", "Right hand"), ("left", "Left hand")]), choice("right")).help("Left hand also follows from LH in the designation; the note prints -LH."),
                p("starts", "Starts", ParamKind::Count, expr("1")).when("representation", &["modeled"]).help("Thread starts (1 to 8); the lead is starts × pitch."),
                p("start_angle", "Start angle", ParamKind::Angle, expr("0 deg")).when("representation", &["modeled"]).help("Turns the thread about its axis."),
                p("runout", "Runout", ParamKind::Length, expr("auto")).when("representation", &["modeled"]).help("Length over which the thread vanishes where it ends in material (a shoulder, a blind hole, or partway along the face). Auto: 2 pitches; 0: an abrupt end."),
            ],
        },
        FeatureDef {
            kind: "linear_pattern",
            label: "Linear pattern",
            category: "Pattern",
            summary: "Repeat bodies or features along a direction.",
            shortcut: None,
            params: vec![
                p("targets", "Features or bodies", refs(Select::Features, 1, None), empty_refs()),
                p("direction", "Direction", refs(Select::Axis, 1, Some(1)), empty_refs())
                    .help("An axis, a straight edge, a sketch line, or a flat face for its normal."),
                p("opposite", "Opposite direction", ParamKind::Bool, ParamValue::Bool(false)),
                p("distance_type", "Distance", opts(PATTERN_DISTANCE), choice("spacing"))
                    .help("Spacing: from one instance to the next. Extent: from the first instance to the last."),
                p("count", "Count", ParamKind::Count, expr("3")).help("Instances, the original included."),
                p("spacing", "Spacing", ParamKind::Length, expr("20 mm")).when("distance_type", &["spacing"]),
                p("extent", "Extent", ParamKind::Length, expr("40 mm")).when("distance_type", &["extent"]),
                p("direction2", "Second direction", refs(Select::Axis, 0, Some(1)), empty_refs()),
                p("opposite2", "Opposite second direction", ParamKind::Bool, ParamValue::Bool(false)),
                p("count2", "Count 2", ParamKind::Count, expr("1")),
                p("spacing2", "Spacing 2", ParamKind::Length, expr("20 mm")).when("distance_type", &["spacing"]),
                p("extent2", "Extent 2", ParamKind::Length, expr("40 mm")).when("distance_type", &["extent"]),
                p("skip", "Skip instances", ParamKind::Text, ParamValue::Text(String::new())).help("Instance numbers to leave out, the original being 1: 3, 5 or 4-6. On a grid, column×row: 2×3."),
            ],
        },
        FeatureDef {
            kind: "circular_pattern",
            label: "Circular pattern",
            category: "Pattern",
            summary: "Repeat bodies or features around an axis.",
            shortcut: None,
            params: vec![
                p("targets", "Features or bodies", refs(Select::Features, 1, None), empty_refs()),
                p("axis", "Axis", refs(Select::Axis, 1, Some(1)), empty_refs())
                    .help("An axis, a straight or circular edge, a sketch line, or a round face for its axis."),
                p("opposite", "Opposite direction", ParamKind::Bool, ParamValue::Bool(false)),
                p("count", "Count", ParamKind::Count, expr("6")).help("Instances, the original included."),
                p("equal_spacing", "Equal spacing", ParamKind::Bool, ParamValue::Bool(true))
                    .help("Spread the instances over the total angle. Off: set the angle between neighbours."),
                p("angle", "Total angle", ParamKind::Angle, expr("360 deg")).when("equal_spacing", &["true"]),
                p("step", "Angle between", ParamKind::Angle, expr("60 deg")).when("equal_spacing", &["false"]),
                p("skip", "Skip instances", ParamKind::Text, ParamValue::Text(String::new())).help("Instance numbers to leave out, the original being 1: 3, 5 or 4-6. On a grid, column×row: 2×3."),
            ],
        },
        FeatureDef {
            kind: "curve_pattern",
            label: "Curve pattern",
            category: "Pattern",
            summary: "Repeat bodies or features along a curve or a chain of edges.",
            shortcut: None,
            params: vec![
                p("targets", "Features or bodies", refs(Select::Features, 1, None), empty_refs()),
                p("path", "Curve", refs(Select::Path, 1, None), empty_refs())
                    .help("Edges, sketch curves or 3D curves, joined end to end. Instances are measured along it from its start; the original stays where it is."),
                p("reverse", "Start from the other end", ParamKind::Bool, ParamValue::Bool(false)),
                p("count", "Count", ParamKind::Count, expr("4")).help("Instances, the original included."),
                p("distance_type", "Distance", opts(&[("fit", "Fit to the curve"), ("spacing", "Spacing")]), choice("fit"))
                    .help("Fit: spread over the whole curve (round a closed curve evenly). Spacing: this far apart along the curve."),
                p("spacing", "Spacing", ParamKind::Length, expr("20 mm")).when("distance_type", &["spacing"]),
                p("orientation", "Orientation", opts(&[("fixed", "Keep orientation"), ("follow", "Follow the curve")]), choice("fixed"))
                    .help("Follow the curve: each instance turns with the curve's direction, as the original sits to the curve's start."),
                p("skip", "Skip instances", ParamKind::Text, ParamValue::Text(String::new())).help("Instance numbers to leave out, the original being 1: 3, 5 or 4-6. On a grid, column×row: 2×3."),
            ],
        },
        FeatureDef {
            kind: "mirror",
            label: "Mirror",
            category: "Pattern",
            summary: "Mirror bodies or features across a plane.",
            shortcut: None,
            params: vec![
                p("targets", "Features or bodies", refs(Select::Features, 1, None), empty_refs()),
                p("plane", "Mirror plane", refs(Select::Plane, 1, Some(1)), empty_refs())
                    .help("An origin plane, a plane feature, or a flat face."),
            ],
        },
        FeatureDef {
            kind: "boolean",
            label: "Boolean",
            category: "Body",
            summary: "Union, subtract or intersect bodies.",
            shortcut: None,
            params: vec![
                p("operation", "Operation", opts(&[("union", "Union"), ("subtract", "Subtract"), ("intersect", "Intersect")]), choice("union")),
                p("targets", "Targets", refs(Select::Bodies, 1, None), empty_refs()),
                p("tools", "Tools", refs(Select::Bodies, 0, None), empty_refs()).when("operation", &["subtract", "intersect"]),
                p("keep_tools", "Keep tools", ParamKind::Bool, ParamValue::Bool(false)),
            ],
        },
        FeatureDef {
            kind: "transform",
            label: "Transform",
            category: "Body",
            summary: "Move, rotate or copy bodies.",
            shortcut: None,
            params: vec![
                p("bodies", "Bodies", refs(Select::Bodies, 1, None), empty_refs()),
                p("dx", "Δx", ParamKind::Length, expr("0 mm")),
                p("dy", "Δy", ParamKind::Length, expr("0 mm")),
                p("dz", "Δz", ParamKind::Length, expr("0 mm")),
                p("rx", "Rotate X", ParamKind::Angle, expr("0 deg")),
                p("ry", "Rotate Y", ParamKind::Angle, expr("0 deg")),
                p("rz", "Rotate Z", ParamKind::Angle, expr("0 deg")),
                p("copy", "Copy", ParamKind::Bool, ParamValue::Bool(false)),
            ],
        },
        FeatureDef {
            kind: "mate",
            label: "Mate",
            category: "Body",
            summary: "Place a part against another, as an assembly mate does.",
            shortcut: None,
            params: vec![
                p("type", "Mate type", opts(&[
                    ("fastened", "Fastened"),
                    ("revolute", "Revolute"),
                    ("slider", "Slider"),
                    ("cylindrical", "Cylindrical"),
                    ("planar", "Planar"),
                    ("ball", "Ball"),
                    ("parallel", "Parallel"),
                    ("pin_slot", "Pin slot"),
                    ("universal", "Universal"),
                    ("tangent", "Tangent"),
                    ("coincident", "Coincident"),
                    ("concentric", "Concentric"),
                    ("distance", "Distance"),
                    ("angle", "Angle"),
                    ("perpendicular", "Perpendicular"),
                    ("width", "Width"),
                ]), choice("fastened")),
                p("first", "Stays", refs(Select::Connector, 1, Some(1)), empty_refs()),
                p("second", "Moves", refs(Select::Connector, 1, Some(1)), empty_refs()),
                p("third", "Second face", refs(Select::Connector, 1, Some(1)), empty_refs())
                    .when("type", &["width"]),
                p("flip", "Flip", ParamKind::Bool, ParamValue::Bool(false)),
                p("offset_x", "Offset X", ParamKind::Length, expr("0 mm"))
                    .when("type", &["fastened", "revolute", "slider", "cylindrical", "planar", "ball", "universal", "tangent", "coincident", "concentric", "pin_slot", "distance"]),
                p("offset_y", "Offset Y", ParamKind::Length, expr("0 mm"))
                    .when("type", &["fastened", "revolute", "slider", "cylindrical", "planar", "ball", "universal", "tangent", "coincident", "concentric", "pin_slot", "distance"]),
                p("offset", "Offset Z", ParamKind::Length, expr("0 mm"))
                    .when("type", &["fastened", "revolute", "slider", "cylindrical", "planar", "ball", "universal", "tangent", "coincident", "concentric", "pin_slot", "distance"]),
                p("distance", "Distance", ParamKind::Length, expr("10 mm"))
                    .when("type", &["distance"]),
                p("angle_x", "Rotate X", ParamKind::Angle, expr("0 deg"))
                    .when("type", &["fastened", "revolute", "slider", "cylindrical", "planar", "ball", "universal", "tangent", "coincident", "concentric", "pin_slot", "angle"]),
                p("angle_y", "Rotate Y", ParamKind::Angle, expr("0 deg"))
                    .when("type", &["fastened", "revolute", "slider", "cylindrical", "planar", "ball", "universal", "tangent", "coincident", "concentric", "pin_slot", "angle"]),
                p("angle", "Angle", ParamKind::Angle, expr("0 deg"))
                    .when("type", &["fastened", "revolute", "slider", "cylindrical", "planar", "ball", "universal", "tangent", "coincident", "concentric", "pin_slot", "angle"]),
                p("turn", "Turn", ParamKind::Angle, expr("0 deg"))
                    .when("type", &["revolute", "cylindrical", "pin_slot", "concentric"]),
                p("slide", "Slide", ParamKind::Length, expr("0 mm"))
                    .when("type", &["slider", "cylindrical", "pin_slot", "concentric"]),
            ],
        },
        FeatureDef {
            kind: "plane",
            label: "Plane",
            category: "Reference",
            summary: "A construction plane: offset, angled, tangent, mid, three-point, or through a point.",
            shortcut: None,
            params: vec![
                p("method", "Method", opts(&[
                    ("offset", "Offset"),
                    ("angled", "Angled"),
                    ("tangent", "Tangent"),
                    ("mid", "Mid plane"),
                    ("three_point", "Three point"),
                    ("point_line", "Point and line"),
                    ("point_plane", "Point and plane"),
                    ("normal", "Point normal"),
                ]), choice("offset")),
                p("reference", "Plane", refs(Select::Plane, 1, Some(1)), ParamValue::Refs(vec!["plane:top".into()]))
                    .when("method", &["offset", "angled", "tangent", "point_plane"]),
                p("face", "Curved face", refs(Select::Faces, 1, Some(1)), empty_refs())
                    .when("method", &["tangent"]),
                p("offset", "Offset", ParamKind::Length, expr("10 mm"))
                    .when("method", &["offset"]),
                p("axis", "Axis or edge", refs(Select::Axis, 1, Some(1)), empty_refs())
                    .when("method", &["angled", "point_line", "normal"]),
                p("angle", "Angle", ParamKind::Angle, expr("0 deg"))
                    .when("method", &["offset", "angled", "tangent"]),
                p("sides", "Planes", refs(Select::Plane, 2, Some(2)), empty_refs())
                    .when("method", &["mid"]),
                p("points", "Points", refs(Select::SketchPoints, 3, Some(3)), empty_refs())
                    .when("method", &["three_point"]),
                p("point", "Point", refs(Select::SketchPoints, 1, Some(1)), empty_refs())
                    .when("method", &["point_line", "point_plane", "normal"]),
                p("tangent_point", "Through point", refs(Select::SketchPoints, 0, Some(1)), empty_refs())
                    .when("method", &["tangent"]),
                p("flip", "Opposite direction", ParamKind::Bool, ParamValue::Bool(false))
                    .when("method", &["angled", "tangent", "mid"]),
                // Saved-document behaviour: without this stamp an offset plane with an angle
                // moves along the reference normal before it turns (gc-features regen.rs `rule_stamp`).
                p("plane_rule", "Plane rule", ParamKind::Data, ParamValue::Json(2.into())),
            ],
        },
        FeatureDef {
            kind: "scad",
            label: "OpenSCAD",
            category: "Code",
            summary: "Insert OpenSCAD code as an exact body; Customizer parameters become feature parameters.",
            shortcut: None,
            params: vec![
                p("source", "Code", ParamKind::Text, ParamValue::Text("cube(10, center = true);".into())),
                p("overrides", "Parameters", ParamKind::Data, ParamValue::Json(serde_json::json!({}))),
                p("operation", "Operation", opts(BODY_OPS), choice("new")),
            ],
        },
        FeatureDef {
            kind: "script",
            label: "Custom feature",
            category: "Code",
            summary: "A GraphiScript (JavaScript) feature: typed parameters become this dialog; the result is exact geometry.",
            shortcut: None,
            params: vec![
                p("source", "Script", ParamKind::Text, ParamValue::Text(SCRIPT_SAMPLE.into())),
                p("values", "Parameters", ParamKind::Data, ParamValue::Json(serde_json::json!({}))),
                p("operation", "Operation", opts(BODY_OPS), choice("new")),
                p("placement", "Placement plane", refs(Select::Plane, 0, Some(1)), empty_refs())
                    .help("Optional planar face or plane for the script's XY plane."),
                p("placement_axis", "Origin axis / point", refs(Select::Axis, 0, Some(1)), empty_refs())
                    .help("Optional axis or sketch point setting the origin on the placement plane."),
                p("placement_angle", "Rotation", ParamKind::Angle, expr("0 deg")),
                p("placement_flip", "Flip normal", ParamKind::Bool, ParamValue::Bool(false)),
            ],
        },
        FeatureDef {
            kind: "import",
            label: "Import",
            category: "Import",
            summary: "Bring in parts from a STEP, IGES or STL file: one body per solid, named and coloured as in the file.",
            shortcut: None,
            params: vec![
                p("blob", "File", ParamKind::Text, ParamValue::Text(String::new())).help("The uploaded file's content hash."),
                p("file_name", "File name", ParamKind::Text, ParamValue::Text(String::new())),
                p("format", "Format", opts(&[("auto", "Automatic"), ("step", "STEP"), ("iges", "IGES"), ("stl", "STL")]), choice("auto")),
                p("unit", "File unit", opts(&[("auto", "Automatic"), ("mm", "Millimetres"), ("cm", "Centimetres"), ("in", "Inches"), ("m", "Metres")]), choice("auto"))
                    .help("Unit of the coordinates in an STL file (STEP and IGES carry their own unit)."),
                p("product", "Product", ParamKind::Text, ParamValue::Text(String::new()))
                    .help("A product id or instance path to import just that product. Empty imports the whole file."),
                p("placement", "Bodies", opts(&[("instances", "Every instance, placed"), ("parts", "Each part once")]), choice("instances"))
                    .help("Every instance: one body per placed part, at its position in the file. Each part once: one body per distinct part, at its first position."),
                p("heal", "Heal", ParamKind::Bool, ParamValue::Bool(true)).help("Fix small gaps and sew loose faces into solids."),
                p("colors", "Keep colours", ParamKind::Bool, ParamValue::Bool(true)),
            ],
        },
        // R7-B: sheet metal. Longer guidance for agents is in ai-core (catalog.ts KIND_NOTES).
        FeatureDef {
            kind: "sheet_metal",
            label: "Sheet metal base",
            category: "Sheet metal",
            summary: "Start a sheet-metal part from a sketch region. Its rules apply to every bend.",
            shortcut: None,
            params: vec![
                p("profiles", "Region", refs(Select::SketchRegions, 1, Some(1)), empty_refs()),
                p("thickness", "Thickness", ParamKind::Length, expr("1.5 mm")),
                p("bend_radius", "Bend radius", ParamKind::Length, expr("1.5 mm")),
                p("k_factor", "K-factor", ParamKind::Scalar, expr("0.44")).when("allowance", &["k_factor"]),
                p("relief", "Bend relief", opts(&[("rectangular", "Rectangular"), ("obround", "Obround"), ("tear", "Tear"), ("none", "None")]), choice("rectangular")),
                p("material", "Material", opts(&[("custom", "Custom"), ("mild_steel", "Mild steel"), ("aluminium_5052", "Aluminium 5052"), ("stainless_304", "Stainless 304")]), choice("custom")),
                p("gauge", "Gauge", opts(&[("none", "None"), ("10", "10"), ("11", "11"), ("12", "12"), ("13", "13"), ("14", "14"), ("16", "16"), ("18", "18"), ("20", "20"), ("22", "22"), ("24", "24")]), choice("none"))
                    .help("Sets thickness, radius and K from the table.").when("material", &["mild_steel", "aluminium_5052", "stainless_304"]),
                p("allowance", "Allowance by", opts(&[("k_factor", "K-factor"), ("bend_allowance", "Bend allowance"), ("bend_deduction", "Bend deduction")]), choice("k_factor")),
                p("allowance_value", "Value at 90°", ParamKind::Length, expr("3.4 mm")).when("allowance", &["bend_allowance", "bend_deduction"]),
                p("relief_ratio", "Relief / thickness", ParamKind::Scalar, expr("1")),
                p("corner_relief", "Corner relief", opts(&[("square", "Square"), ("round", "Round"), ("tear", "Tear"), ("none", "None")]), choice("square")),
                p("corner_relief_size", "Corner relief size", ParamKind::Length, expr("0 mm")),
                p("min_flange", "Minimum flange", ParamKind::Length, expr("auto")).help("auto = 2.5 t + r"),
            ],
        },
        FeatureDef {
            kind: "flange",
            label: "Edge flange",
            category: "Sheet metal",
            summary: "Bend flanges up from sheet edges; edges that meet get corners and corner relief.",
            shortcut: None,
            params: vec![
                p("edges", "Edges", refs(Select::Edges, 1, None), empty_refs()),
                p("length", "Length", ParamKind::Length, expr("15 mm")).help("Outside, from the virtual sharp."),
                p("angle", "Angle", ParamKind::Angle, expr("90 deg")),
                p("position", "Position", opts(&[("material_inside", "Material inside"), ("material_outside", "Material outside"), ("bend_outside", "Bend outside")]), choice("material_inside")),
                p("flip", "Flip", ParamKind::Bool, ParamValue::Bool(false))
                    .help("Off: the flange folds to the side the sheet was thickened to, its end face (up, +Z, for a base sketched on the top plane). On: it folds the other way (down)."),
                p("radius", "Bend radius", ParamKind::Length, expr("auto")),
                p("extent", "Extent", opts(&[("full", "Full"), ("offsets", "Offsets")]), choice("full")),
                p("start_offset", "Start offset", ParamKind::Length, expr("0 mm")).when("extent", &["offsets"]),
                p("end_offset", "End offset", ParamKind::Length, expr("0 mm")).when("extent", &["offsets"]),
                p("corner", "Corners", opts(&[("open", "Open"), ("closed", "Closed"), ("miter", "Mitred")]), choice("open")),
                p("gap", "Corner gap", ParamKind::Length, expr("0.2 mm")).when("corner", &["closed", "miter"]),
                p("corner_relief", "Corner relief", opts(&[("rules", "Sheet rules"), ("square", "Square"), ("round", "Round"), ("tear", "Tear"), ("none", "None")]), choice("rules")),
            ],
        },
        FeatureDef {
            kind: "hem",
            label: "Hem",
            category: "Sheet metal",
            summary: "Fold an edge back on itself (180°); gap 0 is a closed hem.",
            shortcut: None,
            params: vec![
                p("edges", "Edges", refs(Select::Edges, 1, None), empty_refs()),
                p("length", "Length", ParamKind::Length, expr("5 mm")),
                p("gap", "Gap", ParamKind::Length, expr("0.5 mm")),
                p("position", "Position", opts(&[("bend_outside", "Bend outside"), ("material_inside", "Material inside")]), choice("bend_outside")),
                p("flip", "Flip", ParamKind::Bool, ParamValue::Bool(false)),
                p("corner", "Corners", opts(&[("open", "Open"), ("miter", "Mitred")]), choice("open")),
                p("corner_gap", "Corner gap", ParamKind::Length, expr("0.2 mm")).when("corner", &["miter"]),
            ],
        },
        FeatureDef {
            kind: "sketched_bend",
            label: "Sketched bend",
            category: "Sheet metal",
            summary: "Fold a flat sheet along a sketch line on it; holes across the line fold with it.",
            shortcut: None,
            params: vec![
                p("line", "Bend line", refs(Select::Axis, 1, Some(1)), empty_refs()),
                p("angle", "Angle", ParamKind::Angle, expr("90 deg")),
                p("position", "Position", opts(BEND_POSITIONS), choice("centerline")),
                p("flip", "Flip", ParamKind::Bool, ParamValue::Bool(false)),
                p("flip_side", "Flip fixed side", ParamKind::Bool, ParamValue::Bool(false)),
                p("radius", "Bend radius", ParamKind::Length, expr("auto")),
            ],
        },
        FeatureDef {
            kind: "jog",
            label: "Jog",
            category: "Sheet metal",
            summary: "Offset part of a flat sheet with two opposite bends along a sketch line.",
            shortcut: None,
            params: vec![
                p("line", "Jog line", refs(Select::Axis, 1, Some(1)), empty_refs()),
                p("offset", "Offset", ParamKind::Length, expr("10 mm")),
                p("offset_type", "Measured", opts(&[("outside", "Outside"), ("inside", "Inside"), ("same_side", "Same side")]), choice("outside")),
                p("angle", "Angle", ParamKind::Angle, expr("90 deg")),
                p("position", "Position", opts(BEND_POSITIONS), choice("centerline")),
                p("flip", "Flip", ParamKind::Bool, ParamValue::Bool(false)),
                p("flip_side", "Flip fixed side", ParamKind::Bool, ParamValue::Bool(false)),
                p("radius", "Bend radius", ParamKind::Length, expr("auto")),
            ],
        },
        FeatureDef {
            kind: "convert_sheet_metal",
            label: "Convert to sheet metal",
            category: "Sheet metal",
            summary: "Turn a shelled or thin solid into sheet metal: sharp edges bend, wall joints rip.",
            shortcut: None,
            params: vec![
                p("fixed_face", "Fixed face", refs(Select::PlanarFaces, 1, Some(1)), empty_refs()),
                p("thickness", "Thickness", ParamKind::Length, expr("auto")),
                p("bend_radius", "Bend radius", ParamKind::Length, expr("1 mm")),
                p("k_factor", "K-factor", ParamKind::Scalar, expr("0.44")),
                p("rips", "Rip edges", refs(Select::Edges, 0, None), empty_refs()),
                p("gap", "Rip gap", ParamKind::Length, expr("0.2 mm")),
            ],
        },
        FeatureDef {
            kind: "unfold",
            label: "Unfold",
            category: "Sheet metal",
            summary: "Lay a sheet-metal part flat so later cuts cross its bends; Fold refolds it.",
            shortcut: None,
            params: vec![p("body", "Part", refs(Select::Bodies, 0, Some(1)), empty_refs())],
        },
        FeatureDef {
            kind: "fold",
            label: "Fold",
            category: "Sheet metal",
            summary: "Fold an unfolded part back, carrying the cuts made while flat.",
            shortcut: None,
            params: vec![p("body", "Part", refs(Select::Bodies, 0, Some(1)), empty_refs())],
        },
        FeatureDef {
            kind: "sheet_form",
            label: "Sheet form",
            category: "Sheet metal",
            summary: "Stamp louvers (hood vents) or lances (bent-out tabs) into a flat sheet-metal face.",
            shortcut: None,
            params: vec![
                p(
                    "form_type",
                    "Form type",
                    opts(&[("louver", "Louver (hood vent)"), ("lance", "Lance (bent tab)")]),
                    choice("louver"),
                ),
                p("face", "Face", refs(Select::PlanarFaces, 1, Some(1)), empty_refs()),
                p("points", "Locations", refs(Select::SketchPoints, 1, None), empty_refs())
                    .help("Sketch points or a whole sketch locating each form on the face."),
                p("length", "Length", ParamKind::Length, expr("30 mm")),
                p("width", "Width", ParamKind::Length, expr("8 mm")),
                p("height", "Height", ParamKind::Length, expr("5 mm")),
                p("angle", "Angle", ParamKind::Angle, expr("30 deg")),
                p("direction_angle", "Direction angle", ParamKind::Angle, expr("0 deg")),
                p("flip", "Flip", ParamKind::Bool, ParamValue::Bool(false)),
            ],
        },
        // R7-B end
        FeatureDef {
            kind: "surface_extrude",
            label: "Surface extrude",
            category: "Surface",
            summary: "Extrude sketch curves into a surface.",
            shortcut: None,
            params: vec![
                p("curves", "Curves", refs(Select::Path, 1, None), empty_refs()),
                p("depth", "Depth", ParamKind::Length, expr("10 mm")),
                p("symmetric", "Symmetric", ParamKind::Bool, ParamValue::Bool(false)),
            ],
        },
        FeatureDef {
            kind: "surface_loft",
            label: "Boundary / loft surface",
            category: "Surface",
            summary: "A surface through two or more curves.",
            shortcut: None,
            params: vec![
                p("curves", "Section curves (in order)", refs(Select::Path, 2, None), empty_refs()),
                p("ruled", "Ruled", ParamKind::Bool, ParamValue::Bool(false)),
                p("continuity", "Continuity at sections", opts(LOFT_CONTINUITY), choice("auto")).help(LOFT_CONTINUITY_HELP),
                p("joints", "Per section", ParamKind::Text, ParamValue::Text(String::new())).help(LOFT_JOINTS_HELP),
            ],
        },
        FeatureDef {
            kind: "thicken",
            label: "Thicken",
            category: "Surface",
            summary: "Turn a surface into a solid with thickness.",
            shortcut: None,
            params: vec![
                p("faces", "Surface faces", refs(Select::Faces, 1, None), empty_refs()),
                p("thickness", "Thickness", ParamKind::Length, expr("2 mm")),
                p("operation", "Operation", opts(BODY_OPS), choice("new")),
                p("merge_scope", "Merge with", refs(Select::Bodies, 0, None), empty_refs())
                    .when("operation", &["add", "remove", "intersect"])
                    .help("Empty = all bodies."),
            ],
        },
        // ---- R6: multi-part design, 3D curves and frames (catalog_r6 below).
    ]
    .into_iter()
    .chain(catalog_r6())
    .chain(catalog_r7_direct()) // R7-D
    .chain(catalog_r7_surfaces())
    .chain(catalog_r7_weld())
    .chain(catalog_r7_form()) // R7-E
    .chain(catalog_top_down())
    .chain(catalog_platform())
    .chain(crate::print_catalog::specs())
    .collect()
}

const FRAME_PROFILES: &[(&str, &str)] = &[
    ("2020", "2020 T-slot extrusion"),
    ("2040", "2040 T-slot extrusion"),
    // R7-C: the weldment profile library (sizes in `weld_size_params`).
    ("3030", "3030 T-slot extrusion"),
    ("4040", "4040 T-slot extrusion"),
    ("shs", "Square hollow section (EN 10219)"),
    ("rhs", "Rectangular hollow section (EN 10219)"),
    ("chs", "Circular hollow section (EN 10219)"),
    ("angle_eq", "Equal angle (EN 10056)"),
    ("channel", "Channel UPE (EN 10365)"),
    ("ibeam", "I-beam IPE (EN 10365)"),
    ("flat", "Flat bar (EN 10058)"),
    ("custom", "Library profile (Component)"),
    // R6: sizes typed in.
    ("square_tube", "Square tube"),
    ("round_tube", "Round tube"),
    ("angle", "Angle (L)"),
];

/// Features added in Round 6. Kept apart so the original list reads as it
/// always did and old documents see the same definitions.
fn catalog_r6() -> Vec<FeatureDef> {
    vec![
        FeatureDef {
            kind: "derived",
            label: "Derived",
            category: "Insert",
            summary: "Bring parts or sketches from another Component, here or in another document, and keep them linked.",
            shortcut: None,
            params: vec![
                p("document", "Document", ParamKind::Text, ParamValue::Text(String::new()))
                    .help("Empty: this document. Another document's parts come from a version you pick."),
                p("version", "Version", ParamKind::Text, ParamValue::Text(String::new()))
                    .help("The pinned version of the other document; empty follows its main branch."),
                p("tab", "Component", ParamKind::Text, ParamValue::Text(String::new())),
                p("configuration", "Configuration", ParamKind::Text, ParamValue::Text(String::new())),
                p("parts", "Parts", ParamKind::Data, ParamValue::Json(serde_json::json!([])))
                    .help("Body ids of the source Component; empty brings every part."),
                p("sketches", "Sketches", ParamKind::Data, ParamValue::Json(serde_json::json!([])))
                    .help("Sketch feature ids of the source Component to bring as sketches."),
                p("source_name", "Source name", ParamKind::Text, ParamValue::Text(String::new())),
            ],
        },
        FeatureDef {
            kind: "split",
            label: "Split part",
            category: "Body",
            summary: "Cut a part in two along a plane or planar face, keeping one or both pieces as parts.",
            shortcut: None,
            params: vec![
                p("bodies", "Parts to split", refs(Select::Bodies, 1, None), empty_refs()),
                p("tool", "Split with", refs(Select::Plane, 1, Some(1)), empty_refs()),
                p("keep", "Keep", opts(&[("both", "Both pieces"), ("front", "Front side"), ("back", "Back side")]), choice("both"))
                    .help("Front is the side the plane's normal points to."),
            ],
        },
        FeatureDef {
            kind: "sketch3d",
            label: "3D sketch",
            category: "Curve",
            summary: "Lines, arcs and splines through points in space, on model vertices and edges: paths for pipes, wires and frames.",
            shortcut: None,
            params: vec![p(
                "geometry",
                "Geometry",
                ParamKind::Data,
                ParamValue::Json(serde_json::json!({"points":[],"entities":[],"constraints":[]})),
            )
            .help(
                "JSON. points: {\"id\",\"x\",\"y\",\"z\"} in mm. entities: {\"id\",\"type\",\"points\"} where a line \
                 (or segment) needs exactly 2 point ids, an arc exactly 3 (start, on-arc, end) and a spline 2 or more; \
                 a polyline of 2 or more points becomes one straight segment per pair, named l1:1, l1:2, ... so a Frame \
                 can name each member. Example: {\"points\":[{\"id\":\"p1\",\"x\":0,\"y\":0,\"z\":0},{\"id\":\"p2\",\"x\":0,\"y\":0,\"z\":500}], \
                 \"entities\":[{\"id\":\"l1\",\"type\":\"line\",\"points\":[\"p1\",\"p2\"]}]}",
            )],
        },
        FeatureDef {
            kind: "helix",
            label: "Helix and spiral",
            category: "Curve",
            summary: "A helix about an axis or round face, or a flat spiral on a plane, as a path for sweeps and pipes.",
            shortcut: None,
            params: vec![
                p("type", "Type", opts(&[("helix", "Helix"), ("spiral", "Spiral")]), choice("helix")),
                p("axis", "Axis or round face", refs(Select::Axis, 1, Some(1)), ParamValue::Refs(vec!["axis:z".into()]))
                    .when("type", &["helix"])
                    .help("A round face or circular edge also gives the radius when Radius is 0."),
                p("plane", "Plane", refs(Select::Plane, 1, Some(1)), ParamValue::Refs(vec!["plane:top".into()])).when("type", &["spiral"]),
                p("radius", "Radius", ParamKind::Length, expr("10 mm")).help("Start radius; 0 takes it from a round face or circle."),
                p("pitch", "Pitch", ParamKind::Length, expr("5 mm")).help("Rise per turn (a spiral: growth of the radius per turn)."),
                p("turns", "Turns", ParamKind::Scalar, expr("5")),
                p("handedness", "Direction", opts(&[("right", "Right-handed (clockwise)"), ("left", "Left-handed")]), choice("right")),
                p("taper", "Taper angle", ParamKind::Angle, expr("0 deg")).when("type", &["helix"]).help("Positive widens the helix along the axis."),
                p("start_angle", "Start angle", ParamKind::Angle, expr("0 deg")),
            ],
        },
        FeatureDef {
            kind: "composite_curve",
            label: "Composite curve",
            category: "Curve",
            summary: "Join model edges and sketch curves end to end into one path.",
            shortcut: None,
            params: vec![p("curves", "Curves", refs(Select::Path, 1, None), empty_refs())],
        },
        FeatureDef {
            kind: "pipe",
            label: "Pipe",
            category: "Solid",
            summary: "A round tube or rod along a path: pipes, wires and cables.",
            shortcut: None,
            params: vec![
                p("path", "Path", refs(Select::Path, 1, None), empty_refs()),
                p("diameter", "Outer diameter", ParamKind::Length, expr("6 mm")),
                p("hollow", "Hollow", ParamKind::Bool, ParamValue::Bool(false)),
                p("wall", "Wall thickness", ParamKind::Length, expr("1 mm")).when("hollow", &["true"]),
                p("operation", "Operation", opts(BODY_OPS), choice("new")),
            ],
        },
        FeatureDef {
            kind: "frame",
            label: "Frame",
            category: "Weldment",
            summary: "Structural members along lines, one part per member: T-slot, tube, angle, channel, I-beam, flat bar or a library profile.",
            shortcut: None,
            params: weld_frame_params(),
        },
    ]
}

// R7-D: direct editing (Delete/Move/Offset/Replace face) and Dome
// (SolidWorks). Parametric features in the tree; they work on any body,
// imported STEP included, since they need no history.
const DELETE_MODES: &[(&str, &str)] = &[
    ("heal", "Heal (extend neighbours)"),
    ("cap", "Cap (patch the opening)"),
    ("open", "Leave open (surface)"),
];

fn catalog_r7_direct() -> Vec<FeatureDef> {
    vec![
        FeatureDef {
            kind: "delete_face",
            label: "Delete face",
            category: "Direct edit",
            summary: "Remove faces from a part, such as fillets, chamfers, holes or bosses, and heal the gap by extending the neighbours; or cap the opening, or leave it open as a surface. Works on imported parts without history.",
            shortcut: None,
            params: vec![
                p("faces", "Faces", refs(Select::Faces, 1, None), empty_refs())
                    .help("Every face of what should go: a hole's bore and its bottom, a fillet's faces."),
                p("mode", "Then", opts(DELETE_MODES), choice("heal"))
                    .help("Heal grows the neighbouring faces until they close the gap; Cap fills the opening with a patch; Leave open turns the part into a surface."),
                p("partial", "Skip faces that cannot heal", ParamKind::Bool, ParamValue::Bool(false))
                    .when("mode", &["heal"])
                    .help("Remove the faces that can be removed and warn about the rest, instead of failing."),
            ],
        },
        FeatureDef {
            kind: "move_face",
            label: "Move face",
            category: "Direct edit",
            summary: "Translate or rotate faces of a part; the neighbouring faces extend or trim to follow. A flat face moves along its normal, a hole or boss (all its faces) moves as a whole.",
            shortcut: None,
            params: vec![
                p("faces", "Faces", refs(Select::Faces, 1, None), empty_refs()),
                p("method", "Move", opts(&[("translate", "Translate"), ("rotate", "Rotate")]), choice("translate")),
                p("distance", "Distance", ParamKind::Length, expr("5 mm")).when("method", &["translate"]),
                p("direction", "Direction", refs(Select::Axis, 0, Some(1)), empty_refs())
                    .when("method", &["translate"])
                    .help("An axis, a straight edge or a flat face's normal; empty moves each face along its own normal."),
                p("flip", "Opposite direction", ParamKind::Bool, ParamValue::Bool(false)),
                p("axis", "Axis", refs(Select::Axis, 1, Some(1)), empty_refs()).when("method", &["rotate"]),
                p("angle", "Angle", ParamKind::Angle, expr("5 deg")).when("method", &["rotate"]),
            ],
        },
        FeatureDef {
            kind: "offset_face",
            label: "Offset face",
            category: "Direct edit",
            summary: "Push faces in or out by a distance along their normals: thicken a wall, enlarge a boss, open up a hole. Neighbours extend or trim; round faces stay concentric.",
            shortcut: None,
            params: vec![
                p("faces", "Faces", refs(Select::Faces, 1, None), empty_refs()),
                p("distance", "Distance", ParamKind::Length, expr("1 mm"))
                    .help("Positive adds material (the face moves out of the part), negative removes it. A hole's bore at -0.2 mm grows the hole's diameter by 0.4 mm."),
                p("flip", "Opposite direction", ParamKind::Bool, ParamValue::Bool(false)),
            ],
        },
        FeatureDef {
            kind: "offset",
            label: "Offset solid",
            category: "Direct edit",
            summary: "Grow or shrink whole solid bodies uniformly along all face normals (clearance, tolerance shells, rolling-ball or sharp mitered corners).",
            shortcut: None,
            params: vec![
                p("bodies", "Parts", refs(Select::Bodies, 1, None), empty_refs()),
                p("distance", "Distance", ParamKind::Length, expr("1 mm"))
                    .help("Positive grows the solid outward, negative shrinks it inward."),
                p("flip", "Shrink (opposite)", ParamKind::Bool, ParamValue::Bool(false)),
                p("join", "Corner join", opts(&[("arc", "Rounded (arc)"), ("intersection", "Sharp (intersection)")]), choice("arc"))
                    .help("Rounded rolls a ball of radius |distance| around convex edges; Sharp extends neighbouring faces to meet."),
            ],
        },
        FeatureDef {
            kind: "replace_face",
            label: "Replace face",
            category: "Direct edit",
            summary: "Make flat faces of a part lie on another surface: a plane, a planar face or any face of another part or surface. The part grows out to it or is cut back to it.",
            shortcut: None,
            params: vec![
                p("faces", "Faces to replace", refs(Select::PlanarFaces, 1, None), empty_refs()),
                p("target", "Replace with", refs(Select::Plane, 1, Some(1)), empty_refs())
                    .help("A plane, a Plane feature, or a face of another part or surface (any shape)."),
                p("offset", "Offset", ParamKind::Length, expr("0 mm"))
                    .help("Distance from the target, along the replaced face's normal."),
            ],
        },
        FeatureDef {
            kind: "dome",
            label: "Dome",
            category: "Solid",
            summary: "Raise a planar face into a dome of a given height: a spherical cap or half-ellipsoid on a round face, a smooth fill on any other outline. Reverse dents it into the part.",
            shortcut: None,
            params: vec![
                p("face", "Face", refs(Select::PlanarFaces, 1, Some(1)), empty_refs()),
                p("height", "Height", ParamKind::Length, expr("5 mm")),
                p("elliptical", "Elliptical", ParamKind::Bool, ParamValue::Bool(false))
                    .help("A round face gets a half-ellipsoid whose height is one semi-axis, instead of a spherical cap."),
                p("continuous", "Continuous", ParamKind::Bool, ParamValue::Bool(false))
                    .help("The dome leaves the side faces tangentially (no edge where it starts)."),
                p("reverse", "Reverse (into the part)", ParamKind::Bool, ParamValue::Bool(false)),
            ],
        },
        deform_def(),
    ]
}

/// Free-form deform (control cage). The Data parameters carry worked
/// examples: an agent fills them from the help alone.
fn deform_def() -> FeatureDef {
    FeatureDef {
        kind: "deform",
        label: "Deform",
        category: "Direct edit",
        summary: "Push a face into shape with a control cage (a u × v grid of points laid on it), or bend a whole part with a lattice around it. The face stays joined to its neighbours, with its border kept sharp (G0), tangent (G1) or curvature-continuous (G2); the rebuild reports how close it came.",
        shortcut: Some("D"),
        params: vec![
            p("mode", "Mode", opts(&[("face_cage", "Face cage"), ("body_cage", "Body cage")]), choice("face_cage"))
                .help("face_cage moves points laid on picked faces; body_cage moves the points of a lattice around the whole part (palm swell, grip rake, a waisted vase)."),
            p("faces", "Faces", refs(Select::Faces, 0, None), empty_refs())
                .help("face_cage: the faces to push; each must be four-sided in (u, v) with no holes (inspect_face_uv says). body_cage: any face of the part to bend (empty: the only part)."),
            p("grid", "Grid (u × v)", ParamKind::Data, ParamValue::Json(serde_json::json!([4, 4])))
                .when("mode", &["face_cage"])
                .help("Control points per side, [u, v], each 2 to 12; points sit on the face, the outer ring on its border. Example: [4, 4]."),
            p("moves", "Point moves", ParamKind::Data, ParamValue::Json(serde_json::json!([])))
                .when("mode", &["face_cage"])
                .help("Moved points: u and v are grid indices (0 to grid − 1, along the face's own u and v; inspect_face_uv shows which way they run), dn mm along the outward normal, or xyz a move in mm; face picks the face by its index in faces (default 0). Unlisted points stay. Example: [{\"u\": 1, \"v\": 1, \"dn\": 5}, {\"u\": 2, \"v\": 1, \"dn\": 5}, {\"u\": 1, \"v\": 2, \"xyz\": [0, 0, 3]}, {\"face\": 1, \"u\": 2, \"v\": 2, \"dn\": -1.5}]."),
            p("falloff_mm", "Falloff", ParamKind::Length, expr("0 mm"))
                .when("mode", &["face_cage"])
                .help("Radius over which neighbouring points on the face follow each move, fading smoothly; 0 moves only the listed points."),
            p("falloff_profile", "Falloff profile", opts(&[("cosine", "Cosine"), ("cubic", "Cubic")]), choice("cosine"))
                .when("mode", &["face_cage"])
                .help("How the follow fades: cosine ½(1 + cos πr) or cubic 1 − 3r² + 2r³."),
            p("continuity", "Border continuity", opts(&[("g0", "G0 · position"), ("g1", "G1 · tangent"), ("g2", "G2 · curvature")]), choice("g1"))
                .when("mode", &["face_cage"])
                .help("g0 keeps the border where it is (the face may kink there); g1 also keeps the angle the face leaves its border at (no new crease); g2 also keeps the curvature across it, which needs a tangent neighbour — across a sharp edge it comes back as g1 with a warning."),
            p("lock_border", "Lock border", ParamKind::Bool, ParamValue::Bool(true))
                .when("mode", &["face_cage"])
                .help("true: border points stay and only the face changes. false: border points move too and the neighbouring faces stretch with them (within the falloff, at least one grid step)."),
            p("symmetry", "Symmetry plane", refs(Select::Plane, 0, Some(1)), empty_refs())
                .help("Every move is mirrored onto the point opposite across this plane (plane:right is X = 0). Example: [\"plane:right\"]."),
            p("lattice", "Lattice (x × y × z)", ParamKind::Data, ParamValue::Json(serde_json::json!([3, 3, 3])))
                .when("mode", &["body_cage"])
                .help("Lattice points per axis around the part's bounding box, [nx, ny, nz], each 2 to 6. Example: [3, 3, 3]."),
            p("lattice_moves", "Lattice moves", ParamKind::Data, ParamValue::Json(serde_json::json!([])))
                .when("mode", &["body_cage"])
                .help("Moved lattice points: i, j, k index x, y, z (0 = the box's low side), xyz the move in mm. Example: [{\"i\": 0, \"j\": 0, \"k\": 1, \"xyz\": [3, 3, 0]}, {\"i\": 2, \"j\": 2, \"k\": 2, \"xyz\": [-2, -2, 0]}]."),
            p("refit_tolerance_mm", "Refit tolerance", ParamKind::Length, expr("0.05 mm"))
                .help("How far the rebuilt surfaces may stray from the exact deformation; the rebuild reports max_deviation_mm and refit_ok."),
        ],
    }
}

// R7-A: surface modelling (gc-features regen/surfaces.rs).
const CONTINUITY: &[(&str, &str)] = &[
    ("contact", "Contact (G0)"),
    ("tangent", "Tangent (G1)"),
    ("curvature", "Curvature (G2)"),
];

fn catalog_r7_surfaces() -> Vec<FeatureDef> {
    let surfaces = |label| {
        p(
            "surfaces",
            label,
            refs(Select::Surfaces, 1, None),
            empty_refs(),
        )
    };
    vec![
        FeatureDef {
            kind: "knit",
            label: "Knit",
            category: "Surface",
            summary: "Sew surfaces and faces that meet edge to edge into one surface; a closed one can become a solid. Reports free edges and gaps.",
            shortcut: None,
            params: vec![
                surfaces("Surfaces and faces"),
                p("tolerance", "Gap tolerance", ParamKind::Length, expr("0.01 mm")).help("Edges closer than this are sewn."),
                p("solid", "Form a solid", ParamKind::Bool, ParamValue::Bool(false)).help("When the result closes, make it a solid part."),
            ],
        },
        FeatureDef {
            kind: "trim",
            label: "Trim surface",
            category: "Surface",
            summary: "Cut surfaces with a surface, a plane, sketch curves or each other, and keep the pieces you choose.",
            shortcut: None,
            params: vec![
                surfaces("Surfaces to trim"),
                p("tool_type", "Trim with", opts(&[("surface", "Surface"), ("plane", "Plane"), ("curve", "Curves"), ("mutual", "Each other")]), choice("surface")),
                p("tool", "Trim tool", refs(Select::Surfaces, 1, None), empty_refs()).when("tool_type", &["surface"]),
                p("plane", "Plane", refs(Select::Plane, 1, Some(1)), empty_refs()).when("tool_type", &["plane"]),
                p("curves", "Curves", refs(Select::Path, 1, None), empty_refs()).when("tool_type", &["curve"]),
                p("direction", "Direction", refs(Select::Axis, 0, Some(1)), empty_refs())
                    .when("tool_type", &["curve"])
                    .help("Empty: the sketch's normal."),
                p(
                    "keep",
                    "Keep",
                    opts(&[
                        ("front", "Front of the tool"),
                        ("back", "Behind the tool"),
                        ("inside", "Inside the curves"),
                        ("outside", "Outside the curves"),
                        ("points", "Pieces at points"),
                        ("not_points", "All but pieces at points"),
                    ]),
                    choice("front"),
                )
                .help("Front is the side the tool's normal points to."),
                p("points", "Pick points", ParamKind::Data, ParamValue::Json(serde_json::json!([])))
                    .when("keep", &["points", "not_points"])
                    .help("World points [x, y, z] in mm; each picks the piece nearest to it."),
            ],
        },
        FeatureDef {
            kind: "offset_surface",
            label: "Offset surface",
            category: "Surface",
            summary: "A copy of surfaces or faces moved along their normals; 0 copies them in place.",
            shortcut: None,
            params: vec![
                surfaces("Surfaces and faces"),
                p("distance", "Distance", ParamKind::Length, expr("2 mm")).help("Negative offsets to the other side."),
                p("tolerance", "Tolerance", ParamKind::Length, expr("0.01 mm")).help("The offset is measured; one off by more than this is refused."),
            ],
        },
        FeatureDef {
            kind: "surface_fillet",
            label: "Surface fillet",
            category: "Surface",
            summary: "A constant-radius round between two surfaces, optionally trimming both and knitting all three.",
            shortcut: None,
            params: vec![
                p("side1", "First side", refs(Select::Surfaces, 1, None), empty_refs()),
                p("side2", "Second side", refs(Select::Surfaces, 1, None), empty_refs()),
                p("radius", "Radius", ParamKind::Length, expr("2 mm")),
                p("flip1", "Flip first side", ParamKind::Bool, ParamValue::Bool(false)).help("The round sits in front of each side's normal."),
                p("flip2", "Flip second side", ParamKind::Bool, ParamValue::Bool(false)),
                p("trim", "Trim and attach", ParamKind::Bool, ParamValue::Bool(true)),
            ],
        },
        FeatureDef {
            kind: "boundary_surface",
            label: "Boundary surface",
            category: "Surface",
            summary: "A surface spanning curves in one or two directions: the outer curves are its boundary, inner ones guide it.",
            shortcut: None,
            params: vec![
                p("direction1", "Direction 1 curves", refs(Select::Path, 1, None), empty_refs()),
                p("direction2", "Direction 2 curves", refs(Select::Path, 0, None), empty_refs()),
                p("continuity", "Edge continuity", opts(CONTINUITY), choice("contact")).help("To the faces of boundary edges."),
                p("tolerance", "Gap tolerance", ParamKind::Length, expr("0.01 mm")).help("2–4 boundary curves whose ends meet within this make an exact Coons patch; a wider gap is refused with its size and place."),
            ],
        },
        FeatureDef {
            kind: "fill",
            label: "Fill",
            category: "Surface",
            summary: "Patch a closed loop of edges or curves, in contact, tangent or curvature-continuous with the faces around it.",
            shortcut: None,
            params: vec![
                p("edges", "Boundary", refs(Select::Path, 1, None), empty_refs()),
                p("continuity", "Continuity", opts(CONTINUITY), choice("tangent")),
                p("guides", "Guide curves", refs(Select::Path, 0, None), empty_refs()),
                p("merge", "Knit to surroundings", ParamKind::Bool, ParamValue::Bool(false)),
                p("per_edge", "Per edge", ParamKind::Text, ParamValue::Text(String::new())).help("Optional g0, g1 or g2 for each boundary edge in order, comma separated, over the continuity above."),
                p("points", "Pass through points", ParamKind::Data, ParamValue::Json(serde_json::json!([]))).help("World points [x, y, z] in mm the patch passes through."),
            ],
        },
        FeatureDef {
            kind: "extend_surface",
            label: "Extend surface",
            category: "Surface",
            summary: "Grow a surface past its free edges by a distance.",
            shortcut: None,
            params: vec![
                p("edges", "Edges", refs(Select::Edges, 1, None), empty_refs()),
                p("end", "End", opts(&[("distance", "By distance"), ("surface", "Up to surface")]), choice("distance")),
                p("distance", "Distance", ParamKind::Length, expr("5 mm")).when("end", &["distance"]),
                p("target", "Up to", refs(Select::Surfaces, 1, None), empty_refs()).when("end", &["surface"]),
                p("shape", "Shape", opts(&[("same", "Same surface"), ("linear", "Linear")]), choice("same")),
            ],
        },
        FeatureDef {
            kind: "match_surface",
            label: "Match surface",
            category: "Surface",
            summary: "Move a surface's edge onto another surface's edge, in contact, tangent or curvature-continuous; the seam is measured and a miss is refused.",
            shortcut: None,
            params: vec![
                p("edge", "Edge to move", refs(Select::Edges, 1, Some(1)), empty_refs()),
                p("target", "Edge to meet", refs(Select::Edges, 1, Some(1)), empty_refs()),
                p("continuity", "Continuity", opts(CONTINUITY), choice("curvature")).help("Tangent: normals within 0.1°. Curvature: also within 5 %."),
                p("tolerance", "Gap tolerance", ParamKind::Length, expr("0.01 mm")),
            ],
        },
        FeatureDef {
            kind: "blend_surface",
            label: "Blend surface",
            category: "Surface",
            summary: "A surface bridging open edges of two surfaces, tangent or curvature-continuous with both; the seams are measured.",
            shortcut: None,
            params: vec![
                p("edge1", "First edge", refs(Select::Edges, 1, Some(1)), empty_refs()),
                p("edge2", "Second edge", refs(Select::Edges, 1, Some(1)), empty_refs()),
                p("continuity", "Continuity", opts(CONTINUITY), choice("curvature")),
                p("tension1", "Tension at first", ParamKind::Scalar, expr("1")).help("How far the blend runs on along each side; 1 is the gap's length."),
                p("tension2", "Tension at second", ParamKind::Scalar, expr("1")),
                p("knit", "Knit to both sides", ParamKind::Bool, ParamValue::Bool(false)),
            ],
        },
        FeatureDef {
            kind: "fair_surface",
            label: "Fair surface",
            category: "Surface",
            summary: "Smooth a surface's curvature while staying within a stated distance of it; reports the deviation and the peak curvature before and after.",
            shortcut: None,
            params: vec![
                surfaces("Surfaces"),
                p("max_deviation", "Maximum deviation", ParamKind::Length, expr("0.1 mm")),
                p("keep", "Edges", opts(&[("position", "Stay put (G0)"), ("tangent", "Keep their tangents (G1)")]), choice("position")),
            ],
        },
        FeatureDef {
            kind: "unstitch",
            label: "Unstitch",
            category: "Surface",
            summary: "Split a knitted surface back into one surface per face.",
            shortcut: None,
            params: vec![surfaces("Surfaces")],
        },
        FeatureDef {
            kind: "untrim",
            label: "Untrim surface",
            category: "Surface",
            summary: "Fill a surface's holes, or grow it back to its natural bounds.",
            shortcut: None,
            params: vec![
                surfaces("Faces"),
                p("mode", "Untrim", opts(&[("holes", "Fill holes"), ("natural", "To natural bounds")]), choice("holes")),
            ],
        },
        FeatureDef {
            kind: "reverse_normal",
            label: "Reverse normal",
            category: "Surface",
            summary: "Turn surfaces or faces over (the side offsets and thicken go to).",
            shortcut: None,
            params: vec![surfaces("Surfaces or faces")],
        },
    ]
}

// R7-C: weldments (frame profile library, trim/extend, end caps, gussets,
// weld beads). Sizes are designations the regeneration reads its dimensions
// from (gc-features regen/weld/profiles.rs). Parameters are rows of data
// rather than builder calls: gc_wasm is near its size budget.

const SHS_SIZES: &str = "20x20x2 25x25x2 25x25x3 30x30x2 30x30x3 40x40x2 40x40x3 40x40x4 50x50x3 50x50x4 50x50x5 60x60x3 60x60x4 60x60x5 70x70x4 80x80x4 80x80x5 80x80x6 90x90x5 100x100x4 100x100x5 100x100x6 120x120x6 140x140x6 150x150x8 200x200x8";
const RHS_SIZES: &str = "40x20x2 50x30x3 60x40x3 60x40x4 80x40x3 80x40x4 100x50x4 100x60x5 120x60x5 120x80x5 150x100x6 200x100x6";
const CHS_SIZES: &str = "21.3x2.3 26.9x2.3 33.7x2.6 33.7x3.2 42.4x2.6 42.4x3.2 48.3x2.9 48.3x3.2 60.3x3.2 76.1x3.2 88.9x3.2 88.9x4 114.3x3.6 114.3x5 139.7x5 168.3x5";
const ANGLE_SIZES: &str = "20x20x3 25x25x3 30x30x3 30x30x4 40x40x4 40x40x5 45x45x5 50x50x5 50x50x6 60x60x6 70x70x7 80x80x8 90x90x9 100x100x10";
const CHANNEL_SIZES: &str = "UPE_80 UPE_100 UPE_120 UPE_140 UPE_160 UPE_180 UPE_200";
const IBEAM_SIZES: &str =
    "IPE_80 IPE_100 IPE_120 IPE_140 IPE_160 IPE_180 IPE_200 IPE_220 IPE_240 IPE_270 IPE_300";
const FLAT_SIZES: &str = "20x3 20x5 25x5 30x5 40x5 40x8 50x5 50x8 50x10 60x8 80x10 100x10";
const TUBES: &[&str] = &["square_tube", "round_tube", "angle"];
const PIERCE: &[(&str, &str)] = &[
    ("origin", "Profile origin"),
    ("center", "Centre"),
    ("centroid", "Centroid"),
    ("top_left", "Top left"),
    ("top", "Top middle"),
    ("top_right", "Top right"),
    ("left", "Middle left"),
    ("right", "Middle right"),
    ("bottom_left", "Bottom left"),
    ("bottom", "Bottom middle"),
    ("bottom_right", "Bottom right"),
];

/// How a parameter row is typed.
enum W {
    Len,
    Ang,
    Bool,
    Text,
    Opts(&'static [(&'static str, &'static str)]),
    /// Space-separated designations (`_` reads as a space).
    Sizes(&'static str),
    Refs(Select, usize, Option<usize>),
}

/// key, label, type, default, (shown when key, values), help.
type Row = (
    &'static str,
    &'static str,
    W,
    &'static str,
    Option<(&'static str, &'static [&'static str])>,
    &'static str,
);

fn rows(list: &[Row]) -> Vec<ParamSpec> {
    list.iter()
        .map(|&(key, label, ref w, d, when, help)| {
            let (kind, default) = match *w {
                W::Len => (ParamKind::Length, expr(d)),
                W::Ang => (ParamKind::Angle, expr(d)),
                W::Bool => (ParamKind::Bool, ParamValue::Bool(d == "true")),
                W::Text => (ParamKind::Text, ParamValue::Text(d.into())),
                W::Opts(o) => (opts(o), choice(d)),
                W::Sizes(list) => (
                    ParamKind::Choice {
                        options: list
                            .split(' ')
                            .map(|k| (k.replace('_', " "), k.replace('_', " ").replace('x', " × ")))
                            .collect(),
                    },
                    choice(d),
                ),
                W::Refs(sel, min, max) => (refs(sel, min, max), empty_refs()),
            };
            ParamSpec {
                key,
                label,
                kind,
                default,
                help,
                visible_when: when.map(|(k, v)| (k, v.to_vec())),
            }
        })
        .collect()
}

const FRAME_ROWS: &[Row] = &[
    (
        "path",
        "Segments",
        W::Refs(Select::Path, 1, None),
        "",
        None,
        "",
    ),
    (
        "profile",
        "Profile",
        W::Opts(FRAME_PROFILES),
        "2020",
        None,
        "",
    ),
    (
        "shs_size",
        "Size (B × B × t)",
        W::Sizes(SHS_SIZES),
        "40x40x3",
        Some(("profile", &["shs"])),
        "",
    ),
    (
        "rhs_size",
        "Size (H × B × t)",
        W::Sizes(RHS_SIZES),
        "60x40x3",
        Some(("profile", &["rhs"])),
        "",
    ),
    (
        "chs_size",
        "Size (D × t)",
        W::Sizes(CHS_SIZES),
        "33.7x2.6",
        Some(("profile", &["chs"])),
        "",
    ),
    (
        "angle_size",
        "Size (A × A × t)",
        W::Sizes(ANGLE_SIZES),
        "40x40x4",
        Some(("profile", &["angle_eq"])),
        "",
    ),
    (
        "channel_size",
        "Size",
        W::Sizes(CHANNEL_SIZES),
        "UPE 100",
        Some(("profile", &["channel"])),
        "",
    ),
    (
        "ibeam_size",
        "Size",
        W::Sizes(IBEAM_SIZES),
        "IPE 100",
        Some(("profile", &["ibeam"])),
        "",
    ),
    (
        "flat_size",
        "Size (W × t)",
        W::Sizes(FLAT_SIZES),
        "40x5",
        Some(("profile", &["flat"])),
        "",
    ),
    (
        "custom_profile",
        "Library profile",
        W::Text,
        "",
        Some(("profile", &["custom"])),
        "",
    ),
    (
        "size",
        "Size",
        W::Len,
        "20 mm",
        Some(("profile", TUBES)),
        "",
    ),
    (
        "wall",
        "Wall thickness",
        W::Len,
        "2 mm",
        Some(("profile", TUBES)),
        "",
    ),
    (
        "corner",
        "Corners",
        W::Opts(&[
            ("miter", "End mitre"),
            ("butt", "End butt 1"),
            ("butt2", "End butt 2"),
            ("none", "Untrimmed"),
        ]),
        "miter",
        None,
        "Butt 1: the earlier segment runs through.",
    ),
    ("gap", "Weld gap", W::Len, "0 mm", None, ""),
    ("rotation", "Profile rotation", W::Ang, "0 deg", None, ""),
    ("mirror", "Mirror profile", W::Bool, "false", None, ""),
    (
        "pierce",
        "Pierce point",
        W::Opts(PIERCE),
        "origin",
        None,
        "",
    ),
];

fn weld_frame_params() -> Vec<ParamSpec> {
    rows(FRAME_ROWS)
}

fn catalog_r7_weld() -> Vec<FeatureDef> {
    let def = |kind, label, summary, params| FeatureDef {
        kind,
        label,
        category: "Weldment",
        summary,
        shortcut: None,
        params,
    };
    vec![
        def(
            "trim_extend",
            "Trim / extend",
            "Trim or extend frame members to a plane, a face or other members, or cope them to other members.",
            rows(&[
                ("members", "Members to trim", W::Refs(Select::Bodies, 1, None), "", None, ""),
                ("type", "Type", W::Opts(&[("end_trim", "End trim"), ("cope", "Coped")]), "end_trim", None, ""),
                ("bound", "Trim to", W::Opts(&[("bodies", "Members or parts"), ("plane", "Plane or face")]), "bodies", None, ""),
                ("bodies", "Boundary members", W::Refs(Select::Bodies, 1, None), "", Some(("bound", &["bodies"])), ""),
                ("plane", "Boundary plane", W::Refs(Select::Plane, 1, Some(1)), "", Some(("bound", &["plane"])), ""),
                ("gap", "Weld gap", W::Len, "0 mm", None, ""),
                ("extend", "Allow extension", W::Bool, "true", None, ""),
            ]),
        ),
        def(
            "end_cap",
            "End cap",
            "A plate closing the open end of a tube or extrusion member.",
            rows(&[
                ("faces", "Member end faces", W::Refs(Select::Faces, 1, None), "", None, ""),
                ("thickness", "Thickness", W::Len, "3 mm", None, ""),
                ("direction", "Thickness direction", W::Opts(&[("outward", "Outward"), ("inward", "Inward (inside the tube)")]), "outward", None, ""),
                ("inset", "Inset", W::Len, "0 mm", None, ""),
                ("chamfer", "Corner chamfer", W::Len, "0 mm", None, ""),
            ]),
        ),
        def(
            "gusset",
            "Gusset",
            "A plate stiffening the corner where two members meet.",
            rows(&[
                ("members", "Two members", W::Refs(Select::Bodies, 2, Some(2)), "", None, ""),
                ("shape", "Profile", W::Opts(&[("triangular", "Triangular"), ("polygonal", "Polygonal")]), "triangular", None, ""),
                ("d1", "Length along member 1", W::Len, "50 mm", None, ""),
                ("d2", "Length along member 2", W::Len, "50 mm", None, ""),
                ("d3", "End length", W::Len, "10 mm", Some(("shape", &["polygonal"])), ""),
                ("thickness", "Thickness", W::Len, "5 mm", None, ""),
                ("chamfer", "Corner chamfer", W::Len, "5 mm", None, ""),
                (
                    "location",
                    "Location",
                    W::Opts(&[("center", "Centred"), ("side1", "Flush with one side"), ("side2", "Flush with the other side")]),
                    "center",
                    None,
                    "",
                ),
            ]),
        ),
        def(
            "weld_bead",
            "Weld bead",
            "Fillet welds where parts touch, for the weld table.",
            rows(&[
                ("members", "Parts to weld", W::Refs(Select::Bodies, 2, None), "", None, ""),
                ("size", "Fillet size (leg)", W::Len, "3 mm", None, ""),
                ("intermittent", "Intermittent", W::Bool, "false", None, ""),
                ("length", "Bead length", W::Len, "20 mm", Some(("intermittent", &["true"])), ""),
                ("pitch", "Pitch", W::Len, "50 mm", Some(("intermittent", &["true"])), ""),
                ("display", "Display", W::Opts(&[("solid", "Light solid"), ("cosmetic", "Cosmetic")]), "solid", None, ""),
            ]),
        ),
    ]
}

// ---- R7-E: form features (rib, wrap/emboss/deboss, coil, spring).
// Modelled on SolidWorks Rib and Wrap, and Fusion Emboss and Coil. Strings are
// short: the catalogue ships in gc_wasm, whose budget is tight.

const SPRING_MATERIALS: &[(&str, &str)] = &[
    ("music_wire", "Music wire"),
    ("hard_drawn", "Hard-drawn steel"),
    ("oil_tempered", "Oil-tempered steel"),
    ("chrome_silicon", "Chrome-silicon"),
    ("stainless_302", "Stainless 302"),
    ("phosphor_bronze", "Phosphor bronze"),
];

fn catalog_r7_form() -> Vec<FeatureDef> {
    vec![
        FeatureDef {
            kind: "rib",
            label: "Rib",
            category: "Solid",
            summary: "A stiffening web grown from open sketch lines until it meets the part: gussets, housing ribs. Each chain of lines is one rib.",
            shortcut: None,
            params: vec![
                p("profiles", "Profile curves", refs(Select::Path, 1, None), empty_refs())
                    .help("Open sketch lines or arcs."),
                p("thickness", "Thickness", ParamKind::Length, expr("3 mm")),
                p(
                    "sides",
                    "Thickness side",
                    opts(&[("symmetric", "Both sides (symmetric)"), ("side1", "One side"), ("side2", "Other side")]),
                    choice("symmetric"),
                ),
                p(
                    "direction",
                    "Rib direction",
                    opts(&[("parallel", "Parallel to the sketch plane"), ("normal", "Normal to the sketch plane")]),
                    choice("parallel"),
                )
                .help("Parallel: grows in the sketch plane (a gusset). Normal: grows out of it (ribs drawn over a housing)."),
                p("flip", "Opposite direction", ParamKind::Bool, ParamValue::Bool(false))
                    .help("By default it grows toward the part."),
                p("extend", "Extend to part", ParamKind::Bool, ParamValue::Bool(true))
                    .help("Carries the profile's ends on until they meet the part."),
                p("draft", "Draft angle", ParamKind::Angle, expr("0 deg")).help("Thins the rib away from the profile."),
                p("merge_scope", "Merge with", refs(Select::Bodies, 0, None), empty_refs())
                    .help("Empty = all bodies."),
            ],
        },
        FeatureDef {
            kind: "wrap",
            label: "Wrap / emboss",
            category: "Solid",
            summary: "Wrap sketch regions or text onto a cylindrical, conical or planar face, keeping lengths, then emboss, deboss or scribe it: labels and logos.",
            shortcut: None,
            params: vec![
                p("source", "Wrap", opts(&[("regions", "Sketch regions"), ("text", "Text")]), choice("regions")),
                p("profiles", "Regions", refs(Select::SketchRegions, 0, None), empty_refs())
                    .when("source", &["regions"])
                    .help("From a sketch on a plane facing the face (Front or Right for a vertical cylinder)."),
                p("text", "Text", ParamKind::Text, ParamValue::Text("Thrivima".into())).when("source", &["text"]),
                p(
                    "font",
                    "Font",
                    opts(&[("sans", "Liberation Sans"), ("sans_bold", "Liberation Sans Bold"), ("sans_italic", "Liberation Sans Italic")]),
                    choice("sans_bold"),
                )
                .when("source", &["text"]),
                p("size", "Text height", ParamKind::Length, expr("8 mm")).when("source", &["text"]),
                p("plane", "Text plane", refs(Select::Plane, 1, Some(1)), ParamValue::Refs(vec!["plane:front".into()]))
                    .when("source", &["text"]),
                p("x", "Text centre X", ParamKind::Length, expr("0 mm")).when("source", &["text"]),
                p("y", "Text centre Y", ParamKind::Length, expr("0 mm")).when("source", &["text"]),
                p("angle", "Text angle", ParamKind::Angle, expr("0 deg")).when("source", &["text"]),
                p("face", "Face", refs(Select::Faces, 1, Some(1)), empty_refs()),
                p(
                    "mode",
                    "Type",
                    opts(&[("emboss", "Emboss (raise)"), ("deboss", "Deboss (cut in)"), ("scribe", "Scribe (split the face)")]),
                    choice("emboss"),
                ),
                p("depth", "Depth", ParamKind::Length, expr("1 mm")).when("mode", &["emboss", "deboss"]),
            ],
        },
        FeatureDef {
            kind: "coil",
            label: "Coil",
            category: "Solid",
            summary: "A solid coil in one step: a round, square or triangular section wound round an axis.",
            shortcut: None,
            params: vec![
                p("axis", "Axis or round face", refs(Select::Axis, 1, Some(1)), ParamValue::Refs(vec!["axis:z".into()]))
                    .help("A round face also gives the diameter when it is 0."),
                p("diameter", "Diameter", ParamKind::Length, expr("20 mm")),
                p(
                    "spec",
                    "Size by",
                    opts(&[("turns_pitch", "Revolutions and pitch"), ("turns_height", "Revolutions and height"), ("height_pitch", "Height and pitch")]),
                    choice("turns_pitch"),
                ),
                p("turns", "Revolutions", ParamKind::Scalar, expr("5")).when("spec", &["turns_pitch", "turns_height"]),
                p("height", "Height", ParamKind::Length, expr("25 mm")).when("spec", &["turns_height", "height_pitch"]),
                p("pitch", "Pitch", ParamKind::Length, expr("5 mm")).when("spec", &["turns_pitch", "height_pitch"]),
                p(
                    "section",
                    "Section",
                    opts(&[("circle", "Circular"), ("square", "Square"), ("triangle_out", "Triangle (external)"), ("triangle_in", "Triangle (internal)")]),
                    choice("circle"),
                ),
                p("section_size", "Section size", ParamKind::Length, expr("2 mm")),
                p(
                    "position",
                    "Section position",
                    opts(&[("center", "On centre"), ("inside", "Inside"), ("outside", "Outside")]),
                    choice("center"),
                ),
                p("handedness", "Direction", opts(&[("right", "Right-handed"), ("left", "Left-handed")]), choice("right")),
                p("operation", "Operation", opts(BODY_OPS), choice("new")),
            ],
        },
        FeatureDef {
            kind: "spring",
            label: "Spring",
            category: "Solid",
            summary: "A helical compression, extension or torsion spring from its design values; reports its rate, solid height and stress.",
            shortcut: None,
            params: vec![
                p(
                    "type",
                    "Spring",
                    opts(&[("compression", "Compression"), ("extension", "Extension"), ("torsion", "Torsion")]),
                    choice("compression"),
                ),
                p("axis", "Axis", refs(Select::Axis, 1, Some(1)), ParamValue::Refs(vec!["axis:z".into()])),
                p("wire_d", "Wire diameter", ParamKind::Length, expr("1 mm")),
                p("mean_d", "Mean diameter", ParamKind::Length, expr("10 mm")).help("OD − wire."),
                p("active_coils", "Active coils", ParamKind::Scalar, expr("8")),
                p("free_length", "Free length", ParamKind::Length, expr("30 mm"))
                    .when("type", &["compression"]),
                p(
                    "ends",
                    "Ends",
                    opts(&[("closed_ground", "Closed and ground"), ("closed", "Closed"), ("open_ground", "Open and ground"), ("open", "Open")]),
                    choice("closed_ground"),
                )
                .when("type", &["compression"]),
                p("hooks", "Ends", opts(&[("loop", "Side loops"), ("hook", "Side hooks")]), choice("loop")).when("type", &["extension"]),
                p("leg_length", "Leg length", ParamKind::Length, expr("15 mm")).when("type", &["torsion"]),
                p("handedness", "Wound", opts(&[("right", "Right-hand"), ("left", "Left-hand")]), choice("right")),
                p("material", "Material", opts(SPRING_MATERIALS), choice("music_wire")),
                p("operation", "Operation", opts(BODY_OPS), choice("new")),
            ],
        },
        // R7-G: reference images. Appearance only: neither makes geometry.
        FeatureDef {
            kind: "canvas",
            label: "Canvas",
            category: "Reference",
            summary: "A reference image on a plane or planar face, to sketch or trace over: place, scale, rotate, flip, calibrate by two points, set its opacity. It shows while sketching and never takes picks.",
            shortcut: None,
            params: media_params(Select::Plane, "Plane or planar face", Some(1), "100 mm", "0.5"),
        },
        FeatureDef {
            kind: "decal",
            label: "Decal",
            category: "Reference",
            summary: "An image on faces of a part, projected along the first face's normal: labels, logos and artwork for renders and screenshots. Appearance only.",
            shortcut: None,
            params: media_params(Select::Faces, "Faces", None, "40 mm", "1"),
        },
    ]
}

/// Top-down design: features a part Component needs once it derives a
/// Scaffold Component's geometry. Appended last so older lists keep their order.
fn catalog_top_down() -> Vec<FeatureDef> {
    vec![FeatureDef {
        kind: "remove_parts",
        label: "Remove parts",
        category: "Body",
        summary: "Drop parts from this point in the tree, such as scaffold geometry you derived and used.",
        shortcut: None,
        params: vec![p("bodies", "Parts", refs(Select::Bodies, 1, None), empty_refs())],
    }]
}

/// Platform solid features: height-field slab, full-round fillet, face fillet.
/// Detailed help lives in packages/ai-core/src/catalog.ts (gc_wasm size budget).
fn catalog_platform() -> Vec<FeatureDef> {
    vec![
        FeatureDef {
            kind: "height_field_slab",
            label: "Height-field slab",
            category: "Solid",
            summary: "Build a solid slab with a smooth B-spline top from a 2D height grid.",
            shortcut: None,
            params: vec![
                p("plane", "Plane", refs(Select::Plane, 0, Some(1)), ParamValue::Refs(vec!["plane:top".into()])),
                p("width", "Width", ParamKind::Length, expr("50 mm")),
                p("depth", "Depth", ParamKind::Length, expr("50 mm")),
                p("heights", "Heights", ParamKind::Text, ParamValue::Text("[[10,12,10],[12,18,12],[10,12,10]]".into())),
                p("operation", "Operation", opts(BODY_OPS), choice("new")),
                p("merge_scope", "Merge with", refs(Select::Bodies, 0, None), empty_refs())
                    .when("operation", &["add", "remove", "intersect"]),
            ],
        },
        FeatureDef {
            kind: "full_round",
            label: "Full-round fillet",
            category: "Solid",
            summary: "Replace a middle face with a full-round fillet tangent to both side faces.",
            shortcut: None,
            params: vec![
                p("side_a", "Side face A", refs(Select::Faces, 1, Some(1)), empty_refs()),
                p("middle", "Middle face", refs(Select::Faces, 1, Some(1)), empty_refs()),
                p("side_b", "Side face B", refs(Select::Faces, 1, Some(1)), empty_refs()),
            ],
        },
        FeatureDef {
            kind: "face_fillet",
            label: "Face fillet",
            category: "Solid",
            summary: "Roll a constant-radius fillet between two faces, adjacent or bridged.",
            shortcut: None,
            params: vec![
                p("face_a", "Face A", refs(Select::Faces, 1, Some(1)), empty_refs()),
                p("face_b", "Face B", refs(Select::Faces, 1, Some(1)), empty_refs()),
                p("radius", "Radius", ParamKind::Length, expr("3 mm")),
            ],
        },
    ]
}

/// R7-G: the parameters a canvas and a decal share. `x`, `y` and `rotation`
/// place the image's centre in the plane's own axes (a face's: the sketch
/// frame it would have); `width` is the image's width on the model, its
/// height follows the aspect ratio in `pixels`.
fn media_params(
    select: Select,
    label: &'static str,
    max: Option<usize>,
    width: &str,
    opacity: &str,
) -> Vec<ParamSpec> {
    let target = if select == Select::Faces {
        "faces"
    } else {
        "plane"
    };
    vec![
        p(target, label, refs(select, 1, max), empty_refs()),
        p("image", "Image", ParamKind::Text, ParamValue::Text(String::new())).help("The uploaded image's content hash (the original, kept at full size)."),
        p("display", "Display copy", ParamKind::Text, ParamValue::Text(String::new())).help("Content hash of the downscaled copy shown in the view; empty uses the image."),
        p("file_name", "File name", ParamKind::Text, ParamValue::Text(String::new())),
        p("pixels", "Image size", ParamKind::Data, ParamValue::Json(serde_json::json!({ "width": 0, "height": 0 }))).help("The original's size in pixels: { width, height }."),
        p("width", "Width", ParamKind::Length, expr(width)).help("The image's width on the model; the height follows its aspect ratio. Calibrate sets it from a known distance."),
        p("x", "Centre X", ParamKind::Length, expr("0 mm")),
        p("y", "Centre Y", ParamKind::Length, expr("0 mm")),
        p("rotation", "Rotation", ParamKind::Angle, expr("0 deg")),
        p("flip_h", "Flip horizontally", ParamKind::Bool, ParamValue::Bool(false)),
        p("flip_v", "Flip vertically", ParamKind::Bool, ParamValue::Bool(false)),
        p("opacity", "Opacity", ParamKind::Scalar, expr(opacity)).help("0 (invisible) to 1 (opaque)."),
        p("calibration", "Calibration", ParamKind::Data, ParamValue::Json(serde_json::Value::Null)).help("The last calibration: { a: [u, v], b: [u, v] } in image pixels and the real distance between them."),
    ]
}

pub fn find(kind: &str) -> Option<FeatureDef> {
    catalog().into_iter().find(|d| d.kind == kind)
}

/// Short human summary of a feature parameter change, e.g. "Extrude 1: depth → 20 mm".
pub fn describe_param(feature_name: &str, key: &str, value: Option<&ParamValue>) -> String {
    let v = match value {
        None => "default".to_string(),
        Some(ParamValue::Expr(e)) | Some(ParamValue::Text(e)) | Some(ParamValue::Choice(e)) => {
            e.clone()
        }
        Some(ParamValue::Bool(b)) => if *b { "on" } else { "off" }.to_string(),
        Some(ParamValue::Refs(r)) => format!("{} selected", r.len()),
        Some(ParamValue::Json(_)) => "edited".to_string(),
    };
    format!("{feature_name}: {} → {v}", key.replace('_', " "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_is_consistent() {
        let cat = catalog();
        let mut kinds: Vec<&str> = cat.iter().map(|d| d.kind).collect();
        kinds.sort_unstable();
        let n = kinds.len();
        kinds.dedup();
        assert_eq!(n, kinds.len(), "duplicate feature kinds");
        for d in &cat {
            let mut keys: Vec<&str> = d.params.iter().map(|p| p.key).collect();
            keys.sort_unstable();
            let m = keys.len();
            keys.dedup();
            assert_eq!(m, keys.len(), "duplicate param in {}", d.kind);
            for p in &d.params {
                if let Some((k, _)) = &p.visible_when {
                    assert!(
                        d.params.iter().any(|q| q.key == *k),
                        "{}: visible_when refers to missing {k}",
                        d.kind
                    );
                }
            }
        }
        assert!(serde_json::to_string(&cat).unwrap().contains("\"extrude\""));
    }
}
