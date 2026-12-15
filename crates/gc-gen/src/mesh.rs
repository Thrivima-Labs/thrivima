//! Isosurface extraction and mesh checks.
//!
//! Marching tetrahedra on the Kuhn split of every cube (6 tetrahedra around
//! the main diagonal). The split is the same in every cube, so neighbouring
//! cubes agree on their shared face diagonals and the piecewise-linear field
//! is continuous; a level that no sample takes exactly is then a regular
//! value and its isosurface is a closed 2-manifold. That is why this variant
//! of marching cubes was chosen: no ambiguous cases, watertight by
//! construction (and asserted by `check`, not assumed). Samples outside the
//! lattice count as 0, so the surface always closes.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::filter::Samples;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Mesh {
    /// xyz per vertex, mm.
    pub positions: Vec<f32>,
    /// Three vertex indices per triangle, counter-clockwise from outside.
    pub indices: Vec<u32>,
}

impl Mesh {
    pub fn n_tris(&self) -> usize {
        self.indices.len() / 3
    }
    pub fn vertex(&self, i: u32) -> [f64; 3] {
        let i = i as usize * 3;
        [
            self.positions[i] as f64,
            self.positions[i + 1] as f64,
            self.positions[i + 2] as f64,
        ]
    }
    pub fn tri(&self, t: usize) -> [[f64; 3]; 3] {
        [
            self.vertex(self.indices[3 * t]),
            self.vertex(self.indices[3 * t + 1]),
            self.vertex(self.indices[3 * t + 2]),
        ]
    }
    /// Enclosed volume (divergence theorem), mm^3.
    pub fn volume(&self) -> f64 {
        (0..self.n_tris())
            .map(|t| {
                let [a, b, c] = self.tri(t);
                dot(a, cross(b, c)) / 6.0
            })
            .sum()
    }
    pub fn area(&self) -> f64 {
        (0..self.n_tris()).map(|t| tri_area(&self.tri(t))).sum()
    }
    pub fn bbox(&self) -> ([f64; 3], [f64; 3]) {
        let mut lo = [f64::MAX; 3];
        let mut hi = [f64::MIN; 3];
        for v in self.positions.chunks(3) {
            for a in 0..3 {
                lo[a] = lo[a].min(v[a] as f64);
                hi[a] = hi[a].max(v[a] as f64);
            }
        }
        (lo, hi)
    }
    /// Binary STL (little endian), one facet per triangle.
    pub fn to_stl(&self, header: &str) -> Vec<u8> {
        let mut out = Vec::with_capacity(84 + 50 * self.n_tris());
        let mut h = [0u8; 80];
        for (i, b) in header.bytes().take(80).enumerate() {
            h[i] = b;
        }
        out.extend_from_slice(&h);
        out.extend_from_slice(&(self.n_tris() as u32).to_le_bytes());
        for t in 0..self.n_tris() {
            let p = self.tri(t);
            let n = normalize(cross(sub(p[1], p[0]), sub(p[2], p[0])));
            for v in n.iter().chain(p.iter().flatten()) {
                out.extend_from_slice(&(*v as f32).to_le_bytes());
            }
            out.extend_from_slice(&[0, 0]);
        }
        out
    }
    /// Read a binary STL and weld identical vertices.
    pub fn from_stl(bytes: &[u8]) -> Option<Mesh> {
        if bytes.len() < 84 {
            return None;
        }
        let n = u32::from_le_bytes(bytes[80..84].try_into().ok()?) as usize;
        if bytes.len() < 84 + 50 * n {
            return None;
        }
        let mut map: HashMap<[u32; 3], u32> = HashMap::new();
        let mut m = Mesh::default();
        for t in 0..n {
            let base = 84 + 50 * t + 12;
            for v in 0..3 {
                let mut key = [0u32; 3];
                for a in 0..3 {
                    let o = base + 12 * v + 4 * a;
                    key[a] = u32::from_le_bytes(bytes[o..o + 4].try_into().ok()?);
                }
                let next = map.len() as u32;
                let id = *map.entry(key).or_insert_with(|| {
                    for k in key {
                        m.positions.push(f32::from_bits(k));
                    }
                    next
                });
                m.indices.push(id);
            }
        }
        Some(m)
    }
}

pub(crate) fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
pub(crate) fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub(crate) fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
pub(crate) fn normalize(a: [f64; 3]) -> [f64; 3] {
    let l = dot(a, a).sqrt();
    if l > 0.0 {
        [a[0] / l, a[1] / l, a[2] / l]
    } else {
        [0.0; 3]
    }
}
pub(crate) fn tri_area(p: &[[f64; 3]; 3]) -> f64 {
    let c = cross(sub(p[1], p[0]), sub(p[2], p[0]));
    0.5 * dot(c, c).sqrt()
}

/// The 6 Kuhn tetrahedra of a cube, as corner indices (bit 0 = +x,
/// bit 1 = +y, bit 2 = +z), all sharing the 0-7 diagonal.
const KUHN: [[usize; 4]; 6] = [
    [0, 1, 3, 7],
    [0, 1, 5, 7],
    [0, 2, 3, 7],
    [0, 2, 6, 7],
    [0, 4, 5, 7],
    [0, 4, 6, 7],
];

/// Samples closer than this to the level are moved to `iso - SNAP`: the
/// surface then never passes within a few hundredths of a spacing of a
/// sample, so plateaus of values near the level cannot make sliver facets or
/// sub-layer lips. The remap is per sample, so the field stays consistent and
/// the surface closed.
pub const SNAP: f32 = 0.04;

/// Surface `{ v >= iso }` of a sample field. `iso` must lie in (0, 1].
pub fn isosurface(s: &Samples, iso: f32) -> Mesh {
    let (nx, ny, nz) = (s.nx as i64, s.ny as i64, s.nz as i64);
    // Padded index space [-1, n] so the out-of-range zeros close the surface.
    let px = nx + 2;
    let py = ny + 2;
    let key = |i: i64, j: i64, k: i64| -> u64 { ((i + 1) + px * ((j + 1) + py * (k + 1))) as u64 };
    let val = |i: i64, j: i64, k: i64| -> f32 {
        if i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz {
            0.0
        } else {
            let v = s.get(i as usize, j as usize, k as usize);
            if (v - iso).abs() < SNAP {
                iso - SNAP
            } else {
                v
            }
        }
    };
    let pos = |i: i64, j: i64, k: i64| -> [f64; 3] {
        [
            s.origin[0] + i as f64 * s.h,
            s.origin[1] + j as f64 * s.h,
            s.origin[2] + k as f64 * s.h,
        ]
    };
    let mut mesh = Mesh::default();
    let mut verts: HashMap<(u64, u64), u32> = HashMap::new();
    let mut cv = [0f32; 8];
    let mut cid = [(0i64, 0i64, 0i64); 8];
    for k in -1..nz {
        for j in -1..ny {
            for i in -1..nx {
                let mut any_in = false;
                let mut any_out = false;
                for c in 0..8 {
                    let p = (
                        i + (c & 1) as i64,
                        j + ((c >> 1) & 1) as i64,
                        k + ((c >> 2) & 1) as i64,
                    );
                    cid[c] = p;
                    cv[c] = val(p.0, p.1, p.2);
                    if cv[c] >= iso {
                        any_in = true;
                    } else {
                        any_out = true;
                    }
                }
                if !(any_in && any_out) {
                    continue;
                }
                for tet in KUHN {
                    let inside: Vec<usize> =
                        tet.iter().copied().filter(|&c| cv[c] >= iso).collect();
                    let outside: Vec<usize> =
                        tet.iter().copied().filter(|&c| cv[c] < iso).collect();
                    if inside.is_empty() || outside.is_empty() {
                        continue;
                    }
                    // Returns the vertex id and the edge midpoint. Orientation is
                    // decided on the midpoints (lattice positions, never
                    // degenerate) so a sliver triangle cannot flip.
                    let mut edge_vertex =
                        |a: usize, b: usize, mesh: &mut Mesh| -> (u32, [f64; 3]) {
                            let (ka, kb) = (
                                key(cid[a].0, cid[a].1, cid[a].2),
                                key(cid[b].0, cid[b].1, cid[b].2),
                            );
                            let k2 = if ka < kb { (ka, kb) } else { (kb, ka) };
                            let (pa, pb) = (
                                pos(cid[a].0, cid[a].1, cid[a].2),
                                pos(cid[b].0, cid[b].1, cid[b].2),
                            );
                            let id = *verts.entry(k2).or_insert_with(|| {
                                let (va, vb) = (cv[a] as f64, cv[b] as f64);
                                let t = ((iso as f64 - va) / (vb - va)).clamp(0.0, 1.0);
                                for ax in 0..3 {
                                    mesh.positions.push((pa[ax] + t * (pb[ax] - pa[ax])) as f32);
                                }
                                (mesh.positions.len() / 3 - 1) as u32
                            });
                            (
                                id,
                                [
                                    0.5 * (pa[0] + pb[0]),
                                    0.5 * (pa[1] + pb[1]),
                                    0.5 * (pa[2] + pb[2]),
                                ],
                            )
                        };
                    let centroid = |cs: &[usize]| {
                        let mut c = [0.0; 3];
                        for &q in cs {
                            let p = pos(cid[q].0, cid[q].1, cid[q].2);
                            for ax in 0..3 {
                                c[ax] += p[ax] / cs.len() as f64;
                            }
                        }
                        c
                    };
                    let outward = sub(centroid(&outside), centroid(&inside));
                    let emit = |a: (u32, [f64; 3]),
                                b: (u32, [f64; 3]),
                                c: (u32, [f64; 3]),
                                mesh: &mut Mesh| {
                        let n = cross(sub(b.1, a.1), sub(c.1, a.1));
                        if dot(n, outward) >= 0.0 {
                            mesh.indices.extend([a.0, b.0, c.0]);
                        } else {
                            mesh.indices.extend([a.0, c.0, b.0]);
                        }
                    };
                    match inside.len() {
                        1 | 3 => {
                            let (lone, others) = if inside.len() == 1 {
                                (inside[0], &outside)
                            } else {
                                (outside[0], &inside)
                            };
                            let a = edge_vertex(lone, others[0], &mut mesh);
                            let b = edge_vertex(lone, others[1], &mut mesh);
                            let c = edge_vertex(lone, others[2], &mut mesh);
                            emit(a, b, c, &mut mesh);
                        }
                        _ => {
                            let (a, b, c, d) = (inside[0], inside[1], outside[0], outside[1]);
                            let ac = edge_vertex(a, c, &mut mesh);
                            let ad = edge_vertex(a, d, &mut mesh);
                            let bd = edge_vertex(b, d, &mut mesh);
                            let bc = edge_vertex(b, c, &mut mesh);
                            emit(ac, ad, bd, &mut mesh);
                            emit(ac, bd, bc, &mut mesh);
                        }
                    }
                }
            }
        }
    }
    mesh
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct MeshReport {
    pub triangles: usize,
    pub vertices: usize,
    pub volume_mm3: f64,
    pub area_mm2: f64,
    /// Undirected edges used by exactly two triangles / by any other count.
    pub edges: usize,
    pub bad_edges: usize,
    /// Every directed edge appears once (consistent outward orientation).
    pub oriented: bool,
    /// Edge-manifold, closed and consistently oriented.
    pub watertight: bool,
    /// Connected pieces (shells).
    pub shells: usize,
    pub euler: i64,
    pub bbox_min: [f64; 3],
    pub bbox_max: [f64; 3],
}

/// Count edge uses and orientation: asserted watertightness.
pub fn check(m: &Mesh) -> MeshReport {
    let mut und: HashMap<(u32, u32), u32> = HashMap::new();
    let mut dir: HashMap<(u32, u32), u32> = HashMap::new();
    for t in m.indices.chunks(3) {
        for e in 0..3 {
            let (a, b) = (t[e], t[(e + 1) % 3]);
            *und.entry((a.min(b), a.max(b))).or_insert(0) += 1;
            *dir.entry((a, b)).or_insert(0) += 1;
        }
    }
    let bad_edges = und.values().filter(|c| **c != 2).count();
    let oriented = dir.values().all(|c| *c == 1);
    // Shells via union-find over triangle vertices.
    let nv = m.positions.len() / 3;
    let mut parent: Vec<u32> = (0..nv as u32).collect();
    fn find(p: &mut [u32], mut x: u32) -> u32 {
        while p[x as usize] != x {
            p[x as usize] = p[p[x as usize] as usize];
            x = p[x as usize];
        }
        x
    }
    for t in m.indices.chunks(3) {
        for e in 1..3 {
            let (a, b) = (find(&mut parent, t[0]), find(&mut parent, t[e]));
            if a != b {
                parent[a as usize] = b;
            }
        }
    }
    let mut used = vec![false; nv];
    for &i in &m.indices {
        used[i as usize] = true;
    }
    let shells = (0..nv as u32)
        .filter(|&v| used[v as usize] && find(&mut parent, v) == v)
        .count();
    let vertices = used.iter().filter(|u| **u).count();
    let (lo, hi) = if m.positions.is_empty() {
        ([0.0; 3], [0.0; 3])
    } else {
        m.bbox()
    };
    MeshReport {
        triangles: m.n_tris(),
        vertices,
        volume_mm3: m.volume(),
        area_mm2: m.area(),
        edges: und.len(),
        bad_edges,
        oriented,
        watertight: bad_edges == 0 && oriented && m.n_tris() > 0,
        shells,
        euler: vertices as i64 - und.len() as i64 + m.n_tris() as i64,
        bbox_min: lo,
        bbox_max: hi,
    }
}

/// Find the level whose isosurface encloses `target` mm^3 (bisection on
/// the measured mesh volume, which is monotone in the level). Returns the
/// level and its mesh; `None` target keeps `default_iso`.
pub fn surface_with_volume(
    s: &Samples,
    target: Option<f64>,
    default_iso: f32,
    tol: f64,
) -> (f32, Mesh) {
    let Some(target) = target else {
        return (default_iso, isosurface(s, default_iso));
    };
    // Higher level = less material.
    let (mut lo, mut hi) = (0.02f32, 0.98f32);
    let mut best = (default_iso, isosurface(s, default_iso));
    let mut best_err = (best.1.volume() - target).abs() / target;
    if best_err <= tol {
        return best;
    }
    for _ in 0..20 {
        let mid = 0.5 * (lo + hi);
        let m = isosurface(s, mid);
        let v = m.volume();
        let err = (v - target).abs() / target;
        if err < best_err {
            best_err = err;
            best = (mid, m);
        }
        if best_err <= tol {
            break;
        }
        if v > target {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    best
}
