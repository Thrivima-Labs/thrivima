//! CSG tree produced by evaluation. Leaves are already tessellated with
//! OpenSCAD-compatible vertex placement so downstream kernels (Manifold for
//! preview, OCCT for exact mode) see the same geometry OpenSCAD would.

use serde::{Deserialize, Serialize};

/// Row-major 4x4 affine matrix.
pub type Mat4 = [f64; 16];

pub const IDENTITY: Mat4 = [
    1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
];

/// Fragment settings captured where a curved operation is instantiated, for
/// operations whose segment count depends on the resulting geometry.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Fragments {
    #[serde(rename = "fn")]
    pub fn_: f64,
    pub fa: f64,
    pub fs: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Node {
    Empty,
    /// Closed triangle mesh, counter-clockwise (outward) winding.
    Mesh {
        vertices: Vec<[f64; 3]>,
        triangles: Vec<[u32; 3]>,
        /// Shape the mesh came from (for exact-mode rebuilding with B-rep).
        #[serde(skip_serializing_if = "Option::is_none")]
        prim: Option<Prim3>,
    },
    /// 2D region: contours combined with the even-odd rule.
    Polygon {
        contours: Vec<Vec<[f64; 2]>>,
    },
    Transform {
        matrix: Mat4,
        children: Vec<Node>,
    },
    Color {
        rgba: [f64; 4],
        children: Vec<Node>,
    },
    Union {
        children: Vec<Node>,
    },
    Difference {
        children: Vec<Node>,
    },
    Intersection {
        children: Vec<Node>,
    },
    Hull {
        children: Vec<Node>,
    },
    Minkowski {
        children: Vec<Node>,
    },
    LinearExtrude {
        height: f64,
        center: bool,
        twist: f64,
        /// `None` → derive from fragments and twist.
        slices: Option<u32>,
        scale: [f64; 2],
        frag: Fragments,
        children: Vec<Node>,
    },
    RotateExtrude {
        angle: f64,
        frag: Fragments,
        children: Vec<Node>,
    },
    Offset {
        r: Option<f64>,
        delta: Option<f64>,
        chamfer: bool,
        frag: Fragments,
        children: Vec<Node>,
    },
    Projection {
        cut: bool,
        children: Vec<Node>,
    },
    Resize {
        size: [f64; 3],
        auto: [bool; 3],
        children: Vec<Node>,
    },
}

/// Analytic description of a tessellated primitive.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Prim3 {
    Cube {
        size: [f64; 3],
        center: bool,
    },
    Sphere {
        r: f64,
    },
    Cylinder {
        h: f64,
        r1: f64,
        r2: f64,
        center: bool,
    },
    Polyhedron,
}

impl Node {
    pub fn children(&self) -> &[Node] {
        match self {
            Node::Transform { children, .. }
            | Node::Color { children, .. }
            | Node::Union { children }
            | Node::Difference { children }
            | Node::Intersection { children }
            | Node::Hull { children }
            | Node::Minkowski { children }
            | Node::LinearExtrude { children, .. }
            | Node::RotateExtrude { children, .. }
            | Node::Offset { children, .. }
            | Node::Projection { children, .. }
            | Node::Resize { children, .. } => children,
            Node::Empty | Node::Mesh { .. } | Node::Polygon { .. } => &[],
        }
    }

    /// Number of nodes in the tree (for budgets and stats).
    pub fn count(&self) -> usize {
        1 + self.children().iter().map(Node::count).sum::<usize>()
    }

    /// Wrap a list of nodes as a single node (implicit union).
    pub fn group(mut nodes: Vec<Node>) -> Node {
        nodes.retain(|n| *n != Node::Empty);
        match nodes.len() {
            0 => Node::Empty,
            1 => nodes.pop().expect("one node"),
            _ => Node::Union { children: nodes },
        }
    }
}

// ---------------------------------------------------------------- matrices

pub fn mat_mul(a: &Mat4, b: &Mat4) -> Mat4 {
    let mut r = [0.0; 16];
    for i in 0..4 {
        for j in 0..4 {
            r[i * 4 + j] = (0..4).map(|k| a[i * 4 + k] * b[k * 4 + j]).sum();
        }
    }
    r
}

pub fn translate(v: [f64; 3]) -> Mat4 {
    [
        1., 0., 0., v[0], 0., 1., 0., v[1], 0., 0., 1., v[2], 0., 0., 0., 1.,
    ]
}

pub fn scale(v: [f64; 3]) -> Mat4 {
    [
        v[0], 0., 0., 0., 0., v[1], 0., 0., 0., 0., v[2], 0., 0., 0., 0., 1.,
    ]
}

/// OpenSCAD `rotate([x, y, z])`: rotate about X, then Y, then Z.
pub fn rotate_euler(a: [f64; 3]) -> Mat4 {
    let (sx, cx) = (sin_deg(a[0]), cos_deg(a[0]));
    let (sy, cy) = (sin_deg(a[1]), cos_deg(a[1]));
    let (sz, cz) = (sin_deg(a[2]), cos_deg(a[2]));
    let rx = [
        1., 0., 0., 0., 0., cx, -sx, 0., 0., sx, cx, 0., 0., 0., 0., 1.,
    ];
    let ry = [
        cy, 0., sy, 0., 0., 1., 0., 0., -sy, 0., cy, 0., 0., 0., 0., 1.,
    ];
    let rz = [
        cz, -sz, 0., 0., sz, cz, 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
    ];
    mat_mul(&rz, &mat_mul(&ry, &rx))
}

/// Rotation by `angle` degrees about axis `v`.
pub fn rotate_axis(angle: f64, v: [f64; 3]) -> Mat4 {
    let n = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if n == 0.0 {
        return IDENTITY;
    }
    let (x, y, z) = (v[0] / n, v[1] / n, v[2] / n);
    let (s, c) = (sin_deg(angle), cos_deg(angle));
    let t = 1.0 - c;
    [
        t * x * x + c,
        t * x * y - s * z,
        t * x * z + s * y,
        0.,
        t * x * y + s * z,
        t * y * y + c,
        t * y * z - s * x,
        0.,
        t * x * z - s * y,
        t * y * z + s * x,
        t * z * z + c,
        0.,
        0.,
        0.,
        0.,
        1.,
    ]
}

/// Reflection across the plane through the origin with normal `v`.
pub fn mirror(v: [f64; 3]) -> Mat4 {
    let n2 = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
    if n2 == 0.0 {
        return IDENTITY;
    }
    let mut m = IDENTITY;
    for i in 0..3 {
        for j in 0..3 {
            m[i * 4 + j] -= 2.0 * v[i] * v[j] / n2;
        }
    }
    m
}

// ---------------------------------------------------------------- exact trig

/// Degree-based sine that is exact at multiples of 30° and 90°, like OpenSCAD.
pub fn sin_deg(x: f64) -> f64 {
    if !x.is_finite() {
        return f64::NAN;
    }
    let mut a = x % 360.0;
    if a < 0.0 {
        a += 360.0;
    }
    let (neg, a) = if a >= 180.0 {
        (true, a - 180.0)
    } else {
        (false, a)
    };
    let a = if a > 90.0 { 180.0 - a } else { a };
    let v = if a == 0.0 {
        0.0
    } else if a == 30.0 {
        0.5
    } else if a == 90.0 {
        1.0
    } else {
        a.to_radians().sin()
    };
    if neg {
        -v
    } else {
        v
    }
}

pub fn cos_deg(x: f64) -> f64 {
    sin_deg(x + 90.0)
}
