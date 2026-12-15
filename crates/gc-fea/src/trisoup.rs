//! Nearest-point queries on a triangle mesh with per-triangle face ids (the
//! kernel's display tessellation), through a uniform bucket grid.

use crate::linalg::{add, cross, dot, norm, scale, sub, unit, V3};
use crate::mesh::Nearest;

pub struct TriSoup {
    pos: Vec<V3>,
    tris: Vec<[u32; 3]>,
    face: Vec<u32>,
    lo: V3,
    cell: f64,
    n: [usize; 3],
    buckets: Vec<Vec<u32>>,
}

/// Closest point on triangle abc to p (Ericson, Real-Time Collision Detection §5.1.5).
pub fn closest_on_triangle(p: V3, a: V3, b: V3, c: V3) -> V3 {
    let ab = sub(b, a);
    let ac = sub(c, a);
    let ap = sub(p, a);
    let d1 = dot(ab, ap);
    let d2 = dot(ac, ap);
    if d1 <= 0.0 && d2 <= 0.0 {
        return a;
    }
    let bp = sub(p, b);
    let d3 = dot(ab, bp);
    let d4 = dot(ac, bp);
    if d3 >= 0.0 && d4 <= d3 {
        return b;
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
        return add(a, scale(ab, d1 / (d1 - d3)));
    }
    let cp = sub(p, c);
    let d5 = dot(ab, cp);
    let d6 = dot(ac, cp);
    if d6 >= 0.0 && d5 <= d6 {
        return c;
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
        return add(a, scale(ac, d2 / (d2 - d6)));
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0.0 && (d4 - d3) >= 0.0 && (d5 - d6) >= 0.0 {
        return add(b, scale(sub(c, b), (d4 - d3) / ((d4 - d3) + (d5 - d6))));
    }
    let denom = 1.0 / (va + vb + vc);
    add(a, add(scale(ab, vb * denom), scale(ac, vc * denom)))
}

impl TriSoup {
    /// `positions` xyz, `indices` triangles, `face_of_tri` a face id per triangle.
    pub fn new(positions: &[f32], indices: &[u32], face_of_tri: &[u32]) -> TriSoup {
        let pos: Vec<V3> = positions
            .as_chunks::<3>()
            .0
            .iter()
            .map(|p| [p[0] as f64, p[1] as f64, p[2] as f64])
            .collect();
        let tris: Vec<[u32; 3]> = indices.as_chunks::<3>().0.to_vec();
        let mut lo = [f64::INFINITY; 3];
        let mut hi = [f64::NEG_INFINITY; 3];
        for p in &pos {
            for a in 0..3 {
                lo[a] = lo[a].min(p[a]);
                hi[a] = hi[a].max(p[a]);
            }
        }
        if pos.is_empty() {
            lo = [0.0; 3];
            hi = [1.0; 3];
        }
        let ext = [0, 1, 2].map(|a| (hi[a] - lo[a]).max(1e-6));
        let diag = norm(ext);
        let target = (tris.len().max(1) as f64 / 2.0).max(1.0);
        let vol: f64 = ext.iter().map(|e| e.max(diag * 1e-3)).product();
        let cell = (vol / target).cbrt().max(diag * 1e-3);
        let n = [0, 1, 2].map(|a| ((ext[a] / cell).ceil() as usize).clamp(1, 256));
        let mut buckets = vec![Vec::new(); n[0] * n[1] * n[2]];
        let cell_of =
            |x: f64, a: usize| (((x - lo[a]) / cell).floor().max(0.0) as usize).min(n[a] - 1);
        for (t, tri) in tris.iter().enumerate() {
            let p = tri.map(|v| pos[v as usize]);
            let mut c0 = [0; 3];
            let mut c1 = [0; 3];
            for a in 0..3 {
                let mn = p[0][a].min(p[1][a]).min(p[2][a]);
                let mx = p[0][a].max(p[1][a]).max(p[2][a]);
                c0[a] = cell_of(mn, a);
                c1[a] = cell_of(mx, a);
            }
            for k in c0[2]..=c1[2] {
                for j in c0[1]..=c1[1] {
                    for i in c0[0]..=c1[0] {
                        buckets[(k * n[1] + j) * n[0] + i].push(t as u32);
                    }
                }
            }
        }
        let face = if face_of_tri.len() == tris.len() {
            face_of_tri.to_vec()
        } else {
            vec![0; tris.len()]
        };
        TriSoup {
            pos,
            tris,
            face,
            lo,
            cell,
            n,
            buckets,
        }
    }

    pub fn triangle_count(&self) -> usize {
        self.tris.len()
    }

    pub fn nearest(&self, p: V3) -> Option<Nearest> {
        if self.tris.is_empty() {
            return None;
        }
        let c: [isize; 3] = [0, 1, 2].map(|a| {
            (((p[a] - self.lo[a]) / self.cell).floor() as isize).clamp(0, self.n[a] as isize - 1)
        });
        let mut best: Option<(f64, V3, u32)> = None;
        let max_ring = *self.n.iter().max().unwrap_or(&1) as isize;
        for r in 0..=max_ring {
            for k in c[2] - r..=c[2] + r {
                for j in c[1] - r..=c[1] + r {
                    for i in c[0] - r..=c[0] + r {
                        if (i - c[0]).abs().max((j - c[1]).abs()).max((k - c[2]).abs()) != r {
                            continue;
                        }
                        if i < 0
                            || j < 0
                            || k < 0
                            || i >= self.n[0] as isize
                            || j >= self.n[1] as isize
                            || k >= self.n[2] as isize
                        {
                            continue;
                        }
                        for &t in &self.buckets
                            [((k as usize) * self.n[1] + j as usize) * self.n[0] + i as usize]
                        {
                            let tri = self.tris[t as usize].map(|v| self.pos[v as usize]);
                            let q = closest_on_triangle(p, tri[0], tri[1], tri[2]);
                            let d = norm(sub(p, q));
                            if best.is_none_or(|b| d < b.0) {
                                best = Some((d, q, t));
                            }
                        }
                    }
                }
            }
            if let Some((d, _, _)) = best {
                // Distance from p to the outside of the searched block.
                let mut margin = f64::INFINITY;
                for a in 0..3 {
                    let lo = self.lo[a] + (c[a] - r) as f64 * self.cell;
                    let hi = self.lo[a] + (c[a] + r + 1) as f64 * self.cell;
                    let covers_lo = c[a] - r <= 0;
                    let covers_hi = c[a] + r + 1 >= self.n[a] as isize;
                    if !covers_lo {
                        margin = margin.min((p[a] - lo).max(0.0));
                    }
                    if !covers_hi {
                        margin = margin.min((hi - p[a]).max(0.0));
                    }
                }
                if d <= margin {
                    break;
                }
            }
        }
        let (d, q, t) = best?;
        let tri = self.tris[t as usize].map(|v| self.pos[v as usize]);
        let normal =
            unit(cross(sub(tri[1], tri[0]), sub(tri[2], tri[0]))).unwrap_or([0.0, 0.0, 1.0]);
        Some(Nearest {
            point: q,
            normal,
            face: self.face[t as usize],
            distance: d,
        })
    }
}

/// Inside / outside of a closed triangle mesh by ray parity: a ray from the
/// point along +X crosses the surface an odd number of times when the point
/// is inside. Triangles are bucketed by their (y, z) footprint, so a query
/// touches only the triangles over its own (y, z). The ray is skewed by a
/// tiny irrational offset in (y, z), so it never runs exactly through an
/// edge or a vertex of the tessellation (a crossing counted twice or not
/// at all). Exact for the mesh; the mesh is the solid's tessellation, so a
/// point within the chord deflection of the true surface may come out on
/// either side of it.
pub struct Parity {
    pos: Vec<V3>,
    tris: Vec<[u32; 3]>,
    lo: [f64; 2],
    cell: [f64; 2],
    n: [usize; 2],
    buckets: Vec<Vec<u32>>,
    skew: [f64; 2],
}

impl Parity {
    pub fn new(positions: &[f32], indices: &[u32]) -> Parity {
        let pos: Vec<V3> = positions
            .as_chunks::<3>()
            .0
            .iter()
            .map(|p| [p[0] as f64, p[1] as f64, p[2] as f64])
            .collect();
        let tris: Vec<[u32; 3]> = indices.as_chunks::<3>().0.to_vec();
        let mut lo = [f64::INFINITY; 2];
        let mut hi = [f64::NEG_INFINITY; 2];
        for p in &pos {
            for a in 0..2 {
                lo[a] = lo[a].min(p[a + 1]);
                hi[a] = hi[a].max(p[a + 1]);
            }
        }
        if pos.is_empty() {
            lo = [0.0; 2];
            hi = [1.0; 2];
        }
        let ext = [(hi[0] - lo[0]).max(1e-6), (hi[1] - lo[1]).max(1e-6)];
        // About four triangles per bucket on average.
        let target = (tris.len().max(1) as f64 / 4.0).max(1.0);
        let c = (ext[0] * ext[1] / target).sqrt().max(1e-9);
        let n = [
            ((ext[0] / c).ceil() as usize).clamp(1, 1024),
            ((ext[1] / c).ceil() as usize).clamp(1, 1024),
        ];
        let cell = [ext[0] / n[0] as f64, ext[1] / n[1] as f64];
        let mut buckets = vec![Vec::new(); n[0] * n[1]];
        for (t, tri) in tris.iter().enumerate() {
            let ys = tri.map(|v| pos[v as usize][1]);
            let zs = tri.map(|v| pos[v as usize][2]);
            let b = |v: f64, a: usize| {
                (((v - lo[a]) / cell[a]).floor().max(0.0) as usize).min(n[a] - 1)
            };
            let (y0, y1) = (
                b(ys.iter().cloned().fold(f64::INFINITY, f64::min), 0),
                b(ys.iter().cloned().fold(f64::NEG_INFINITY, f64::max), 0),
            );
            let (z0, z1) = (
                b(zs.iter().cloned().fold(f64::INFINITY, f64::min), 1),
                b(zs.iter().cloned().fold(f64::NEG_INFINITY, f64::max), 1),
            );
            for j in y0..=y1 {
                for k in z0..=z1 {
                    buckets[k * n[0] + j].push(t as u32);
                }
            }
        }
        let diag = (ext[0] * ext[0] + ext[1] * ext[1]).sqrt();
        Parity {
            pos,
            tris,
            lo,
            cell,
            n,
            buckets,
            skew: [diag * 1.234_567_9e-7, diag * 2.718_281_8e-7],
        }
    }

    pub fn inside(&self, p: V3) -> bool {
        let y = p[1] + self.skew[0];
        let z = p[2] + self.skew[1];
        let j = (y - self.lo[0]) / self.cell[0];
        let k = (z - self.lo[1]) / self.cell[1];
        if j < 0.0 || k < 0.0 || j >= self.n[0] as f64 || k >= self.n[1] as f64 {
            return false;
        }
        let b = &self.buckets[k as usize * self.n[0] + j as usize];
        let mut crossings = 0u32;
        for &t in b {
            let [a, bb, c] = self.tris[t as usize].map(|v| self.pos[v as usize]);
            // Barycentric coordinates of (y, z) in the triangle's (y, z) projection.
            let d = (bb[1] - a[1]) * (c[2] - a[2]) - (c[1] - a[1]) * (bb[2] - a[2]);
            if d == 0.0 {
                continue;
            }
            let u = ((y - a[1]) * (c[2] - a[2]) - (c[1] - a[1]) * (z - a[2])) / d;
            let v = ((bb[1] - a[1]) * (z - a[2]) - (y - a[1]) * (bb[2] - a[2])) / d;
            if u < 0.0 || v < 0.0 || u + v > 1.0 {
                continue;
            }
            let x = a[0] + u * (bb[0] - a[0]) + v * (c[0] - a[0]);
            if x > p[0] {
                crossings += 1;
            }
        }
        crossings % 2 == 1
    }
}
