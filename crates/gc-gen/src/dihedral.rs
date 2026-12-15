//! Dihedral statistics of a triangle mesh: the angle between the normals of
//! the two triangles at every edge, after welding vertices that sit at the
//! same position (an STL or a per-face tessellation repeats them). Used to
//! put a number on how faceted an output is: a smooth surface tessellated
//! finely has small angles everywhere except at its real edges.

use crate::mesh::Mesh;
use serde::Serialize;
use std::collections::HashMap;

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct DihedralStats {
    pub triangles: usize,
    pub edges: usize,
    pub median_deg: f64,
    pub p90_deg: f64,
    pub max_deg: f64,
    /// Fraction of edges whose dihedral exceeds 20°.
    pub over_20_frac: f64,
    /// Edges used by other than two triangles after welding.
    pub non_manifold_edges: usize,
}

fn normal(m: &Mesh, t: usize) -> [f64; 3] {
    let [a, b, c] = m.tri(t);
    let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [
        u[1] * v[2] - u[2] * v[1],
        u[2] * v[0] - u[0] * v[2],
        u[0] * v[1] - u[1] * v[0],
    ];
    let l = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
    if l > 0.0 {
        n.map(|x| x / l)
    } else {
        [0.0; 3]
    }
}

/// Statistics over every manifold edge; `skip` excludes edges (by the two
/// triangle indices) — e.g. a B-rep's own edges between different faces.
pub fn stats_with(m: &Mesh, skip: &dyn Fn(usize, usize) -> bool) -> DihedralStats {
    let mut id: HashMap<[u32; 3], u32> = HashMap::new();
    let mut weld = Vec::with_capacity(m.positions.len() / 3);
    for v in m.positions.chunks(3) {
        let key = [v[0].to_bits(), v[1].to_bits(), v[2].to_bits()];
        let next = id.len() as u32;
        weld.push(*id.entry(key).or_insert(next));
    }
    let mut edges: HashMap<(u32, u32), Vec<usize>> = HashMap::new();
    for t in 0..m.n_tris() {
        let v = [
            weld[m.indices[3 * t] as usize],
            weld[m.indices[3 * t + 1] as usize],
            weld[m.indices[3 * t + 2] as usize],
        ];
        for k in 0..3 {
            let (a, b) = (v[k], v[(k + 1) % 3]);
            if a != b {
                edges.entry((a.min(b), a.max(b))).or_default().push(t);
            }
        }
    }
    let mut angles = Vec::with_capacity(edges.len());
    let mut bad = 0;
    for ts in edges.values() {
        if ts.len() != 2 {
            bad += 1;
            continue;
        }
        if skip(ts[0], ts[1]) {
            continue;
        }
        let (p, q) = (normal(m, ts[0]), normal(m, ts[1]));
        let c = (p[0] * q[0] + p[1] * q[1] + p[2] * q[2]).clamp(-1.0, 1.0);
        angles.push(c.acos().to_degrees());
    }
    angles.sort_by(f64::total_cmp);
    let pct = |f: f64| -> f64 {
        if angles.is_empty() {
            return 0.0;
        }
        angles[((angles.len() - 1) as f64 * f).round() as usize]
    };
    DihedralStats {
        triangles: m.n_tris(),
        edges: angles.len(),
        median_deg: pct(0.5),
        p90_deg: pct(0.9),
        max_deg: angles.last().copied().unwrap_or(0.0),
        over_20_frac: angles.iter().filter(|a| **a > 20.0).count() as f64
            / angles.len().max(1) as f64,
        non_manifold_edges: bad,
    }
}

pub fn stats(m: &Mesh) -> DihedralStats {
    stats_with(m, &|_, _| false)
}
