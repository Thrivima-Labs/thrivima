//! Analytic view provider for tests and offline demos: an axis-aligned box
//! (optionally with vertical through holes) or a Z-axis cylinder.

use crate::geom::{bbox_of, Polyline, ViewGeometry, P2};
use crate::model::SourceRef;
use crate::projection::{
    v3_add, v3_cross, v3_dot, v3_mul, v3_norm, v3_sub, ProjectOptions, SectionCut, ViewFrame,
    ViewProvider, V3,
};
use crate::Result;

const EPS: f64 = 1e-9;
const SEGMENTS: usize = 72;

#[derive(Debug, Clone, PartialEq)]
pub enum MockShape {
    /// Box `[min, max]` with holes `(x, y, radius)` running along Z.
    Box {
        min: V3,
        max: V3,
        holes: Vec<[f64; 3]>,
    },
    Cylinder {
        center: V3,
        radius: f64,
        height: f64,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct MockProvider {
    pub shape: MockShape,
}

impl MockProvider {
    pub fn cuboid(size: V3) -> Self {
        Self {
            shape: MockShape::Box {
                min: [0.0, 0.0, 0.0],
                max: size,
                holes: Vec::new(),
            },
        }
    }
    pub fn with_hole(mut self, x: f64, y: f64, r: f64) -> Self {
        if let MockShape::Box { holes, .. } = &mut self.shape {
            holes.push([x, y, r]);
        }
        self
    }
    pub fn cylinder(radius: f64, height: f64) -> Self {
        Self {
            shape: MockShape::Cylinder {
                center: [0.0, 0.0, 0.0],
                radius,
                height,
            },
        }
    }

    /// Model bounding box `[min, max]`.
    pub fn bbox(&self) -> [V3; 2] {
        match &self.shape {
            MockShape::Box { min, max, .. } => [*min, *max],
            MockShape::Cylinder {
                center: c,
                radius: r,
                height: h,
            } => [
                [c[0] - r, c[1] - r, c[2] - h / 2.0],
                [c[0] + r, c[1] + r, c[2] + h / 2.0],
            ],
        }
    }

    fn origin(&self) -> V3 {
        let [a, b] = self.bbox();
        v3_mul(v3_add(a, b), 0.5)
    }
}

struct Builder<'a> {
    frame: &'a ViewFrame,
    origin: V3,
    g: ViewGeometry,
}

impl Builder<'_> {
    fn p(&self, p: V3) -> P2 {
        self.frame.project(p, self.origin)
    }
    fn seg(&self, a: V3, b: V3) -> Polyline {
        vec![self.p(a), self.p(b)]
    }
    fn degenerate(pl: &Polyline) -> bool {
        bbox_of(pl.iter())
            .map(|b| (b[1][0] - b[0][0]).max(b[1][1] - b[0][1]) < 1e-7)
            .unwrap_or(true)
    }
    /// Adds a polyline unless degenerate or a duplicate of one already drawn
    /// (hidden copies of visible edges are dropped).
    fn add(&mut self, pl: Polyline, visible: bool) {
        if Self::degenerate(&pl) {
            return;
        }
        let same = |q: &Polyline| {
            q.len() == pl.len()
                && (q
                    .iter()
                    .zip(&pl)
                    .all(|(a, b)| crate::geom::dist(*a, *b) < 1e-7)
                    || q.iter()
                        .rev()
                        .zip(&pl)
                        .all(|(a, b)| crate::geom::dist(*a, *b) < 1e-7))
        };
        if self.g.visible.iter().any(same) {
            return;
        }
        if visible {
            self.g.hidden.retain(|q| !same(q));
            self.g.visible.push(pl);
        } else if !self.g.hidden.iter().any(same) {
            self.g.hidden.push(pl);
        }
    }
    /// Circle in a plane z = const, split into visible / hidden runs by
    /// `vis(angle)`.
    fn circle(&mut self, c: V3, r: f64, vis: impl Fn(f64) -> bool) -> Polyline {
        let pts: Vec<(V3, bool)> = (0..=SEGMENTS)
            .map(|i| {
                let a = std::f64::consts::TAU * i as f64 / SEGMENTS as f64;
                ([c[0] + r * a.cos(), c[1] + r * a.sin(), c[2]], vis(a))
            })
            .collect();
        let full: Polyline = pts.iter().map(|(p, _)| self.p(*p)).collect();
        let mut run: Polyline = Vec::new();
        let mut run_vis = pts[0].1;
        for (i, (p, v)) in pts.iter().enumerate() {
            if *v != run_vis && i > 0 {
                run.push(self.p(*p));
                let done = std::mem::take(&mut run);
                self.add(done, run_vis);
                run_vis = *v;
            }
            run.push(self.p(*p));
        }
        self.add(run, run_vis);
        full
    }
    fn finish(mut self) -> ViewGeometry {
        self.g.bbox = bbox_of(
            self.g
                .visible
                .iter()
                .chain(&self.g.hidden)
                .chain(self.g.hatch.iter().flatten())
                .flatten(),
        );
        self.g.origin = self.origin;
        self.g
    }
}

const Z: V3 = [0.0, 0.0, 1.0];

impl MockProvider {
    fn build(&self, frame: &ViewFrame, origin: V3) -> ViewGeometry {
        let mut b = Builder {
            frame,
            origin,
            g: ViewGeometry::default(),
        };
        let t = frame.toward();
        let along_z = v3_dot(frame.dir, Z).abs() > 1.0 - 1e-9;
        match &self.shape {
            MockShape::Box { min, max, holes } => {
                let corner = |i: usize| {
                    [
                        if i & 1 == 0 { min[0] } else { max[0] },
                        if i & 2 == 0 { min[1] } else { max[1] },
                        if i & 4 == 0 { min[2] } else { max[2] },
                    ]
                };
                for i in 0..8 {
                    let p = b.p(corner(i));
                    b.g.vertices.push((format!("v{i}"), p));
                }
                // Visible edges first so hidden duplicates are suppressed.
                let mut edges = Vec::new();
                for i in 0..8usize {
                    for axis in 0..3 {
                        let j = i | (1 << axis);
                        if j == i {
                            continue;
                        }
                        // The two faces meeting at this edge.
                        let facing = (0..3)
                            .filter(|&a| a != axis)
                            .map(|a| {
                                let s = if i & (1 << a) == 0 { -1.0 } else { 1.0 };
                                s * t[a]
                            })
                            .fold(f64::MIN, f64::max);
                        edges.push((i, j, facing > EPS));
                    }
                }
                edges.sort_by_key(|e| !e.2);
                for (i, j, vis) in &edges {
                    let pl = b.seg(corner(*i), corner(*j));
                    if !Builder::degenerate(&pl) {
                        b.g.edges.push((format!("e{i}_{j}"), pl.clone()));
                    }
                    b.add(pl, *vis);
                }
                for (k, h) in holes.iter().enumerate() {
                    let (cx, cy, r) = (h[0], h[1], h[2]);
                    let top_vis = t[2] > EPS;
                    let bot_vis = t[2] < -EPS;
                    if v3_dot(frame.dir, Z).abs() > 1e-9 {
                        let top = b.circle([cx, cy, max[2]], r, |_| top_vis);
                        let bot = b.circle([cx, cy, min[2]], r, |_| bot_vis);
                        b.g.edges.push((format!("h{k}_top"), top));
                        b.g.edges.push((format!("h{k}_bottom"), bot));
                        if along_z {
                            let c = b.p([cx, cy, max[2]]);
                            b.g.circles.push((format!("h{k}_top"), c, r));
                        }
                    }
                    if !along_z {
                        // Silhouette generators of the bore: always inside material.
                        if let Some(w) = v3_norm(v3_cross(Z, frame.dir)) {
                            for s in [-1.0, 1.0] {
                                let base = [cx + s * r * w[0], cy + s * r * w[1], 0.0];
                                let pl =
                                    b.seg([base[0], base[1], min[2]], [base[0], base[1], max[2]]);
                                b.add(pl, false);
                            }
                        }
                    }
                }
            }
            MockShape::Cylinder {
                center: c,
                radius: r,
                height: h,
            } => {
                let (z0, z1) = (c[2] - h / 2.0, c[2] + h / 2.0);
                let side = |a: f64| a.cos() * t[0] + a.sin() * t[1] > EPS;
                let top = b.circle([c[0], c[1], z1], *r, |a| t[2] > EPS || side(a));
                let bot = b.circle([c[0], c[1], z0], *r, |a| t[2] < -EPS || side(a));
                b.g.edges.push(("top".into(), top));
                b.g.edges.push(("bottom".into(), bot));
                if along_z {
                    let p = b.p([c[0], c[1], z1]);
                    b.g.circles.push(("top".into(), p, *r));
                } else if let Some(w) = v3_norm(v3_cross(Z, frame.dir)) {
                    for (s, name) in [(-1.0, "side_a"), (1.0, "side_b")] {
                        let x = c[0] + s * r * w[0];
                        let y = c[1] + s * r * w[1];
                        let pl = b.seg([x, y, z0], [x, y, z1]);
                        if !Builder::degenerate(&pl) {
                            b.g.edges.push((name.into(), pl.clone()));
                            b.g.outlines.push(pl);
                        }
                    }
                }
            }
        }
        b.finish()
    }

    /// Cut faces of the shape by a plane, as loops in view-local coords.
    fn cut_loops(&self, frame: &ViewFrame, cut: &SectionCut, origin: V3) -> Vec<Polyline> {
        let n = cut.normal;
        let side = |p: V3| v3_dot(v3_sub(p, cut.point), n);
        let proj = |p: V3| frame.project(p, origin);
        let mut loops = Vec::new();
        let vertical_plane = v3_dot(n, Z).abs() < 1e-9;
        let horizontal_plane = v3_dot(n, Z).abs() > 1.0 - 1e-9;
        // Strip (vertical plane) or disc (horizontal plane) cut from a
        // Z-axis cylinder.
        let cyl = |cx: f64, cy: f64, r: f64, z0: f64, z1: f64| -> Option<Polyline> {
            if vertical_plane {
                let d = (cx - cut.point[0]) * n[0] + (cy - cut.point[1]) * n[1];
                if d.abs() >= r {
                    return None;
                }
                let half = (r * r - d * d).sqrt();
                let foot = [cx - d * n[0], cy - d * n[1]];
                let w = v3_cross(Z, n);
                let a = [foot[0] - half * w[0], foot[1] - half * w[1]];
                let b = [foot[0] + half * w[0], foot[1] + half * w[1]];
                Some(vec![
                    proj([a[0], a[1], z0]),
                    proj([b[0], b[1], z0]),
                    proj([b[0], b[1], z1]),
                    proj([a[0], a[1], z1]),
                ])
            } else if horizontal_plane && cut.point[2] > z0 && cut.point[2] < z1 {
                Some(
                    (0..SEGMENTS)
                        .map(|i| {
                            let a = std::f64::consts::TAU * i as f64 / SEGMENTS as f64;
                            proj([cx + r * a.cos(), cy + r * a.sin(), cut.point[2]])
                        })
                        .collect(),
                )
            } else {
                None
            }
        };
        match &self.shape {
            MockShape::Box { min, max, holes } => {
                let corner = |i: usize| {
                    [
                        if i & 1 == 0 { min[0] } else { max[0] },
                        if i & 2 == 0 { min[1] } else { max[1] },
                        if i & 4 == 0 { min[2] } else { max[2] },
                    ]
                };
                let mut pts: Vec<P2> = Vec::new();
                for i in 0..8usize {
                    for axis in 0..3 {
                        let j = i | (1 << axis);
                        if j == i {
                            continue;
                        }
                        let (a, b) = (corner(i), corner(j));
                        let (sa, sb) = (side(a), side(b));
                        if sa.abs() < EPS {
                            pts.push(proj(a));
                        }
                        if sb.abs() < EPS {
                            pts.push(proj(b));
                        }
                        if sa * sb < 0.0 {
                            let t = sa / (sa - sb);
                            pts.push(proj(v3_add(a, v3_mul(v3_sub(b, a), t))));
                        }
                    }
                }
                pts.dedup_by(|a, b| crate::geom::dist(*a, *b) < 1e-9);
                let mut uniq: Vec<P2> = Vec::new();
                for p in pts {
                    if !uniq.iter().any(|q| crate::geom::dist(*q, p) < 1e-9) {
                        uniq.push(p);
                    }
                }
                if uniq.len() >= 3 {
                    let c = uniq.iter().fold([0.0, 0.0], |a, p| crate::geom::add(a, *p));
                    let c = crate::geom::mul(c, 1.0 / uniq.len() as f64);
                    uniq.sort_by(|a, b| {
                        let aa = (a[1] - c[1]).atan2(a[0] - c[0]);
                        let bb = (b[1] - c[1]).atan2(b[0] - c[0]);
                        aa.total_cmp(&bb)
                    });
                    loops.push(uniq);
                    for h in holes {
                        loops.extend(cyl(h[0], h[1], h[2], min[2], max[2]));
                    }
                }
            }
            MockShape::Cylinder {
                center: c,
                radius: r,
                height: h,
            } => {
                loops.extend(cyl(c[0], c[1], *r, c[2] - h / 2.0, c[2] + h / 2.0));
            }
        }
        loops
    }
}

impl ViewProvider for MockProvider {
    fn project(
        &self,
        _source: &SourceRef,
        frame: &ViewFrame,
        _options: &ProjectOptions,
    ) -> Result<ViewGeometry> {
        Ok(self.build(frame, self.origin()))
    }

    fn section(
        &self,
        _source: &SourceRef,
        frame: &ViewFrame,
        cut: &SectionCut,
        origin: [f64; 3],
        _options: &ProjectOptions,
    ) -> Result<ViewGeometry> {
        // Approximation: the visible projection plus the cut-face outlines;
        // hidden lines are omitted as is conventional in sections.
        let mut g = self.build(frame, origin);
        g.hidden.clear();
        let loops = if cut.pieces.is_empty() {
            self.cut_loops(frame, cut, origin)
        } else {
            // Each cutting plane's face, within its stretch of the line.
            let mut loops = Vec::new();
            for p in &cut.pieces {
                let (pf, po) = p.projection(frame, origin);
                let one = SectionCut::plane(p.plane.point, p.plane.normal, None, false);
                for l in self.cut_loops(&pf, &one, po) {
                    let c = crate::cutpath::clip_to_bounds(&l, &pf, po, &p.bounds);
                    if c.len() >= 3 {
                        loops.push(c);
                    }
                }
            }
            loops
        };
        for l in &loops {
            let mut closed = l.clone();
            closed.push(l[0]);
            g.visible.push(closed);
        }
        if !loops.is_empty() {
            g.hatch.push(loops);
        }
        g.bbox = bbox_of(g.visible.iter().flatten());
        Ok(g)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Orientation;
    use crate::projection::orientation_frame;

    #[test]
    fn box_front_view_is_a_rectangle() {
        let m = MockProvider::cuboid([40.0, 20.0, 10.0]).with_hole(20.0, 10.0, 5.0);
        let g = m.build(&orientation_frame(&Orientation::Front), m.origin());
        let b = g.bounds();
        assert!((b[1][0] - b[0][0] - 40.0).abs() < 1e-9);
        assert!((b[1][1] - b[0][1] - 10.0).abs() < 1e-9);
        assert_eq!(g.visible.len(), 4, "{:?}", g.visible);
        // The bore shows as two hidden lines.
        assert_eq!(g.hidden.len(), 2);
        let top = m.build(&orientation_frame(&Orientation::Top), m.origin());
        assert_eq!(top.circles.len(), 1);
        assert!((top.circles[0].2 - 5.0).abs() < 1e-12);
        let iso = m.build(&orientation_frame(&Orientation::Isometric), m.origin());
        assert_eq!(iso.visible.len(), 9 + 1);
    }

    #[test]
    fn box_section_has_hatch() {
        let m = MockProvider::cuboid([40.0, 20.0, 10.0]).with_hole(20.0, 10.0, 5.0);
        let top = orientation_frame(&Orientation::Top);
        let front_section = crate::projection::section_frame(&top, &[[-30.0, 0.0], [30.0, 0.0]]);
        let cut = SectionCut::plane([0.0, 10.0, 5.0], front_section.dir, None, false);
        let g = m
            .section(
                &SourceRef::default(),
                &front_section,
                &cut,
                m.origin(),
                &ProjectOptions::default(),
            )
            .unwrap();
        assert_eq!(g.hatch.len(), 1);
        assert_eq!(g.hatch[0].len(), 2, "outer + bore strip");
    }
}
