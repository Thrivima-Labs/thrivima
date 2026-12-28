//! Parametric 3D-printing and mechanical feature catalog definitions.
//!
//! Exports [`specs`] for wiring into `gc_core::features::catalog()`, giving
//! every 3D-printing and timing-pulley feature a first-class schema in the
//! feature tree, UI dialogs, regeneration engine, and AI tool generator.

use crate::features::{FeatureDef, ParamKind, ParamSpec, Select};
use crate::model::ParamValue;

/// Every feature kind defined in this module.
pub const KINDS: &[&str] = &[
    "snap_fit",
    "lip_groove",
    "print_hinge",
    "vent_grill",
    "split_with_pins",
    "screw_boss",
    "lightening_window",
    "belt_pulley",
];

/// True when `kind` is one of the 3D-printing / mechanical features in [`specs`].
pub fn is_print_feature(kind: &str) -> bool {
    KINDS.contains(&kind)
}

fn expr(v: &str) -> ParamValue {
    ParamValue::Expr(v.to_string())
}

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

fn empty_refs() -> ParamValue {
    ParamValue::Refs(vec![])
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

fn with_help(mut spec: ParamSpec, help: &'static str) -> ParamSpec {
    spec.help = help;
    spec
}

const ADD_OR_NEW: &[(&str, &str)] = &[("add", "Add"), ("new", "New body")];
const NEW_OR_ADD: &[(&str, &str)] = &[("new", "New body"), ("add", "Add")];
const LIP_MODES: &[(&str, &str)] = &[("lip", "Lip (raised)"), ("groove", "Groove (recessed)")];
const VENT_PATTERNS: &[(&str, &str)] = &[
    ("slots", "Slots"),
    ("hex", "Honeycomb (hex)"),
    ("circles", "Circular holes"),
];
const SPLIT_AXES: &[(&str, &str)] = &[("x", "X axis"), ("y", "Y axis"), ("z", "Z axis")];
const SPLIT_JOINTS: &[(&str, &str)] = &[("pins", "Tapered pins"), ("dovetail", "Dovetail keys")];
const PULLEY_PROFILES: &[(&str, &str)] = &[
    ("gt2", "GT2 (2 mm pitch)"),
    ("htd3m", "HTD 3M (3 mm pitch)"),
    ("htd5m", "HTD 5M (5 mm pitch)"),
    ("t2_5", "T2.5 (2.5 mm pitch)"),
    ("mxl", "MXL (2.032 mm pitch)"),
];

/// All 8 first-class parametric 3D-printing and mechanical feature definitions.
pub fn specs() -> Vec<FeatureDef> {
    vec![
        FeatureDef {
            kind: "snap_fit",
            label: "Snap fit",
            category: "3D Print",
            summary: "Create a cantilever snap-fit hook with lead-in ramp on a face or origin.",
            shortcut: None,
            params: vec![
                with_help(
                    p("target", "Target face or body", refs(Select::Faces, 0, Some(1)), empty_refs()),
                    "Optional planar face, plane, or body to attach the cantilever hook to; defaults to the top plane at the origin.",
                ),
                p("x", "Offset X", ParamKind::Length, expr("0 mm")),
                p("y", "Offset Y", ParamKind::Length, expr("0 mm")),
                p("z", "Offset Z", ParamKind::Length, expr("0 mm")),
                p("length", "Beam length", ParamKind::Length, expr("12 mm")),
                p("width", "Beam width", ParamKind::Length, expr("6 mm")),
                p("thickness", "Beam thickness", ParamKind::Length, expr("2 mm")),
                p("hook_overhang", "Hook overhang", ParamKind::Length, expr("1.5 mm")),
                p("hook_height", "Hook height", ParamKind::Length, expr("2.5 mm")),
                p("lead_in_angle", "Lead-in angle", ParamKind::Angle, expr("30 deg")),
                with_help(
                    p("clearance", "Mating clearance", ParamKind::Length, expr("0.3 mm")),
                    "Recommended radial/slot clearance for the mating catch.",
                ),
                p("angle", "Catch direction", ParamKind::Angle, expr("0 deg")),
                p("operation", "Operation", opts(ADD_OR_NEW), choice("add")),
            ],
        },
        FeatureDef {
            kind: "lip_groove",
            label: "Lip & groove",
            category: "3D Print",
            summary: "Add a perimeter mating lip or clearance groove along a planar face or enclosure rim.",
            shortcut: None,
            params: vec![
                with_help(
                    p("face", "Rim or planar face", refs(Select::PlanarFaces, 1, Some(1)), empty_refs()),
                    "Planar face or shelled enclosure rim around which the lip or groove runs.",
                ),
                p("mode", "Mode", opts(LIP_MODES), choice("lip")),
                p("width", "Lip width", ParamKind::Length, expr("1.6 mm")),
                p("height", "Lip height", ParamKind::Length, expr("2.0 mm")),
                with_help(
                    p("clearance", "Fit clearance", ParamKind::Length, expr("0.25 mm")),
                    "Total radial and depth clearance added to the groove relative to the lip.",
                ),
                p("inset", "Perimeter inset", ParamKind::Length, expr("0.0 mm")),
            ],
        },
        FeatureDef {
            kind: "print_hinge",
            label: "Print-in-place hinge",
            category: "3D Print",
            summary: "Build a print-in-place knuckle hinge with captive conical pin and printable clearances.",
            shortcut: None,
            params: vec![
                p(
                    "plane",
                    "Placement plane",
                    refs(Select::Plane, 0, Some(1)),
                    ParamValue::Refs(vec!["plane:top".into()]),
                ),
                p("length", "Hinge length", ParamKind::Length, expr("30 mm")),
                p("outer_diameter", "Knuckle diameter", ParamKind::Length, expr("8 mm")),
                p("pin_diameter", "Pin diameter", ParamKind::Length, expr("4 mm")),
                p("knuckles", "Knuckles", ParamKind::Count, expr("5")),
                with_help(
                    p("clearance", "Print clearance", ParamKind::Length, expr("0.35 mm")),
                    "Radial and axial print-in-place air gap between rotating knuckles and pin.",
                ),
                p("leaf_width", "Leaf width", ParamKind::Length, expr("10 mm")),
                p("leaf_thickness", "Leaf thickness", ParamKind::Length, expr("3 mm")),
            ],
        },
        FeatureDef {
            kind: "vent_grill",
            label: "Vent grill",
            category: "3D Print",
            summary: "Cut a slotted, honeycomb, or circular ventilation grill array into a planar face.",
            shortcut: None,
            params: vec![
                p("face", "Target face", refs(Select::PlanarFaces, 1, Some(1)), empty_refs()),
                p("pattern", "Pattern", opts(VENT_PATTERNS), choice("slots")),
                p("width", "Grill width", ParamKind::Length, expr("40 mm")),
                p("height", "Grill height", ParamKind::Length, expr("25 mm")),
                p("opening_size", "Opening size", ParamKind::Length, expr("3.0 mm")),
                p("bar_width", "Bar width", ParamKind::Length, expr("1.8 mm")),
                p("depth", "Cut depth", ParamKind::Length, expr("5.0 mm")),
            ],
        },
        FeatureDef {
            kind: "split_with_pins",
            label: "Split with pins",
            category: "3D Print",
            summary: "Split a solid across a plane into two printable halves with tapered alignment pins or dovetail keys.",
            shortcut: None,
            params: vec![
                p("body", "Body to split", refs(Select::Bodies, 1, Some(1)), empty_refs()),
                with_help(
                    p("plane", "Split plane", refs(Select::Plane, 0, Some(1)), empty_refs()),
                    "Optional splitting plane; when empty, splits perpendicular to the chosen axis through the body center.",
                ),
                p("axis", "Split axis", opts(SPLIT_AXES), choice("x")),
                p("offset", "Plane offset", ParamKind::Length, expr("0 mm")),
                p("joint", "Joint style", opts(SPLIT_JOINTS), choice("pins")),
                p("pin_count", "Pin / key count", ParamKind::Count, expr("2")),
                p("pin_diameter", "Pin diameter / key width", ParamKind::Length, expr("5 mm")),
                p("pin_height", "Pin / key height", ParamKind::Length, expr("6 mm")),
                p("clearance", "Socket clearance", ParamKind::Length, expr("0.25 mm")),
            ],
        },
        FeatureDef {
            kind: "screw_boss",
            label: "Screw boss",
            category: "3D Print",
            summary: "Create a reinforced 3D-printable screw boss with radial gusset ribs and pilot bore.",
            shortcut: None,
            params: vec![
                with_help(
                    p("face", "Mount face", refs(Select::PlanarFaces, 0, Some(1)), empty_refs()),
                    "Optional planar face to build the boss on; defaults to the top plane at the origin.",
                ),
                p("x", "Offset X", ParamKind::Length, expr("0 mm")),
                p("y", "Offset Y", ParamKind::Length, expr("0 mm")),
                p("outer_diameter", "Outer diameter", ParamKind::Length, expr("8 mm")),
                p("hole_diameter", "Pilot / insert bore", ParamKind::Length, expr("3.2 mm")),
                p("height", "Boss height", ParamKind::Length, expr("10 mm")),
                with_help(
                    p("gussets", "Gusset ribs", ParamKind::Scalar, expr("4")),
                    "Number of radial reinforcing gusset ribs (0 for a plain cylindrical boss).",
                ),
                p("gusset_thickness", "Gusset thickness", ParamKind::Length, expr("1.5 mm")),
                p("gusset_length", "Gusset length", ParamKind::Length, expr("5 mm")),
                p("chamfer", "Entry chamfer", ParamKind::Length, expr("0.5 mm")),
                p("operation", "Operation", opts(ADD_OR_NEW), choice("add")),
            ],
        },
        FeatureDef {
            kind: "lightening_window",
            label: "Lightening window",
            category: "3D Print",
            summary: "Cut a recessed or through weight-reduction pocket with a stiffening rib grid into a planar face.",
            shortcut: None,
            params: vec![
                p("face", "Target face", refs(Select::PlanarFaces, 1, Some(1)), empty_refs()),
                p("width", "Window width", ParamKind::Length, expr("40 mm")),
                p("height", "Window height", ParamKind::Length, expr("30 mm")),
                p("depth", "Pocket depth", ParamKind::Length, expr("5 mm")),
                p("margin", "Outer margin", ParamKind::Length, expr("3 mm")),
                p("rib_thickness", "Rib thickness", ParamKind::Length, expr("2 mm")),
                p("rows", "Grid rows", ParamKind::Count, expr("2")),
                p("cols", "Grid columns", ParamKind::Count, expr("2")),
            ],
        },
        FeatureDef {
            kind: "belt_pulley",
            label: "Belt pulley",
            category: "Mechanical",
            summary: "Generate a parametric toothed timing pulley (GT2, HTD3M, HTD5M, T2.5, MXL) with accurate pitch diameter, bore, hub, and flanges.",
            shortcut: None,
            params: vec![
                p(
                    "plane",
                    "Placement plane",
                    refs(Select::Plane, 0, Some(1)),
                    ParamValue::Refs(vec!["plane:top".into()]),
                ),
                p("profile", "Belt profile", opts(PULLEY_PROFILES), choice("gt2")),
                p("teeth", "Teeth", ParamKind::Count, expr("20")),
                p("belt_width", "Belt width", ParamKind::Length, expr("6 mm")),
                p("bore_diameter", "Bore diameter", ParamKind::Length, expr("5 mm")),
                p("hub_diameter", "Hub diameter", ParamKind::Length, expr("12 mm")),
                p("hub_height", "Hub height", ParamKind::Length, expr("6 mm")),
                p("flanges", "Retention flanges", ParamKind::Bool, ParamValue::Bool(true)),
                p("flange_thickness", "Flange thickness", ParamKind::Length, expr("1.2 mm")),
                p("operation", "Operation", opts(NEW_OR_ADD), choice("new")),
            ],
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn print_catalog_specs_are_complete_and_consistent() {
        let defs = specs();
        assert_eq!(defs.len(), 8);
        assert_eq!(defs.len(), KINDS.len());

        let mut kinds: Vec<&str> = defs.iter().map(|d| d.kind).collect();
        for &k in KINDS {
            assert!(is_print_feature(k));
            assert!(kinds.contains(&k), "missing feature kind {k}");
        }
        assert!(!is_print_feature("extrude"));

        kinds.sort_unstable();
        let before = kinds.len();
        kinds.dedup();
        assert_eq!(before, kinds.len(), "duplicate feature kinds in print_catalog");

        for d in &defs {
            assert!(!d.label.is_empty());
            assert!(!d.summary.is_empty());
            let mut keys: Vec<&str> = d.params.iter().map(|p| p.key).collect();
            keys.sort_unstable();
            let n = keys.len();
            keys.dedup();
            assert_eq!(n, keys.len(), "duplicate param key in {}", d.kind);
            for param in &d.params {
                if let Some((ref_key, _)) = &param.visible_when {
                    assert!(
                        d.params.iter().any(|q| q.key == *ref_key),
                        "{}: visible_when references missing param {ref_key}",
                        d.kind
                    );
                }
            }
        }

        let json = serde_json::to_string(&defs).expect("catalog must serialize to JSON");
        assert!(json.contains("\"belt_pulley\""));
        assert!(json.contains("\"split_with_pins\""));
    }
}
