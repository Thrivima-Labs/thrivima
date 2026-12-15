//! The 2D geometry read from a DXF, in millimetres on the XY plane.

use serde::Serialize;
use std::f64::consts::{PI, TAU};

pub type P2 = [f64; 2];

/// One curve of the drawing. Angles and ellipse parameters in radians,
/// counter-clockwise seen from +Z.
#[derive(Debug, Clone, PartialEq)]
pub enum Geom {
    Line {
        a: P2,
        b: P2,
    },
    /// Counter-clockwise from `a0` to `a1`; `a0` in [0, 2π), `a0 < a1 ≤ a0 + 2π`.
    Arc {
        c: P2,
        r: f64,
        a0: f64,
        a1: f64,
    },
    Circle {
        c: P2,
        r: f64,
    },
    /// `major` is the vector from the centre to the end of the major axis,
    /// `ratio` minor ÷ major (≤ 1). `range`: the parameters of a partial
    /// ellipse, counter-clockwise, `t0 < t1`.
    Ellipse {
        c: P2,
        major: P2,
        ratio: f64,
        range: Option<(f64, f64)>,
    },
    Spline(Spline),
}

/// A DXF SPLINE: control points with knots (and weights when rational), or
/// fit points only.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Spline {
    pub degree: usize,
    pub knots: Vec<f64>,
    pub ctrl: Vec<P2>,
    /// Empty: all weights 1.
    pub weights: Vec<f64>,
    pub fit: Vec<P2>,
    pub closed: bool,
}

pub fn dist(a: P2, b: P2) -> f64 {
    (b[0] - a[0]).hypot(b[1] - a[1])
}

pub fn polar(c: P2, r: f64, a: f64) -> P2 {
    [c[0] + r * a.cos(), c[1] + r * a.sin()]
}

/// Arc angles normalised: `a0` in [0, 2π), the sweep in (0, 2π].
pub fn norm_arc(a0: f64, a1: f64) -> (f64, f64) {
    let s = a0.rem_euclid(TAU);
    let mut sweep = (a1 - a0).rem_euclid(TAU);
    if sweep <= 1e-12 {
        sweep = TAU;
    }
    (s, s + sweep)
}

pub fn ellipse_point(c: P2, major: P2, ratio: f64, t: f64) -> P2 {
    let minor = [-major[1] * ratio, major[0] * ratio];
    [
        c[0] + major[0] * t.cos() + minor[0] * t.sin(),
        c[1] + major[1] * t.cos() + minor[1] * t.sin(),
    ]
}

impl Geom {
    /// The arc a polyline segment with `bulge` makes from `p` to `q`
    /// (bulge = tan(sweep / 4), positive counter-clockwise), or a line.
    /// None when the segment has no length.
    pub fn segment(p: P2, q: P2, bulge: f64) -> Option<Geom> {
        let d = dist(p, q);
        if d <= 1e-12 {
            return None;
        }
        if bulge.abs() < 1e-12 {
            return Some(Geom::Line { a: p, b: q });
        }
        let m = [(p[0] + q[0]) / 2.0, (p[1] + q[1]) / 2.0];
        // Unit normal to the left of p→q; the centre sits on it.
        let n = [-(q[1] - p[1]) / d, (q[0] - p[0]) / d];
        let off = d / 2.0 * (1.0 - bulge * bulge) / (2.0 * bulge);
        let c = [m[0] + n[0] * off, m[1] + n[1] * off];
        let r = dist(c, p);
        let ang = |x: P2| (x[1] - c[1]).atan2(x[0] - c[0]);
        let (a0, a1) = if bulge > 0.0 {
            norm_arc(ang(p), ang(q))
        } else {
            norm_arc(ang(q), ang(p))
        };
        Some(Geom::Arc { c, r, a0, a1 })
    }

    /// Mirrored in the YZ plane (x → −x): what an extrusion direction of
    /// (0, 0, −1) does to the object coordinates of an ARC, CIRCLE or polyline.
    pub fn mirror_x(self) -> Geom {
        let m = |p: P2| [-p[0], p[1]];
        match self {
            Geom::Line { a, b } => Geom::Line { a: m(a), b: m(b) },
            Geom::Circle { c, r } => Geom::Circle { c: m(c), r },
            // The mirror runs the arc clockwise: the counter-clockwise one goes the other way.
            Geom::Arc { c, r, a0, a1 } => {
                let (s, e) = norm_arc(PI - a1, PI - a0);
                Geom::Arc {
                    c: m(c),
                    r,
                    a0: s,
                    a1: e,
                }
            }
            Geom::Ellipse {
                c,
                major,
                ratio,
                range,
            } => Geom::Ellipse {
                c: m(c),
                major: m(major),
                ratio,
                range: range.map(|(t0, t1)| (-t1, -t0)),
            },
            Geom::Spline(mut s) => {
                s.ctrl = s.ctrl.into_iter().map(m).collect();
                s.fit = s.fit.into_iter().map(m).collect();
                Geom::Spline(s)
            }
        }
    }

    pub fn scaled(self, k: f64) -> Geom {
        let s = |p: P2| [p[0] * k, p[1] * k];
        match self {
            Geom::Line { a, b } => Geom::Line { a: s(a), b: s(b) },
            Geom::Circle { c, r } => Geom::Circle { c: s(c), r: r * k },
            Geom::Arc { c, r, a0, a1 } => Geom::Arc {
                c: s(c),
                r: r * k,
                a0,
                a1,
            },
            Geom::Ellipse {
                c,
                major,
                ratio,
                range,
            } => Geom::Ellipse {
                c: s(c),
                major: s(major),
                ratio,
                range,
            },
            Geom::Spline(mut sp) => {
                sp.ctrl = sp.ctrl.into_iter().map(s).collect();
                sp.fit = sp.fit.into_iter().map(s).collect();
                Geom::Spline(sp)
            }
        }
    }

    /// Points that bound the curve (exact for lines, arcs and circles;
    /// sampled along ellipses and splines).
    pub fn extent_points(&self) -> Vec<P2> {
        match self {
            Geom::Line { a, b } => vec![*a, *b],
            Geom::Circle { c, r } => vec![[c[0] - r, c[1] - r], [c[0] + r, c[1] + r]],
            Geom::Arc { c, r, a0, a1 } => {
                let mut v = vec![polar(*c, *r, *a0), polar(*c, *r, *a1)];
                let mut k = (a0 / (PI / 2.0)).ceil();
                while k * PI / 2.0 < *a1 {
                    v.push(polar(*c, *r, k * PI / 2.0));
                    k += 1.0;
                }
                v
            }
            Geom::Ellipse {
                c,
                major,
                ratio,
                range,
            } => {
                let (t0, t1) = range.unwrap_or((0.0, TAU));
                (0..=720)
                    .map(|i| ellipse_point(*c, *major, *ratio, t0 + (t1 - t0) * i as f64 / 720.0))
                    .collect()
            }
            Geom::Spline(s) => {
                if s.is_valid() {
                    s.samples(32)
                } else {
                    s.fit.clone()
                }
            }
        }
    }
}

/// Axis-aligned bounds, mm.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Bbox {
    pub min: P2,
    pub max: P2,
    pub size: P2,
}

impl Bbox {
    pub fn of(points: impl IntoIterator<Item = P2>) -> Option<Bbox> {
        let mut it = points.into_iter();
        let first = it.next()?;
        let (mut lo, mut hi) = (first, first);
        for p in it {
            for k in 0..2 {
                lo[k] = lo[k].min(p[k]);
                hi[k] = hi[k].max(p[k]);
            }
        }
        Some(Bbox {
            min: lo,
            max: hi,
            size: [hi[0] - lo[0], hi[1] - lo[1]],
        })
    }

    pub fn diagonal(&self) -> f64 {
        self.size[0].hypot(self.size[1])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: P2, b: P2) -> bool {
        dist(a, b) < 1e-12
    }

    #[test]
    fn bulge_arcs() {
        // Counter-clockwise quarter circle about the origin.
        let b = (PI / 8.0).tan();
        let Some(Geom::Arc { c, r, a0, a1 }) = Geom::segment([1.0, 0.0], [0.0, 1.0], b) else {
            panic!()
        };
        assert!(close(c, [0.0, 0.0]) && (r - 1.0).abs() < 1e-12);
        assert!(a0.abs() < 1e-12 && (a1 - PI / 2.0).abs() < 1e-12);
        // The same chord clockwise: the long way round the other centre.
        let Some(Geom::Arc { c, r, a0, a1 }) = Geom::segment([1.0, 0.0], [0.0, 1.0], -b) else {
            panic!()
        };
        assert!(close(c, [1.0, 1.0]) && (r - 1.0).abs() < 1e-12);
        assert!(close(polar(c, r, a0), [0.0, 1.0]) && close(polar(c, r, a1), [1.0, 0.0]));
        assert!((a1 - a0 - PI / 2.0).abs() < 1e-12);
        // Bulge 1: a counter-clockwise half circle.
        let Some(Geom::Arc { c, a0, a1, .. }) = Geom::segment([0.0, 0.0], [2.0, 0.0], 1.0) else {
            panic!()
        };
        assert!(close(c, [1.0, 0.0]) && (a0 - PI).abs() < 1e-12 && (a1 - TAU).abs() < 1e-12);
        assert!(matches!(
            Geom::segment([0.0, 0.0], [1.0, 0.0], 0.0),
            Some(Geom::Line { .. })
        ));
        assert!(Geom::segment([1.0, 1.0], [1.0, 1.0], 0.5).is_none());
    }

    #[test]
    fn mirrored_arc_keeps_its_ends() {
        let g = Geom::Arc {
            c: [2.0, 1.0],
            r: 1.0,
            a0: 0.0,
            a1: PI / 2.0,
        };
        let Geom::Arc { c, r, a0, a1 } = g.mirror_x() else {
            panic!()
        };
        // Ends (3, 1) and (2, 2) mirror to (−3, 1) and (−2, 2).
        let ends = [polar(c, r, a0), polar(c, r, a1)];
        assert!(
            ends.iter().any(|p| close(*p, [-3.0, 1.0]))
                && ends.iter().any(|p| close(*p, [-2.0, 2.0]))
        );
        assert!((a1 - a0 - PI / 2.0).abs() < 1e-12);
        // Counter-clockwise from (−2, 2) to (−3, 1): through the upper left.
        let mid = polar(c, r, (a0 + a1) / 2.0);
        assert!(mid[0] < -2.0 && mid[1] > 1.0);
    }

    #[test]
    fn arc_extents() {
        let g = Geom::Arc {
            c: [0.0, 0.0],
            r: 2.0,
            a0: PI / 4.0,
            a1: 3.0 * PI / 4.0,
        };
        let b = Bbox::of(g.extent_points()).unwrap();
        assert!((b.max[1] - 2.0).abs() < 1e-12);
        assert!((b.min[0] + 2f64.sqrt()).abs() < 1e-12);
    }
}
