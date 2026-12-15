//! Stock removal simulation on a height map (a dexel per cell, top only:
//! exact for 3-axis machining from above), with collision and gouge events,
//! playback checkpoints and the final comparison with the part.

use crate::geom::{dist3, seg_dist, P2, P3};
use crate::job::{Part, Stock, StockShape};
use crate::mesh::HeightMap;
use crate::poly;
use crate::tool::Tool;
use crate::toolpath::{linearize_moves, Move, Toolpath};
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Event {
    /// "gouge", "rapid" (a rapid through material), "holder" (holder or shank hits stock), "plunge_tip" (a flat tool plunging into solid stock).
    pub kind: String,
    pub at: P3,
    /// Index of the toolpath and of its move.
    pub toolpath: usize,
    pub step: usize,
    /// Global move index (playback position).
    pub index: usize,
}

pub struct Sim {
    pub hm: HeightMap,
    pub ops: Vec<u16>,
    pub stock_bottom: f64,
    pub stock_top: f64,
    part_hm: Option<HeightMap>,
    pub events: Vec<Event>,
    pub removed: f64,
    /// Toolpaths and their tools, and the global index of each toolpath's first move.
    paths: Vec<(Toolpath, Tool)>,
    starts: Vec<usize>,
    pub total: usize,
    /// Moves done so far (global index) and the tool position.
    pub done: usize,
    pos: Option<P3>,
    checkpoints: Vec<Checkpoint>,
    every: usize,
}

#[derive(Clone)]
struct Checkpoint {
    done: usize,
    z: Vec<f32>,
    ops: Vec<u16>,
    events: usize,
    removed: f64,
    pos: Option<P3>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Frame {
    pub done: usize,
    pub total: usize,
    pub events: Vec<Event>,
    pub removed: f64,
    pub pos: Option<P3>,
    /// Toolpath being played, and the move within it.
    pub toolpath: Option<usize>,
}

impl Sim {
    pub fn new(
        stock: &Stock,
        part: Option<&Part>,
        paths: Vec<(Toolpath, Tool)>,
        cell: f64,
    ) -> Self {
        let pad = paths.iter().map(|(_, t)| t.radius()).fold(0.0, f64::max) + 2.0;
        let min = [stock.min[0] - pad, stock.min[1] - pad];
        let max = [stock.max[0] + pad, stock.max[1] + pad];
        let mut hm = HeightMap::new(min, max, cell, f32::NEG_INFINITY);
        let outline = stock.outline();
        for j in 0..hm.ny {
            for i in 0..hm.nx {
                let c = hm.centre(i, j);
                let inside = match stock.shape {
                    StockShape::Box => {
                        c[0] >= stock.min[0]
                            && c[0] <= stock.max[0]
                            && c[1] >= stock.min[1]
                            && c[1] <= stock.max[1]
                    }
                    StockShape::Cylinder => poly::in_loop(&outline, c),
                };
                if inside {
                    hm.z[j * hm.nx + i] = stock.max[2] as f32;
                }
            }
        }
        let part_hm = part
            .filter(|p| !p.is_empty())
            .map(|p| HeightMap::of_mesh(&p.mesh, min, max, cell));
        let mut starts = Vec::with_capacity(paths.len());
        let mut total = 0;
        for (tp, _) in &paths {
            starts.push(total);
            total += tp.moves.len();
        }
        let n = hm.z.len();
        let mut s = Self {
            hm,
            ops: vec![0; n],
            stock_bottom: stock.min[2],
            stock_top: stock.max[2],
            part_hm,
            events: Vec::new(),
            removed: 0.0,
            paths,
            starts,
            total,
            done: 0,
            pos: None,
            checkpoints: Vec::new(),
            every: (total / 24).max(200),
        };
        s.checkpoints.push(s.snapshot());
        s
    }

    fn snapshot(&self) -> Checkpoint {
        Checkpoint {
            done: self.done,
            z: self.hm.z.clone(),
            ops: self.ops.clone(),
            events: self.events.len(),
            removed: self.removed,
            pos: self.pos,
        }
    }

    fn restore(&mut self, c: &Checkpoint) {
        self.done = c.done;
        self.hm.z.clone_from(&c.z);
        self.ops.clone_from(&c.ops);
        self.events.truncate(c.events);
        self.removed = c.removed;
        self.pos = c.pos;
    }

    /// Which toolpath and move a global index falls in.
    pub fn locate(&self, g: usize) -> Option<(usize, usize)> {
        if g >= self.total {
            return None;
        }
        let ti = self.starts.partition_point(|&s| s <= g).saturating_sub(1);
        Some((ti, g - self.starts[ti]))
    }

    /// Play up to (not including) global move `target`, from the nearest checkpoint when going back.
    pub fn seek(&mut self, target: usize) -> Frame {
        let target = target.min(self.total);
        if target < self.done {
            let c = self
                .checkpoints
                .iter()
                .rev()
                .find(|c| c.done <= target)
                .cloned();
            if let Some(c) = c {
                self.restore(&c);
            }
        }
        while self.done < target {
            let Some((ti, mi)) = self.locate(self.done) else {
                break;
            };
            self.step(ti, mi);
            self.done += 1;
            if self.done.is_multiple_of(self.every)
                && self.checkpoints.last().is_none_or(|c| c.done < self.done)
            {
                let snap = self.snapshot();
                self.checkpoints.push(snap);
            }
        }
        Frame {
            done: self.done,
            total: self.total,
            events: self.events.clone(),
            removed: self.removed,
            pos: self.pos,
            toolpath: self.locate(self.done.saturating_sub(1)).map(|(t, _)| t),
        }
    }

    fn step(&mut self, ti: usize, mi: usize) {
        let m: Move = self.paths[ti].0.moves[mi];
        let tool = self.paths[ti].1.clone();
        let from = self.pos;
        // Chords of convex arcs lean towards the part: keep them well inside the gouge tolerance.
        let pts = linearize_moves(std::slice::from_ref(&m), from, 0.002);
        let mut cur = from;
        for (p, _, rapid) in pts {
            if let Some(a) = cur {
                self.segment(a, p, &tool, ti, mi, rapid);
            }
            cur = Some(p);
        }
        self.pos = cur;
    }

    fn segment(&mut self, a: P3, b: P3, tool: &Tool, ti: usize, mi: usize, rapid: bool) {
        let r = tool.radius();
        let cell = self.hm.cell;
        let horizontal = (a[2] - b[2]).abs() < 1e-9;
        let lxy = (b[0] - a[0]).hypot(b[1] - a[1]);
        let (mut cut_rapid, mut gouge, mut holder) = (false, false, false);
        let mut first_hit: Option<P3> = None;
        let gtol = 0.01_f32;
        // A sloped move shorter than a cell changes height by a hair over it:
        // treat it as level at its low end (arcs and helices come as many such chords).
        let level = horizontal || lxy < 1e-9 || (lxy < cell && (a[2] - b[2]).abs() < 0.005);
        let z_lo = a[2].min(b[2]);
        // A vertical move cuts at its lowest point.
        let (pa, pb) = if lxy < 1e-9 {
            let lo = if a[2] < b[2] { a } else { b };
            (lo, lo)
        } else {
            (a, b)
        };
        let dx = [pb[0] - pa[0], pb[1] - pa[1]];
        let l2 = dx[0] * dx[0] + dx[1] * dx[1];
        // Lowest tool surface over a cell: level moves are a capsule at one
        // height; on a slope z(t) + profile(distance(t)) is convex in t (both
        // terms are), so a ternary search over the reach finds its minimum.
        let lowest = |c: P2, grow: f64| -> Option<f64> {
            if level {
                let (d, _) = seg_dist(c, [pa[0], pa[1]], [pb[0], pb[1]]);
                return tool.profile(d + grow).map(|h| z_lo + h);
            }
            let w = [c[0] - pa[0], c[1] - pa[1]];
            let tc = (w[0] * dx[0] + w[1] * dx[1]) / l2;
            let perp2 = (w[0] * w[0] + w[1] * w[1]) - tc * tc * l2;
            let reach = r - grow;
            if reach <= 0.0 || perp2 > reach * reach {
                return None;
            }
            let half = ((reach * reach - perp2).max(0.0) / l2).sqrt();
            let (mut lo, mut hi) = ((tc - half).max(0.0), (tc + half).min(1.0));
            if lo > hi {
                return None;
            }
            // Closed forms for the common tools (the minimum of a convex
            // function of the position along the move): a flat end mill's
            // lowest point is at the lower end of its reach over the cell; a
            // ball's where the slope of the move meets the slope of the sphere.
            let z_at = |t: f64| pa[2] + (pb[2] - pa[2]) * t;
            match tool.kind {
                crate::tool::ToolKind::Flat => return Some(z_at(lo).min(z_at(hi))),
                crate::tool::ToolKind::Ball => {
                    let l = l2.sqrt();
                    let m = (pb[2] - pa[2]) / l;
                    let rho = (reach * reach - perp2).max(0.0).sqrt();
                    // u: signed distance along the move from the cell's foot.
                    let u = (-m * rho / (1.0 + m * m).sqrt()).clamp((lo - tc) * l, (hi - tc) * l);
                    let t = tc + u / l;
                    let r0 = r - grow;
                    // A ball of the reach radius tangent inside the tool at its tip (the gouge test shrinks it).
                    return Some(z_at(t) + r0 - (rho * rho - u * u).max(0.0).sqrt());
                }
                _ => {}
            }
            let f = |t: f64| {
                let p = [pa[0] + dx[0] * t, pa[1] + dx[1] * t];
                let d = (c[0] - p[0]).hypot(c[1] - p[1]);
                tool.profile(d + grow)
                    .map_or(f64::INFINITY, |h| pa[2] + (pb[2] - pa[2]) * t + h)
            };
            for _ in 0..14 {
                let m1 = lo + (hi - lo) / 3.0;
                let m2 = hi - (hi - lo) / 3.0;
                if f(m1) <= f(m2) {
                    hi = m2;
                } else {
                    lo = m1;
                }
            }
            let v = f(0.5 * (lo + hi)).min(f(lo)).min(f(hi));
            v.is_finite().then_some(v)
        };
        {
            let lo = [pa[0].min(pb[0]) - r, pa[1].min(pb[1]) - r];
            let hi = [pa[0].max(pb[0]) + r, pa[1].max(pb[1]) + r];
            let (i0, j0, i1, j1) = self.span(lo, hi);
            for j in j0..j1 {
                for i in i0..i1 {
                    let c = self.hm.centre(i, j);
                    let Some(zf) = lowest(c, 0.0) else { continue };
                    let zc = zf as f32;
                    let k = j * self.hm.nx + i;
                    let cur = self.hm.z[k];
                    if zc < cur {
                        let depth = if cur.is_finite() {
                            f64::from(cur - zc.max(self.stock_bottom as f32))
                        } else {
                            0.0
                        };
                        if depth > 0.0 {
                            self.removed += depth * cell * cell;
                        }
                        if rapid && depth > 0.02 {
                            cut_rapid = true;
                            first_hit.get_or_insert([c[0], c[1], f64::from(zc)]);
                        }
                        if let Some(ph) = &self.part_hm {
                            let pz = ph.z[k];
                            // A tool rolling along a wall touches it exactly; only overlap
                            // beyond 0.01 mm sideways counts (tessellated holes sit inside the circle).
                            let deep = pz.is_finite()
                                && lowest(c, 0.01).is_some_and(|zg| (zg as f32) < pz - gtol);
                            if deep && cur > zc {
                                gouge = true;
                                first_hit.get_or_insert([c[0], c[1], f64::from(zc)]);
                            }
                        }
                        if cur > zc + 1e-4 && cur.is_finite() {
                            self.ops[k] = (ti + 1).min(u16::MAX as usize) as u16;
                        }
                        self.hm.z[k] = zc.max(self.stock_bottom as f32 - 50.0);
                    }
                }
            }
        }
        // Holder: its face sits `reach` above the tip; any stock above that within its radius is a collision.
        let hz = (a[2].min(b[2]) + tool.reach()) as f32;
        if hz < self.stock_top as f32 {
            let hr = tool.holder_radius();
            for p in [a, b] {
                let (i0, j0, i1, j1) = self.span([p[0] - hr, p[1] - hr], [p[0] + hr, p[1] + hr]);
                'outer: for j in j0..j1 {
                    for i in i0..i1 {
                        let c = self.hm.centre(i, j);
                        if (c[0] - p[0]).hypot(c[1] - p[1]) <= hr
                            && self.hm.z[j * self.hm.nx + i] > hz + 0.01
                        {
                            holder = true;
                            first_hit.get_or_insert([c[0], c[1], f64::from(hz)]);
                            break 'outer;
                        }
                    }
                }
            }
        }
        let index = self.starts[ti] + mi;
        let at = first_hit.unwrap_or(b);
        for (on, kind) in [(cut_rapid, "rapid"), (gouge, "gouge"), (holder, "holder")] {
            if on
                && !self
                    .events
                    .iter()
                    .any(|e| e.index == index && e.kind == kind)
            {
                self.events.push(Event {
                    kind: kind.into(),
                    at,
                    toolpath: ti,
                    step: mi,
                    index,
                });
            }
        }
        let _ = dist3;
    }

    fn span(&self, lo: P2, hi: P2) -> (usize, usize, usize, usize) {
        let hm = &self.hm;
        let i0 = ((lo[0] - hm.x0) / hm.cell - 0.5).floor().max(0.0) as usize;
        let j0 = ((lo[1] - hm.y0) / hm.cell - 0.5).floor().max(0.0) as usize;
        let i1 = (((hi[0] - hm.x0) / hm.cell + 0.5).ceil().max(0.0) as usize).min(hm.nx);
        let j1 = (((hi[1] - hm.y0) / hm.cell + 0.5).ceil().max(0.0) as usize).min(hm.ny);
        (i0, j0, i1.max(i0), j1.max(j0))
    }

    /// Time (s) at the start of global move `g`, from the toolpaths' feeds.
    pub fn time_at(&self, g: usize, rapid_rate: f64) -> f64 {
        let mut t = 0.0;
        for (ti, (tp, _)) in self.paths.iter().enumerate() {
            let s = self.starts[ti];
            if g <= s {
                break;
            }
            let n = (g - s).min(tp.moves.len());
            t += crate::toolpath::stats(&tp.moves[..n], None, rapid_rate).time;
        }
        t
    }
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct Deviation {
    /// Cells compared (inside the part's outline, away from vertical walls).
    pub cells: usize,
    /// Material left above the part surface (mm), max and mean.
    pub max_excess: f64,
    pub mean_excess: f64,
    /// Cut below the part surface (mm, positive).
    pub max_gouge: f64,
    /// Cells off by more than the tolerance either way.
    pub out_of_tolerance: usize,
    pub tolerance: f64,
    /// Walls: distance from the simulated wall to the part's wall at each
    /// checked height (mm), max and mean, sampled on boundary cells.
    pub wall_max: f64,
    pub wall_mean: f64,
    pub wall_samples: usize,
    pub wall_levels: Vec<f64>,
    pub cell: f64,
}

/// Compare the simulated stock with the part: floors and tops from the
/// height maps, walls from sections at mid-heights between flat levels.
pub fn deviation(sim: &Sim, part: &Part, tol: f64) -> Deviation {
    let hm = &sim.hm;
    let mut d = Deviation {
        tolerance: tol,
        cell: hm.cell,
        ..Default::default()
    };
    let Some(ph) = &sim.part_hm else { return d };
    let sil = part.silhouette();
    let outline: poly::Region = sil.iter().map(|s| vec![s[0].clone()]).collect();
    let nx = hm.nx;
    let mut sum = 0.0;
    for j in 1..hm.ny.saturating_sub(1) {
        for i in 1..nx.saturating_sub(1) {
            let c = hm.centre(i, j);
            if !poly::contains(&outline, c) {
                continue;
            }
            let k = j * nx + i;
            let expected = if ph.z[k].is_finite() {
                f64::from(ph.z[k])
            } else {
                sim.stock_bottom
            };
            // Skip cells next to a vertical wall: a cell's centre decides which side it is on.
            let mut steep = false;
            for (di, dj) in [
                (-1i64, 0i64),
                (1, 0),
                (0, -1),
                (0, 1),
                (-1, -1),
                (1, 1),
                (-1, 1),
                (1, -1),
            ] {
                let kk = (j as i64 + dj) as usize * nx + (i as i64 + di) as usize;
                let e2 = if ph.z[kk].is_finite() {
                    f64::from(ph.z[kk])
                } else {
                    sim.stock_bottom
                };
                if (e2 - expected).abs() > hm.cell * 2.0 + 0.05 {
                    steep = true;
                    break;
                }
            }
            if steep {
                continue;
            }
            let got = f64::from(hm.z[k]).max(sim.stock_bottom);
            let dev = got - expected;
            d.cells += 1;
            if dev > 0.0 {
                d.max_excess = d.max_excess.max(dev);
                sum += dev;
            } else {
                d.max_gouge = d.max_gouge.max(-dev);
            }
            if dev.abs() > tol {
                d.out_of_tolerance += 1;
            }
        }
    }
    d.mean_excess = if d.cells > 0 {
        sum / d.cells as f64
    } else {
        0.0
    };
    // Walls: between consecutive flat levels (and the bottom), halfway up.
    let mut zs: Vec<f64> = part.levels.iter().map(|(z, _)| *z).collect();
    zs.push(part.bottom());
    zs.sort_by(f64::total_cmp);
    zs.dedup_by(|a, b| (*a - *b).abs() < 0.05);
    let mut wall_sum = 0.0;
    for w in zs.windows(2) {
        let z = (w[0] + w[1]) * 0.5;
        if w[1] - w[0] < 0.2 {
            continue;
        }
        let sec = part.section(z);
        if sec.is_empty() {
            continue;
        }
        d.wall_levels.push(z);
        let solid = |k: usize| f64::from(hm.z[k]) > z;
        for j in 1..hm.ny.saturating_sub(1) {
            for i in 1..nx.saturating_sub(1) {
                let k = j * nx + i;
                if !solid(k) {
                    continue;
                }
                let edge = [k - 1, k + 1, k - nx, k + nx].iter().any(|&kk| !solid(kk));
                if !edge {
                    continue;
                }
                let c = hm.centre(i, j);
                if !poly::contains(&outline, c) {
                    continue;
                }
                // A boundary cell's centre is within half a cell of the true edge.
                let dist = (poly::boundary_dist(&sec, c) - hm.cell * 0.5).max(0.0);
                d.wall_max = d.wall_max.max(dist);
                wall_sum += dist;
                d.wall_samples += 1;
            }
        }
    }
    d.wall_mean = if d.wall_samples > 0 {
        wall_sum / d.wall_samples as f64
    } else {
        0.0
    };
    d
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::job::{PartIn, StockShape};
    use crate::tool::Tool;
    use crate::toolpath::{Coolant, Cycle, CycleKind, Move, MoveKind, Stats, Toolpath};

    #[test]
    fn drill_cycle_rapid_traverse_and_r_plunge_detect_stock_collisions() {
        let stock = Stock {
            min: [-10.0, -10.0, -10.0],
            max: [30.0, 10.0, 0.0],
            shape: StockShape::Box,
        };
        let part = Part::new(&PartIn {
            positions: Vec::new(),
            indices: Vec::new(),
            sections: Vec::new(),
        });
        let tool: Tool = serde_json::from_value(serde_json::json!({
            "name": "Drill 4",
            "number": 1,
            "kind": "drill",
            "diameter": 4.0,
            "tip_angle": 118.0,
        }))
        .unwrap();
        // Start at (0, 0, 5), then canned drill cycle rapids horizontally to (20, 0)
        // and rapid-plunges to R=-3 inside stock: Sim must flag a "rapid" collision!
        let tp = Toolpath {
            op: "d1".into(),
            tool: "d".into(),
            tool_number: 1,
            rpm: 2000.0,
            coolant: Coolant::Off,
            moves: vec![
                Move {
                    kind: MoveKind::Rapid,
                    to: [0.0, 0.0, 5.0],
                    feed: 0.0,
                    arc: None,
                    cycle: None,
                },
                Move {
                    kind: MoveKind::Drill,
                    to: [20.0, 0.0, -8.0],
                    feed: 100.0,
                    arc: None,
                    cycle: Some(Cycle {
                        kind: CycleKind::Drill,
                        retract: -3.0, // R-plane buried in stock!
                        clearance: 5.0,
                        peck: 0.0,
                        dwell: 0.0,
                    }),
                },
            ],
            stats: Stats::default(),
            warnings: Vec::new(),
            ms: 0.0,
        };
        let mut sim = Sim::new(&stock, Some(&part), vec![(tp, tool)], 0.5);
        let frame = sim.seek(sim.total);
        assert!(
            frame.events.iter().any(|e| e.kind == "rapid"),
            "expected rapid collision on clearance->R plunge into stock: {:?}",
            frame.events
        );
    }
}
