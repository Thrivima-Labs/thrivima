//! Exact 3D curves: lines, arcs, splines, circles and helices, as loose
//! edges or chained into one wire (3D sketches, helix and spiral features,
//! sweep and pipe paths).

use crate::error::Result;
use crate::ffi;
use crate::ops::OpResult;
use crate::shape::{shape_list, Shape, Vec3};

/// One 3D curve.
#[derive(Debug, Clone, PartialEq)]
pub enum Curve3 {
    Line(Vec3, Vec3),
    /// Circular arc through start, a point on it, and end.
    Arc3(Vec3, Vec3, Vec3),
    /// Interpolating spline through the points (`closed`: periodic).
    Spline {
        points: Vec<Vec3>,
        closed: bool,
    },
    Circle {
        center: Vec3,
        normal: Vec3,
        radius: f64,
    },
    /// Exact helix on a cylinder (cone when `taper` ≠ 0, a half-angle in
    /// radians that widens along the axis): starts at `origin + radius·x`.
    Helix {
        origin: Vec3,
        axis: Vec3,
        x: Vec3,
        radius: f64,
        pitch: f64,
        turns: f64,
        left_handed: bool,
        taper: f64,
    },
}

impl Curve3 {
    fn encode(&self, data: &mut Vec<f64>) -> u8 {
        match self {
            Curve3::Line(a, b) => {
                data.extend(a);
                data.extend(b);
                0
            }
            Curve3::Arc3(a, m, b) => {
                data.extend(a);
                data.extend(m);
                data.extend(b);
                1
            }
            Curve3::Spline { points, closed } => {
                for p in points {
                    data.extend(p);
                }
                if *closed {
                    3
                } else {
                    2
                }
            }
            Curve3::Circle {
                center,
                normal,
                radius,
            } => {
                data.extend(center);
                data.extend(normal);
                data.push(*radius);
                4
            }
            Curve3::Helix {
                origin,
                axis,
                x,
                radius,
                pitch,
                turns,
                left_handed,
                taper,
            } => {
                data.extend(origin);
                data.extend(axis);
                data.extend(x);
                data.extend([
                    *radius,
                    *pitch,
                    *turns,
                    if *left_handed { 1.0 } else { 0.0 },
                    *taper,
                ]);
                5
            }
        }
    }
}

fn build(curves: &[Curve3], wire: bool) -> Result<Shape> {
    let mut kinds = Vec::with_capacity(curves.len());
    let mut offsets = vec![0u32];
    let mut data = Vec::new();
    for c in curves {
        kinds.push(c.encode(&mut data));
        offsets.push(data.len() as u32);
    }
    Shape::wrap(ffi::make_curve3d(&kinds, &offsets, &data, wire))
}

impl Shape {
    /// The curves as separate edges in a compound.
    pub fn curves(curves: &[Curve3]) -> Result<Shape> {
        build(curves, false)
    }

    /// The curves chained end to end into one wire, in any order or
    /// direction; fails when they do not form a single path.
    pub fn path_wire(curves: &[Curve3]) -> Result<Shape> {
        build(curves, true)
    }

    /// The edges of `pieces` (edges, wires, compounds) chained into one wire.
    pub fn chain(pieces: &[Shape]) -> Result<Shape> {
        Shape::wrap(ffi::chain_edges(&shape_list(pieces)))
    }

    /// Points along every edge (in the shape's edge order), within
    /// `deflection` mm of the curve, for drawing.
    pub fn edge_samples(&self, deflection: f64) -> Result<Vec<Vec<Vec3>>> {
        let flat = ffi::sample_edges(self.raw(), deflection)?;
        let mut out = Vec::new();
        let mut i = 0;
        while i < flat.len() {
            let n = flat[i] as usize;
            i += 1;
            out.push(
                (0..n)
                    .map(|k| [flat[i + 3 * k], flat[i + 3 * k + 1], flat[i + 3 * k + 2]])
                    .collect(),
            );
            i += 3 * n;
        }
        Ok(out)
    }

    /// A rod (`r_inner` = 0) or tube along this path, its section normal to
    /// the path where the path starts. History inputs: 0 = section, 1 = path.
    pub fn pipe(&self, r_outer: f64, r_inner: f64) -> Result<OpResult> {
        OpResult::wrap(ffi::op_pipe(self.raw(), r_outer, r_inner), 2)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Profile, SweepMode, TopoKind};

    #[test]
    fn helix_length_and_ends() {
        let h = Shape::path_wire(&[Curve3::Helix {
            origin: [0.0; 3],
            axis: [0.0, 0.0, 1.0],
            x: [1.0, 0.0, 0.0],
            radius: 10.0,
            pitch: 5.0,
            turns: 3.0,
            left_handed: false,
            taper: 0.0,
        }])
        .unwrap();
        let e = h.edges().unwrap();
        assert_eq!(e.len(), 1);
        let want = 3.0 * (std::f64::consts::TAU * 10.0).hypot(5.0);
        assert!(
            (e[0].length - want).abs() < 1e-3,
            "{} vs {want}",
            e[0].length
        );
        assert!((e[0].start[0] - 10.0).abs() < 1e-6 && e[0].start[2].abs() < 1e-6);
        assert!((e[0].end[2] - 15.0).abs() < 1e-6, "{:?}", e[0].end);
    }

    #[test]
    fn chain_in_any_order_and_pipe_along_it() {
        // Three points in a line make no arc: a clean error, not a crash.
        let w = Shape::path_wire(&[Curve3::Arc3([0.0; 3], [1.0, 0.0, 0.0], [2.0, 0.0, 0.0])]);
        assert!(w.is_err());
        // An arc given before the line it starts from, and reversed, still chains.
        let r = 20.0;
        let m = r * (1.0 - 0.5f64.sqrt());
        let w = Shape::path_wire(&[
            Curve3::Arc3(
                [50.0 + r, 0.0, r],
                [50.0 + r - m, 0.0, r - (r - m)],
                [50.0, 0.0, 0.0],
            ),
            Curve3::Line([0.0, 0.0, 0.0], [50.0, 0.0, 0.0]),
        ])
        .unwrap();
        assert_eq!(w.count(TopoKind::Edge), 2);
        let w = Shape::path_wire(&[
            Curve3::Line([0.0, 0.0, 0.0], [0.0, 0.0, 40.0]),
            Curve3::Spline {
                points: vec![[0.0, 0.0, 40.0], [10.0, 5.0, 60.0], [30.0, 10.0, 70.0]],
                closed: false,
            },
        ])
        .unwrap();
        assert_eq!(w.count(TopoKind::Edge), 2);
        let disc = Profile::new(crate::Frame::default()).with_circle([0.0, 0.0], 2.0);
        let face = disc.face().unwrap();
        let pipe = face.sweep(&w, SweepMode::CorrectedFrenet).unwrap();
        let v = pipe.shape.mass_properties().unwrap().volume;
        assert!(v > 0.0);
    }

    #[test]
    fn pipe_along_a_helix_and_a_hollow_tube() {
        let h = Shape::path_wire(&[Curve3::Helix {
            origin: [0.0; 3],
            axis: [0.0, 0.0, 1.0],
            x: [1.0, 0.0, 0.0],
            radius: 20.0,
            pitch: 10.0,
            turns: 2.0,
            left_handed: false,
            taper: 0.0,
        }])
        .unwrap();
        let rod = h.pipe(2.0, 0.0).unwrap();
        let len = 2.0 * (std::f64::consts::TAU * 20.0).hypot(10.0);
        let v = rod.shape.mass_properties().unwrap().volume;
        let want = std::f64::consts::PI * 4.0 * len;
        assert!((v - want).abs() / want < 0.01, "{v} vs {want}");
        let line = Shape::path_wire(&[Curve3::Line([0.0; 3], [0.0, 100.0, 0.0])]).unwrap();
        let tube = line.pipe(5.0, 4.0).unwrap();
        let v = tube.shape.mass_properties().unwrap().volume;
        let want = std::f64::consts::PI * (25.0 - 16.0) * 100.0;
        assert!((v - want).abs() / want < 1e-6, "{v} vs {want}");
        let chained = Shape::chain(&[
            Shape::curves(&[Curve3::Line([0.0, 100.0, 0.0], [0.0, 100.0, 50.0])]).unwrap(),
            line,
        ])
        .unwrap();
        assert_eq!(chained.count(TopoKind::Edge), 2);
        let samples = chained.edge_samples(0.05).unwrap();
        assert_eq!(samples.len(), 2);
        assert!(samples.iter().all(|s| s.len() >= 2));
        let hs = h.edge_samples(0.05).unwrap();
        assert!(hs[0].len() > 20, "{}", hs[0].len());
    }

    #[test]
    fn disjoint_curves_are_not_a_path() {
        let r = Shape::path_wire(&[
            Curve3::Line([0.0; 3], [1.0, 0.0, 0.0]),
            Curve3::Line([5.0, 0.0, 0.0], [6.0, 0.0, 0.0]),
        ]);
        assert!(r.unwrap_err().to_string().contains("2 separate pieces"));
    }
}
