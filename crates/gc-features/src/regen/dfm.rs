//! R7-I: design for manufacturing. One run checks every part of a rebuilt
//! Component against the rules of its process (injection moulding, CNC
//! milling, FDM / SLA / SLS printing, sheet metal) and returns issues as
//! data: a stable id, severity, the measured value against the limit, the
//! faces and edges, the guideline with its source, and a fix hint the
//! planners in ai-core (`dfm.ts`) turn into ops.
//!
//! It is a rules and orchestration layer: draft and wall thickness come from
//! R7-F's analysis, holes, fillets and bosses from R7-D's recognition, the
//! flat pattern and bend checks from R7-B's sheet metal, rib thickness from
//! R7-E's Rib feature and cutters from the CAM tab's tool library. The new
//! checks (rib ratio, inside corners against the cutter, tool reach, 3-axis
//! access, overhang, minimum feature, build volume, sharp corners, hole
//! depth, hole to bend) live in `dfm/checks.rs`.
//!
//! Modelled on SolidWorks DFMXpress (rules per process, a pass / fail list
//! that names the faces, the rule's value shown next to the measured one)
//! and Fusion's manufacturability checks (per-process thresholds, results
//! that highlight the geometry). Results are never stored in the document;
//! the document keeps the process per part (`parts[<body>].made_by`), a
//! small profile (`dfm.profile`) and waivers (`dfm.waiver:<issue id>`).

mod checks;
/// The overhang measure and its tessellation, for the geometry digest (regen/digest.rs).
pub(crate) use checks::{dfm_mesh, BRIDGE_HOLE};
pub(crate) fn overhangs(
    m: &gc_occt::Mesh,
    bd: [f64; 3],
    lim: f64,
    skip: &[u32],
) -> Vec<(u32, f64, f64)> {
    checks::Ctx::overhangs(m, bd, lim, skip)
}
pub mod packs;

use super::{edge_names, Body, BodyKind, Regen, R};
use gc_core::{Document, TabKind};
use packs::{pack, Resolved, PROCESSES};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::Mutex;
use std::time::Instant;

/// The collection the profile and waivers live in.
pub const COLLECTION: &str = "dfm";
pub const PROFILE_KEY: &str = "profile";
pub const WAIVER_PREFIX: &str = "waiver:";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Tier {
    /// Runs on every edit: B-rep and recognition only.
    Cheap,
    /// Runs when the app is idle: ray casting.
    Expensive,
}

/// One check: what it measures, for which process, and how costly it is.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct CheckDef {
    pub id: &'static str,
    pub process: &'static str,
    pub label: &'static str,
    pub tier: Tier,
    pub rules: &'static [&'static str],
    pub description: &'static str,
    /// What the fix planner does (ai-core dfm.ts), or the advice when there is no automatic fix.
    pub fix: &'static str,
}

const fn c(
    id: &'static str,
    process: &'static str,
    label: &'static str,
    tier: Tier,
    rules: &'static [&'static str],
    description: &'static str,
    fix: &'static str,
) -> CheckDef {
    CheckDef {
        id,
        process,
        label,
        tier,
        rules,
        description,
        fix,
    }
}

use Tier::{Cheap, Expensive};

pub const CHECKS: &[CheckDef] = &[
    c("im.draft", "injection_molding", "Draft", Cheap, &["draft_min_deg", "draft_rec_deg"], "Faces along the pull direction with less draft than the minimum (error) or the recommended angle (warning).", "Edits the extrude's or rib's draft angle; else adds a Draft feature on the faces."),
    c("im.undercut", "injection_molding", "Undercuts", Expensive, &["undercut_area_max"], "Faces the mould would trap whichever half pulls away (ray cast along the pull).", "No automatic fix: needs a side action, a pass-through core, or a change of shape."),
    c("im.wall", "injection_molding", "Wall thickness", Expensive, &["wall_min", "wall_max"], "Walls thinner than the material's minimum or thicker than its maximum (ray cast).", "Edits the Shell thickness when a Shell made the wall; else offsets the face (direct edit)."),
    c("im.rib", "injection_molding", "Rib thickness", Cheap, &["rib_ratio_max"], "Rib features thicker than the ratio of the nominal wall (from the profile, a Shell, or measured).", "Edits the Rib's thickness."),
    c("im.corner", "injection_molding", "Sharp corners", Cheap, &["inside_radius_min"], "Inside corners that are sharp or rounded below the minimum radius.", "Adds a Fillet on the sharp edges; edits a Fillet's radius."),
    c("im.hole", "injection_molding", "Cored holes", Cheap, &["hole_depth_ratio_max"], "Blind holes deeper than the ratio of their diameter (the core pin bends).", "No automatic fix: make the hole through, shallower or wider."),
    c("cnc.corner", "cnc_milling", "Inside corners", Cheap, &["cutter_diameter", "corner_radius_vs_tool", "corner_radius_depth_ratio"], "Inside vertical corners (along a setup direction) sharper than the cutter's radius, or tighter than a third of the cavity depth.", "Adds a Fillet on sharp edges; edits a Fillet's radius."),
    c("cnc.reach", "cnc_milling", "Tool reach", Expensive, &["cutter_diameter", "reach_ratio_max"], "Cavities deeper than the tool can reach: depth against the diameter of the tool the corner needs, and the tool's stick-out when the CAM library has it.", "No automatic fix: open the corners up, make the cavity shallower, or use long-reach tools."),
    c("cnc.access", "cnc_milling", "Tool access", Expensive, &["inaccessible_area_max"], "Faces no setup direction can reach (3-axis): ray cast from each face along each setup direction.", "No automatic fix: add a setup direction (set_dfm_profile access), or change the shape."),
    c("cnc.wall", "cnc_milling", "Thin walls", Expensive, &["wall_min"], "Walls thinner than the minimum for metal or plastic (ray cast).", "Edits the Shell thickness when a Shell made the wall; else offsets the face (direct edit)."),
    c("cnc.hole", "cnc_milling", "Deep holes", Cheap, &["hole_depth_ratio_rec", "hole_depth_ratio_max"], "Holes deeper than 4× (warning) or 10× (error) their diameter.", "No automatic fix: shorten the hole or widen it."),
    c("fdm.overhang", "fdm", "Overhangs", Cheap, &["overhang_max_deg"], "Down-facing faces steeper than the overhang angle from vertical (not on the bed).", "No automatic fix: turn the part, chamfer the overhang to 45°, or print with supports."),
    c("fdm.wall", "fdm", "Thin walls", Expensive, &["wall_min"], "Walls thinner than the minimum (ray cast).", "Edits the Shell thickness when a Shell made the wall; else offsets the face (direct edit)."),
    c("fdm.feature", "fdm", "Small features", Cheap, &["min_hole", "min_feature"], "Holes and pins or bosses smaller than the printer can make.", "Edits the Hole's diameter; else offsets the faces (direct edit)."),
    c("fdm.fit", "fdm", "Build volume", Cheap, &["build_x", "build_y", "build_z"], "The part's bounding box against the build volume, as modelled and turned.", "No automatic fix: turn the part (when it fits turned), split it, or set your printer's build volume."),
    c("sla.overhang", "sla", "Overhangs", Cheap, &["overhang_max_deg"], "Down-facing faces steeper than the overhang angle from vertical (not on the bed).", "No automatic fix: turn the part or add supports."),
    c("sla.wall", "sla", "Thin walls", Expensive, &["wall_min"], "Walls thinner than the minimum (ray cast).", "Edits the Shell thickness when a Shell made the wall; else offsets the face (direct edit)."),
    c("sla.feature", "sla", "Small features", Cheap, &["min_hole", "min_feature"], "Holes and pins or bosses smaller than the printer can make.", "Edits the Hole's diameter; else offsets the faces (direct edit)."),
    c("sla.fit", "sla", "Build volume", Cheap, &["build_x", "build_y", "build_z"], "The part's bounding box against the build volume, as modelled and turned.", "No automatic fix: turn the part, split it, or set your printer's build volume."),
    c("sls.wall", "sls", "Thin walls", Expensive, &["wall_min"], "Walls thinner than the minimum (ray cast).", "Edits the Shell thickness when a Shell made the wall; else offsets the face (direct edit)."),
    c("sls.feature", "sls", "Small features", Cheap, &["min_hole", "min_feature"], "Holes and details smaller than the printer can make.", "Edits the Hole's diameter; else offsets the faces (direct edit)."),
    c("sls.fit", "sls", "Build volume", Cheap, &["build_x", "build_y", "build_z"], "The part's bounding box against the build volume, as modelled and turned.", "No automatic fix: turn the part, split it, or set your printer's build volume."),
    c("sm.hole_bend", "sheet_metal", "Hole near a bend", Cheap, &["hole_bend_t"], "Hole edges closer to a bend than 2.5 t + r, measured in the flat pattern.", "Moves the hole's sketch circle away from the bend by the shortfall."),
    c("sm.hole_size", "sheet_metal", "Small holes", Cheap, &["min_hole_ratio"], "Holes smaller across than the sheet is thick.", "Edits the Hole's diameter; else offsets the bore (direct edit)."),
    c("sm.bend_radius", "sheet_metal", "Bend radius", Cheap, &["bend_radius_min_ratio"], "Inside bend radius smaller than the ratio of the thickness.", "Edits the sheet's bend radius."),
    c("sm.flat", "sheet_metal", "Flat pattern", Cheap, &["sheet_rules"], "The sheet-metal part's own checks (R7-B): reliefs, short flanges, overlap, collisions; a part that is not sheet metal.", "Fix as each message says (relief, corner relief, flange length)."),
    // R8-A: holes and threads (dfm/checks/holes.rs), from the Hole features' own data.
    c("im.tap_wall", "injection_molding", "Wall around tapped holes", Expensive, &["tap_wall_ratio"], "Material around a tapped hole thinner than the ratio of the thread's diameter (ray cast outward from the thread's major diameter along its length).", "No automatic fix: move the hole away from the edge, use a smaller thread, or add a boss."),
    c("im.thread_engagement", "injection_molding", "Thread engagement", Cheap, &["thread_engagement_ratio"], "Tapped threads shorter than the engagement rule for the part's material (1× d in steel, about 2× d in aluminium, brass and plastics).", "Sets the Hole's thread depth to the rule (and its drill depth, keeping 2 pitches below the thread); a through thread in too thin a part needs a thicker part or a nut."),
    c("im.drill_floor", "injection_molding", "Floor under blind holes", Expensive, &["wall_min"], "Blind holes whose drill point (tip included) comes closer to the far face or another cavity than the minimum wall (ray cast along the axis).", "Sets the Hole's drill depth shallower by the shortfall."),
    c("im.head_wall", "injection_molding", "Counterbore and countersink breakout", Expensive, &["wall_min"], "Counterbores, countersinks, spotfaces and counterdrills closer to an edge or another feature than the minimum wall, or breaking out (ray cast around the head).", "No automatic fix: move the hole, or pick a fastener with a smaller head."),
    c("cnc.tap_wall", "cnc_milling", "Wall around tapped holes", Expensive, &["tap_wall_ratio"], "Material around a tapped hole thinner than the ratio of the thread's diameter (ray cast outward from the thread's major diameter along its length).", "No automatic fix: move the hole away from the edge, use a smaller thread, or add a boss."),
    c("cnc.thread_engagement", "cnc_milling", "Thread engagement", Cheap, &["thread_engagement_steel", "thread_engagement_soft"], "Tapped threads shorter than the engagement rule for the part's material (1× d in steel, about 2× d in aluminium, brass and plastics).", "Sets the Hole's thread depth to the rule (and its drill depth, keeping 2 pitches below the thread); a through thread in too thin a part needs a thicker part or a nut."),
    c("cnc.drill_floor", "cnc_milling", "Floor under blind holes", Expensive, &["wall_min"], "Blind holes whose drill point (tip included) comes closer to the far face or another cavity than the minimum wall (ray cast along the axis).", "Sets the Hole's drill depth shallower by the shortfall."),
    c("cnc.head_wall", "cnc_milling", "Counterbore and countersink breakout", Expensive, &["wall_min"], "Counterbores, countersinks, spotfaces and counterdrills closer to an edge or another feature than the minimum wall, or breaking out (ray cast around the head).", "No automatic fix: move the hole, or pick a fastener with a smaller head."),
    c("fdm.tap_wall", "fdm", "Wall around tapped holes", Expensive, &["tap_wall_ratio"], "Material around a tapped hole thinner than the ratio of the thread's diameter (ray cast outward from the thread's major diameter along its length).", "No automatic fix: move the hole away from the edge, use a smaller thread, or add a boss."),
    c("fdm.thread_engagement", "fdm", "Thread engagement", Cheap, &["thread_engagement_ratio"], "Tapped threads shorter than the engagement rule for the part's material (1× d in steel, about 2× d in aluminium, brass and plastics).", "Sets the Hole's thread depth to the rule (and its drill depth, keeping 2 pitches below the thread); a through thread in too thin a part needs a thicker part or a nut."),
    c("fdm.drill_floor", "fdm", "Floor under blind holes", Expensive, &["wall_min"], "Blind holes whose drill point (tip included) comes closer to the far face or another cavity than the minimum wall (ray cast along the axis).", "Sets the Hole's drill depth shallower by the shortfall."),
    c("fdm.head_wall", "fdm", "Counterbore and countersink breakout", Expensive, &["wall_min"], "Counterbores, countersinks, spotfaces and counterdrills closer to an edge or another feature than the minimum wall, or breaking out (ray cast around the head).", "No automatic fix: move the hole, or pick a fastener with a smaller head."),
    c("sla.tap_wall", "sla", "Wall around tapped holes", Expensive, &["tap_wall_ratio"], "Material around a tapped hole thinner than the ratio of the thread's diameter (ray cast outward from the thread's major diameter along its length).", "No automatic fix: move the hole away from the edge, use a smaller thread, or add a boss."),
    c("sla.thread_engagement", "sla", "Thread engagement", Cheap, &["thread_engagement_ratio"], "Tapped threads shorter than the engagement rule for the part's material (1× d in steel, about 2× d in aluminium, brass and plastics).", "Sets the Hole's thread depth to the rule (and its drill depth, keeping 2 pitches below the thread); a through thread in too thin a part needs a thicker part or a nut."),
    c("sla.drill_floor", "sla", "Floor under blind holes", Expensive, &["wall_min"], "Blind holes whose drill point (tip included) comes closer to the far face or another cavity than the minimum wall (ray cast along the axis).", "Sets the Hole's drill depth shallower by the shortfall."),
    c("sla.head_wall", "sla", "Counterbore and countersink breakout", Expensive, &["wall_min"], "Counterbores, countersinks, spotfaces and counterdrills closer to an edge or another feature than the minimum wall, or breaking out (ray cast around the head).", "No automatic fix: move the hole, or pick a fastener with a smaller head."),
    c("sls.tap_wall", "sls", "Wall around tapped holes", Expensive, &["tap_wall_ratio"], "Material around a tapped hole thinner than the ratio of the thread's diameter (ray cast outward from the thread's major diameter along its length).", "No automatic fix: move the hole away from the edge, use a smaller thread, or add a boss."),
    c("sls.thread_engagement", "sls", "Thread engagement", Cheap, &["thread_engagement_ratio"], "Tapped threads shorter than the engagement rule for the part's material (1× d in steel, about 2× d in aluminium, brass and plastics).", "Sets the Hole's thread depth to the rule (and its drill depth, keeping 2 pitches below the thread); a through thread in too thin a part needs a thicker part or a nut."),
    c("sls.drill_floor", "sls", "Floor under blind holes", Expensive, &["wall_min"], "Blind holes whose drill point (tip included) comes closer to the far face or another cavity than the minimum wall (ray cast along the axis).", "Sets the Hole's drill depth shallower by the shortfall."),
    c("sls.head_wall", "sls", "Counterbore and countersink breakout", Expensive, &["wall_min"], "Counterbores, countersinks, spotfaces and counterdrills closer to an edge or another feature than the minimum wall, or breaking out (ray cast around the head).", "No automatic fix: move the hole, or pick a fastener with a smaller head."),
    c("cnc.tap_runout", "cnc_milling", "Tap runout", Cheap, &["tap_runout_pitches"], "Blind threads that end within 2 pitches of the drill depth without a thread relief (the tap's lead chamfer bottoms out).", "Sets the Hole's drill depth to the thread depth plus 2 pitches; or turn on the Hole's thread relief."),
];

pub fn check_def(id: &str) -> Option<&'static CheckDef> {
    CHECKS.iter().find(|c| c.id == id)
}

// ---------------------------------------------------------------- document context

/// The DFM profile a Component keeps (`dfm.profile`).
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
pub struct Profile {
    /// Rule-pack versions the document was checked against (process → version).
    #[serde(default)]
    pub packs: BTreeMap<String, u32>,
    /// `<process>.<rule>` or `<process>.<rule>.<material>` → value.
    #[serde(default)]
    pub overrides: BTreeMap<String, f64>,
    /// Release gate: `warn` (default once a process is declared) or `block`; `off` turns it off.
    #[serde(default)]
    pub gate: Option<String>,
    /// Moulding pull direction (as the draft analysis takes it); default +Z.
    #[serde(default)]
    pub pull: Option<Value>,
    /// Printing build direction; default +Z.
    #[serde(default)]
    pub build_direction: Option<[f64; 3]>,
    /// Milling setup directions (`+z`, `-z`, `+x`…); default `+z`, `-z`.
    #[serde(default)]
    pub access: Option<Vec<String>>,
    /// Nominal wall for rib ratios and corner radii (mm); else a Shell's, else measured.
    #[serde(default)]
    pub nominal_wall: Option<f64>,
}

/// An accepted issue: by the issue's persistent face refs, with a reason and an author.
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
pub struct Waiver {
    #[serde(default)]
    pub issue: String,
    #[serde(default)]
    pub check: String,
    #[serde(default)]
    pub part: String,
    #[serde(default)]
    pub refs: Vec<String>,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub at: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Cutter {
    pub name: String,
    pub diameter: f64,
    pub stickout: Option<f64>,
    pub tab: String,
}

/// What the document says that the checks need.
#[derive(Debug, Clone, Default, Serialize)]
pub struct DocContext {
    pub made_by: BTreeMap<String, String>,
    /// Names the Parts list gave the parts.
    pub names: BTreeMap<String, String>,
    pub materials: BTreeMap<String, String>,
    pub profile: Profile,
    pub waivers: Vec<Waiver>,
    /// End mills of the CAM tabs that machine this Component, smallest first.
    pub cutters: Vec<Cutter>,
}

pub fn doc_context(doc: &Document, tab: &str) -> DocContext {
    let mut cx = DocContext::default();
    if let Some(TabKind::PartStudio(ps)) = doc.tabs.get(tab).map(|t| &t.kind) {
        for (id, v) in ps.collections.get("parts").into_iter().flatten() {
            if let Some(p) = v
                .get("made_by")
                .and_then(Value::as_str)
                .filter(|p| PROCESSES.contains(p))
            {
                cx.made_by.insert(id.clone(), p.to_string());
            }
            if let Some(n) = v
                .get("name")
                .and_then(Value::as_str)
                .filter(|n| !n.trim().is_empty())
            {
                cx.names.insert(id.clone(), n.trim().to_string());
            }
            if let Some(m) = v
                .get("material")
                .and_then(Value::as_str)
                .filter(|m| !m.trim().is_empty())
            {
                cx.materials.insert(id.clone(), m.to_string());
            }
        }
        if let Some(d) = ps.collections.get(COLLECTION) {
            if let Some(p) = d.get(PROFILE_KEY) {
                cx.profile = serde_json::from_value(p.clone()).unwrap_or_default();
            }
            for (k, v) in d {
                if let Some(id) = k.strip_prefix(WAIVER_PREFIX) {
                    if let Ok(mut w) = serde_json::from_value::<Waiver>(v.clone()) {
                        if w.issue.is_empty() {
                            w.issue = id.to_string();
                        }
                        cx.waivers.push(w);
                    }
                }
            }
        }
    }
    for t in doc.tabs.values() {
        let TabKind::Cam(cam) = &t.kind else { continue };
        let machines = cam.collections.get("setups").is_some_and(|s| {
            s.values()
                .any(|v| v.pointer("/source/tab").and_then(Value::as_str) == Some(tab))
        });
        if !machines {
            continue;
        }
        for v in cam
            .collections
            .get("tools")
            .into_iter()
            .flatten()
            .map(|(_, v)| v)
        {
            let kind = v.get("kind").and_then(Value::as_str).unwrap_or("");
            let d = v.get("diameter").and_then(Value::as_f64).unwrap_or(0.0);
            if matches!(kind, "flat" | "bull" | "ball") && d > 0.0 {
                cx.cutters.push(Cutter {
                    name: v
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("tool")
                        .to_string(),
                    diameter: d,
                    stickout: v
                        .get("stickout")
                        .and_then(Value::as_f64)
                        .filter(|s| *s > 0.0),
                    tab: t.name.clone(),
                });
            }
        }
    }
    cx.cutters.sort_by(|a, b| a.diameter.total_cmp(&b.diameter));
    cx
}

/// Gate mode: `off` unless a part declares its process.
pub fn gate_mode(cx: &DocContext) -> &'static str {
    if cx.made_by.is_empty() {
        return "off";
    }
    match cx.profile.gate.as_deref() {
        Some("block") => "block",
        Some("off") => "off",
        _ => "warn",
    }
}

// ---------------------------------------------------------------- request

#[derive(Debug, Clone, Default, Deserialize)]
pub struct DfmRequest {
    /// Part ids or names; every solid and sheet part when empty.
    #[serde(default)]
    pub parts: Vec<String>,
    /// Run these processes on every part (a comparison when several); else each part's own.
    #[serde(default)]
    pub processes: Vec<String>,
    /// Only these check ids.
    #[serde(default)]
    pub checks: Vec<String>,
    /// `cheap` (every edit), `expensive` (idle) or `all` (default).
    #[serde(default)]
    pub tier: Option<String>,
    /// Ignore cached results (default false).
    #[serde(default)]
    pub fresh: bool,
}

// ---------------------------------------------------------------- issues

/// One issue as a check finds it, before the run adds ids, sources and waivers.
#[derive(Debug, Clone, Default)]
pub(crate) struct Found {
    pub severity: &'static str,
    pub rule: &'static str,
    pub title: String,
    pub message: String,
    pub measured: Option<f64>,
    pub limit: Option<f64>,
    pub unit: &'static str,
    /// `min`: the measured value must be at least the limit; `max`: at most.
    pub bound: &'static str,
    pub refs: Vec<String>,
    pub edges: Vec<String>,
    pub at: Option<[f64; 3]>,
    pub features: Vec<String>,
    pub fix: Option<Value>,
}

/// A stable issue id: FNV-1a of check, part and the sorted refs.
pub fn issue_id(check: &str, part: &str, refs: &[String]) -> String {
    let mut s: Vec<&str> = refs.iter().map(String::as_str).collect();
    s.sort_unstable();
    let key = format!("{check}|{part}|{}", s.join(","));
    format!("dfm-{:012x}", fnv(key.as_bytes()) & 0xffff_ffff_ffff)
}

fn fnv(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn r4(v: f64) -> f64 {
    (v * 1e4).round() / 1e4
}

fn issue_json(f: &Found, def: &CheckDef, part: &Body, name: &str, rs: &Resolved) -> Value {
    let mut refs = f.refs.clone();
    refs.extend(f.edges.iter().cloned());
    let id = issue_id(def.id, &part.id, &refs);
    let rule = rs.rule(f.rule);
    json!({
        "id": id,
        "check": def.id,
        "check_label": def.label,
        "process": def.process,
        "part": part.id,
        "part_name": name,
        "severity": f.severity,
        "title": f.title,
        "message": f.message,
        "measured": f.measured.map(r4),
        "limit": f.limit.map(r4),
        "unit": f.unit,
        "bound": f.bound,
        "faces": f.refs,
        "edges": f.edges,
        "at": f.at.map(|p| p.map(r4)),
        "features": f.features,
        "rule": f.rule,
        "rule_label": rule.label,
        "rule_pack": format!("{}@{}", rs.pack.id, rs.pack.version),
        "material": rs.material,
        "guideline": rule.guideline,
        "source": rs.source(f.rule),
        "fix": f.fix,
        "waived": false,
    })
}

fn waiver_of<'a>(issue: &Value, waivers: &'a [Waiver]) -> Option<&'a Waiver> {
    let id = issue["id"].as_str().unwrap_or("");
    let check = issue["check"].as_str().unwrap_or("");
    let part = issue["part"].as_str().unwrap_or("");
    let refs: Vec<&str> = issue["faces"]
        .as_array()
        .into_iter()
        .chain(issue["edges"].as_array())
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    waivers.iter().find(|w| {
        w.issue == id
            || (w.check == check
                && (w.part.is_empty() || w.part == part)
                && !refs.is_empty()
                && refs.iter().all(|r| w.refs.iter().any(|x| x == r)))
    })
}

// ---------------------------------------------------------------- cache

struct Cached {
    status: &'static str,
    issues: Vec<Value>,
    note: Option<String>,
}

fn cache() -> &'static Mutex<HashMap<u64, Cached>> {
    static C: std::sync::OnceLock<Mutex<HashMap<u64, Cached>>> = std::sync::OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Results cached at once at most; the cache empties when it would grow past it.
const CACHE_MAX: usize = 4096;

/// The body's shape, as far as the checks see it: face names and geometry.
fn body_hash(b: &Body, descs: &[gc_occt::FaceDescriptor]) -> u64 {
    let mut s = format!("{}|{:?}|{}", b.id, b.kind, b.faces.join(","));
    for d in descs {
        let k = |x: f64| (x * 1e4).round() as i64;
        s.push_str(&format!(
            "|{:?}:{}:{},{},{}:{}",
            d.surface,
            k(d.area),
            k(d.centroid[0]),
            k(d.centroid[1]),
            k(d.centroid[2]),
            d.radius.map(k).unwrap_or(0)
        ));
    }
    if let Some(sm) = &b.sheet {
        s.push_str(&serde_json::to_string(&sm.model.checks).unwrap_or_default());
        s.push_str(&format!("{}:{}", sm.thickness, sm.bend_radius));
    }
    fnv(s.as_bytes())
}

// ---------------------------------------------------------------- run

/// Per part: which processes run, and why.
#[derive(Debug, Clone, Serialize)]
pub struct PartPlan {
    pub id: String,
    pub name: String,
    pub kind: BodyKind,
    pub processes: Vec<String>,
    /// `request`, `made_by` or `guess`.
    pub process_source: &'static str,
    pub made_by: Option<String>,
    pub material: Option<String>,
    pub suggested: Value,
}

/// The process the part's material, kind and size suggest (shown as a suggestion only).
pub fn suggest(b: &Body, material: Option<&str>) -> (String, String) {
    if b.sheet.is_some() {
        return ("sheet_metal".into(), "modelled as sheet metal".into());
    }
    let m = material.unwrap_or("").to_lowercase();
    let metal = [
        "steel", "alumin", "brass", "copper", "titan", "bronze", "iron",
    ];
    if metal.iter().any(|k| m.contains(k)) {
        return (
            "cnc_milling".into(),
            format!(
                "{material:?} is a metal: machined",
                material = material.unwrap_or("")
            )
            .replace('"', ""),
        );
    }
    if m.contains("pla") || m.contains("petg") {
        return (
            "fdm".into(),
            format!("{} is a filament plastic", material.unwrap_or("")),
        );
    }
    if m.contains("pa12") || m.contains("nylon") {
        return (
            "sls".into(),
            format!("{} is the usual SLS powder", material.unwrap_or("")),
        );
    }
    if !m.is_empty()
        && [
            "abs",
            "polycarbonate",
            "acetal",
            "pom",
            "polyprop",
            "polyeth",
            "polysty",
        ]
        .iter()
        .any(|k| m.contains(k))
    {
        return (
            "injection_molding".into(),
            format!("{} is a moulding plastic", material.unwrap_or("")),
        );
    }
    let size = b
        .shape
        .bounding_box_fast()
        .ok()
        .flatten()
        .map(|x| x.size().into_iter().fold(0.0, f64::max))
        .unwrap_or(0.0);
    if size <= 220.0 {
        (
            "fdm".into(),
            format!("no material; {size:.0} mm fits a desktop printer"),
        )
    } else {
        (
            "cnc_milling".into(),
            format!("no material; {size:.0} mm is large for printing"),
        )
    }
}

fn selected<'a>(rg: &'a Regen, parts: &[String]) -> R<Vec<&'a Body>> {
    let all: Vec<&Body> = rg
        .bodies
        .iter()
        .filter(|b| b.kind != BodyKind::Surface)
        .collect();
    if parts.is_empty() {
        return Ok(all);
    }
    let mut out = Vec::new();
    for p in parts {
        let key = p.strip_prefix("body:").unwrap_or(p);
        let b = all
            .iter()
            .find(|b| b.id == key)
            .or_else(|| all.iter().find(|b| b.name.eq_ignore_ascii_case(key)))
            .ok_or_else(|| {
                format!(
                    "no part `{p}`; parts: {}",
                    all.iter()
                        .map(|b| format!("{} ({})", b.name, b.id))
                        .collect::<Vec<_>>()
                        .join(", ")
                )
            })?;
        if !out.iter().any(|x: &&Body| x.id == b.id) {
            out.push(*b);
        }
    }
    Ok(out)
}

pub fn plan(rg: &Regen, cx: &DocContext, req: &DfmRequest) -> R<Vec<PartPlan>> {
    for p in &req.processes {
        if !PROCESSES.contains(&p.as_str()) {
            return Err(format!(
                "unknown process `{p}`: use {}",
                PROCESSES.join(", ")
            ));
        }
    }
    for k in &req.checks {
        if check_def(k).is_none() {
            return Err(format!("unknown check `{k}`; list_dfm_checks lists them"));
        }
    }
    let bodies = selected(rg, &req.parts)?;
    Ok(bodies
        .into_iter()
        .map(|b| {
            let material = cx.materials.get(&b.id).cloned();
            let made_by = cx.made_by.get(&b.id).cloned();
            let (sp, why) = suggest(b, material.as_deref());
            let (processes, source) = if !req.processes.is_empty() {
                (req.processes.clone(), "request")
            } else if let Some(m) = &made_by {
                (vec![m.clone()], "made_by")
            } else {
                (vec![sp.clone()], "guess")
            };
            PartPlan {
                id: b.id.clone(),
                name: cx
                    .names
                    .get(&b.id)
                    .cloned()
                    .unwrap_or_else(|| b.name.clone()),
                kind: b.kind,
                processes,
                process_source: source,
                made_by,
                material,
                suggested: json!({ "process": sp, "reason": why }),
            }
        })
        .collect())
}

/// Run the checks. `emit` gets each check's row as it finishes (return
/// false to cancel); the result is the whole report.
pub fn run(
    rg: &Regen,
    doc: &Document,
    tab: &str,
    req: &DfmRequest,
    emit: &mut dyn FnMut(&Value) -> bool,
) -> R<Value> {
    let t0 = Instant::now();
    let cx = doc_context(doc, tab);
    let plans = plan(rg, &cx, req)?;
    let tier = req.tier.as_deref().unwrap_or("all");
    if !matches!(tier, "all" | "cheap" | "expensive") {
        return Err(format!("unknown tier `{tier}`: cheap, expensive or all"));
    }
    let mut first_ms: Option<f64> = None;
    let mut rows = Vec::new();
    let mut issues: Vec<Value> = Vec::new();
    let mut matrix = Vec::new();
    if !emit(&json!({ "type": "start", "parts": plans })) {
        return Err("cancelled".into());
    }
    for p in &plans {
        let b = rg
            .bodies
            .iter()
            .find(|b| b.id == p.id)
            .expect("planned body");
        let mut ctx = checks::Ctx::new(rg, doc, tab, b, &cx);
        let hash = body_hash(b, ctx.descs());
        for process in &p.processes {
            let Some(pk) = pack(process) else { continue };
            let rs = Resolved::new(pk, p.material.as_deref(), &cx.profile.overrides);
            let prof_hash = fnv(format!(
                "{process}|{}|{}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}",
                p.name,
                rs.material,
                rs.values,
                cx.profile.pull,
                cx.profile.build_direction,
                cx.profile.access,
                cx.profile.nominal_wall,
                cx.cutters
            )
            .as_bytes());
            let (mut errors, mut warnings, mut stale) = (0, 0, 0);
            for def in CHECKS.iter().filter(|c| c.process == process) {
                if !req.checks.is_empty() && !req.checks.iter().any(|k| k == def.id) {
                    continue;
                }
                let ct = Instant::now();
                let want = tier == "all" || (tier == "cheap") == (def.tier == Tier::Cheap);
                let key = fnv(format!("{hash}|{prof_hash}|{}", def.id).as_bytes());
                let hit = (!req.fresh)
                    .then(|| {
                        cache().lock().ok().and_then(|c| {
                            c.get(&key)
                                .map(|x| (x.status, x.issues.clone(), x.note.clone()))
                        })
                    })
                    .flatten();
                let (status, found, note, cached) = match hit {
                    Some((s, i, n)) => (s, i, n, true),
                    None if !want => (
                        "stale",
                        Vec::new(),
                        Some(format!(
                            "Runs when the app is idle ({}).",
                            if def.tier == Tier::Expensive {
                                "ray casting"
                            } else {
                                "cheap"
                            }
                        )),
                        false,
                    ),
                    None => {
                        let out = ctx.run(def, &rs, tier == "cheap");
                        let (status, list, note) = match out {
                            Ok(checks::Outcome::Done(list)) => {
                                (if list.is_empty() { "pass" } else { "fail" }, list, None)
                            }
                            Ok(checks::Outcome::NotApplicable(why)) => {
                                ("n/a", Vec::new(), Some(why))
                            }
                            Ok(checks::Outcome::Stale(why)) => ("stale", Vec::new(), Some(why)),
                            Err(e) => ("error", Vec::new(), Some(e)),
                        };
                        let list: Vec<Value> = list
                            .iter()
                            .map(|f| issue_json(f, def, b, &p.name, &rs))
                            .collect();
                        if status != "stale" {
                            if let Ok(mut c) = cache().lock() {
                                if c.len() >= CACHE_MAX {
                                    c.clear();
                                }
                                c.insert(
                                    key,
                                    Cached {
                                        status,
                                        issues: list.clone(),
                                        note: note.clone(),
                                    },
                                );
                            }
                        }
                        (status, list, note, false)
                    }
                };
                let mut found = found;
                for i in &mut found {
                    if let Some(w) = waiver_of(i, &cx.waivers) {
                        i["waived"] = json!(true);
                        i["waiver"] = json!({ "issue": w.issue, "reason": w.reason, "author": w.author, "at": w.at });
                    } else if i["severity"] == "error" {
                        errors += 1;
                    } else if i["severity"] == "warning" {
                        warnings += 1;
                    }
                }
                if status == "stale" {
                    stale += 1;
                }
                let open = found.iter().filter(|i| i["waived"] != true).count();
                let row = json!({
                    "type": "check",
                    "part": b.id, "part_name": p.name, "process": process, "check": def.id, "label": def.label,
                    "tier": def.tier,
                    "status": if status == "fail" && open == 0 { "pass" } else { status },
                    "count": open, "waived": found.len() - open,
                    "ms": r4(ct.elapsed().as_secs_f64() * 1000.0), "cached": cached, "note": note,
                    "issues": found,
                });
                first_ms.get_or_insert(t0.elapsed().as_secs_f64() * 1000.0);
                if !emit(&row) {
                    return Err("cancelled".into());
                }
                issues.extend(found);
                let mut row = row;
                row.as_object_mut().map(|o| o.remove("issues"));
                rows.push(row);
            }
            matrix.push(json!({
                "part": b.id, "part_name": p.name, "process": process, "label": pk.label,
                "errors": errors, "warnings": warnings, "stale": stale,
                "verdict": if errors > 0 { "fail" } else if warnings > 0 { "warn" } else if stale > 0 { "incomplete" } else { "pass" },
            }));
        }
    }
    let open = |sev: &str| {
        issues
            .iter()
            .filter(|i| i["waived"] != true && i["severity"] == sev)
            .count()
    };
    let (errors, warnings) = (open("error"), open("warning"));
    let waived = issues.iter().filter(|i| i["waived"] == true).count();
    let gate = gate_mode(&cx);
    let out = json!({
        "ok": true,
        "type": "done",
        "tab": tab,
        "tier": tier,
        "parts": plans,
        "checks": rows,
        "issues": issues,
        "matrix": matrix,
        "summary": {
            "errors": errors, "warnings": warnings, "waived": waived,
            "passed": rows.iter().filter(|r| r["status"] == "pass").count(),
            "stale": rows.iter().filter(|r| r["status"] == "stale").count(),
            "not_applicable": rows.iter().filter(|r| r["status"] == "n/a").count(),
        },
        "gate": {
            "mode": gate,
            "declared": !cx.made_by.is_empty(),
            "blocks": gate == "block" && errors > 0,
            "warns": gate != "off" && errors + warnings > 0,
        },
        "profile": cx.profile,
        "cutters": cx.cutters,
        // Features that failed to rebuild (a fix preview that breaks the model shows here).
        "rebuild_errors": rg.status.iter().filter(|(_, s)| s.status == "error").map(|(k, s)| json!({ "feature": k, "message": s.message })).collect::<Vec<_>>(),
        "timings": { "total_ms": r4(t0.elapsed().as_secs_f64() * 1000.0), "first_row_ms": first_ms.map(r4) },
    });
    Ok(out)
}

/// `list_dfm_checks`: processes, checks, packs with limits and sources, and the document's profile.
pub fn catalog(doc: Option<&Document>, tab: Option<&str>) -> Value {
    let checks: Vec<Value> = CHECKS
        .iter()
        .map(|c| json!({ "id": c.id, "process": c.process, "label": c.label, "tier": c.tier, "rules": c.rules, "description": c.description, "fix": c.fix }))
        .collect();
    let processes: Vec<Value> = PROCESSES
        .iter()
        .filter_map(|p| pack(p))
        .map(|p| json!({ "id": p.id, "label": p.label, "pack": format!("{}@{}", p.id, p.version) }))
        .collect();
    let mut out = json!({ "processes": processes, "checks": checks, "packs": packs::packs_json() });
    if let (Some(d), Some(t)) = (doc, tab) {
        let cx = doc_context(d, t);
        // "studio", not "document": MCP results carry the document they ran on under that key.
        out["studio"] = json!({ "made_by": cx.made_by, "materials": cx.materials, "profile": cx.profile, "waivers": cx.waivers, "cutters": cx.cutters, "gate": gate_mode(&cx) });
    }
    out
}

pub(crate) fn edge_name_list(b: &Body) -> Vec<String> {
    edge_names(b)
}
