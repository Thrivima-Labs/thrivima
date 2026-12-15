//! The part as a triangle mesh in the WCS: plane sections, flat faces,
//! a top-down height map and drop-cutter queries for 3D toolpaths.

use crate::geom::{Bbox, P2, P3};
use crate::poly::{self, Loop, Region};
use crate::tool::{Tool, ToolKind};
use std::collections::HashMap;

#[derive(Debug, Clone)]
pub struct Mesh {
    pub p: Vec<P3>,
    pub t: Vec<[u32; 3]>,
    pub bbox: Bbox,
    grid: TriGrid,
    /// Highest vertex of each triangle: a tool resting on a triangle has its
    /// tip no higher, so candidates are tried highest first and the search
    /// stops once none can raise the answer.
    top: Vec<f64>,
}

/// Triangles bucketed by their XY bounds, for drop-cutter and gouge queries.
#[derive(Debug, Clone, Default)]
struct TriGrid {
    x0: f64,
    y0: f64,
    cell: f64,
    nx: usize,
    ny: usize,
    cells: Vec<Vec<u32>>,
    cell_top: Vec<f64>,
}

impl Mesh {
    pub fn new(positions: &[f64], indices: &[u32]) -> Self {
        let p: Vec<P3> = positions
            .as_chunks::<3>()
            .0
            .iter()
            .map(|c| [c[0], c[1], c[2]])
            .collect();
        let t: Vec<[u32; 3]> = if indices.is_empty() {
            (0..p.len() as u32 / 3)
                .map(|i| [3 * i, 3 * i + 1, 3 * i + 2])
                .collect()
        } else {
            indices
                .as_chunks::<3>()
                .0
                .iter()
                .filter(|c| c.iter().all(|&i| (i as usize) < p.len()))
                .map(|c| [c[0], c[1], c[2]])
                .collect()
        };
        let mut bbox = Bbox::empty();
        for q in &p {
            bbox.add(*q);
        }
        let top = t
            .iter()
            .map(|tr| {
                tr.iter()
                    .map(|&i| p[i as usize][2])
                    .fold(f64::NEG_INFINITY, f64::max)
            })
            .collect();
        let mut m = Self {
            p,
            t,
            bbox,
            grid: TriGrid::default(),
            top,
        };
        m.build_grid();
        m
    }

    fn tri(&self, i: usize) -> [P3; 3] {
        let t = self.t[i];
        [
            self.p[t[0] as usize],
            self.p[t[1] as usize],
            self.p[t[2] as usize],
        ]
    }

    fn build_grid(&mut self) {
        if self.t.is_empty() || self.bbox.is_empty() {
            return;
        }
        let s = self.bbox.size();
        let area = (s[0] * s[1]).max(1e-6);
        let cell = (area / (self.t.len() as f64 / 2.0).max(1.0))
            .sqrt()
            .max(0.25)
            .max(s[0].max(s[1]) / 512.0);
        let nx = ((s[0] / cell).ceil() as usize).max(1);
        let ny = ((s[1] / cell).ceil() as usize).max(1);
        let mut cells = vec![Vec::new(); nx * ny];
        let (x0, y0) = (self.bbox.min[0], self.bbox.min[1]);
        for i in 0..self.t.len() {
            let [a, b, c] = self.tri(i);
            let (i0, j0) = cell_of(
                x0,
                y0,
                cell,
                nx,
                ny,
                [a[0].min(b[0]).min(c[0]), a[1].min(b[1]).min(c[1])],
            );
            let (i1, j1) = cell_of(
                x0,
                y0,
                cell,
                nx,
                ny,
                [a[0].max(b[0]).max(c[0]), a[1].max(b[1]).max(c[1])],
            );
            for j in j0..=j1 {
                for ii in i0..=i1 {
                    cells[j * nx + ii].push(i as u32);
                }
            }
        }
        // Highest triangles first in every cell, and each cell's highest, for the early exit.
        let top = &self.top;
        for c in &mut cells {
            c.sort_unstable_by(|a, b| top[*b as usize].total_cmp(&top[*a as usize]));
        }
        let cell_top = cells
            .iter()
            .map(|c| c.first().map_or(f64::NEG_INFINITY, |&t| top[t as usize]))
            .collect();
        self.grid = TriGrid {
            x0,
            y0,
            cell,
            nx,
            ny,
            cells,
            cell_top,
        };
    }

    /// Calls `f` with the triangles near `p` that could still raise `best`,
    /// highest first per cell, cells highest first: a tool resting on a
    /// triangle has its tip no higher than the triangle's top vertex.
    fn visit(
        &self,
        p: P2,
        r: f64,
        best: &mut f64,
        cells: &mut Vec<u32>,
        mut f: impl FnMut(&[P3; 3], &mut f64),
    ) {
        let g = &self.grid;
        cells.clear();
        if g.nx == 0
            || p[0] + r < g.x0
            || p[1] + r < g.y0
            || p[0] - r > g.x0 + g.cell * g.nx as f64
            || p[1] - r > g.y0 + g.cell * g.ny as f64
        {
            return;
        }
        let (i0, j0) = cell_of(g.x0, g.y0, g.cell, g.nx, g.ny, [p[0] - r, p[1] - r]);
        let (i1, j1) = cell_of(g.x0, g.y0, g.cell, g.nx, g.ny, [p[0] + r, p[1] + r]);
        for j in j0..=j1 {
            for i in i0..=i1 {
                let c = j * g.nx + i;
                if !g.cells[c].is_empty() {
                    cells.push(c as u32);
                }
            }
        }
        cells.sort_unstable_by(|a, b| g.cell_top[*b as usize].total_cmp(&g.cell_top[*a as usize]));
        for &c in cells.iter() {
            if g.cell_top[c as usize] <= *best {
                break;
            }
            for &t in &g.cells[c as usize] {
                if self.top[t as usize] <= *best {
                    break;
                }
                f(&self.tri(t as usize), best);
            }
        }
    }

    /// Closed loops where the plane Z = `z` cuts the mesh.
    pub fn slice(&self, z: f64) -> Vec<Loop> {
        // A vertex exactly on the plane counts as above it, so each crossing
        // edge is cut once and loops close.
        let above = |q: &P3| q[2] >= z;
        let key = |q: P2| ((q[0] * 1e5).round() as i64, (q[1] * 1e5).round() as i64);
        let mut segs: Vec<(P2, P2)> = Vec::new();
        for i in 0..self.t.len() {
            let v = self.tri(i);
            let up: Vec<bool> = v.iter().map(above).collect();
            let n_up = up.iter().filter(|&&u| u).count();
            if n_up == 0 || n_up == 3 {
                continue;
            }
            let mut pts = Vec::with_capacity(2);
            for k in 0..3 {
                let (a, b) = (v[k], v[(k + 1) % 3]);
                if up[k] != up[(k + 1) % 3] {
                    let t = (z - a[2]) / (b[2] - a[2]);
                    pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
                }
            }
            if pts.len() == 2 && key(pts[0]) != key(pts[1]) {
                // Orient so material is on the left when walking the segment
                // (triangle normal points out of the material).
                let n = tri_normal(&v);
                let d = crate::geom::sub(pts[1], pts[0]);
                // Outward normal in XY should be on the right: cross(d, n_xy) > 0.
                if d[0] * n[1] - d[1] * n[0] < 0.0 {
                    segs.push((pts[1], pts[0]));
                } else {
                    segs.push((pts[0], pts[1]));
                }
            }
        }
        chain(segs, key)
    }

    /// Material region at height `z`.
    pub fn section(&self, z: f64) -> Region {
        poly::from_loops(&self.slice(z))
    }

    /// The part seen from above: union of every triangle's projection.
    pub fn silhouette(&self) -> Region {
        let tris: Vec<Loop> = (0..self.t.len())
            .filter_map(|i| {
                let [a, b, c] = self.tri(i);
                let l = vec![[a[0], a[1]], [b[0], b[1]], [c[0], c[1]]];
                (poly::signed_area(&l).abs() > 1e-10).then_some(l)
            })
            .collect();
        poly::union_loops(&tris)
    }

    /// XY footprint of all part geometry at or above `z` (the 3-axis top-down
    /// shadow that a vertical cutter with tip at `z` cannot enter).
    pub fn shadow_above(&self, z: f64) -> Region {
        let mut polys: Vec<Loop> = Vec::new();
        for i in 0..self.t.len() {
            if self.top[i] < z {
                continue;
            }
            let v = self.tri(i);
            let above = [v[0][2] >= z, v[1][2] >= z, v[2][2] >= z];
            let n_above = above.iter().filter(|&&b| b).count();
            if n_above == 3 {
                let l = vec![[v[0][0], v[0][1]], [v[1][0], v[1][1]], [v[2][0], v[2][1]]];
                if poly::signed_area(&l).abs() > 1e-10 {
                    polys.push(l);
                }
            } else if n_above > 0 {
                let mut clipped: Loop = Vec::with_capacity(4);
                for k in 0..3 {
                    let a = v[k];
                    let b = v[(k + 1) % 3];
                    let aa = above[k];
                    let ba = above[(k + 1) % 3];
                    if aa {
                        clipped.push([a[0], a[1]]);
                    }
                    if aa != ba {
                        let t = (z - a[2]) / (b[2] - a[2]);
                        clipped.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
                    }
                }
                if clipped.len() >= 3 && poly::signed_area(&clipped).abs() > 1e-10 {
                    polys.push(clipped);
                }
            }
        }
        poly::union_loops(&polys)
    }

    /// Highest upward-facing mesh surface directly under `(p, z_max)`.
    pub fn floor_below(&self, p: P2, z_max: f64) -> Option<f64> {
        let g = &self.grid;
        if g.nx == 0
            || p[0] < g.x0
            || p[1] < g.y0
            || p[0] > g.x0 + g.cell * g.nx as f64
            || p[1] > g.y0 + g.cell * g.ny as f64
        {
            return None;
        }
        let mut best = f64::NEG_INFINITY;
        let (i, j) = cell_of(g.x0, g.y0, g.cell, g.nx, g.ny, p);
        for &t in &g.cells[j * g.nx + i] {
            if self.top[t as usize] <= best {
                break;
            }
            let v = self.tri(t as usize);
            let n = tri_normal(&v);
            if n[2] > 1e-6 && in_tri_xy(&v, p) {
                let z = plane_z(&v, &n, p);
                if z < z_max - 1e-4 && z > best {
                    best = z;
                }
            }
        }
        best.is_finite().then_some(best)
    }

    /// Heights of flat faces turned up (+Z), with their total area, highest first.
    pub fn flat_levels(&self) -> Vec<(f64, f64)> {
        let mut lv: Vec<(f64, f64)> = Vec::new();
        for i in 0..self.t.len() {
            let v = self.tri(i);
            let n = tri_normal(&v);
            if n[2] > 0.99999 {
                let z = (v[0][2] + v[1][2] + v[2][2]) / 3.0;
                let a = tri_area_xy(&v);
                match lv.iter_mut().find(|(lz, _)| (*lz - z).abs() < 1e-4) {
                    Some(e) => e.1 += a,
                    None => lv.push((z, a)),
                }
            }
        }
        lv.retain(|(_, a)| *a > 1e-6);
        lv.sort_by(|a, b| b.0.total_cmp(&a.0));
        lv
    }

    /// The flat up-facing area at height `z` (a pocket floor, the top face).
    pub fn flat_region(&self, z: f64) -> Region {
        let tris: Vec<Loop> = (0..self.t.len())
            .filter_map(|i| {
                let v = self.tri(i);
                let n = tri_normal(&v);
                let zc = (v[0][2] + v[1][2] + v[2][2]) / 3.0;
                (n[2] > 0.99999 && (zc - z).abs() < 1e-4)
                    .then(|| vec![[v[0][0], v[0][1]], [v[1][0], v[1][1]], [v[2][0], v[2][1]]])
            })
            .collect();
        poly::union_loops(&tris)
    }

    /// Lowest Z the tool tip can reach at `p` without cutting into the mesh
    /// (drop cutter). `None` when the tool touches nothing.
    pub fn drop_cutter(&self, tool: &Tool, p: P2, buf: &mut Vec<u32>) -> Option<f64> {
        match tool.kind {
            ToolKind::Flat => self.drop_flat(tool.radius(), p, buf),
            ToolKind::Ball => self.drop_ball(tool.radius(), p, buf),
            ToolKind::Bull => {
                let rc = tool.corner_radius.clamp(0.0, tool.radius());
                let flat = tool.radius() - rc;
                if flat < 1e-6 {
                    return self.drop_ball(rc, p, buf);
                }
                // The torus is the ball of radius rc swept over a disc of radius
                // `flat`: sample that disc (rings of 12) and keep the highest.
                let mut best: Option<f64> = None;
                let rings = [0.0, 0.5, 1.0];
                for (k, f) in rings.iter().enumerate() {
                    let n = if k == 0 { 1 } else { 12 };
                    for j in 0..n {
                        let a = j as f64 / n as f64 * std::f64::consts::TAU;
                        let q = [p[0] + f * flat * a.cos(), p[1] + f * flat * a.sin()];
                        if let Some(z) = self.drop_ball(rc, q, buf) {
                            best = Some(best.map_or(z, |b: f64| b.max(z)));
                        }
                    }
                }
                best
            }
            _ => self.drop_generic(tool, p, buf),
        }
    }

    fn drop_flat(&self, r: f64, p: P2, buf: &mut Vec<u32>) -> Option<f64> {
        let mut best = f64::NEG_INFINITY;
        self.visit(p, r, &mut best, buf, |v, best| {
            for q in v {
                if crate::geom::dist(p, [q[0], q[1]]) <= r {
                    *best = best.max(q[2]);
                }
            }
            for k in 0..3 {
                let (a, b) = (v[k], v[(k + 1) % 3]);
                if let Some(z) = flat_edge(p, r, a, b) {
                    *best = best.max(z);
                }
            }
            let n = tri_normal(v);
            if n[2] > 1e-9 {
                let nxy = n[0].hypot(n[1]);
                let c = if nxy > 1e-12 {
                    [p[0] - r * n[0] / nxy, p[1] - r * n[1] / nxy]
                } else {
                    p
                };
                if in_tri_xy(v, c) {
                    *best = best.max(plane_z(v, &n, c));
                }
            }
        });
        best.is_finite().then_some(best)
    }

    fn drop_ball(&self, r: f64, p: P2, buf: &mut Vec<u32>) -> Option<f64> {
        let mut best = f64::NEG_INFINITY;
        self.visit(p, r, &mut best, buf, |v, best| {
            for q in v {
                let d = crate::geom::dist(p, [q[0], q[1]]);
                if d <= r {
                    *best = best.max(q[2] + (r * r - d * d).sqrt() - r);
                }
            }
            for k in 0..3 {
                if let Some(z) = ball_edge(p, r, v[k], v[(k + 1) % 3]) {
                    *best = best.max(z);
                }
            }
            let n = tri_normal(v);
            if n[2] > 1e-9 {
                // The ball touches the facet at centre − r·n.
                let c = [p[0] - r * n[0], p[1] - r * n[1]];
                if in_tri_xy(v, c) {
                    // Centre height: on the plane at the contact, plus r along the normal.
                    let centre_z = plane_z(v, &n, c) + r * n[2];
                    *best = best.max(centre_z - r);
                }
            }
        });
        best.is_finite().then_some(best)
    }

    /// Any tool from its profile: rings of points on the tool's surface
    /// dropped against facets (vertex and edge contacts are bounded by them
    /// at the sampling density). Used for cone tools and gouge checks.
    fn drop_generic(&self, tool: &Tool, p: P2, buf: &mut Vec<u32>) -> Option<f64> {
        let r = tool.radius();
        let mut best = f64::NEG_INFINITY;
        self.visit(p, r, &mut best, buf, |v, best| {
            for q in v {
                let d = crate::geom::dist(p, [q[0], q[1]]);
                if let Some(h) = tool.profile(d) {
                    *best = best.max(q[2] - h);
                }
            }
            for k in 0..3 {
                let (a, b) = (v[k], v[(k + 1) % 3]);
                for s in 1..8 {
                    let t = s as f64 / 8.0;
                    let q = [
                        a[0] + (b[0] - a[0]) * t,
                        a[1] + (b[1] - a[1]) * t,
                        a[2] + (b[2] - a[2]) * t,
                    ];
                    let d = crate::geom::dist(p, [q[0], q[1]]);
                    if let Some(h) = tool.profile(d) {
                        *best = best.max(q[2] - h);
                    }
                }
            }
            if in_tri_xy(v, p) {
                let n = tri_normal(v);
                if n[2] > 1e-9 {
                    *best = best.max(plane_z(v, &n, p));
                }
            }
        });
        best.is_finite().then_some(best)
    }
}

fn cell_of(x0: f64, y0: f64, cell: f64, nx: usize, ny: usize, p: P2) -> (usize, usize) {
    let i = ((p[0] - x0) / cell).floor().clamp(0.0, (nx - 1) as f64) as usize;
    let j = ((p[1] - y0) / cell).floor().clamp(0.0, (ny - 1) as f64) as usize;
    (i, j)
}

pub fn tri_normal(v: &[P3; 3]) -> P3 {
    let a = [v[1][0] - v[0][0], v[1][1] - v[0][1], v[1][2] - v[0][2]];
    let b = [v[2][0] - v[0][0], v[2][1] - v[0][1], v[2][2] - v[0][2]];
    crate::geom::norm3(crate::geom::cross3(a, b))
}

fn tri_area_xy(v: &[P3; 3]) -> f64 {
    0.5 * ((v[1][0] - v[0][0]) * (v[2][1] - v[0][1]) - (v[2][0] - v[0][0]) * (v[1][1] - v[0][1]))
        .abs()
}

fn plane_z(v: &[P3; 3], n: &P3, p: P2) -> f64 {
    let d = n[0] * v[0][0] + n[1] * v[0][1] + n[2] * v[0][2];
    (d - n[0] * p[0] - n[1] * p[1]) / n[2]
}

fn in_tri_xy(v: &[P3; 3], p: P2) -> bool {
    let s = |a: P3, b: P3| (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    let (d1, d2, d3) = (s(v[0], v[1]), s(v[1], v[2]), s(v[2], v[0]));
    let neg = d1 < -1e-12 || d2 < -1e-12 || d3 < -1e-12;
    let pos = d1 > 1e-12 || d2 > 1e-12 || d3 > 1e-12;
    !(neg && pos)
}

/// Highest point of segment a–b inside the disc of radius `r` around `p`.
fn flat_edge(p: P2, r: f64, a: P3, b: P3) -> Option<f64> {
    let d = [b[0] - a[0], b[1] - a[1]];
    let f = [a[0] - p[0], a[1] - p[1]];
    let aa = d[0] * d[0] + d[1] * d[1];
    if aa < 1e-18 {
        return None;
    }
    let bb = 2.0 * (f[0] * d[0] + f[1] * d[1]);
    let cc = f[0] * f[0] + f[1] * f[1] - r * r;
    let disc = bb * bb - 4.0 * aa * cc;
    if disc < 0.0 {
        return None;
    }
    let s = disc.sqrt();
    let t0 = ((-bb - s) / (2.0 * aa)).max(0.0);
    let t1 = ((-bb + s) / (2.0 * aa)).min(1.0);
    if t0 > t1 {
        return None;
    }
    let z0 = a[2] + (b[2] - a[2]) * t0;
    let z1 = a[2] + (b[2] - a[2]) * t1;
    Some(z0.max(z1))
}

/// Tip height of a ball of radius `r` above `p` touching segment a–b.
fn ball_edge(p: P2, r: f64, a: P3, b: P3) -> Option<f64> {
    let dxy = [b[0] - a[0], b[1] - a[1]];
    let lxy = dxy[0].hypot(dxy[1]);
    if lxy < 1e-12 {
        return None;
    }
    let u = [dxy[0] / lxy, dxy[1] / lxy];
    let w = [p[0] - a[0], p[1] - a[1]];
    // Distance from the axis to the edge's vertical plane, and the position along it.
    let d = (w[0] * u[1] - w[1] * u[0]).abs();
    if d > r {
        return None;
    }
    let s0 = w[0] * u[0] + w[1] * u[1];
    let rp = (r * r - d * d).sqrt();
    let m = (b[2] - a[2]) / lxy;
    let k = (1.0 + m * m).sqrt();
    let sc = s0 + rp * m / k;
    if !(0.0..=lxy).contains(&sc) {
        return None;
    }
    let cz = a[2] + m * s0 + rp * k;
    Some(cz - r)
}

/// Join segments that share end points into closed loops.
fn chain(segs: Vec<(P2, P2)>, key: impl Fn(P2) -> (i64, i64)) -> Vec<Loop> {
    let mut by_start: HashMap<(i64, i64), Vec<usize>> = HashMap::new();
    for (i, s) in segs.iter().enumerate() {
        by_start.entry(key(s.0)).or_default().push(i);
    }
    let mut used = vec![false; segs.len()];
    let mut loops = Vec::new();
    for i in 0..segs.len() {
        if used[i] {
            continue;
        }
        used[i] = true;
        let start = key(segs[i].0);
        let mut l = vec![segs[i].0];
        let mut cur = segs[i].1;
        let mut guard = 0;
        loop {
            guard += 1;
            if key(cur) == start || guard > segs.len() + 1 {
                break;
            }
            l.push(cur);
            let next = by_start
                .get(&key(cur))
                .and_then(|v| v.iter().copied().find(|&j| !used[j]));
            match next {
                Some(j) => {
                    used[j] = true;
                    cur = segs[j].1;
                }
                None => break,
            }
        }
        if l.len() >= 3 {
            loops.push(l);
        }
    }
    loops
}

/// A regular top-down grid of heights (a Z-map): the part's top surface for
/// gouge checks and deviation, and the stock in the simulator.
#[derive(Debug, Clone)]
pub struct HeightMap {
    pub x0: f64,
    pub y0: f64,
    pub cell: f64,
    pub nx: usize,
    pub ny: usize,
    /// NEG_INFINITY where there is nothing.
    pub z: Vec<f32>,
}

impl HeightMap {
    pub fn new(min: P2, max: P2, cell: f64, fill: f32) -> Self {
        let nx = (((max[0] - min[0]) / cell).ceil() as usize).max(1);
        let ny = (((max[1] - min[1]) / cell).ceil() as usize).max(1);
        Self {
            x0: min[0],
            y0: min[1],
            cell,
            nx,
            ny,
            z: vec![fill; nx * ny],
        }
    }
    pub fn centre(&self, i: usize, j: usize) -> P2 {
        [
            self.x0 + (i as f64 + 0.5) * self.cell,
            self.y0 + (j as f64 + 0.5) * self.cell,
        ]
    }
    pub fn at(&self, p: P2) -> Option<f32> {
        let i = ((p[0] - self.x0) / self.cell).floor();
        let j = ((p[1] - self.y0) / self.cell).floor();
        if i < 0.0 || j < 0.0 || i >= self.nx as f64 || j >= self.ny as f64 {
            return None;
        }
        Some(self.z[j as usize * self.nx + i as usize])
    }

    /// The highest mesh surface over each cell centre.
    pub fn of_mesh(mesh: &Mesh, min: P2, max: P2, cell: f64) -> Self {
        let mut hm = Self::new(min, max, cell, f32::NEG_INFINITY);
        for ti in 0..mesh.t.len() {
            let v = mesh.tri(ti);
            let n = tri_normal(&v);
            if n[2].abs() < 1e-9 {
                continue;
            }
            let lo = [
                v[0][0].min(v[1][0]).min(v[2][0]),
                v[0][1].min(v[1][1]).min(v[2][1]),
            ];
            let hi = [
                v[0][0].max(v[1][0]).max(v[2][0]),
                v[0][1].max(v[1][1]).max(v[2][1]),
            ];
            let i0 = (((lo[0] - hm.x0) / cell - 0.5).ceil().max(0.0)) as usize;
            let j0 = (((lo[1] - hm.y0) / cell - 0.5).ceil().max(0.0)) as usize;
            let i1 = (((hi[0] - hm.x0) / cell - 0.5).floor()).min(hm.nx as f64 - 1.0);
            let j1 = (((hi[1] - hm.y0) / cell - 0.5).floor()).min(hm.ny as f64 - 1.0);
            if i1 < 0.0 || j1 < 0.0 {
                continue;
            }
            for j in j0..=j1 as usize {
                for i in i0..=i1 as usize {
                    let c = hm.centre(i, j);
                    if in_tri_xy(&v, c) {
                        let z = plane_z(&v, &n, c) as f32;
                        let k = j * hm.nx + i;
                        if z > hm.z[k] {
                            hm.z[k] = z;
                        }
                    }
                }
            }
        }
        hm
    }
}

/// A prismatic mesh from stacked layers `(z0, z1, region)`, lowest first:
/// walls for every layer, and caps only where a layer's area is not covered
/// by the next (so pocket floors and steps are real up-facing faces). Caps
/// are split into trapezoids between vertex heights, which needs no
/// triangulation library. Used for tests and stock previews.
pub fn extrude_layers(layers: &[(f64, f64, Region)]) -> Mesh {
    let mut pos: Vec<f64> = Vec::new();
    let mut idx: Vec<u32> = Vec::new();
    let mut tri = |a: P3, b: P3, c: P3| {
        let base = (pos.len() / 3) as u32;
        for p in [a, b, c] {
            pos.extend_from_slice(&p);
        }
        idx.extend_from_slice(&[base, base + 1, base + 2]);
    };
    for (k, (z0, z1, region)) in layers.iter().enumerate() {
        for l in region.iter().flatten() {
            // Region loops: outer CCW, holes CW, so the outward normal is on the right.
            let n = l.len();
            for i in 0..n {
                let (a, b) = (l[i], l[(i + 1) % n]);
                tri([a[0], a[1], *z0], [b[0], b[1], *z0], [b[0], b[1], *z1]);
                tri([a[0], a[1], *z0], [b[0], b[1], *z1], [a[0], a[1], *z1]);
            }
        }
        let above = layers.get(k + 1).map(|l| l.2.clone()).unwrap_or_default();
        let below = if k > 0 {
            layers[k - 1].2.clone()
        } else {
            Vec::new()
        };
        for (cap, z, up) in [
            (poly::difference(region, &above), *z1, true),
            (poly::difference(region, &below), *z0, false),
        ] {
            for (a, b, c) in trapezoids(&cap) {
                if up {
                    tri([a[0], a[1], z], [b[0], b[1], z], [c[0], c[1], z]);
                } else {
                    tri([a[0], a[1], z], [c[0], c[1], z], [b[0], b[1], z]);
                }
            }
        }
    }
    Mesh::new(&pos, &idx)
}

/// Counter-clockwise triangles covering a region (even-odd), from slabs between vertex heights.
fn trapezoids(r: &Region) -> Vec<(P2, P2, P2)> {
    let edges: Vec<(P2, P2)> = r
        .iter()
        .flatten()
        .flat_map(|l| (0..l.len()).map(move |i| (l[i], l[(i + 1) % l.len()])))
        .collect();
    let mut ys: Vec<f64> = r.iter().flatten().flatten().map(|p| p[1]).collect();
    ys.sort_by(f64::total_cmp);
    ys.dedup_by(|a, b| (*a - *b).abs() < 1e-9);
    let mut out = Vec::new();
    let x_at = |e: &(P2, P2), y: f64| e.0[0] + (y - e.0[1]) / (e.1[1] - e.0[1]) * (e.1[0] - e.0[0]);
    for w in ys.windows(2) {
        let (y0, y1) = (w[0], w[1]);
        let ym = 0.5 * (y0 + y1);
        let mut cross: Vec<&(P2, P2)> = edges
            .iter()
            .filter(|e| (e.0[1] > ym) != (e.1[1] > ym))
            .collect();
        cross.sort_by(|a, b| x_at(a, ym).total_cmp(&x_at(b, ym)));
        for pair in cross.chunks(2) {
            if pair.len() < 2 {
                break;
            }
            let (l, rr) = (pair[0], pair[1]);
            let (a, b, c, d) = (
                [x_at(l, y0), y0],
                [x_at(rr, y0), y0],
                [x_at(rr, y1), y1],
                [x_at(l, y1), y1],
            );
            out.push((a, b, c));
            out.push((a, c, d));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A closed box mesh from (0,0,0) to (sx,sy,sz).
    pub fn boxm(sx: f64, sy: f64, sz: f64) -> Mesh {
        let p = [
            0.0, 0.0, 0.0, sx, 0.0, 0.0, sx, sy, 0.0, 0.0, sy, 0.0, 0.0, 0.0, sz, sx, 0.0, sz, sx,
            sy, sz, 0.0, sy, sz,
        ];
        let t = [
            0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7,
            6, 3, 0, 4, 3, 4, 7,
        ];
        Mesh::new(&p, &t)
    }

    #[test]
    fn slice_box() {
        let m = boxm(10.0, 5.0, 2.0);
        let r = m.section(1.0);
        assert!((poly::region_area(&r) - 50.0).abs() < 1e-6);
        assert!(m.section(3.0).is_empty());
        let lv = m.flat_levels();
        assert_eq!(lv.len(), 1);
        assert!((lv[0].0 - 2.0).abs() < 1e-9);
        assert!((poly::region_area(&m.silhouette()) - 50.0).abs() < 1e-6);
    }

    #[test]
    fn drop_cutters_on_box() {
        let m = boxm(10.0, 10.0, 2.0);
        let mut buf = Vec::new();
        let flat = crate::tool::starter_library().remove(0).1;
        assert!((m.drop_cutter(&flat, [5.0, 5.0], &mut buf).unwrap_or(-9.0) - 2.0).abs() < 1e-9);
        // Over the edge by 2 mm: a 3 mm-radius flat still rests on the top.
        assert!((m.drop_cutter(&flat, [12.0, 5.0], &mut buf).unwrap_or(-9.0) - 2.0).abs() < 1e-9);
        assert!(m.drop_cutter(&flat, [14.0, 5.0], &mut buf).is_none());
        let ball = crate::tool::starter_library()
            .into_iter()
            .find(|(i, _)| i == "std-ball-6")
            .map(|(_, t)| t)
            .expect("ball");
        // Ball centre 2 mm outside the edge: touches the top edge at depth r - sqrt(r²-4).
        let z = m.drop_cutter(&ball, [12.0, 5.0], &mut buf).unwrap_or(-9.0);
        let expect = 2.0 + (9.0f64 - 4.0).sqrt() - 3.0;
        assert!((z - expect).abs() < 1e-9, "{z} vs {expect}");
        let hm = HeightMap::of_mesh(&m, [-1.0, -1.0], [11.0, 11.0], 0.5);
        assert_eq!(hm.at([5.0, 5.0]), Some(2.0));
        assert_eq!(hm.at([-0.75, 5.0]), Some(f32::NEG_INFINITY));
    }
}
