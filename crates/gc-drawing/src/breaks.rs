//! Break views (ISO 128-3 §6 "interrupted views", ASME Y14.2 conventional
//! breaks): a band of a long part is cut out and both sides close up to a
//! small gap. The geometry is genuinely clipped (polylines split at the
//! break, section hatch polygons clipped to the kept slabs), never covered
//! up, and the mapping is kept so dimensions across a break still measure
//! the unbroken length.
//!
//! Both sides move toward each other by half the removed length, so a view
//! stays centred on its position.

use crate::geom::*;
use crate::model::{Break, BreakAxis, BreakStyle};

/// The breaks of a view along one view-local axis: a monotonic, piecewise
/// linear map from unbroken to broken coordinates.
#[derive(Debug, Clone, PartialEq)]
pub struct AxisMap {
    /// 0: x (horizontal breaks), 1: y (vertical breaks).
    pub axis: usize,
    /// Removed bands `(from, to)`, sorted and disjoint (unbroken mm).
    pub bands: Vec<(f64, f64)>,
    /// Gap left in place of each band, view-local mm.
    pub gaps: Vec<f64>,
    pub styles: Vec<BreakStyle>,
    /// Added to every mapped coordinate (centring).
    shift: f64,
}

impl AxisMap {
    fn new(axis: usize, breaks: &[&Break], scale: f64) -> Option<Self> {
        let mut raw: Vec<(f64, f64, f64, BreakStyle)> = breaks
            .iter()
            .filter(|b| b.from.is_finite() && b.to.is_finite())
            .map(|b| {
                let (lo, hi) = if b.from <= b.to {
                    (b.from, b.to)
                } else {
                    (b.to, b.from)
                };
                (lo, hi, b.gap.max(0.0) / scale, b.style)
            })
            .filter(|(lo, hi, gap, _)| hi - lo > *gap + 1e-9)
            .collect();
        raw.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut m = AxisMap {
            axis,
            bands: Vec::new(),
            gaps: Vec::new(),
            styles: Vec::new(),
            shift: 0.0,
        };
        for (lo, hi, gap, style) in raw {
            match m.bands.last_mut() {
                // Overlapping breaks merge into one.
                Some(last) if lo <= last.1 => last.1 = last.1.max(hi),
                _ => {
                    m.bands.push((lo, hi));
                    m.gaps.push(gap);
                    m.styles.push(style);
                }
            }
        }
        if m.bands.is_empty() {
            return None;
        }
        m.shift = m.removed() / 2.0;
        Some(m)
    }

    /// Unbroken length taken out (bands minus gaps).
    pub fn removed(&self) -> f64 {
        self.bands
            .iter()
            .zip(&self.gaps)
            .map(|((lo, hi), g)| hi - lo - g)
            .sum()
    }

    /// Knots (unbroken, broken) of the piecewise linear map.
    fn knots(&self) -> Vec<(f64, f64)> {
        let mut k = Vec::with_capacity(self.bands.len() * 2);
        let mut taken = 0.0;
        for ((lo, hi), g) in self.bands.iter().zip(&self.gaps) {
            let at = lo - taken + self.shift;
            k.push((*lo, at));
            k.push((*hi, at + g));
            taken += hi - lo - g;
        }
        k
    }

    /// Unbroken → broken. Inside a band the coordinate is squeezed into the gap.
    pub fn map(&self, c: f64) -> f64 {
        piecewise(&self.knots(), c, false)
    }

    /// Broken → unbroken (inverse of [`AxisMap::map`]).
    pub fn unmap(&self, c: f64) -> f64 {
        piecewise(&self.knots(), c, true)
    }

    fn inside(&self, c: f64) -> bool {
        self.bands.iter().any(|(lo, hi)| c > *lo && c < *hi)
    }

    /// The kept slabs between bands.
    fn slabs(&self) -> Vec<(f64, f64)> {
        let mut out = Vec::new();
        let mut lo = f64::NEG_INFINITY;
        for (a, b) in &self.bands {
            out.push((lo, *a));
            lo = *b;
        }
        out.push((lo, f64::INFINITY));
        out
    }
}

/// Slope-1 outside the knots' bands, linear between a band's two knots.
fn piecewise(knots: &[(f64, f64)], c: f64, inverse: bool) -> f64 {
    let pick = |k: (f64, f64)| if inverse { (k.1, k.0) } else { k };
    let first = pick(knots[0]);
    if c <= first.0 {
        return c - first.0 + first.1;
    }
    for w in knots.windows(2) {
        let (a, b) = (pick(w[0]), pick(w[1]));
        if c <= b.0 {
            let span = b.0 - a.0;
            if span <= 1e-12 {
                return b.1;
            }
            return a.1 + (c - a.0) * (b.1 - a.1) / span;
        }
    }
    let last = pick(knots[knots.len() - 1]);
    c - last.0 + last.1
}

/// Every break of one view, per axis.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ViewBreaks {
    pub maps: Vec<AxisMap>,
}

impl ViewBreaks {
    /// `scale`: the view's sheet scale (gaps are given in sheet mm).
    pub fn new(breaks: &[Break], scale: f64) -> Self {
        let scale = if scale > 0.0 { scale } else { 1.0 };
        let mut maps = Vec::new();
        for (axis, kind) in [(0, BreakAxis::Horizontal), (1, BreakAxis::Vertical)] {
            let of: Vec<&Break> = breaks.iter().filter(|b| b.axis == kind).collect();
            if let Some(m) = AxisMap::new(axis, &of, scale) {
                maps.push(m);
            }
        }
        Self { maps }
    }

    pub fn is_empty(&self) -> bool {
        self.maps.is_empty()
    }

    /// Unbroken view-local point → broken.
    pub fn map(&self, mut p: P2) -> P2 {
        for m in &self.maps {
            p[m.axis] = m.map(p[m.axis]);
        }
        p
    }

    /// Broken view-local point → unbroken.
    pub fn unmap(&self, mut p: P2) -> P2 {
        for m in &self.maps {
            p[m.axis] = m.unmap(p[m.axis]);
        }
        p
    }

    fn inside(&self, p: P2) -> bool {
        self.maps.iter().any(|m| m.inside(p[m.axis]))
    }

    fn clip(&self, pl: &[P2]) -> Vec<Polyline> {
        let mut pieces = vec![pl.to_vec()];
        for m in &self.maps {
            pieces = pieces
                .iter()
                .flat_map(|p| clip_polyline_bands(p, m.axis, &m.bands))
                .collect();
        }
        // A closed outline cut open: the piece through its start point is
        // one piece, not two.
        let closed = pl.len() > 2 && dist(pl[0], pl[pl.len() - 1]) < 1e-9;
        if closed && pieces.len() > 1 {
            let (first, last) = (&pieces[0], &pieces[pieces.len() - 1]);
            if dist(first[0], pl[0]) < 1e-9 && dist(last[last.len() - 1], pl[0]) < 1e-9 {
                let first = pieces.remove(0);
                let last = pieces.last_mut().expect("more than one piece");
                last.extend(first.into_iter().skip(1));
            }
        }
        pieces
            .into_iter()
            .map(|p| p.into_iter().map(|q| self.map(q)).collect())
            .collect()
    }

    fn clip_all(&self, list: &[Polyline]) -> Vec<Polyline> {
        list.iter().flat_map(|pl| self.clip(pl)).collect()
    }

    fn circle_kept(&self, c: P2, r: f64) -> bool {
        self.maps.iter().all(|m| {
            m.bands
                .iter()
                .all(|(lo, hi)| c[m.axis] + r <= *lo || c[m.axis] - r >= *hi)
        })
    }

    /// A closed loop clipped to every kept slab (one piece per slab).
    fn clip_loop(&self, l: &[P2]) -> Vec<Polyline> {
        let mut pieces = vec![l.to_vec()];
        for m in &self.maps {
            let slabs = m.slabs();
            pieces = pieces
                .iter()
                .flat_map(|p| {
                    slabs
                        .iter()
                        .map(|(lo, hi)| clip_polygon_slab(p, m.axis, *lo, *hi))
                        .filter(|q| q.len() >= 3 && polygon_area(q).abs() > 1e-9)
                        .collect::<Vec<_>>()
                })
                .collect();
        }
        pieces
            .into_iter()
            .map(|p| p.into_iter().map(|q| self.map(q)).collect())
            .collect()
    }

    /// The broken view's geometry.
    pub fn apply(&self, g: &ViewGeometry) -> ViewGeometry {
        if self.is_empty() {
            return g.clone();
        }
        let mut hatch = Vec::new();
        let mut bodies = Vec::new();
        for (i, region) in g.hatch.iter().enumerate() {
            let r: Vec<Polyline> = region.iter().flat_map(|l| self.clip_loop(l)).collect();
            if !r.is_empty() {
                hatch.push(r);
                bodies.push(g.hatch_bodies.get(i).cloned().unwrap_or_default());
            }
        }
        let bends: Vec<crate::geom::BendLine> = g
            .bends
            .iter()
            .flat_map(|b| {
                self.clip(&b.line).into_iter().filter_map(move |pl| {
                    let a = *pl.first()?;
                    let z = *pl.last()?;
                    (crate::geom::dist(a, z) > 1e-9).then(|| crate::geom::BendLine {
                        id: b.id.clone(),
                        line: [a, z],
                        direction: b.direction.clone(),
                        angle: b.angle,
                    })
                })
            })
            .collect();
        ViewGeometry {
            // Broken views are never shaded (projection turns it off).
            shade: None,
            shade_clips: Vec::new(),
            bends,
            visible: self.clip_all(&g.visible),
            hidden: self.clip_all(&g.hidden),
            smooth: self.clip_all(&g.smooth),
            outlines: self.clip_all(&g.outlines),
            threads: self.clip_all(&g.threads),
            explode_lines: self.clip_all(&g.explode_lines),
            // An edge cut by a break stays one reference: its pieces joined,
            // so it still reads end to end.
            edges: g
                .edges
                .iter()
                .filter_map(|(id, pl)| {
                    let joined: Polyline = self.clip(pl).into_iter().flatten().collect();
                    (!joined.is_empty()).then(|| (id.clone(), joined))
                })
                .collect(),
            circles: g
                .circles
                .iter()
                .filter(|(_, c, r)| self.circle_kept(*c, *r))
                .map(|(id, c, r)| (id.clone(), self.map(*c), *r))
                .collect(),
            vertices: g
                .vertices
                .iter()
                .filter(|(_, p)| !self.inside(*p))
                .map(|(id, p)| (id.clone(), self.map(*p)))
                .collect(),
            hatch_bodies: if g.hatch_bodies.is_empty() {
                Vec::new()
            } else {
                bodies
            },
            hatch,
            bbox: g.bbox.map(|b| [self.map(b[0]), self.map(b[1])]),
            origin: g.origin,
            faces: g
                .faces
                .iter()
                .map(|f| ViewFace {
                    id: f.id.clone(),
                    edges: f.edges.clone(),
                    lines: self.clip_all(&f.lines),
                    point: f.point.filter(|p| !self.inside(*p)).map(|p| self.map(p)),
                    circle: f
                        .circle
                        .filter(|(c, r)| self.circle_kept(*c, *r))
                        .map(|(c, r)| (self.map(c), r)),
                })
                .collect(),
            cut_line: g.cut_line,
            notes: g.notes.clone(),
        }
    }

    /// Break lines in broken view-local coordinates, two per band, spanning
    /// the part where it is cut (plus a small overhang), from the unbroken
    /// geometry `g`. `scale` converts the sheet-mm sizes of the symbols.
    pub fn marks(&self, g: &ViewGeometry, scale: f64) -> Vec<Polyline> {
        let scale = if scale > 0.0 { scale } else { 1.0 };
        let over = 2.0 / scale;
        let mut out = Vec::new();
        let open: Vec<&Polyline> = g
            .visible
            .iter()
            .chain(&g.outlines)
            .chain(&g.hidden)
            .collect();
        let closed: Vec<&Polyline> = g.hatch.iter().flatten().collect();
        for m in &self.maps {
            let q = 1 - m.axis;
            for (((lo, hi), gap), style) in m.bands.iter().zip(&m.gaps).zip(&m.styles) {
                for (cut, side) in [(*lo, 0.0), (*hi, *gap)] {
                    // Where the part crosses the cut: its extent across it.
                    let mut span: Option<(f64, f64)> = None;
                    let mut check_seg = |a: P2, b: P2| {
                        if (a[m.axis] - cut) * (b[m.axis] - cut) <= 0.0
                            && (a[m.axis] - b[m.axis]).abs() > 1e-12
                        {
                            let t = (cut - a[m.axis]) / (b[m.axis] - a[m.axis]);
                            let v = a[q] + t * (b[q] - a[q]);
                            span = Some(match span {
                                None => (v, v),
                                Some((s0, s1)) => (s0.min(v), s1.max(v)),
                            });
                        }
                    };
                    for pl in &open {
                        for w in pl.windows(2) {
                            check_seg(w[0], w[1]);
                        }
                    }
                    for pl in &closed {
                        let n = pl.len();
                        if n >= 2 {
                            for i in 0..n {
                                check_seg(pl[i], pl[(i + 1) % n]);
                            }
                        }
                    }
                    let Some((s0, s1)) = span.or_else(|| {
                        let b = g.bounds();
                        Some((b[0][q], b[1][q]))
                    }) else {
                        continue;
                    };
                    let at = m.map(*lo) + side;
                    let (a, b) = (s0 - over, s1 + over);
                    let pt = |along: f64, across: f64| {
                        let mut p = [0.0; 2];
                        p[m.axis] = along;
                        p[q] = across;
                        p
                    };
                    let pl: Polyline = match style {
                        BreakStyle::Straight => vec![pt(at, a), pt(at, b)],
                        BreakStyle::Zigzag => {
                            let mid = (a + b) / 2.0;
                            let z = (2.0 / scale).min((b - a) / 6.0);
                            let amp = 1.8 / scale;
                            vec![
                                pt(at, a),
                                pt(at, mid - z),
                                pt(at + amp, mid - z / 3.0),
                                pt(at - amp, mid + z / 3.0),
                                pt(at, mid + z),
                                pt(at, b),
                            ]
                        }
                        BreakStyle::Curve => {
                            let amp = 1.2 / scale;
                            let n = 24;
                            (0..=n)
                                .map(|k| {
                                    let t = k as f64 / n as f64;
                                    let w = (t * std::f64::consts::TAU).sin();
                                    // The far line mirrors the near one (an S pair).
                                    let s = if side == 0.0 { 1.0 } else { -1.0 };
                                    pt(at + s * amp * w, a + (b - a) * t)
                                })
                                .collect()
                        }
                    };
                    // The across coordinate goes through the other axis' map.
                    out.push(
                        pl.into_iter()
                            .map(|p| {
                                let mut p = p;
                                for o in self.maps.iter().filter(|o| o.axis != m.axis) {
                                    p[o.axis] = o.map(p[o.axis]);
                                }
                                p
                            })
                            .collect(),
                    );
                }
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hbreak(from: f64, to: f64, gap: f64) -> Break {
        Break {
            axis: BreakAxis::Horizontal,
            from,
            to,
            gap,
            style: BreakStyle::Zigzag,
        }
    }

    #[test]
    fn map_and_unmap_are_inverse_and_centred() {
        let vb = ViewBreaks::new(&[hbreak(-40.0, 40.0, 6.0)], 1.0);
        let m = &vb.maps[0];
        assert!((m.removed() - 74.0).abs() < 1e-9);
        // Ends move in by half the removed length; the gap stays 6 wide.
        assert!((m.map(-100.0) + 63.0).abs() < 1e-9);
        assert!((m.map(100.0) - 63.0).abs() < 1e-9);
        assert!((m.map(40.0) - m.map(-40.0) - 6.0).abs() < 1e-9);
        for c in [-100.0, -40.0, -10.0, 0.0, 39.0, 40.0, 75.0] {
            assert!((m.unmap(m.map(c)) - c).abs() < 1e-9, "{c}");
        }
    }

    #[test]
    fn a_long_bar_is_clipped_not_covered() {
        // A 200 × 20 bar, broken between x = -50 and 50.
        let bar = vec![
            [-100.0, -10.0],
            [100.0, -10.0],
            [100.0, 10.0],
            [-100.0, 10.0],
            [-100.0, -10.0],
        ];
        let g = ViewGeometry {
            visible: vec![bar.clone()],
            edges: vec![("top".into(), vec![[-100.0, 10.0], [100.0, 10.0]])],
            hatch: vec![vec![bar[..4].to_vec()]],
            ..ViewGeometry::default()
        };
        let vb = ViewBreaks::new(&[hbreak(-50.0, 50.0, 6.0)], 1.0);
        let b = vb.apply(&g);
        // The outline splits into two pieces, none inside the gap.
        assert_eq!(b.visible.len(), 2);
        let (g0, g1) = (vb.map([-50.0, 0.0]), vb.map([50.0, 0.0]));
        for pl in &b.visible {
            for p in pl {
                assert!(
                    p[0] <= g0[0] + 1e-9 || p[0] >= g1[0] - 1e-9,
                    "{p:?} in the gap"
                );
            }
        }
        // The hatch region becomes two closed polygons with the right area.
        assert_eq!(b.hatch[0].len(), 2);
        let area: f64 = b.hatch[0].iter().map(|l| polygon_area(l).abs()).sum();
        assert!((area - 2.0 * 50.0 * 20.0).abs() < 1e-6, "{area}");
        // The edge stays one reference spanning the broken view.
        let top = b.edge("top").unwrap();
        assert!((top[0][0] + 53.0).abs() < 1e-9 && (top[top.len() - 1][0] - 53.0).abs() < 1e-9);
        // Two zigzag break lines span the bar plus an overhang.
        let marks = vb.marks(&g, 1.0);
        assert_eq!(marks.len(), 2);
        let ys: Vec<f64> = marks[0].iter().map(|p| p[1]).collect();
        assert!(ys.iter().cloned().fold(f64::MAX, f64::min) < -10.0);
        assert!(ys.iter().cloned().fold(f64::MIN, f64::max) > 10.0);
    }

    #[test]
    fn overlapping_breaks_merge_and_tiny_ones_are_ignored() {
        let vb = ViewBreaks::new(&[hbreak(0.0, 30.0, 6.0), hbreak(20.0, 60.0, 6.0)], 1.0);
        assert_eq!(vb.maps[0].bands, vec![(0.0, 60.0)]);
        let none = ViewBreaks::new(&[hbreak(0.0, 4.0, 6.0)], 1.0);
        assert!(none.is_empty());
        // Gap is sheet mm: at 1:2 it is 12 model mm.
        let half = ViewBreaks::new(&[hbreak(0.0, 100.0, 6.0)], 0.5);
        assert!((half.maps[0].removed() - 88.0).abs() < 1e-9);
    }

    #[test]
    fn break_marks_do_not_close_open_polylines() {
        // Open polyline whose endpoints sit at y=50 on opposite sides of the cut,
        // while the actual line crosses the cut x=0 only at y=0..5.
        let g = ViewGeometry {
            visible: vec![
                vec![[-100.0, 50.0], [-100.0, 0.0], [100.0, 0.0], [100.0, 50.0]],
                vec![[-100.0, 5.0], [100.0, 5.0]],
            ],
            ..ViewGeometry::default()
        };
        let vb = ViewBreaks::new(&[hbreak(-20.0, 20.0, 6.0)], 1.0);
        let marks = vb.marks(&g, 1.0);
        assert_eq!(marks.len(), 2);
        let max_y = marks[0].iter().map(|p| p[1]).fold(f64::MIN, f64::max);
        // Should be 5 + 2mm overhang = 7, NOT 50 + 2 from a phantom closing chord!
        assert!(
            max_y < 10.0,
            "phantom closing chord stretched mark to y={max_y}"
        );
    }
}
