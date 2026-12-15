//! Toolpaths: moves in the WCS, linking, arc fitting and statistics.

use crate::geom::{dist, dist3, sub, P2, P3};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MoveKind {
    Rapid,
    /// Feed move that enters material vertically or along a ramp or helix.
    Plunge,
    LeadIn,
    LeadOut,
    Cut,
    /// Feed move through cleared space between passes (tool stays down).
    Link,
    /// A canned drilling cycle at one hole (`to` is the hole bottom).
    Drill,
}

/// Arc in the XY plane from the previous position to `to` (a helix when Z changes).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Arc {
    pub center: P2,
    pub cw: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CycleKind {
    /// G81: feed to depth, rapid out.
    Drill,
    /// G82: as drill with a dwell at the bottom.
    Dwell,
    /// G83: full retract between pecks.
    Peck,
    /// G73: short retract between pecks.
    ChipBreak,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Cycle {
    pub kind: CycleKind,
    /// R plane: where the feed starts and where the tool returns between holes.
    pub retract: f64,
    /// Clearance plane the cycle leaves from (G98 initial level).
    pub clearance: f64,
    #[serde(default)]
    pub peck: f64,
    /// Seconds.
    #[serde(default)]
    pub dwell: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Move {
    pub kind: MoveKind,
    pub to: P3,
    /// mm/min; 0 for rapids.
    #[serde(default)]
    pub feed: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arc: Option<Arc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cycle: Option<Cycle>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Coolant {
    #[default]
    Off,
    Flood,
    Mist,
    Air,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Stats {
    pub cut_length: f64,
    pub rapid_length: f64,
    /// Seconds, at the programmed feeds and the machine's rapid rate.
    pub time: f64,
    pub moves: usize,
    pub min_z: f64,
    pub max_z: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Warning {
    /// "gouge", "collision", "holder", "rapid", "tool_length", "stepdown", "empty", "geometry".
    pub code: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<P3>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Toolpath {
    pub op: String,
    pub tool: String,
    pub tool_number: u32,
    pub rpm: f64,
    pub coolant: Coolant,
    pub moves: Vec<Move>,
    pub warnings: Vec<Warning>,
    pub stats: Stats,
    /// Milliseconds spent generating.
    #[serde(default)]
    pub ms: f64,
}

/// Builds the move list of one operation and keeps track of the tool position.
pub struct Builder {
    pub moves: Vec<Move>,
    pub pos: Option<P3>,
    /// Rapids between features travel at this height.
    pub clearance: f64,
    /// Height the tool retracts to between passes of one feature.
    pub retract: f64,
    pub feed: f64,
    pub plunge_feed: f64,
}

impl Builder {
    pub fn new(clearance: f64, retract: f64, feed: f64, plunge_feed: f64) -> Self {
        Self {
            moves: Vec::new(),
            pos: None,
            clearance,
            retract: retract.min(clearance),
            feed,
            plunge_feed,
        }
    }

    pub fn push(&mut self, kind: MoveKind, to: P3, feed: f64) {
        if let Some(p) = self.pos {
            if dist3(p, to) < 1e-6 {
                return;
            }
        }
        self.moves.push(Move {
            kind,
            to,
            feed,
            arc: None,
            cycle: None,
        });
        self.pos = Some(to);
    }

    pub fn arc(&mut self, kind: MoveKind, to: P3, center: P2, cw: bool, feed: f64) {
        self.moves.push(Move {
            kind,
            to,
            feed,
            arc: Some(Arc { center, cw }),
            cycle: None,
        });
        self.pos = Some(to);
    }

    pub fn rapid(&mut self, to: P3) {
        self.push(MoveKind::Rapid, to, 0.0);
    }

    /// Up to the clearance height, across, and down to `retract` above `to`.
    /// When `stay_low` the tool only goes up to the retract plane.
    pub fn travel_to(&mut self, to: P2, stay_low: bool) {
        let up = if stay_low {
            self.retract
        } else {
            self.clearance
        };
        match self.pos {
            None => {
                self.rapid([to[0], to[1], self.clearance]);
            }
            Some(p) => {
                if dist(crate::geom::xy(p), to) < 1e-6 && p[2] >= self.retract - 1e-9 {
                    return;
                }
                if p[2] < up {
                    self.rapid([p[0], p[1], up]);
                }
                self.rapid([to[0], to[1], up.max(p[2].min(self.clearance))]);
            }
        }
        if let Some(p) = self.pos {
            if p[2] > self.retract {
                self.rapid([to[0], to[1], self.retract]);
            }
        }
    }

    pub fn retract_full(&mut self) {
        if let Some(p) = self.pos {
            if p[2] < self.clearance {
                self.rapid([p[0], p[1], self.clearance]);
            }
        }
    }

    pub fn plunge(&mut self, z: f64) {
        if let Some(p) = self.pos {
            self.push(MoveKind::Plunge, [p[0], p[1], z], self.plunge_feed);
        }
    }

    /// Helical entry down to `z` on a circle of `radius` around `center`,
    /// at most `angle` degrees steep, ending at the circle's +X point.
    pub fn helix(&mut self, center: P2, radius: f64, z_top: f64, z: f64, angle_deg: f64) {
        let start = [center[0] + radius, center[1]];
        self.travel_to(start, false);
        self.push(
            MoveKind::Plunge,
            [start[0], start[1], z_top],
            self.plunge_feed,
        );
        let circ = std::f64::consts::TAU * radius;
        let drop_per_turn = (circ * angle_deg.to_radians().tan()).max(0.05);
        let mut zc = z_top;
        let opp = [center[0] - radius, center[1]];
        while zc > z + 1e-9 {
            let z_half = (zc - drop_per_turn * 0.5).max(z);
            self.arc(
                MoveKind::Plunge,
                [opp[0], opp[1], z_half],
                center,
                false,
                self.plunge_feed,
            );
            let z_full = (zc - drop_per_turn).max(z);
            self.arc(
                MoveKind::Plunge,
                [start[0], start[1], z_full],
                center,
                false,
                self.plunge_feed,
            );
            zc = z_full;
        }
        // One flat turn so the bottom is level.
        self.arc(MoveKind::Cut, [opp[0], opp[1], z], center, false, self.feed);
        self.arc(
            MoveKind::Cut,
            [start[0], start[1], z],
            center,
            false,
            self.feed,
        );
    }

    /// Ramp down to `z` zig-zagging along the first part of `path` (a closed
    /// loop starting at the current XY), no steeper than `angle_deg`.
    pub fn ramp_along(&mut self, path: &[P2], z_top: f64, z: f64, angle_deg: f64) {
        let Some(p) = self.pos else { return };
        if path.len() < 2 {
            self.plunge(z);
            return;
        }
        self.push(
            MoveKind::Plunge,
            [p[0], p[1], z_top.min(p[2])],
            self.plunge_feed,
        );
        let slope = angle_deg.to_radians().tan().max(1e-3);
        let mut zc = z_top.min(p[2]);
        let n = path.len();
        let mut i = 0usize;
        let mut guard = 0;
        while zc > z + 1e-9 && guard < 100_000 {
            guard += 1;
            let a = path[i % n];
            let b = path[(i + 1) % n];
            let l = dist(a, b);
            let zn = (zc - l * slope).max(z);
            self.push(MoveKind::Plunge, [b[0], b[1], zn], self.plunge_feed);
            zc = zn;
            i += 1;
        }
        // Return along the ramp at depth so the start point is cut level.
        let back = i % n;
        for k in (0..back).rev() {
            let q = path[k];
            self.push(MoveKind::Cut, [q[0], q[1], z], self.feed);
        }
    }

    /// Cut a closed loop at height `z` starting from its first vertex (the
    /// tool must already be there), arc-fitted.
    pub fn cut_loop(&mut self, l: &[P2], z: f64, kind: MoveKind) {
        let mut pts: Vec<P2> = l.to_vec();
        if let Some(f) = l.first() {
            pts.push(*f);
        }
        self.cut_polyline(&pts, z, kind);
    }

    pub fn cut_polyline(&mut self, pts: &[P2], z: f64, kind: MoveKind) {
        if pts.is_empty() {
            return;
        }
        for seg in fit_arcs(pts, ARC_FIT_TOL) {
            match seg {
                Seg::Line(p) => self.push(kind, [p[0], p[1], z], self.feed),
                Seg::Arc { to, center, cw } => {
                    self.arc(kind, [to[0], to[1], z], center, cw, self.feed)
                }
            }
        }
    }

    pub fn finish(self) -> Vec<Move> {
        self.moves
    }
}

/// Flatten `moves` (including arcs and canned cycles) into `(endpoint, move_index, rapid)`
/// segments; `rapid` is true for rapid moves and the rapid positioning/plunge/re-entry/retract
/// legs of canned drilling cycles.
pub fn linearize_moves(moves: &[Move], start: Option<P3>, tol: f64) -> Vec<(P3, usize, bool)> {
    let mut out = Vec::with_capacity(moves.len() * 2);
    let mut cur = start;
    for (i, m) in moves.iter().enumerate() {
        let rapid = m.kind == MoveKind::Rapid;
        let from = match cur {
            Some(p) => p,
            None => {
                out.push((m.to, i, rapid));
                cur = Some(m.to);
                continue;
            }
        };
        if let Some(c) = m.cycle {
            for (p, r) in expand_cycle_moves(from, m.to, &c) {
                out.push((p, i, r));
            }
            cur = Some([m.to[0], m.to[1], c.clearance]);
            continue;
        }
        if let Some(a) = m.arc {
            for p in arc_points(from, m.to, a.center, a.cw, tol) {
                out.push((p, i, rapid));
            }
        } else {
            out.push((m.to, i, rapid));
        }
        cur = Some(m.to);
    }
    out
}

/// Flatten `moves` (including arcs and canned cycles) into `(endpoint, move_index)` segments.
pub fn linearize(moves: &[Move], start: Option<P3>, tol: f64) -> Vec<(P3, usize)> {
    linearize_moves(moves, start, tol)
        .into_iter()
        .map(|(p, i, _)| (p, i))
        .collect()
}

/// Positions of a drilling cycle with explicit `rapid` flags: rapid for XY
/// traverse, clearance→R plunge, G83 rapid re-entry, and retracts; feed only
/// for cutting strokes.
pub fn expand_cycle_moves(from: P3, bottom: P3, c: &Cycle) -> Vec<(P3, bool)> {
    let (x, y) = (bottom[0], bottom[1]);
    let mut v = vec![
        ([x, y, from[2].max(c.retract)], true),
        ([x, y, c.retract], true),
    ];
    let z_end = bottom[2];
    match c.kind {
        CycleKind::Drill | CycleKind::Dwell => v.push(([x, y, z_end], false)),
        CycleKind::Peck | CycleKind::ChipBreak => {
            let q = if c.peck > 0.0 {
                c.peck
            } else {
                (c.retract - z_end).max(0.01)
            };
            let mut z = c.retract;
            while z > z_end + 1e-9 {
                let zn = (z - q).max(z_end);
                v.push(([x, y, zn], false));
                if zn > z_end + 1e-9 {
                    if c.kind == CycleKind::Peck {
                        v.push(([x, y, c.retract], true));
                        v.push(([x, y, zn + 0.5_f64.min(q * 0.25)], true));
                    } else {
                        v.push(([x, y, zn + 0.2_f64.min(q * 0.2)], true));
                    }
                }
                z = zn;
            }
        }
    }
    v.push(([x, y, c.clearance], true));
    v
}

/// Positions of a drilling cycle, from `from` (above the hole) to its end at the clearance plane.
pub fn expand_cycle(from: P3, bottom: P3, c: &Cycle) -> Vec<P3> {
    expand_cycle_moves(from, bottom, c)
        .into_iter()
        .map(|(p, _)| p)
        .collect()
}

pub fn arc_points(from: P3, to: P3, center: P2, cw: bool, tol: f64) -> Vec<P3> {
    let r0 = dist([from[0], from[1]], center);
    let a0 = (from[1] - center[1]).atan2(from[0] - center[0]);
    let a1 = (to[1] - center[1]).atan2(to[0] - center[0]);
    let sweep = arc_sweep(a0, a1, cw, dist([from[0], from[1]], [to[0], to[1]]) < 1e-9);
    let r1 = dist([to[0], to[1]], center);
    let r = r0.max(r1).max(1e-6);
    let step = 2.0 * (1.0 - tol.min(r) / r).clamp(-1.0, 1.0).acos();
    let n = ((sweep.abs() / step.max(1e-3)).ceil() as usize).clamp(1, 4096);
    (1..=n)
        .map(|k| {
            let t = k as f64 / n as f64;
            let a = a0 + sweep * t;
            let rr = r0 + (r1 - r0) * t;
            [
                center[0] + rr * a.cos(),
                center[1] + rr * a.sin(),
                from[2] + (to[2] - from[2]) * t,
            ]
        })
        .collect()
}

/// Signed sweep from angle `a0` to `a1`; a full circle when the ends meet.
pub fn arc_sweep(a0: f64, a1: f64, cw: bool, full: bool) -> f64 {
    use std::f64::consts::TAU;
    let mut s = a1 - a0;
    if cw {
        while s >= -1e-12 {
            s -= TAU;
        }
        while s < -TAU {
            s += TAU;
        }
        if full || s.abs() < 1e-9 {
            s = -TAU;
        }
    } else {
        while s <= 1e-12 {
            s += TAU;
        }
        while s > TAU {
            s -= TAU;
        }
        if full || s.abs() < 1e-9 {
            s = TAU;
        }
    }
    s
}

pub const ARC_FIT_TOL: f64 = 0.003;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Seg {
    Line(P2),
    Arc { to: P2, center: P2, cw: bool },
}

fn circle3(a: P2, b: P2, c: P2) -> Option<(P2, f64)> {
    let d = 2.0 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
    if d.abs() < 1e-12 {
        return None;
    }
    let a2 = a[0] * a[0] + a[1] * a[1];
    let b2 = b[0] * b[0] + b[1] * b[1];
    let c2 = c[0] * c[0] + c[1] * c[1];
    let ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
    let uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
    let center = [ux, uy];
    Some((center, dist(center, a)))
}

/// Replace runs of short segments that lie on a circle by arcs (G2/G3 in the
/// post). Polygon offsets give polylines; machines cut true arcs smoother
/// and with far fewer blocks. `pts[0]` is the current position.
pub fn fit_arcs(pts: &[P2], tol: f64) -> Vec<Seg> {
    let n = pts.len();
    let mut out = Vec::new();
    let mut i = 0;
    while i + 1 < n {
        // Greedy: the longest run i..=j whose points all fit one circle.
        let mut best: Option<(usize, P2, f64, bool)> = None;
        let mut j = i + 4;
        while j < n {
            let mid = (i + j) / 2;
            let Some((c, r)) = circle3(pts[i], pts[mid], pts[j]) else {
                break;
            };
            if !(0.05..=5000.0).contains(&r) {
                break;
            }
            let cw = crate::geom::cross(sub(pts[mid], pts[i]), sub(pts[j], pts[mid])) < 0.0;
            let mut ok = true;
            let mut prev_cross_sign = 0.0;
            for k in i..j {
                let (p, q) = (pts[k], pts[k + 1]);
                // Vertices on the circle, chord midpoints within the sagitta tolerance,
                // segments short relative to the radius and turning the same way.
                if (dist(q, c) - r).abs() > tol || dist(p, q) > r * 0.8 {
                    ok = false;
                    break;
                }
                let m = [(p[0] + q[0]) * 0.5, (p[1] + q[1]) * 0.5];
                if r - dist(m, c) > tol * 2.0 {
                    ok = false;
                    break;
                }
                let s = crate::geom::cross(sub(p, c), sub(q, c));
                if prev_cross_sign != 0.0 && s * prev_cross_sign <= 0.0 {
                    ok = false;
                    break;
                }
                prev_cross_sign = s;
            }
            if !ok {
                break;
            }
            best = Some((j, c, r, cw));
            j += 1;
        }
        match best {
            Some((j, c, _r, cw)) => {
                out.push(Seg::Arc {
                    to: pts[j],
                    center: c,
                    cw,
                });
                i = j;
            }
            None => {
                // A short tail of the previous arc's circle continues that arc.
                let q = pts[i + 1];
                if let Some(Seg::Arc { to, center, cw }) = out.last_mut() {
                    let r = dist(*to, *center);
                    let turn = crate::geom::cross(sub(*to, *center), sub(q, *center));
                    let same_way = if *cw { turn < 0.0 } else { turn > 0.0 };
                    if (dist(q, *center) - r).abs() <= tol
                        && dist(*to, q) <= r * 0.8
                        && same_way
                        && dist(q, pts[i]) > 1e-9
                    {
                        *to = q;
                        i += 1;
                        continue;
                    }
                }
                out.push(Seg::Line(q));
                i += 1;
            }
        }
    }
    out
}

/// Lengths and time of a move list. `rapid_rate` in mm/min.
pub fn stats(moves: &[Move], start: Option<P3>, rapid_rate: f64) -> Stats {
    let mut s = Stats {
        min_z: f64::INFINITY,
        max_z: f64::NEG_INFINITY,
        moves: moves.len(),
        ..Default::default()
    };
    let pts = linearize_moves(moves, start, 0.01);
    let mut prev = start;
    for (p, i, rapid) in pts {
        s.min_z = s.min_z.min(p[2]);
        s.max_z = s.max_z.max(p[2]);
        if let Some(q) = prev {
            let l = dist3(p, q);
            let m = &moves[i];
            if rapid {
                s.rapid_length += l;
                s.time += l / rapid_rate.max(1.0) * 60.0;
            } else {
                s.cut_length += l;
                s.time += l / m.feed.max(1.0) * 60.0;
            }
        }
        prev = Some(p);
    }
    for m in moves {
        if let Some(c) = m.cycle {
            s.time += c.dwell;
        }
    }
    if !s.min_z.is_finite() {
        s.min_z = 0.0;
        s.max_z = 0.0;
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arcs_are_found_in_a_polygonal_circle() {
        let c = crate::poly::circle([1.0, 2.0], 5.0);
        let mut pts = c.clone();
        pts.push(c[0]);
        let segs = fit_arcs(&pts, ARC_FIT_TOL);
        assert!(
            segs.len() <= 3,
            "{} segments: {:?}",
            segs.len(),
            &segs[..4.min(segs.len())]
        );
        assert!(segs.iter().all(|s| matches!(s, Seg::Arc { .. })));
    }

    #[test]
    fn straight_lines_stay_lines() {
        let pts = vec![
            [0.0, 0.0],
            [1.0, 0.0],
            [2.0, 0.0],
            [3.0, 0.0],
            [4.0, 0.0],
            [5.0, 0.0],
        ];
        assert!(fit_arcs(&pts, ARC_FIT_TOL)
            .iter()
            .all(|s| matches!(s, Seg::Line(_))));
    }

    #[test]
    fn full_circle_arc_points() {
        let p = arc_points([5.0, 0.0, 0.0], [5.0, 0.0, -1.0], [0.0, 0.0], false, 0.01);
        let last = p[p.len() - 1];
        assert!((last[2] + 1.0).abs() < 1e-9);
        assert!(p.len() > 20);
    }

    #[test]
    fn drill_cycle_rapids_and_feeds_classified_explicitly() {
        // From (0, 0, 10) rapid XY to (20, 0, 10), rapid plunge to R=2, G83 peck to Z=-6 (Q=4),
        // retract to clearance 10.
        let moves = vec![Move {
            kind: MoveKind::Drill,
            to: [20.0, 0.0, -6.0],
            feed: 100.0,
            arc: None,
            cycle: Some(Cycle {
                kind: CycleKind::Peck,
                retract: 2.0,
                clearance: 10.0,
                peck: 4.0,
                dwell: 0.0,
            }),
        }];
        let segs = expand_cycle_moves(
            [0.0, 0.0, 10.0],
            [20.0, 0.0, -6.0],
            &moves[0].cycle.unwrap(),
        );
        // XY traverse (rapid), clearance->R (rapid), peck1 (feed), retract to R (rapid),
        // re-entry to -1.5 (rapid), peck2 (feed), final retract to clearance (rapid).
        let flags: Vec<bool> = segs.iter().map(|(_, r)| *r).collect();
        assert_eq!(flags, vec![true, true, false, true, true, false, true]);

        let st = stats(&moves, Some([0.0, 0.0, 10.0]), 5000.0);
        // Only the two cutting strokes (2 -> -2 = 4 mm, -1.5 -> -6 = 4.5 mm) count as cut_length!
        assert!((st.cut_length - 8.5).abs() < 1e-6, "cut={}", st.cut_length);
        // XY (20) + plunge (8) + retract (4) + re-entry (3.5) + final retract (16) = 51.5 mm rapid!
        assert!(
            (st.rapid_length - 51.5).abs() < 1e-6,
            "rapid={}",
            st.rapid_length
        );
    }
}
