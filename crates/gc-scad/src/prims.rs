//! Primitive tessellation following OpenSCAD's documented fragment rules.

use crate::csg::{cos_deg, sin_deg, Node, Prim3};

/// Below this radius OpenSCAD uses the minimum 3 fragments.
const GRID_FINE: f64 = 0.000_000_953_674_316_406_25;

/// Upper bound on circle/arc/text tessellation segments to prevent OOM.
pub const MAX_FRAGMENTS: usize = 4096;

/// Number of segments for a circle of radius `r` (OpenSCAD `get_fragments_from_r`).
pub fn fragments(r: f64, fn_: f64, fs: f64, fa: f64) -> usize {
    if r < GRID_FINE || !r.is_finite() {
        return 3;
    }
    if fn_ > 0.0 {
        if !fn_.is_finite() {
            return MAX_FRAGMENTS;
        }
        return if fn_ >= 3.0 {
            (fn_ as usize).min(MAX_FRAGMENTS)
        } else {
            3
        };
    }
    if !fs.is_finite() || fs <= 0.0 || !fa.is_finite() || fa <= 0.0 {
        return 5;
    }
    let n = (360.0 / fa)
        .min(r * 2.0 * std::f64::consts::PI / fs)
        .max(5.0)
        .ceil();
    if !n.is_finite() {
        MAX_FRAGMENTS
    } else {
        (n as usize).min(MAX_FRAGMENTS)
    }
}

pub fn circle_points(r: f64, n: usize) -> Vec<[f64; 2]> {
    (0..n)
        .map(|i| {
            let phi = 360.0 * i as f64 / n as f64;
            [r * cos_deg(phi), r * sin_deg(phi)]
        })
        .collect()
}

pub fn cube(size: [f64; 3], center: bool) -> Node {
    if size.iter().any(|&s| s <= 0.0 || !s.is_finite()) {
        return Node::Empty;
    }
    let o = if center {
        [-size[0] / 2.0, -size[1] / 2.0, -size[2] / 2.0]
    } else {
        [0.0; 3]
    };
    let (x0, y0, z0) = (o[0], o[1], o[2]);
    let (x1, y1, z1) = (o[0] + size[0], o[1] + size[1], o[2] + size[2]);
    let vertices = vec![
        [x0, y0, z0],
        [x1, y0, z0],
        [x1, y1, z0],
        [x0, y1, z0],
        [x0, y0, z1],
        [x1, y0, z1],
        [x1, y1, z1],
        [x0, y1, z1],
    ];
    let quads = [
        [0, 3, 2, 1],
        [4, 5, 6, 7],
        [0, 1, 5, 4],
        [1, 2, 6, 5],
        [2, 3, 7, 6],
        [3, 0, 4, 7],
    ];
    let triangles = quads
        .iter()
        .flat_map(|q| [[q[0], q[1], q[2]], [q[0], q[2], q[3]]])
        .collect();
    Node::Mesh {
        vertices,
        triangles,
        prim: Some(Prim3::Cube { size, center }),
    }
}

pub fn sphere(r: f64, fn_: f64, fs: f64, fa: f64) -> Node {
    if r <= 0.0 || !r.is_finite() {
        return Node::Empty;
    }
    let n = fragments(r, fn_, fs, fa);
    let rings = n.div_ceil(2).max(1);
    let mut vertices = Vec::with_capacity(rings * n);
    for i in 0..rings {
        let phi = 180.0 * (i as f64 + 0.5) / rings as f64;
        let rr = r * sin_deg(phi);
        let z = r * cos_deg(phi);
        for p in circle_points(rr, n) {
            vertices.push([p[0], p[1], z]);
        }
    }
    let mut triangles = Vec::new();
    let idx = |ring: usize, k: usize| (ring * n + k % n) as u32;
    // Top cap (ring 0, viewed from +Z must be CCW).
    for k in 1..n - 1 {
        triangles.push([idx(0, 0), idx(0, k), idx(0, k + 1)]);
    }
    for ring in 0..rings - 1 {
        for k in 0..n {
            let (a, b) = (idx(ring, k), idx(ring, k + 1));
            let (c, d) = (idx(ring + 1, k), idx(ring + 1, k + 1));
            triangles.push([a, c, d]);
            triangles.push([a, d, b]);
        }
    }
    // Bottom cap (viewed from -Z must be CCW).
    let last = rings - 1;
    for k in 1..n - 1 {
        triangles.push([idx(last, 0), idx(last, k + 1), idx(last, k)]);
    }
    Node::Mesh {
        vertices,
        triangles,
        prim: Some(Prim3::Sphere { r }),
    }
}

pub fn cylinder(h: f64, r1: f64, r2: f64, center: bool, fn_: f64, fs: f64, fa: f64) -> Node {
    if !h.is_finite()
        || !r1.is_finite()
        || !r2.is_finite()
        || h <= 0.0
        || r1 < 0.0
        || r2 < 0.0
        || (r1 <= 0.0 && r2 <= 0.0)
    {
        return Node::Empty;
    }
    let n = fragments(r1.max(r2), fn_, fs, fa);
    let (z1, z2) = if center {
        (-h / 2.0, h / 2.0)
    } else {
        (0.0, h)
    };
    let mut vertices = Vec::new();
    let mut triangles = Vec::new();
    let ring = |r: f64, z: f64, v: &mut Vec<[f64; 3]>| -> Option<u32> {
        let start = v.len() as u32;
        if r > 0.0 {
            v.extend(circle_points(r, n).into_iter().map(|p| [p[0], p[1], z]));
            Some(start)
        } else {
            v.push([0.0, 0.0, z]);
            None
        }
    };
    let b = ring(r1, z1, &mut vertices);
    let apex_b = vertices.len() as u32 - 1;
    let t = ring(r2, z2, &mut vertices);
    let apex_t = vertices.len() as u32 - 1;
    let k = |s: u32, i: usize| s + (i % n) as u32;
    match (b, t) {
        (Some(b), Some(t)) => {
            for i in 0..n {
                triangles.push([k(b, i), k(b, i + 1), k(t, i + 1)]);
                triangles.push([k(b, i), k(t, i + 1), k(t, i)]);
            }
            for i in 1..n - 1 {
                triangles.push([b, k(b, i + 1), k(b, i)]);
                triangles.push([t, k(t, i), k(t, i + 1)]);
            }
        }
        (Some(b), None) => {
            for i in 0..n {
                triangles.push([k(b, i), k(b, i + 1), apex_t]);
            }
            for i in 1..n - 1 {
                triangles.push([b, k(b, i + 1), k(b, i)]);
            }
        }
        (None, Some(t)) => {
            for i in 0..n {
                triangles.push([apex_b, k(t, i + 1), k(t, i)]);
            }
            for i in 1..n - 1 {
                triangles.push([t, k(t, i), k(t, i + 1)]);
            }
        }
        (None, None) => return Node::Empty,
    }
    Node::Mesh {
        vertices,
        triangles,
        prim: Some(Prim3::Cylinder { h, r1, r2, center }),
    }
}

/// OpenSCAD polyhedron: faces list points clockwise when viewed from outside;
/// we reverse to CCW and triangulate each (possibly non-convex, planar) face.
pub fn polyhedron(points: Vec<[f64; 3]>, faces: Vec<Vec<usize>>) -> Result<Node, String> {
    let mut triangles = Vec::new();
    for (fi, f) in faces.iter().enumerate() {
        if let Some(&bad) = f.iter().find(|&&i| i >= points.len()) {
            return Err(format!(
                "polyhedron face {fi} references point {bad}, only {} points",
                points.len()
            ));
        }
        if f.len() < 3 {
            continue;
        }
        let ccw: Vec<usize> = f.iter().rev().copied().collect();
        for t in triangulate_face(&points, &ccw) {
            triangles.push([t[0] as u32, t[1] as u32, t[2] as u32]);
        }
    }
    Ok(Node::Mesh {
        vertices: points,
        triangles,
        prim: Some(Prim3::Polyhedron),
    })
}

/// Ear-clipping triangulation of a planar 3D polygon (indices into `pts`).
fn triangulate_face(pts: &[[f64; 3]], face: &[usize]) -> Vec<[usize; 3]> {
    if face.len() == 3 {
        return vec![[face[0], face[1], face[2]]];
    }
    // Newell normal → drop the dominant axis.
    let mut n = [0.0f64; 3];
    for i in 0..face.len() {
        let a = pts[face[i]];
        let b = pts[face[(i + 1) % face.len()]];
        n[0] += (a[1] - b[1]) * (a[2] + b[2]);
        n[1] += (a[2] - b[2]) * (a[0] + b[0]);
        n[2] += (a[0] - b[0]) * (a[1] + b[1]);
    }
    let ax = (0..3)
        .max_by(|&i, &j| n[i].abs().total_cmp(&n[j].abs()))
        .unwrap_or(2);
    let (u, v) = match ax {
        0 => (1, 2),
        1 => (2, 0),
        _ => (0, 1),
    };
    let flip = n[ax] < 0.0;
    let p2 = |i: usize| {
        let p = pts[i];
        if flip {
            [p[v], p[u]]
        } else {
            [p[u], p[v]]
        }
    };
    let mut idx: Vec<usize> = face.to_vec();
    let mut out = Vec::new();
    let cross = |a: [f64; 2], b: [f64; 2], c: [f64; 2]| {
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    };
    let mut guard = 0;
    while idx.len() > 3 && guard < 10_000 {
        guard += 1;
        let m = idx.len();
        let mut clipped = false;
        for i in 0..m {
            let (ia, ib, ic) = (idx[(i + m - 1) % m], idx[i], idx[(i + 1) % m]);
            let (a, b, c) = (p2(ia), p2(ib), p2(ic));
            if cross(a, b, c) <= 0.0 {
                continue;
            }
            let inside = idx.iter().any(|&j| {
                if j == ia || j == ib || j == ic {
                    return false;
                }
                let p = p2(j);
                cross(a, b, p) >= 0.0 && cross(b, c, p) >= 0.0 && cross(c, a, p) >= 0.0
            });
            if !inside {
                out.push([ia, ib, ic]);
                idx.remove(i);
                clipped = true;
                break;
            }
        }
        if !clipped {
            // Degenerate face: fall back to a fan.
            for k in 1..idx.len() - 1 {
                out.push([idx[0], idx[k], idx[k + 1]]);
            }
            return out;
        }
    }
    if idx.len() == 3 {
        out.push([idx[0], idx[1], idx[2]]);
    }
    out
}

pub fn square(size: [f64; 2], center: bool) -> Node {
    if !size[0].is_finite() || !size[1].is_finite() || size[0] <= 0.0 || size[1] <= 0.0 {
        return Node::Empty;
    }
    let (x0, y0) = if center {
        (-size[0] / 2.0, -size[1] / 2.0)
    } else {
        (0.0, 0.0)
    };
    Node::Polygon {
        contours: vec![vec![
            [x0, y0],
            [x0 + size[0], y0],
            [x0 + size[0], y0 + size[1]],
            [x0, y0 + size[1]],
        ]],
    }
}

pub fn circle(r: f64, fn_: f64, fs: f64, fa: f64) -> Node {
    if r <= 0.0 || !r.is_finite() {
        return Node::Empty;
    }
    Node::Polygon {
        contours: vec![circle_points(r, fragments(r, fn_, fs, fa))],
    }
}

pub fn polygon(points: Vec<[f64; 2]>, paths: Option<Vec<Vec<usize>>>) -> Result<Node, String> {
    let contours = match paths {
        None => vec![points],
        Some(paths) => paths
            .into_iter()
            .map(|p| {
                p.into_iter()
                    .map(|i| {
                        points
                            .get(i)
                            .copied()
                            .ok_or_else(|| format!("polygon path index {i} out of range"))
                    })
                    .collect::<Result<Vec<_>, _>>()
            })
            .collect::<Result<Vec<_>, _>>()?,
    };
    if contours.iter().all(|c| c.len() < 3) {
        return Ok(Node::Empty);
    }
    Ok(Node::Polygon { contours })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn volume(n: &Node) -> f64 {
        let Node::Mesh {
            vertices,
            triangles,
            ..
        } = n
        else {
            panic!("not a mesh")
        };
        triangles
            .iter()
            .map(|t| {
                let (a, b, c) = (
                    vertices[t[0] as usize],
                    vertices[t[1] as usize],
                    vertices[t[2] as usize],
                );
                (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
                    + a[2] * (b[0] * c[1] - b[1] * c[0]))
                    / 6.0
            })
            .sum()
    }

    #[test]
    fn fragments_match_openscad_rules() {
        assert_eq!(fragments(10.0, 0.0, 2.0, 12.0), 30); // min(360/12, 2π·10/2=31.4) → 30
        assert_eq!(fragments(1.0, 0.0, 2.0, 12.0), 5); // clamps to 5
        assert_eq!(fragments(1.0, 64.0, 2.0, 12.0), 64);
        assert_eq!(fragments(1.0, 2.0, 2.0, 12.0), 3);
    }

    #[test]
    fn primitives_are_closed_and_outward() {
        assert!((volume(&cube([1.0, 2.0, 3.0], false)) - 6.0).abs() < 1e-12);
        let s = sphere(10.0, 64.0, 2.0, 12.0);
        let v = volume(&s);
        assert!(
            v > 0.0 && (v - 4.0 / 3.0 * std::f64::consts::PI * 1000.0).abs() / v < 0.02,
            "{v}"
        );
        let c = cylinder(10.0, 5.0, 5.0, true, 100.0, 2.0, 12.0);
        let vc = volume(&c);
        assert!(
            (vc - std::f64::consts::PI * 250.0).abs() / vc < 0.01,
            "{vc}"
        );
        let cone = cylinder(10.0, 5.0, 0.0, false, 100.0, 2.0, 12.0);
        assert!(volume(&cone) > 0.0);
        let inv = cylinder(10.0, 0.0, 5.0, false, 100.0, 2.0, 12.0);
        assert!(volume(&inv) > 0.0);
    }

    #[test]
    fn polyhedron_clockwise_faces() {
        // Tetrahedron with OpenSCAD (clockwise-from-outside) faces.
        let p = polyhedron(
            vec![[0., 0., 0.], [1., 0., 0.], [0., 1., 0.], [0., 0., 1.]],
            vec![vec![0, 1, 2], vec![0, 3, 1], vec![0, 2, 3], vec![1, 3, 2]],
        )
        .unwrap();
        assert!((volume(&p) - 1.0 / 6.0).abs() < 1e-12);
    }
}
