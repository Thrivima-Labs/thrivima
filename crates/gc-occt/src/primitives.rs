//! Analytic primitives and planar profiles.

use crate::error::{OcctError, Result};
use crate::ffi;
use crate::shape::{p3, Frame, Shape, Vec3};

/// A 2D point in sketch coordinates.
pub type Vec2 = [f64; 2];

impl Shape {
    /// Box with one corner at `frame.origin`, extending `size` along the
    /// frame's X, Y and Z directions.
    pub fn box_at(frame: &Frame, size: Vec3) -> Result<Shape> {
        Shape::wrap(ffi::make_box(&frame.ax3(), size[0], size[1], size[2]))
    }

    /// Axis-aligned box from `origin` (min corner) with `size`.
    pub fn cuboid(origin: Vec3, size: Vec3) -> Result<Shape> {
        Shape::box_at(
            &Frame::with_x(origin, [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]),
            size,
        )
    }

    /// Cylinder of `radius` and `height` whose base circle is centred on the
    /// frame origin and whose axis is the frame's Z (default: world Z).
    pub fn cylinder(radius: f64, height: f64, frame: Option<&Frame>) -> Result<Shape> {
        let f = frame.copied().unwrap_or_default();
        Shape::wrap(ffi::make_cylinder(&f.ax3(), radius, height))
    }

    /// Truncated cone (or full cone when a radius is 0) from radius `r1` at
    /// the base to `r2` at `height` along the frame's Z. Equal radii give a
    /// cylinder.
    pub fn cone(r1: f64, r2: f64, height: f64, frame: Option<&Frame>) -> Result<Shape> {
        let f = frame.copied().unwrap_or_default();
        Shape::wrap(ffi::make_cone(&f.ax3(), r1, r2, height))
    }

    /// Sphere.
    pub fn sphere(center: Vec3, radius: f64) -> Result<Shape> {
        Shape::wrap(ffi::make_sphere(&p3(center), radius))
    }

    /// Torus around the frame's Z axis.
    pub fn torus(major_radius: f64, minor_radius: f64, frame: Option<&Frame>) -> Result<Shape> {
        let f = frame.copied().unwrap_or_default();
        Shape::wrap(ffi::make_torus(&f.ax3(), major_radius, minor_radius))
    }

    /// A vertex at `p`.
    pub fn point(p: Vec3) -> Result<Shape> {
        Shape::wrap(ffi::make_vertex(&p3(p)))
    }

    /// Wire through `points` (straight segments), optionally closed.
    pub fn polyline(points: &[Vec3], closed: bool) -> Result<Shape> {
        let flat: Vec<f64> = points.iter().flatten().copied().collect();
        Shape::wrap(ffi::make_polyline(&flat, closed))
    }

    /// Exact polyhedral solid from vertices and polygonal faces (vertex
    /// indices, counter-clockwise seen from outside). Vertices and edges are
    /// shared between faces, so no sewing is needed; non-planar polygons are
    /// fan-triangulated. Returns a shell if the faces do not close.
    pub fn polyhedron(points: &[Vec3], faces: &[Vec<u32>]) -> Result<Shape> {
        let flat: Vec<f64> = points.iter().flatten().copied().collect();
        let sizes: Vec<u32> = faces.iter().map(|f| f.len() as u32).collect();
        let idx: Vec<u32> = faces.iter().flatten().copied().collect();
        Shape::wrap(ffi::make_polyhedron(&flat, &sizes, &idx))
    }

    /// Planar faces from a shape made of closed planar wires (nesting
    /// decides outer boundaries and holes).
    pub fn faces_from_wires(wires: &Shape) -> Result<Shape> {
        Shape::wrap(ffi::faces_from_wires(wires.raw()))
    }

    /// Outer boundary wire of a face.
    pub fn outer_wire(&self) -> Result<Shape> {
        Shape::wrap(ffi::face_outer_wire(self.raw()))
    }
}

/// One segment of a profile loop, in sketch coordinates.
#[derive(Debug, Clone, PartialEq)]
pub enum Segment {
    /// Straight line.
    Line { from: Vec2, to: Vec2 },
    /// Circular arc through three points.
    Arc3 { start: Vec2, mid: Vec2, end: Vec2 },
    /// Circular arc around `center` from `start` to `end`, counter-clockwise
    /// (about the sketch normal) when `ccw`. The radius is |start − center|.
    ArcCenter {
        center: Vec2,
        start: Vec2,
        end: Vec2,
        ccw: bool,
    },
    /// Full circle; must be the only segment of its loop.
    Circle { center: Vec2, radius: f64 },
    /// Piece of the ellipse with centre `center`, major-axis vector `major`
    /// (its length is the major radius) and minor ÷ major radius `ratio`,
    /// from `start` to `end` (both on the ellipse), counter-clockwise when
    /// `ccw`. A ratio above 1 is allowed: the axes swap roles.
    EllipseArc {
        center: Vec2,
        major: Vec2,
        ratio: f64,
        start: Vec2,
        end: Vec2,
        ccw: bool,
    },
    /// Full ellipse; must be the only segment of its loop.
    Ellipse {
        center: Vec2,
        major: Vec2,
        ratio: f64,
    },
    /// Piece of a non-rational B-spline from parameter `u0` to `u1`
    /// (`u1 < u0` runs against the curve). `knots` is the full knot vector
    /// (`poles.len() + degree + 1` values, non-decreasing).
    BSpline {
        degree: usize,
        poles: Vec<Vec2>,
        knots: Vec<f64>,
        u0: f64,
        u1: f64,
    },
}

/// De Boor evaluation of a B-spline at `u` (clamped to the domain).
fn bspline_point(degree: usize, poles: &[Vec2], knots: &[f64], u: f64) -> Vec2 {
    let n = poles.len();
    let p = degree;
    if n == 0 || knots.len() != n + p + 1 {
        return [f64::NAN; 2];
    }
    let u = u.clamp(knots[p], knots[n]);
    let mut k = p;
    while k + 1 < n && u >= knots[k + 1] {
        k += 1;
    }
    let mut d: Vec<Vec2> = (0..=p).map(|j| poles[j + k - p]).collect();
    for r in 1..=p {
        for j in (r..=p).rev() {
            let i = j + k - p;
            let den = knots[i + p + 1 - r] - knots[i];
            let a = if den.abs() < 1e-300 {
                0.0
            } else {
                (u - knots[i]) / den
            };
            d[j] = [
                (1.0 - a) * d[j - 1][0] + a * d[j][0],
                (1.0 - a) * d[j - 1][1] + a * d[j][1],
            ];
        }
    }
    d[p]
}

impl Segment {
    fn start(&self) -> Vec2 {
        match *self {
            Segment::Line { from, .. } => from,
            Segment::Arc3 { start, .. }
            | Segment::ArcCenter { start, .. }
            | Segment::EllipseArc { start, .. } => start,
            Segment::Circle { center, radius } => [center[0] + radius, center[1]],
            Segment::Ellipse { center, major, .. } => [center[0] + major[0], center[1] + major[1]],
            Segment::BSpline {
                degree,
                ref poles,
                ref knots,
                u0,
                ..
            } => bspline_point(degree, poles, knots, u0),
        }
    }

    fn end(&self) -> Vec2 {
        match *self {
            Segment::Line { to, .. } => to,
            Segment::Arc3 { end, .. }
            | Segment::ArcCenter { end, .. }
            | Segment::EllipseArc { end, .. } => end,
            Segment::BSpline {
                degree,
                ref poles,
                ref knots,
                u1,
                ..
            } => bspline_point(degree, poles, knots, u1),
            Segment::Circle { .. } | Segment::Ellipse { .. } => self.start(),
        }
    }

    /// The whole closed curve of its loop.
    fn is_full(&self) -> bool {
        matches!(self, Segment::Circle { .. } | Segment::Ellipse { .. })
    }

    /// FFI form; variable-length payloads (ellipse axes, spline poles and
    /// knots) go to `data`, which the segment indexes.
    fn to_ffi(&self, loop_index: u32, data: &mut Vec<f64>) -> ffi::ProfileSeg {
        let mut s = ffi::ProfileSeg {
            kind: 0,
            loop_index,
            x0: 0.0,
            y0: 0.0,
            x1: 0.0,
            y1: 0.0,
            x2: 0.0,
            y2: 0.0,
            ccw: true,
            data_start: data.len() as u32,
            data_len: 0,
        };
        let (k, a, b, c) = match *self {
            Segment::Line { from, to } => (0, from, to, [0.0; 2]),
            Segment::Arc3 { start, mid, end } => (1, start, mid, end),
            Segment::ArcCenter {
                center,
                start,
                end,
                ccw,
            } => {
                s.ccw = ccw;
                (2, center, start, end)
            }
            Segment::Circle { center, radius } => (3, center, [radius, 0.0], [0.0; 2]),
            Segment::EllipseArc {
                center,
                major,
                ratio,
                start,
                end,
                ccw,
            } => {
                s.ccw = ccw;
                data.extend([major[0], major[1], ratio]);
                (4, center, start, end)
            }
            Segment::Ellipse {
                center,
                major,
                ratio,
            } => {
                data.extend([major[0], major[1], ratio]);
                (5, center, [0.0; 2], [0.0; 2])
            }
            Segment::BSpline {
                degree,
                ref poles,
                ref knots,
                u0,
                u1,
            } => {
                // [degree, n, poles (2n), knots (n + degree + 1), u0, u1]
                data.extend([degree as f64, poles.len() as f64]);
                data.extend(poles.iter().flatten());
                data.extend(knots.iter());
                data.extend([u0, u1]);
                (6, [0.0; 2], self.start(), self.end())
            }
        };
        s.kind = k;
        s.data_len = data.len() as u32 - s.data_start;
        [s.x0, s.y0, s.x1, s.y1, s.x2, s.y2] = [a[0], a[1], b[0], b[1], c[0], c[1]];
        s
    }

    fn check(&self, li: usize) -> Result<()> {
        let bad = |m: &str| Err(OcctError::InvalidInput(format!("loop {li}: {m}")));
        match self {
            Segment::EllipseArc { major, ratio, .. } | Segment::Ellipse { major, ratio, .. } => {
                // Written to also reject NaN.
                let ok = major[0].hypot(major[1]) > 1e-9 && ratio.abs() > 1e-9;
                if !ok {
                    return bad("ellipse radii must be > 0");
                }
            }
            Segment::BSpline {
                degree,
                poles,
                knots,
                u0,
                u1,
            } => {
                if *degree < 1 || poles.len() < degree + 1 {
                    return bad("B-spline needs at least degree + 1 poles");
                }
                if knots.len() != poles.len() + degree + 1 || knots.windows(2).any(|w| w[1] < w[0])
                {
                    return bad(
                        "B-spline knots must be non-decreasing, poles + degree + 1 of them",
                    );
                }
                let (lo, hi) = (knots[*degree], knots[poles.len()]);
                let inside = |u: f64| u >= lo - 1e-12 && u <= hi + 1e-12;
                if !inside(*u0) || !inside(*u1) || (u1 - u0).abs() < 1e-12 {
                    return bad("B-spline piece must lie inside the knot range and not be empty");
                }
            }
            _ => {}
        }
        Ok(())
    }
}

/// A planar region in a 2D sketch frame, built from closed loops of
/// segments. The first loop is the outer boundary, the others are holes.
/// Loop direction does not matter: the face is re-oriented so its normal is
/// the sketch normal (`frame.z`) and sketch X is `frame.x`, Y = Z × X.
#[derive(Debug, Clone, PartialEq)]
pub struct Profile {
    pub frame: Frame,
    pub loops: Vec<Vec<Segment>>,
}

impl Profile {
    /// Empty profile in `frame`.
    pub fn new(frame: Frame) -> Self {
        Profile {
            frame,
            loops: Vec::new(),
        }
    }

    /// Add a closed loop (builder style). The first loop is the outer one.
    pub fn with_loop(mut self, segments: Vec<Segment>) -> Self {
        self.loops.push(segments);
        self
    }

    /// Add a closed polygon loop through `points`.
    pub fn with_polygon(self, points: &[Vec2]) -> Self {
        let segs = (0..points.len())
            .map(|i| Segment::Line {
                from: points[i],
                to: points[(i + 1) % points.len()],
            })
            .collect();
        self.with_loop(segs)
    }

    /// Add an axis-aligned rectangle loop.
    pub fn with_rect(self, min: Vec2, max: Vec2) -> Self {
        self.with_polygon(&[min, [max[0], min[1]], max, [min[0], max[1]]])
    }

    /// Add a full-circle loop.
    pub fn with_circle(self, center: Vec2, radius: f64) -> Self {
        self.with_loop(vec![Segment::Circle { center, radius }])
    }

    fn validate(&self) -> Result<(Vec<ffi::ProfileSeg>, Vec<f64>)> {
        if self.loops.is_empty() {
            return Err(OcctError::InvalidInput("profile has no loops".into()));
        }
        let mut out = Vec::new();
        let mut data = Vec::new();
        for (li, lp) in self.loops.iter().enumerate() {
            if lp.is_empty() {
                return Err(OcctError::InvalidInput(format!("loop {li} is empty")));
            }
            for s in lp {
                s.check(li)?;
            }
            let has_circle = lp.iter().any(Segment::is_full);
            if has_circle && lp.len() != 1 {
                return Err(OcctError::InvalidInput(format!(
                    "loop {li}: a full circle or ellipse must be the only segment of its loop"
                )));
            }
            if !has_circle {
                if lp.len() < 2 {
                    return Err(OcctError::InvalidInput(format!(
                        "loop {li} needs at least two segments"
                    )));
                }
                let scale = lp
                    .iter()
                    .flat_map(|s| [s.start(), s.end()])
                    .fold(1.0_f64, |m, p| m.max(p[0].abs()).max(p[1].abs()));
                for i in 0..lp.len() {
                    let a = lp[i].end();
                    let b = lp[(i + 1) % lp.len()].start();
                    if (a[0] - b[0]).hypot(a[1] - b[1]) > 1e-9 * scale {
                        return Err(OcctError::InvalidInput(format!(
                            "loop {li}: segment {i} ends at {a:?} but the next starts at {b:?}"
                        )));
                    }
                }
            }
            out.extend(lp.iter().map(|s| s.to_ffi(li as u32, &mut data)));
        }
        Ok((out, data))
    }

    /// The planar face (outer loop minus holes).
    pub fn face(&self) -> Result<Shape> {
        let (segs, data) = self.validate()?;
        Shape::wrap(ffi::make_profile(&self.frame.ax3(), &segs, &data, true))
    }

    /// The loops as wires (a wire for one loop, a compound of wires
    /// otherwise), e.g. as loft sections or sweep paths.
    pub fn wires(&self) -> Result<Shape> {
        let (segs, data) = self.validate()?;
        Shape::wrap(ffi::make_profile(&self.frame.ax3(), &segs, &data, false))
    }
}
