//! What a toolpath request carries: the part in the WCS, the stock, the
//! tools and the operations of one setup, in order.

use crate::geom::{Bbox, P2, P3};
use crate::mesh::Mesh;
use crate::poly::{self, Loop, Region};
use crate::tool::Tool;
use crate::toolpath::Coolant;
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};

/// The part, already placed in the WCS.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct PartIn {
    #[serde(default)]
    pub positions: Vec<f64>,
    #[serde(default)]
    pub indices: Vec<u32>,
    /// Exact sections from the B-rep kernel (server), used at their levels in
    /// place of mesh slices.
    #[serde(default)]
    pub sections: Vec<SectionIn>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct SectionIn {
    pub z: f64,
    /// Each loop as flat x, y pairs.
    pub loops: Vec<Vec<f64>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StockShape {
    #[default]
    Box,
    Cylinder,
}

/// Stock in the WCS (the client turns offsets or a fixed size into this).
#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
pub struct Stock {
    pub min: P3,
    pub max: P3,
    #[serde(default)]
    pub shape: StockShape,
}

impl Stock {
    pub fn outline(&self) -> Loop {
        match self.shape {
            StockShape::Box => poly::rect([self.min[0], self.min[1]], [self.max[0], self.max[1]]),
            StockShape::Cylinder => {
                let c = [
                    (self.min[0] + self.max[0]) * 0.5,
                    (self.min[1] + self.max[1]) * 0.5,
                ];
                let r = (self.max[0] - self.min[0]).min(self.max[1] - self.min[1]) * 0.5;
                poly::circle(c, r)
            }
        }
    }
    pub fn region(&self) -> Region {
        vec![vec![self.outline()]]
    }
}

/// A fixture (vise jaw, clamp, spoilboard screw) as a box the tool must avoid.
#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
pub struct Fixture {
    pub min: P3,
    pub max: P3,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
pub struct Machine {
    /// mm/min.
    #[serde(default = "d_rapid")]
    pub rapid_rate: f64,
    /// Seconds per tool change.
    #[serde(default = "d_tc")]
    pub tool_change_time: f64,
    #[serde(default = "d_rpm")]
    pub max_rpm: f64,
}
fn d_rapid() -> f64 {
    5000.0
}
fn d_tc() -> f64 {
    15.0
}
fn d_rpm() -> f64 {
    24000.0
}
impl Default for Machine {
    fn default() -> Self {
        Self {
            rapid_rate: d_rapid(),
            tool_change_time: d_tc(),
            max_rpm: d_rpm(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OpKind {
    Facing,
    Contour,
    Pocket,
    Adaptive,
    Drill,
    Chamfer,
    Parallel,
    Waterline,
}

impl OpKind {
    pub fn label(self) -> &'static str {
        match self {
            OpKind::Facing => "Facing",
            OpKind::Contour => "2D contour",
            OpKind::Pocket => "2D pocket",
            OpKind::Adaptive => "2D adaptive clearing",
            OpKind::Drill => "Drill",
            OpKind::Chamfer => "2D chamfer",
            OpKind::Parallel => "3D parallel",
            OpKind::Waterline => "3D waterline",
        }
    }
}

/// What an operation machines. Points pick geometry by position, so a
/// selection follows the model when it changes (associativity).
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Selection {
    /// The part's outer profile (contours) or the whole stock (facing, 3D).
    Silhouette,
    /// The loop or cavity whose boundary passes nearest `point`.
    Point {
        point: P2,
        #[serde(default)]
        z: Option<f64>,
    },
    /// Every hole of this diameter (± `tolerance`); all holes when absent.
    Holes {
        #[serde(default)]
        diameter: Option<f64>,
        #[serde(default = "d_hole_tol")]
        tolerance: f64,
    },
    /// Explicit loops (flat x, y pairs).
    Loops { loops: Vec<Vec<f64>> },
}
fn d_hole_tol() -> f64 {
    0.05
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Side {
    #[default]
    Outside,
    Inside,
    On,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DrillCycle {
    #[default]
    Drill,
    Dwell,
    Peck,
    ChipBreak,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize, Serialize)]
pub struct Tabs {
    #[serde(default = "d_tab_count")]
    pub count: u32,
    #[serde(default = "d_tab_w")]
    pub width: f64,
    #[serde(default = "d_tab_h")]
    pub height: f64,
}
fn d_tab_count() -> u32 {
    4
}
fn d_tab_w() -> f64 {
    5.0
}
fn d_tab_h() -> f64 {
    1.0
}

fn yes() -> bool {
    true
}
fn d_ramp() -> f64 {
    3.0
}
fn d_tol() -> f64 {
    0.01
}

/// One operation. Fields not used by its kind are ignored; every field has a
/// default so a document entry only stores what the user changed.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Operation {
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub kind: OpKind,
    pub tool: String,
    #[serde(default)]
    pub suppressed: bool,
    #[serde(default)]
    pub rpm: f64,
    /// Cutting feed, mm/min.
    #[serde(default)]
    pub feed: f64,
    #[serde(default)]
    pub plunge_feed: f64,
    #[serde(default)]
    pub coolant: Coolant,
    /// Top of the cut (WCS Z); default: stock top.
    #[serde(default)]
    pub top: Option<f64>,
    /// Bottom of the cut (WCS Z); default depends on the operation and selection.
    #[serde(default)]
    pub bottom: Option<f64>,
    /// Added to the bottom (negative goes deeper).
    #[serde(default)]
    pub bottom_offset: f64,
    /// Maximum depth per pass; 0 = one pass.
    #[serde(default)]
    pub stepdown: f64,
    /// Radial step (pocket, facing, adaptive optimal load, 3D stepover).
    #[serde(default)]
    pub stepover: f64,
    /// Radial stock to leave.
    #[serde(default)]
    pub stock_to_leave: f64,
    /// Axial stock to leave on floors.
    #[serde(default)]
    pub floor_stock_to_leave: f64,
    #[serde(default)]
    pub geometry: Vec<Selection>,
    #[serde(default)]
    pub side: Side,
    #[serde(default = "yes")]
    pub climb: bool,
    /// Lead-in and lead-out arc radius; 0 = none.
    #[serde(default)]
    pub lead_radius: f64,
    #[serde(default)]
    pub tabs: Option<Tabs>,
    /// Finishing passes at full depth (contour), after roughing leaves `finish_stepover`.
    #[serde(default)]
    pub finish_passes: u32,
    #[serde(default)]
    pub finish_stepover: f64,
    /// Ramp angle for entries, degrees.
    #[serde(default = "d_ramp")]
    pub ramp_angle: f64,
    /// Rest machining: clear only what a tool of this diameter could not reach
    /// (0 = from the earlier operations of the setup).
    #[serde(default)]
    pub rest: bool,
    #[serde(default)]
    pub rest_diameter: f64,
    /// Adaptive: a finishing pass along the walls at each level.
    #[serde(default = "yes")]
    pub finish_walls: bool,
    #[serde(default)]
    pub cycle: DrillCycle,
    #[serde(default)]
    pub peck: f64,
    #[serde(default)]
    pub dwell: f64,
    /// Drill past the bottom of through holes by this much plus the tip.
    #[serde(default = "d_break")]
    pub break_through: f64,
    /// Spot drilling: depth for this chamfer diameter instead of the hole depth.
    #[serde(default)]
    pub spot_diameter: f64,
    /// 2D chamfer width and how far the tip goes past the chamfer.
    #[serde(default)]
    pub chamfer_width: f64,
    #[serde(default)]
    pub tip_offset: f64,
    /// 3D: raster angle (degrees), chordal tolerance, boundary margin.
    #[serde(default)]
    pub angle: f64,
    #[serde(default = "d_tol")]
    pub tolerance: f64,
    #[serde(default)]
    pub margin: Option<f64>,
    #[serde(default = "yes")]
    pub zigzag: bool,
}
fn d_break() -> f64 {
    0.5
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Job {
    pub part: PartIn,
    pub stock: Stock,
    pub tools: BTreeMap<String, Tool>,
    pub operations: Vec<Operation>,
    /// Clearance height above the stock top (rapids between features).
    #[serde(default = "d_clear")]
    pub clearance: f64,
    /// Retract height above the top of each cut.
    #[serde(default = "d_retract")]
    pub retract: f64,
    #[serde(default)]
    pub machine: Machine,
    #[serde(default)]
    pub fixtures: Vec<Fixture>,
    /// Only these operations (ids), for a dialog's live preview; earlier ones
    /// still count for rest machining.
    #[serde(default)]
    pub only: Option<Vec<String>>,
}
fn d_clear() -> f64 {
    10.0
}
fn d_retract() -> f64 {
    2.0
}

/// The part with cached sections.
pub struct Part {
    pub mesh: Mesh,
    exact: Vec<(f64, Region)>,
    cache: RefCell<HashMap<i64, Region>>,
    shadow_cache: RefCell<HashMap<i64, Region>>,
    pub bbox: Bbox,
    pub levels: Vec<(f64, f64)>,
    silhouette: RefCell<Option<Region>>,
}

impl Part {
    pub fn new(p: &PartIn) -> Self {
        let mesh = Mesh::new(&p.positions, &p.indices);
        let mut exact: Vec<(f64, Region)> = p
            .sections
            .iter()
            .map(|s| {
                let loops: Vec<Loop> = s
                    .loops
                    .iter()
                    .map(|l| l.as_chunks::<2>().0.iter().map(|c| [c[0], c[1]]).collect())
                    .collect();
                (s.z, poly::from_loops(&loops))
            })
            .collect();
        exact.sort_by(|a, b| b.0.total_cmp(&a.0));
        let bbox = mesh.bbox;
        let levels = mesh.flat_levels();
        Self {
            mesh,
            exact,
            cache: RefCell::new(HashMap::new()),
            shadow_cache: RefCell::new(HashMap::new()),
            bbox,
            levels,
            silhouette: RefCell::new(None),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.mesh.t.is_empty()
    }
    pub fn top(&self) -> f64 {
        self.bbox.max[2]
    }
    pub fn bottom(&self) -> f64 {
        self.bbox.min[2]
    }

    /// Material at `z`; levels at or outside the part clamp just inside it.
    pub fn section(&self, z: f64) -> Region {
        if self.is_empty() {
            return Vec::new();
        }
        // A tool tip at `z` meets the material just above it: at a floor's own
        // height that is the cavity, not the solid below the floor.
        let z = (z + 0.002).clamp(self.bottom() + 1e-3, self.top() - 1e-3);
        if let Some((_, r)) = self.exact.iter().find(|(ez, _)| (ez - z).abs() < 2e-3) {
            return r.clone();
        }
        let key = (z * 1e4).round() as i64;
        if let Some(r) = self.cache.borrow().get(&key) {
            return r.clone();
        }
        let r = self.mesh.section(z);
        self.cache.borrow_mut().insert(key, r.clone());
        r
    }

    /// Material at or above `z` (top-down 3-axis shadow): prevents vertical
    /// cutters from stepping underneath overhangs, cross-bores, or rear pockets.
    pub fn shadow_above(&self, z: f64) -> Region {
        if self.is_empty() {
            return Vec::new();
        }
        let z_eff = (z + 0.002).clamp(self.bottom() + 1e-3, self.top() - 1e-3);
        let key = (z_eff * 1e4).round() as i64;
        if let Some(r) = self.shadow_cache.borrow().get(&key) {
            return r.clone();
        }
        let mut r = self.section(z);
        if !self.exact.is_empty() {
            // Exact B-rep sections are sorted highest first: union every distinct
            // section above z_eff so exact curved boundaries are preserved while
            // overhanging features above z_eff are never entered.
            let mut prev_sig: Option<(usize, i64)> = None;
            for (ez, sec) in &self.exact {
                if *ez <= z_eff + 1e-4 {
                    break;
                }
                let verts: usize = sec.iter().flatten().map(Vec::len).sum();
                let area = (poly::region_area(sec) * 1e3).round() as i64;
                if prev_sig != Some((verts, area)) {
                    r = poly::union(&r, sec);
                    prev_sig = Some((verts, area));
                }
            }
        } else {
            let above = self.mesh.shadow_above(z_eff);
            r = poly::union(&r, &above);
        }
        self.shadow_cache.borrow_mut().insert(key, r.clone());
        r
    }

    pub fn silhouette(&self) -> Region {
        if let Some(s) = self.silhouette.borrow().as_ref() {
            return s.clone();
        }
        let s = self.mesh.silhouette();
        *self.silhouette.borrow_mut() = Some(s.clone());
        s
    }

    /// Height of the part surface straight below `p` (none: open to the bottom).
    pub fn floor_at(&self, p: P2) -> Option<f64> {
        let probe = Tool {
            kind: crate::tool::ToolKind::Flat,
            diameter: 0.02,
            ..crate::tool::starter_library().remove(0).1
        };
        let mut buf = Vec::new();
        self.mesh.drop_cutter(&probe, p, &mut buf)
    }

    /// Highest upward-facing surface directly under `(p, z_max)`.
    pub fn floor_below(&self, p: P2, z_max: f64) -> Option<f64> {
        self.mesh.floor_below(p, z_max)
    }
}

/// Depth levels from `top` down to `bottom` in equal steps no larger than
/// `stepdown`, with flat floors in between added so a pass lands on each.
pub fn depth_levels(top: f64, bottom: f64, stepdown: f64, floors: &[f64]) -> Vec<f64> {
    if top <= bottom + 1e-9 {
        return vec![bottom];
    }
    let depth = top - bottom;
    let n = if stepdown > 1e-6 {
        (depth / stepdown - 1e-9).ceil().max(1.0) as usize
    } else {
        1
    };
    let mut v: Vec<f64> = (1..=n).map(|i| top - depth * i as f64 / n as f64).collect();
    for &f in floors {
        if f < top - 1e-6 && f > bottom + 1e-6 && !v.iter().any(|z| (z - f).abs() < 0.05) {
            v.push(f);
        }
    }
    v.sort_by(|a, b| b.total_cmp(a));
    v
}

/// The loop of `region` (outer boundary or hole) nearest `p`, with whether it is a hole.
pub fn nearest_loop(region: &Region, p: P2) -> Option<(Loop, bool)> {
    let mut best: Option<(f64, Loop, bool)> = None;
    for s in region {
        for (k, l) in s.iter().enumerate() {
            let d = poly::loop_dist(l, p);
            if best.as_ref().is_none_or(|b| d < b.0) {
                best = Some((d, l.clone(), k > 0));
            }
        }
    }
    best.map(|(_, l, h)| (l, h))
}

/// Holes found in the part: circles in its sections, with top and bottom.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Hole {
    pub center: P2,
    pub diameter: f64,
    pub top: f64,
    /// Floor height; `None` for a through hole.
    pub floor: Option<f64>,
}

pub fn find_holes(part: &Part) -> Vec<Hole> {
    if part.is_empty() {
        return Vec::new();
    }
    let mut probes: Vec<f64> = part.levels.iter().map(|(z, _)| z - 0.02).collect();
    probes.push(part.bottom() + 0.02);
    let mut found: Vec<Hole> = Vec::new();
    for &z in &probes {
        if z <= part.bottom() || z >= part.top() {
            continue;
        }
        for s in part.section(z) {
            for h in &s[1..] {
                if let Some((c, r)) = poly::fit_circle(h, 0.01_f64.max(r_tol(h))) {
                    if let Some(e) = found.iter_mut().find(|e| {
                        crate::geom::dist(e.center, c) < 0.02 && (e.diameter - 2.0 * r).abs() < 0.02
                    }) {
                        e.top = e.top.max(z);
                    } else {
                        found.push(Hole {
                            center: c,
                            diameter: 2.0 * r,
                            top: z,
                            floor: None,
                        });
                    }
                }
            }
        }
    }
    let mut accessible: Vec<Hole> = Vec::with_capacity(found.len());
    for mut h in found {
        let seen_z = h.top;
        // Reject cavities covered by a solid roof above them (rear-side pockets or
        // internal undercut grooves that cannot be reached from +Z).
        let r_in = h.diameter * 0.5 * 0.85;
        let roof_blocked = (0..8).all(|k| {
            let a = k as f64 / 8.0 * std::f64::consts::TAU;
            let pt = [h.center[0] + r_in * a.cos(), h.center[1] + r_in * a.sin()];
            part.floor_below(pt, f64::INFINITY)
                .is_some_and(|rz| rz > seen_z + 0.1)
        });
        if roof_blocked {
            continue;
        }
        // The rim is the next flat level above the highest probe that saw it.
        h.top = part
            .levels
            .iter()
            .map(|(z, _)| *z)
            .filter(|z| *z >= seen_z - 1e-6)
            .fold(f64::INFINITY, f64::min);
        if !h.top.is_finite() {
            h.top = part.top();
        }
        // Through the centre first, strictly below `h.top` so an overhanging roof
        // above `h.top` is never mistaken for the hole's floor (negative depth).
        // A ring inside the rim finds the floor of a recess around a smaller
        // through hole (a counterbore).
        h.floor = part.floor_below(h.center, h.top).or_else(|| {
            (0..8)
                .filter_map(|k| {
                    let a = k as f64 / 8.0 * std::f64::consts::TAU;
                    part.floor_below(
                        [h.center[0] + r_in * a.cos(), h.center[1] + r_in * a.sin()],
                        h.top,
                    )
                })
                .reduce(f64::max)
        });
        if h.floor.is_some_and(|f| h.top - f <= 0.05) {
            continue;
        }
        accessible.push(h);
    }
    accessible.sort_by(|a, b| {
        a.center[0]
            .total_cmp(&b.center[0])
            .then(a.center[1].total_cmp(&b.center[1]))
    });
    accessible
}

fn r_tol(l: &Loop) -> f64 {
    // Tessellated circles sag by the mesh deflection between vertices.
    let n = l.len().max(1) as f64;
    let per = crate::poly::loop_length(l, true) / n;
    per * per / 8.0 / (crate::poly::loop_length(l, true) / std::f64::consts::TAU).max(1e-6) * 2.0
}
