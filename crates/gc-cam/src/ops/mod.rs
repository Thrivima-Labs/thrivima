//! Toolpath strategies. Each takes a [`Ctx`] and returns moves; the job
//! runner adds linking to the clearance plane, checks and statistics.

pub mod adaptive;
pub mod chamfer;
pub mod contour;
pub mod drill;
pub mod facing;
pub mod pocket;
pub mod surface;

use crate::geom::{dist, P2};
use crate::job::{Job, Operation, Part, Selection};
use crate::poly::{self, Region, Shape};
use crate::tool::Tool;
use crate::toolpath::{Builder, Warning};

pub struct Ctx<'a> {
    pub job: &'a Job,
    pub part: &'a Part,
    pub op: &'a Operation,
    pub tool: &'a Tool,
    pub stock_top: f64,
    pub clearance_z: f64,
    /// Radii of the clearing tools that ran before this operation in the setup.
    pub prev_radii: Vec<f64>,
    pub warnings: Vec<Warning>,
}

impl Ctx<'_> {
    pub fn r(&self) -> f64 {
        self.tool.radius()
    }
    pub fn feed(&self) -> f64 {
        if self.op.feed > 0.0 {
            self.op.feed
        } else {
            1000.0
        }
    }
    pub fn plunge_feed(&self) -> f64 {
        if self.op.plunge_feed > 0.0 {
            self.op.plunge_feed
        } else {
            (self.feed() * 0.35).max(1.0)
        }
    }
    pub fn top(&self) -> f64 {
        self.op.top.unwrap_or(self.stock_top)
    }
    pub fn builder(&self) -> Builder {
        Builder::new(
            self.clearance_z,
            self.top() + self.job.retract,
            self.feed(),
            self.plunge_feed(),
        )
    }
    pub fn warn(&mut self, code: &str, message: impl Into<String>) {
        self.warnings.push(Warning {
            code: code.into(),
            message: message.into(),
            at: None,
        });
    }
    pub fn stock_region(&self) -> Region {
        self.job.stock.region()
    }

    /// Radial stock to leave, never negative beyond what keeps the tool in.
    pub fn leave(&self) -> f64 {
        self.op.stock_to_leave
    }

    /// The diameter rest machining starts from.
    pub fn rest_radius(&self) -> Option<f64> {
        if !self.op.rest {
            return None;
        }
        if self.op.rest_diameter > 0.0 {
            return Some(self.op.rest_diameter * 0.5);
        }
        self.prev_radii
            .iter()
            .copied()
            .filter(|r| *r > self.r() + 1e-6)
            .fold(None, |a: Option<f64>, b| Some(a.map_or(b, |a| a.min(b))))
    }

    /// Air around the material at or above `z` within reach of the stock
    /// (cavities and the open area around the part), respecting 3-axis
    /// overhangs so a vertical cutter never steps underneath solid material.
    pub fn air(&self, z: f64) -> Region {
        let bound = poly::offset(&self.stock_region(), 2.0 * self.r() + 2.0);
        poly::difference(&bound, &self.part.shadow_above(z))
    }

    /// The cavity (pocket) picked by `p` at `z`: the air shape containing it,
    /// or the one whose boundary passes nearest.
    pub fn cavity(&self, z: f64, p: P2) -> Option<Shape> {
        let air = self.air(z);
        if let Some(s) = air.iter().find(|s| poly::shape_contains(s, p)) {
            return Some(s.clone());
        }
        air.iter()
            .min_by(|a, b| {
                let da = a
                    .iter()
                    .map(|l| poly::loop_dist(l, p))
                    .fold(f64::INFINITY, f64::min);
                let db = b
                    .iter()
                    .map(|l| poly::loop_dist(l, p))
                    .fold(f64::INFINITY, f64::min);
                da.total_cmp(&db)
            })
            .cloned()
    }

    /// Where the floor of a cavity is: the part surface under a point inside
    /// it, or below the part (through) when nothing is under it.
    pub fn cavity_floor(&self, s: &Shape) -> f64 {
        match interior_point(s).and_then(|p| self.part.floor_at(p)) {
            Some(z) if z > self.part.bottom() + 1e-6 => z,
            _ => self.part.bottom() - self.op.break_through,
        }
    }

    /// Bottom of the cut from the operation, else `default`.
    pub fn bottom_or(&self, default: f64) -> f64 {
        self.op.bottom.unwrap_or(default) + self.op.bottom_offset + self.op.floor_stock_to_leave
    }

    /// The 2D selections as points (or None for "silhouette").
    pub fn picks(&self) -> Vec<Option<P2>> {
        let v: Vec<Option<P2>> = self
            .op
            .geometry
            .iter()
            .filter_map(|s| match s {
                Selection::Point { point, .. } => Some(Some(*point)),
                Selection::Silhouette => Some(None),
                _ => None,
            })
            .collect();
        if v.is_empty() {
            vec![None]
        } else {
            v
        }
    }

    pub fn explicit_loops(&self) -> Vec<crate::poly::Loop> {
        self.op
            .geometry
            .iter()
            .filter_map(|s| match s {
                Selection::Loops { loops } => Some(
                    loops
                        .iter()
                        .map(|l| {
                            l.as_chunks::<2>()
                                .0
                                .iter()
                                .map(|c| [c[0], c[1]])
                                .collect::<Vec<P2>>()
                        })
                        .collect::<Vec<_>>(),
                ),
                _ => None,
            })
            .flatten()
            .collect()
    }
}

/// A point safely inside a shape (for floor probes and entry points).
pub fn interior_point(s: &Shape) -> Option<P2> {
    for d in [2.0, 0.5, 0.1, 0.02] {
        let inner = poly::offset(&vec![s.clone()], -d);
        if let Some(first) = inner.first().and_then(|sh| sh.first()) {
            // The area centroid of the offset outer loop when it is inside, else a vertex.
            let c = centroid(first);
            if poly::shape_contains(&inner[0], c) {
                return Some(c);
            }
            return first.first().copied();
        }
    }
    None
}

pub fn centroid(l: &[P2]) -> P2 {
    let a = poly::signed_area(l);
    if a.abs() < 1e-12 {
        return l.first().copied().unwrap_or([0.0, 0.0]);
    }
    let n = l.len();
    let (mut cx, mut cy) = (0.0, 0.0);
    for i in 0..n {
        let (p, q) = (l[i], l[(i + 1) % n]);
        let c = crate::geom::cross(p, q);
        cx += (p[0] + q[0]) * c;
        cy += (p[1] + q[1]) * c;
    }
    [cx / (6.0 * a), cy / (6.0 * a)]
}

/// Order loops nearest-neighbour from `from`, rotating each closed loop to
/// start at its vertex nearest the previous end.
pub fn order_loops(mut loops: Vec<Vec<P2>>, from: P2) -> Vec<Vec<P2>> {
    let mut out = Vec::new();
    let mut cur = from;
    while !loops.is_empty() {
        let (i, _) = loops
            .iter()
            .enumerate()
            .map(|(i, l)| {
                (
                    i,
                    l.iter()
                        .map(|p| dist(*p, cur))
                        .fold(f64::INFINITY, f64::min),
                )
            })
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .unwrap_or((0, 0.0));
        let l = poly::start_near(&loops.swap_remove(i), cur);
        cur = l[0];
        out.push(l);
    }
    out
}

/// Pieces of a polyline inside `r` (sampled every `step`).
pub fn clip_polyline(pts: &[P2], r: &Region, step: f64) -> Vec<Vec<P2>> {
    let mut out: Vec<Vec<P2>> = Vec::new();
    let mut cur: Vec<P2> = Vec::new();
    for w in pts.windows(2) {
        let n = ((dist(w[0], w[1]) / step).ceil() as usize).max(1);
        for k in 0..n {
            let a = crate::geom::lerp(w[0], w[1], k as f64 / n as f64);
            let b = crate::geom::lerp(w[0], w[1], (k + 1) as f64 / n as f64);
            let mid = crate::geom::lerp(a, b, 0.5);
            if poly::contains(r, mid) {
                if cur.is_empty() {
                    cur.push(a);
                }
                cur.push(b);
            } else if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}
