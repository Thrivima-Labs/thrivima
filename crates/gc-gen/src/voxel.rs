//! From triangle meshes (the design-space body, keep and avoid regions,
//! fixture and load faces) to a voxel [`Problem`].

use serde::{Deserialize, Serialize};

use crate::eval::{Bcs, Grid, Material};
use crate::mesh::{dot, sub, Mesh};
use crate::problem::{Problem, SymPlane};

/// A set of triangles (a face, several faces, or a whole body) with a label
/// for reports, e.g. "face:Extrude 1.end".
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Tris {
    pub label: String,
    /// xyz per vertex, mm.
    pub positions: Vec<f32>,
    pub indices: Vec<u32>,
}

impl Tris {
    pub fn mesh(&self) -> Mesh {
        Mesh {
            positions: self.positions.clone(),
            indices: self.indices.clone(),
        }
    }
    fn tri(&self, t: usize) -> [[f64; 3]; 3] {
        let v = |i: u32| {
            let i = i as usize * 3;
            [
                self.positions[i] as f64,
                self.positions[i + 1] as f64,
                self.positions[i + 2] as f64,
            ]
        };
        [
            v(self.indices[3 * t]),
            v(self.indices[3 * t + 1]),
            v(self.indices[3 * t + 2]),
        ]
    }
    fn n(&self) -> usize {
        self.indices.len() / 3
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KeepFaces {
    pub tris: Tris,
    /// Material within this distance of the faces must survive, mm.
    pub wall_mm: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoadFaces {
    pub tris: Tris,
    /// Total force on the faces, N, spread equally over their nodes.
    pub force_n: [f64; 3],
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct GeometryInput {
    /// Closed body the material may occupy.
    pub design: Tris,
    #[serde(default)]
    pub keep_faces: Vec<KeepFaces>,
    /// Closed bodies whose volume must stay solid.
    #[serde(default)]
    pub keep_bodies: Vec<Tris>,
    /// Closed bodies no material may enter (clearance for bought parts).
    #[serde(default)]
    pub avoid_bodies: Vec<Tris>,
    pub fixtures: Vec<Tris>,
    pub loads: Vec<LoadFaces>,
    /// Mirror planes: (axis 0/1/2, position mm).
    #[serde(default)]
    pub symmetry: Vec<(usize, f64)>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct VoxelReport {
    pub grid: [usize; 3],
    pub element_mm: f64,
    pub elements: usize,
    pub design_elements: usize,
    pub keep_elements: usize,
    /// Of which kept because a load or fixture acts there.
    pub interface_keep_elements: usize,
    pub avoid_elements: usize,
    pub fixed_nodes: usize,
    pub loaded_nodes: usize,
    pub design_volume_mm3: f64,
    pub voxel_volume_mm3: f64,
    pub snapped_symmetry_mm: Vec<f64>,
}

/// Element-centre inside test by ray parity along +x, one ray per element
/// row (slightly jittered off the lattice so it misses edges and vertices).
pub fn inside(t: &Tris, g: &Grid) -> Vec<bool> {
    let mut out = vec![false; g.n_elems()];
    // Bucket triangles by the rows their yz bounding box covers.
    let mut rows: Vec<Vec<u32>> = vec![Vec::new(); g.ny * g.nz];
    let row_of = |y: f64, z: f64| ((y - g.origin[1]) / g.h - 0.5, (z - g.origin[2]) / g.h - 0.5);
    for tri in 0..t.n() {
        let p = t.tri(tri);
        let (mut jy0, mut kz0) = (f64::MAX, f64::MAX);
        let (mut jy1, mut kz1) = (f64::MIN, f64::MIN);
        for v in &p {
            let (a, b) = row_of(v[1], v[2]);
            jy0 = jy0.min(a);
            jy1 = jy1.max(a);
            kz0 = kz0.min(b);
            kz1 = kz1.max(b);
        }
        let (j0, j1) = (
            jy0.ceil().max(0.0) as i64,
            (jy1.floor() as i64).min(g.ny as i64 - 1),
        );
        let (k0, k1) = (
            kz0.ceil().max(0.0) as i64,
            (kz1.floor() as i64).min(g.nz as i64 - 1),
        );
        for k in k0..=k1 {
            for j in j0..=j1 {
                rows[j as usize + g.ny * k as usize].push(tri as u32);
            }
        }
    }
    let jit = (1.234_567e-4 * g.h, 2.345_678e-4 * g.h);
    for k in 0..g.nz {
        for j in 0..g.ny {
            let y = g.origin[1] + (j as f64 + 0.5) * g.h + jit.0;
            let z = g.origin[2] + (k as f64 + 0.5) * g.h + jit.1;
            let mut xs: Vec<f64> = Vec::new();
            for &tri in &rows[j + g.ny * k] {
                let p = t.tri(tri as usize);
                // Barycentric in the yz projection.
                let (y0, z0, y1, z1, y2, z2) =
                    (p[0][1], p[0][2], p[1][1], p[1][2], p[2][1], p[2][2]);
                let det = (y1 - y0) * (z2 - z0) - (y2 - y0) * (z1 - z0);
                if det.abs() < 1e-18 {
                    continue;
                }
                let b1 = ((y - y0) * (z2 - z0) - (y2 - y0) * (z - z0)) / det;
                let b2 = ((y1 - y0) * (z - z0) - (y - y0) * (z1 - z0)) / det;
                let b0 = 1.0 - b1 - b2;
                if b0 < 0.0 || b1 < 0.0 || b2 < 0.0 {
                    continue;
                }
                xs.push(b0 * p[0][0] + b1 * p[1][0] + b2 * p[2][0]);
            }
            xs.sort_by(|a, b| a.total_cmp(b));
            for i in 0..g.nx {
                let x = g.origin[0] + (i as f64 + 0.5) * g.h;
                let crossings = xs.iter().filter(|v| **v < x).count();
                out[g.elem(i, j, k)] = crossings % 2 == 1;
            }
        }
    }
    out
}

/// Squared distance from point to triangle (closest-point, Ericson 5.1.5).
pub fn dist2_point_tri(p: [f64; 3], t: &[[f64; 3]; 3]) -> f64 {
    let (a, b, c) = (t[0], t[1], t[2]);
    let ab = sub(b, a);
    let ac = sub(c, a);
    let ap = sub(p, a);
    let d1 = dot(ab, ap);
    let d2 = dot(ac, ap);
    let q = |x: [f64; 3]| {
        let d = sub(p, x);
        dot(d, d)
    };
    let lerp =
        |u: [f64; 3], v: [f64; 3], s: f64| [u[0] + s * v[0], u[1] + s * v[1], u[2] + s * v[2]];
    if d1 <= 0.0 && d2 <= 0.0 {
        return q(a);
    }
    let bp = sub(p, b);
    let d3 = dot(ab, bp);
    let d4 = dot(ac, bp);
    if d3 >= 0.0 && d4 <= d3 {
        return q(b);
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
        return q(lerp(a, ab, d1 / (d1 - d3)));
    }
    let cp = sub(p, c);
    let d5 = dot(ab, cp);
    let d6 = dot(ac, cp);
    if d6 >= 0.0 && d5 <= d6 {
        return q(c);
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
        return q(lerp(a, ac, d2 / (d2 - d6)));
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0.0 && (d4 - d3) >= 0.0 && (d5 - d6) >= 0.0 {
        let bc = sub(c, b);
        return q(lerp(b, bc, (d4 - d3) / ((d4 - d3) + (d5 - d6))));
    }
    let denom = 1.0 / (va + vb + vc);
    let v = vb * denom;
    let w = vc * denom;
    q([
        a[0] + ab[0] * v + ac[0] * w,
        a[1] + ab[1] * v + ac[1] * w,
        a[2] + ab[2] * v + ac[2] * w,
    ])
}

/// Elements (by centre) or nodes within `dist` of any triangle.
fn near(t: &Tris, g: &Grid, dist: f64, nodes: bool) -> Vec<bool> {
    let (nx, ny, nz, off) = if nodes {
        (g.nx + 1, g.ny + 1, g.nz + 1, 0.0)
    } else {
        (g.nx, g.ny, g.nz, 0.5)
    };
    let mut out = vec![false; nx * ny * nz];
    let d2 = dist * dist;
    for tri in 0..t.n() {
        let p = t.tri(tri);
        let mut lo = [0i64; 3];
        let mut hi = [0i64; 3];
        let n = [nx as i64, ny as i64, nz as i64];
        for a in 0..3 {
            let mn = p.iter().map(|v| v[a]).fold(f64::MAX, f64::min) - dist;
            let mx = p.iter().map(|v| v[a]).fold(f64::MIN, f64::max) + dist;
            lo[a] = (((mn - g.origin[a]) / g.h - off).floor() as i64).max(0);
            hi[a] = (((mx - g.origin[a]) / g.h - off).ceil() as i64).min(n[a] - 1);
        }
        for k in lo[2]..=hi[2] {
            for j in lo[1]..=hi[1] {
                for i in lo[0]..=hi[0] {
                    let c = [
                        g.origin[0] + (i as f64 + off) * g.h,
                        g.origin[1] + (j as f64 + off) * g.h,
                        g.origin[2] + (k as f64 + off) * g.h,
                    ];
                    if dist2_point_tri(c, &p) <= d2 {
                        out[i as usize + nx * (j as usize + ny * k as usize)] = true;
                    }
                }
            }
        }
    }
    out
}

/// Grid covering the design body's bounding box with elements of `h` mm.
pub fn grid_for(design: &Tris, h: f64) -> Grid {
    let m = design.mesh();
    let (lo, hi) = m.bbox();
    let n = [0, 1, 2].map(|a| (((hi[a] - lo[a]) / h - 1e-9).ceil() as usize).max(1));
    // Centre the grid on the box so the leftover is split evenly.
    let origin = [0, 1, 2].map(|a| lo[a] - 0.5 * (n[a] as f64 * h - (hi[a] - lo[a])));
    Grid::new(n[0], n[1], n[2], h, origin)
}

/// Element size that puts about `target` elements in the bounding box.
pub fn auto_element_size(design: &Tris, target: usize) -> f64 {
    let (lo, hi) = design.mesh().bbox();
    let vol = (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2]);
    (vol / target as f64).cbrt()
}

pub fn build(input: &GeometryInput, h: f64, material: Material) -> (Problem, VoxelReport) {
    let g = grid_for(&input.design, h);
    let mut bcs = Bcs::new(g, material);
    let mut design = inside(&input.design, &g);
    let mut avoid_n = 0;
    for b in &input.avoid_bodies {
        for (e, a) in inside(b, &g).into_iter().enumerate() {
            if a && design[e] {
                design[e] = false;
                avoid_n += 1;
            }
        }
    }
    let mut keep = vec![false; g.n_elems()];
    for k in &input.keep_faces {
        // At least the element layer touching the face.
        let wall = k.wall_mm.max(0.5 * g.h * 3f64.sqrt());
        for (e, n) in near(&k.tris, &g, wall, false).into_iter().enumerate() {
            keep[e] |= n;
        }
    }
    for b in &input.keep_bodies {
        for (e, n) in inside(b, &g).into_iter().enumerate() {
            keep[e] |= n;
        }
    }
    // Nodes of the design elements.
    let mut live = vec![false; g.n_nodes()];
    for e in 0..g.n_elems() {
        if design[e] {
            for n in g.elem_nodes(e) {
                live[n] = true;
            }
        }
    }
    let tol = 0.75 * g.h;
    let mut fixed_nodes = 0;
    let mut iface = vec![false; g.n_nodes()];
    for f in &input.fixtures {
        for (n, near) in near(f, &g, tol, true).into_iter().enumerate() {
            if near && live[n] {
                bcs.fix_node(n);
                iface[n] = true;
                fixed_nodes += 1;
            }
        }
    }
    bcs.fixed_dofs.sort_unstable();
    bcs.fixed_dofs.dedup();
    let mut loaded_nodes = 0;
    for l in &input.loads {
        let nodes: Vec<usize> = near(&l.tris, &g, tol, true)
            .into_iter()
            .enumerate()
            .filter(|(n, near)| *near && live[*n])
            .map(|(n, _)| n)
            .collect();
        let k = nodes.len().max(1) as f64;
        for &n in &nodes {
            bcs.loads.push((n, l.force_n.map(|f| f / k)));
            iface[n] = true;
        }
        loaded_nodes += nodes.len();
    }
    // Material where loads and fixtures act must survive: keep every
    // design element touching such a node.
    let mut iface_keep = 0;
    for e in 0..g.n_elems() {
        if design[e] && !keep[e] && g.elem_nodes(e).iter().any(|n| iface[*n]) {
            keep[e] = true;
            iface_keep += 1;
        }
    }
    for e in 0..g.n_elems() {
        keep[e] &= design[e];
    }
    let mut p = Problem::new(bcs);
    p.design = design;
    p.keep = keep;
    let mut snapped = Vec::new();
    for &(axis, pos) in &input.symmetry {
        let sp = SymPlane::snapped(axis.min(2), pos, &p.bcs);
        snapped.push(sp.position(&p.bcs));
        p.symmetry.push(sp);
    }
    let report = VoxelReport {
        grid: [g.nx, g.ny, g.nz],
        element_mm: g.h,
        elements: g.n_elems(),
        design_elements: p.n_design(),
        keep_elements: p.n_keep(),
        interface_keep_elements: iface_keep,
        avoid_elements: avoid_n,
        fixed_nodes,
        loaded_nodes,
        design_volume_mm3: input.design.mesh().volume(),
        voxel_volume_mm3: p.n_design() as f64 * g.elem_volume(),
        snapped_symmetry_mm: snapped,
    };
    (p, report)
}
