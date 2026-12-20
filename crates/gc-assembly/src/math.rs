//! Small rigid-motion helpers on top of nalgebra (stack-allocated 3×3 / 3-vectors).

use crate::model::Transform;
use nalgebra::{Matrix3, Vector3};

pub type M3 = Matrix3<f64>;
pub type V3 = Vector3<f64>;

/// A rigid frame: columns of `r` are the frame's x, y, z axes; `o` its origin.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Frame {
    pub r: M3,
    pub o: V3,
}

impl Frame {
    pub fn identity() -> Self {
        Frame {
            r: M3::identity(),
            o: V3::zeros(),
        }
    }

    pub fn translation(t: V3) -> Self {
        Frame {
            r: M3::identity(),
            o: t,
        }
    }

    pub fn rotation(r: M3) -> Self {
        Frame { r, o: V3::zeros() }
    }

    /// `self ∘ other` (apply `other` first).
    pub fn mul(&self, other: &Frame) -> Frame {
        Frame {
            r: self.r * other.r,
            o: self.r * other.o + self.o,
        }
    }

    pub fn inverse(&self) -> Frame {
        let rt = self.r.transpose();
        Frame {
            r: rt,
            o: -(rt * self.o),
        }
    }

    pub fn point(&self, p: V3) -> V3 {
        self.r * p + self.o
    }

    /// From a row-major 4×4 matrix; the rotation part is re-orthonormalised
    /// (Gram–Schmidt on columns) so slightly drifted inputs stay rigid.
    pub fn from_transform(t: &Transform) -> Frame {
        let c0 = V3::new(t[0], t[4], t[8]);
        let c1 = V3::new(t[1], t[5], t[9]);
        let x = normalize_or(c0, V3::x());
        let y = normalize_or(c1 - x * x.dot(&c1), any_perpendicular(x));
        let z = x.cross(&y);
        Frame {
            r: M3::from_columns(&[x, y, z]),
            o: V3::new(t[3], t[7], t[11]),
        }
    }

    pub fn to_transform(&self) -> Transform {
        let r = &self.r;
        [
            r[(0, 0)],
            r[(0, 1)],
            r[(0, 2)],
            self.o.x,
            r[(1, 0)],
            r[(1, 1)],
            r[(1, 2)],
            self.o.y,
            r[(2, 0)],
            r[(2, 1)],
            r[(2, 2)],
            self.o.z,
            0.0,
            0.0,
            0.0,
            1.0,
        ]
    }

    /// Frame from an origin, an x direction and a z direction (x is made
    /// orthogonal to z; degenerate inputs fall back to a perpendicular).
    pub fn from_axes(origin: [f64; 3], x: [f64; 3], z: [f64; 3]) -> Frame {
        let z = normalize_or(V3::from(z), V3::z());
        let x = V3::from(x);
        let x = normalize_or(x - z * z.dot(&x), any_perpendicular(z));
        let y = z.cross(&x);
        Frame {
            r: M3::from_columns(&[x, y, z]),
            o: V3::from(origin),
        }
    }
}

pub fn normalize_or(v: V3, fallback: V3) -> V3 {
    let n = v.norm();
    if n > 1e-12 {
        v / n
    } else {
        fallback
    }
}

pub fn any_perpendicular(v: V3) -> V3 {
    let a = if v.x.abs() < 0.9 { V3::x() } else { V3::y() };
    normalize_or(v.cross(&a), V3::z())
}

/// Rotation matrix of a rotation vector (Rodrigues).
pub fn exp_so3(w: V3) -> M3 {
    let th2 = w.norm_squared();
    if th2 < 1e-24 {
        return M3::identity() + skew(w);
    }
    let th = th2.sqrt();
    let k = skew(w / th);
    M3::identity() + k * th.sin() + k * k * (1.0 - th.cos())
}

/// Rotation vector of a rotation matrix; zero only at the identity.
pub fn log_so3(r: &M3) -> V3 {
    let w = V3::new(
        r[(2, 1)] - r[(1, 2)],
        r[(0, 2)] - r[(2, 0)],
        r[(1, 0)] - r[(0, 1)],
    ) * 0.5;
    let s = w.norm();
    let c = ((r.trace() - 1.0) * 0.5).clamp(-1.0, 1.0);
    let th = s.atan2(c);
    if s < 1e-12 {
        if c > 0.0 {
            return w;
        }
        // 180°: axis from the symmetric part (rare; the residual is maximal here anyway).
        let b = (r + M3::identity()) * 0.5;
        let mut best = 0;
        for i in 1..3 {
            if b[(i, i)] > b[(best, best)] {
                best = i;
            }
        }
        let axis = normalize_or(b.column(best).into_owned(), V3::x());
        return axis * std::f64::consts::PI;
    }
    w * (th / s)
}

pub fn skew(v: V3) -> M3 {
    M3::new(0.0, -v.z, v.y, v.z, 0.0, -v.x, -v.y, v.x, 0.0)
}

pub fn rot_x(a: f64) -> M3 {
    let (s, c) = a.sin_cos();
    M3::new(1.0, 0.0, 0.0, 0.0, c, -s, 0.0, s, c)
}

pub fn rot_y(a: f64) -> M3 {
    let (s, c) = a.sin_cos();
    M3::new(c, 0.0, s, 0.0, 1.0, 0.0, -s, 0.0, c)
}

pub fn rot_z(a: f64) -> M3 {
    let (s, c) = a.sin_cos();
    M3::new(c, -s, 0.0, s, c, 0.0, 0.0, 0.0, 1.0)
}

/// Rotation about a unit `axis` by `a` radians.
pub fn rot_axis(axis: V3, a: f64) -> M3 {
    exp_so3(normalize_or(axis, V3::z()) * a)
}

/// Wrap an angle to (−π, π].
pub fn wrap(a: f64) -> f64 {
    let t = std::f64::consts::TAU;
    let w = a - t * (a / t).round();
    if w <= -std::f64::consts::PI {
        w + t
    } else {
        w
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exp_log_roundtrip() {
        for w in [
            V3::new(0.1, -0.2, 0.3),
            V3::new(0.0, 0.0, 3.0),
            V3::new(1e-9, 0.0, 0.0),
        ] {
            let r = exp_so3(w);
            assert!((log_so3(&r) - w).norm() < 1e-9, "{w:?}");
            assert!((r.transpose() * r - M3::identity()).norm() < 1e-12);
        }
        let half = log_so3(&rot_x(std::f64::consts::PI));
        assert!((half.norm() - std::f64::consts::PI).abs() < 1e-9);
    }

    #[test]
    fn transform_roundtrip() {
        let f = Frame {
            r: exp_so3(V3::new(0.3, 0.2, -1.0)),
            o: V3::new(1.0, 2.0, 3.0),
        };
        let g = Frame::from_transform(&f.to_transform());
        assert!((g.r - f.r).norm() < 1e-12 && (g.o - f.o).norm() < 1e-12);
        let id = f.mul(&f.inverse());
        assert!((id.r - M3::identity()).norm() < 1e-12 && id.o.norm() < 1e-12);
    }
}
