//! Small vector types and the setup frame. Everything in gc-cam is in the
//! setup's work coordinate system (WCS): millimetres, +Z along the spindle
//! axis away from the part, so a tool always cuts downwards.

use serde::{Deserialize, Serialize};

pub type P2 = [f64; 2];
pub type P3 = [f64; 3];

pub fn add(a: P2, b: P2) -> P2 {
    [a[0] + b[0], a[1] + b[1]]
}
pub fn sub(a: P2, b: P2) -> P2 {
    [a[0] - b[0], a[1] - b[1]]
}
pub fn scale(a: P2, s: f64) -> P2 {
    [a[0] * s, a[1] * s]
}
pub fn dot(a: P2, b: P2) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}
pub fn cross(a: P2, b: P2) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}
pub fn len(a: P2) -> f64 {
    a[0].hypot(a[1])
}
pub fn dist(a: P2, b: P2) -> f64 {
    len(sub(a, b))
}
pub fn lerp(a: P2, b: P2, t: f64) -> P2 {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}
pub fn norm(a: P2) -> P2 {
    let l = len(a);
    if l < 1e-15 {
        [0.0, 0.0]
    } else {
        [a[0] / l, a[1] / l]
    }
}
/// Left normal (rotated +90°).
pub fn perp(a: P2) -> P2 {
    [-a[1], a[0]]
}
pub fn dist3(a: P3, b: P3) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}
pub fn xy(p: P3) -> P2 {
    [p[0], p[1]]
}

/// Distance from `p` to segment `a`–`b`, and the parameter of the nearest point.
pub fn seg_dist(p: P2, a: P2, b: P2) -> (f64, f64) {
    let ab = sub(b, a);
    let l2 = dot(ab, ab);
    let t = if l2 < 1e-24 {
        0.0
    } else {
        (dot(sub(p, a), ab) / l2).clamp(0.0, 1.0)
    };
    (dist(p, lerp(a, b, t)), t)
}

/// Axis-aligned box.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Bbox {
    pub min: P3,
    pub max: P3,
}

impl Bbox {
    pub fn empty() -> Self {
        Self {
            min: [f64::INFINITY; 3],
            max: [f64::NEG_INFINITY; 3],
        }
    }
    pub fn add(&mut self, p: P3) {
        for (k, v) in p.iter().enumerate() {
            self.min[k] = self.min[k].min(*v);
            self.max[k] = self.max[k].max(*v);
        }
    }
    pub fn is_empty(&self) -> bool {
        self.min[0] > self.max[0]
    }
    pub fn size(&self) -> P3 {
        [
            self.max[0] - self.min[0],
            self.max[1] - self.min[1],
            self.max[2] - self.min[2],
        ]
    }
}

/// A rigid frame given by origin and axes in model space. `to_local` maps a
/// model point into the frame, which is how part geometry enters the WCS.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Frame {
    pub origin: P3,
    pub x: P3,
    pub y: P3,
    pub z: P3,
}

impl Default for Frame {
    fn default() -> Self {
        Self {
            origin: [0.0; 3],
            x: [1.0, 0.0, 0.0],
            y: [0.0, 1.0, 0.0],
            z: [0.0, 0.0, 1.0],
        }
    }
}

impl Frame {
    pub fn to_local(&self, p: P3) -> P3 {
        let d = [
            p[0] - self.origin[0],
            p[1] - self.origin[1],
            p[2] - self.origin[2],
        ];
        [dot3(d, self.x), dot3(d, self.y), dot3(d, self.z)]
    }
    pub fn to_world(&self, p: P3) -> P3 {
        let mut o = self.origin;
        for (k, v) in o.iter_mut().enumerate() {
            *v += self.x[k] * p[0] + self.y[k] * p[1] + self.z[k] * p[2];
        }
        o
    }
}

pub fn dot3(a: P3, b: P3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub fn cross3(a: P3, b: P3) -> P3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
pub fn norm3(a: P3) -> P3 {
    let l = dot3(a, a).sqrt();
    if l < 1e-15 {
        [0.0, 0.0, 0.0]
    } else {
        [a[0] / l, a[1] / l, a[2] / l]
    }
}
