//! Volume mesh from a solid: a voxel grid classified against the solid,
//! refined where the surface crosses a cell, split into tetrahedra, with the
//! boundary nodes pulled onto the true surface.
//!
//! 1. A grid fitted to the bounding box (cell sizes ≤ the asked element size,
//!    so an axis-aligned box is meshed exactly).
//! 2. Each cell is inside when its centre is (the classifier is the caller's:
//!    OCCT's `BRepClass3d_SolidClassifier` on the server, an analytic test in
//!    the crate's tests).
//! 3. Refinement: cells on the edge of the occupied set that lie within half
//!    a cell diagonal of the surface are re-decided by 8 sub-samples
//!    (majority), which halves the volume error of a centre-only staircase.
//! 4. Each kept cell becomes six Kuhn tetrahedra sharing its main diagonal;
//!    the split is conforming across neighbours because every cell uses the
//!    same diagonal.
//! 5. Boundary nodes move to their nearest surface point when that keeps
//!    every tetrahedron around them at ≥ 20 % of its volume; the rest stay on
//!    the staircase, and the report says how far from the surface they are.
//!
//! Islands (cells joined to the body only by an edge or a corner, which would
//! be hinges with no stiffness) are dropped and reported, never hidden.

use crate::linalg::{cross, dot, norm, scale, sub, unit, V3};
use crate::FeaError;
use serde::Serialize;
use std::collections::HashMap;
use std::time::Instant;

/// Share of the cells outside the largest piece above which a mesh is refused, %.
const FELL_APART_PCT: f64 = 5.0;

/// What the mesher needs from a solid.
pub trait Domain {
    /// Axis-aligned bounds of the solid.
    fn bounds(&self) -> (V3, V3);
    /// Inside (or on the boundary) for each point.
    fn classify(&self, pts: &[V3]) -> Result<Vec<bool>, FeaError>;
    /// The nearest point of the boundary, its outward normal and its face.
    fn nearest(&self, p: V3) -> Option<Nearest>;
    /// The solid's exact volume, mm³, when known (for the staircase report).
    fn volume(&self) -> Option<f64>;
}

#[derive(Debug, Clone, Copy)]
pub struct Nearest {
    pub point: V3,
    pub normal: V3,
    pub face: u32,
    pub distance: f64,
}

#[derive(Debug, Clone)]
pub struct MeshOptions {
    /// Target element (cell) edge, mm.
    pub element_size: f64,
    /// Refuse a mesh estimated above this many tetrahedra.
    pub max_tets: usize,
    pub refine: bool,
    pub snap: bool,
    /// Also measure each element's depth below the surface (wall/infill model).
    pub depth: bool,
    pub deadline: Option<Instant>,
}

impl Default for MeshOptions {
    fn default() -> Self {
        MeshOptions {
            element_size: 2.0,
            max_tets: crate::MAX_TETS,
            refine: true,
            snap: true,
            depth: false,
            deadline: None,
        }
    }
}

/// A boundary triangle of the tetrahedral mesh, assigned to a B-rep face.
#[derive(Debug, Clone, Copy)]
pub struct Facet {
    pub nodes: [u32; 3],
    /// B-rep face index (the domain's), or u32::MAX when none was found.
    pub face: u32,
    /// Outward area vector (normal × area), mm².
    pub area: V3,
}

/// The regular grid behind the mesh, kept for point location.
#[derive(Debug, Clone)]
pub struct Grid {
    pub origin: V3,
    pub h: V3,
    pub n: [usize; 3],
    /// Cell index → first of its six tetrahedra, or u32::MAX when empty.
    pub cell_tet: Vec<u32>,
}

impl Grid {
    pub fn cell_index(&self, i: usize, j: usize, k: usize) -> usize {
        (k * self.n[1] + j) * self.n[0] + i
    }
    /// The cell containing `p` (clamped to the grid).
    pub fn cell_of(&self, p: V3) -> [usize; 3] {
        let mut c = [0usize; 3];
        for a in 0..3 {
            let f = ((p[a] - self.origin[a]) / self.h[a]).floor();
            c[a] = f.clamp(0.0, (self.n[a] - 1) as f64) as usize;
        }
        c
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct MeshReport {
    /// Cell edges actually used (≤ the asked size, fitted to the part's box), mm.
    pub element_size: V3,
    pub asked_element_size: f64,
    pub cells: usize,
    pub tets: usize,
    pub nodes: usize,
    pub boundary_facets: usize,
    /// Σ tetrahedron volumes, mm³.
    pub mesh_volume: f64,
    /// The solid's own volume when the kernel gave it, mm³.
    pub body_volume: Option<f64>,
    /// (mesh − body) / body, %: the staircase error in volume.
    pub volume_error_pct: Option<f64>,
    pub boundary_nodes: usize,
    pub snapped_nodes: usize,
    /// Boundary nodes left off the surface because moving them would crush an element.
    pub unsnapped_nodes: usize,
    /// Largest distance from a boundary node to the surface after snapping, mm.
    pub max_surface_gap: f64,
    pub refined_cells: usize,
    /// Points the solid classifier was asked about (far cells share one answer per region).
    pub classified_points: usize,
    pub dropped_islands: usize,
    pub dropped_cells: usize,
    pub dropped_volume: f64,
    pub ms: f64,
}

pub struct TetMesh {
    pub nodes: Vec<V3>,
    pub tets: Vec<[u32; 4]>,
    pub boundary: Vec<Facet>,
    pub grid: Grid,
    /// Each tetrahedron's centroid depth below the surface, mm (when asked).
    pub depth: Option<Vec<f64>>,
    pub report: MeshReport,
}

/// Corner offsets of a cell by bit (x = 1, y = 2, z = 4).
fn corner(b: usize) -> [usize; 3] {
    [b & 1, (b >> 1) & 1, (b >> 2) & 1]
}

/// The six Kuhn tetrahedra of a cell as corner bits: 0 → a → a|b → 7.
const KUHN: [[usize; 4]; 6] = [
    [0, 1, 3, 7],
    [0, 1, 5, 7],
    [0, 2, 3, 7],
    [0, 2, 6, 7],
    [0, 4, 5, 7],
    [0, 4, 6, 7],
];

pub fn tet_volume(p: [V3; 4]) -> f64 {
    dot(sub(p[1], p[0]), cross(sub(p[2], p[0]), sub(p[3], p[0]))) / 6.0
}

fn check_deadline(d: Option<Instant>, phase: &str) -> Result<(), FeaError> {
    if crate::cancel::cancelled() {
        return Err(FeaError::Cancelled);
    }
    match d {
        Some(d) if Instant::now() > d => Err(FeaError::Timeout {
            phase: phase.into(),
        }),
        _ => Ok(()),
    }
}

/// Grid cells and the tetrahedron estimate for an element size, before any
/// classification: what a refusal quotes.
pub fn estimate(domain: &dyn Domain, h: f64) -> (usize, usize, [usize; 3]) {
    let (lo, hi) = domain.bounds();
    let mut n = [1usize; 3];
    for a in 0..3 {
        n[a] = (((hi[a] - lo[a]) / h).ceil() as usize).max(1);
    }
    let cells = n[0] * n[1] * n[2];
    let cell_vol: f64 = (0..3)
        .map(|a| (hi[a] - lo[a]).max(1e-9) / n[a] as f64)
        .product();
    let tets = match domain.volume() {
        Some(v) => (6.0 * v / cell_vol).ceil() as usize,
        None => 6 * cells,
    };
    (cells, tets, n)
}

/// The element size that lands near `tets` tetrahedra.
pub fn size_for(domain: &dyn Domain, tets: usize) -> f64 {
    let (lo, hi) = domain.bounds();
    let v = domain
        .volume()
        .unwrap_or_else(|| (0..3).map(|a| hi[a] - lo[a]).product::<f64>());
    size_for_volume(v, tets)
}

/// `size_for` from the volume alone.
pub fn size_for_volume(volume: f64, tets: usize) -> f64 {
    (6.0 * volume / tets as f64).cbrt()
}

/// Inside/outside for every cell centre, asking the (slow, exact) classifier
/// only where it can matter. A centre farther than half a cell diagonal
/// from the surface has the same answer as any such neighbour: the segment
/// between two neighbouring centres is at most a diagonal long, so a surface
/// crossing it would lie within half a diagonal of one of them. Each
/// connected run of such far cells is classified once; near cells one by one.
fn classify_cells(
    domain: &dyn Domain,
    centres: &[V3],
    n: [usize; 3],
    h: V3,
) -> Result<(Vec<bool>, usize), FeaError> {
    let half_diag = 0.5 * norm(h);
    let far: Vec<bool> = centres
        .iter()
        .map(|&c| domain.nearest(c).is_none_or(|q| q.distance > half_diag))
        .collect();
    let cidx = |i: usize, j: usize, k: usize| (k * n[1] + j) * n[0] + i;
    let mut group = vec![u32::MAX; centres.len()];
    let mut reps: Vec<usize> = Vec::new();
    for start in 0..centres.len() {
        if !far[start] || group[start] != u32::MAX {
            continue;
        }
        let g = reps.len() as u32;
        reps.push(start);
        group[start] = g;
        let mut stack = vec![start];
        while let Some(c) = stack.pop() {
            let (i, j, k) = (c % n[0], (c / n[0]) % n[1], c / (n[0] * n[1]));
            let mut visit = |a: usize, b: usize, d: usize| {
                let x = cidx(a, b, d);
                if far[x] && group[x] == u32::MAX {
                    group[x] = g;
                    stack.push(x);
                }
            };
            if i > 0 {
                visit(i - 1, j, k)
            }
            if i + 1 < n[0] {
                visit(i + 1, j, k)
            }
            if j > 0 {
                visit(i, j - 1, k)
            }
            if j + 1 < n[1] {
                visit(i, j + 1, k)
            }
            if k > 0 {
                visit(i, j, k - 1)
            }
            if k + 1 < n[2] {
                visit(i, j, k + 1)
            }
        }
    }
    let near: Vec<usize> = (0..centres.len()).filter(|&c| !far[c]).collect();
    let ask: Vec<V3> = reps.iter().chain(&near).map(|&c| centres[c]).collect();
    let ans = domain.classify(&ask)?;
    let mut out = vec![false; centres.len()];
    for (c, o) in out.iter_mut().enumerate() {
        if far[c] {
            *o = ans[group[c] as usize];
        }
    }
    for (m, &c) in near.iter().enumerate() {
        out[c] = ans[reps.len() + m];
    }
    Ok((out, ask.len()))
}

pub fn build(domain: &dyn Domain, o: &MeshOptions) -> Result<TetMesh, FeaError> {
    let t0 = Instant::now();
    let h_ask = o.element_size;
    if !(h_ask.is_finite() && h_ask > 0.0) {
        return Err(FeaError::Input(format!(
            "element size must be a positive length in mm, got {h_ask}"
        )));
    }
    let (lo, hi) = domain.bounds();
    for a in 0..3 {
        if !(hi[a] - lo[a]).is_finite() || hi[a] - lo[a] <= 1e-9 {
            return Err(FeaError::Input(
                "the part has no volume to mesh (flat or empty bounding box)".into(),
            ));
        }
    }
    let (cells_total, est, n) = estimate(domain, h_ask);
    let max_cells = o.max_tets.saturating_mul(8).max(1_000_000);
    if est > o.max_tets || cells_total > max_cells {
        return Err(FeaError::TooBig {
            element_size: h_ask,
            estimated_tets: est,
            grid_cells: cells_total,
            max_tets: o.max_tets,
            suggested_size: (size_for(domain, o.max_tets) * 1.05 * 100.0).ceil() / 100.0,
        });
    }
    let h = [0, 1, 2].map(|a| (hi[a] - lo[a]) / n[a] as f64);
    let cidx = |i: usize, j: usize, k: usize| (k * n[1] + j) * n[0] + i;
    let centre = |i: usize, j: usize, k: usize| {
        [
            lo[0] + (i as f64 + 0.5) * h[0],
            lo[1] + (j as f64 + 0.5) * h[1],
            lo[2] + (k as f64 + 0.5) * h[2],
        ]
    };

    // 2. centres
    let mut pts = Vec::with_capacity(cells_total);
    for k in 0..n[2] {
        for j in 0..n[1] {
            for i in 0..n[0] {
                pts.push(centre(i, j, k));
            }
        }
    }
    let (mut occ, mut classified) = classify_cells(domain, &pts, n, h)?;
    check_deadline(o.deadline, "classifying grid cells")?;

    // 3. refinement on the occupancy edge
    let mut refined = 0;
    if o.refine {
        let half_diag = 0.5 * norm(h);
        let mut edge_cells = Vec::new();
        for k in 0..n[2] {
            for j in 0..n[1] {
                for i in 0..n[0] {
                    let c = occ[cidx(i, j, k)];
                    let differs = |di: isize, dj: isize, dk: isize| {
                        let (a, b, d) = (i as isize + di, j as isize + dj, k as isize + dk);
                        if a < 0
                            || b < 0
                            || d < 0
                            || a >= n[0] as isize
                            || b >= n[1] as isize
                            || d >= n[2] as isize
                        {
                            return c; // outside the grid is empty
                        }
                        occ[cidx(a as usize, b as usize, d as usize)] != c
                    };
                    if differs(-1, 0, 0)
                        || differs(1, 0, 0)
                        || differs(0, -1, 0)
                        || differs(0, 1, 0)
                        || differs(0, 0, -1)
                        || differs(0, 0, 1)
                    {
                        edge_cells.push((i, j, k));
                    }
                }
            }
        }
        // The sub-samples sit half_diag / 2 from the centre: a cell whose centre is
        // farther than that from the surface has all eight on the centre's side.
        let near: Vec<(usize, usize, usize)> = edge_cells
            .into_iter()
            .filter(|&(i, j, k)| {
                domain
                    .nearest(centre(i, j, k))
                    .is_some_and(|q| q.distance < 0.5 * half_diag)
            })
            .collect();
        let mut sub_pts = Vec::with_capacity(near.len() * 8);
        for &(i, j, k) in &near {
            let c = centre(i, j, k);
            for b in 0..8 {
                let off = corner(b);
                sub_pts.push([0, 1, 2].map(|a| c[a] + (off[a] as f64 - 0.5) * 0.5 * h[a]));
            }
        }
        classified += sub_pts.len();
        let inside = domain.classify(&sub_pts)?;
        for (m, &(i, j, k)) in near.iter().enumerate() {
            let count = inside[m * 8..m * 8 + 8].iter().filter(|&&x| x).count();
            let c = cidx(i, j, k);
            let now = match count {
                0..=3 => false,
                4 => occ[c],
                _ => true,
            };
            if now != occ[c] {
                refined += 1;
                occ[c] = now;
            }
        }
        check_deadline(o.deadline, "refining boundary cells")?;
    }

    // 4. face-connected components; keep the largest
    let mut comp = vec![u32::MAX; cells_total];
    let mut sizes: Vec<usize> = Vec::new();
    for start in 0..cells_total {
        if !occ[start] || comp[start] != u32::MAX {
            continue;
        }
        let id = sizes.len() as u32;
        let mut stack = vec![start];
        comp[start] = id;
        let mut count = 0;
        while let Some(c) = stack.pop() {
            count += 1;
            let i = c % n[0];
            let j = (c / n[0]) % n[1];
            let k = c / (n[0] * n[1]);
            let mut push = |a: usize, b: usize, d: usize| {
                let x = cidx(a, b, d);
                if occ[x] && comp[x] == u32::MAX {
                    comp[x] = id;
                    stack.push(x);
                }
            };
            if i > 0 {
                push(i - 1, j, k)
            }
            if i + 1 < n[0] {
                push(i + 1, j, k)
            }
            if j > 0 {
                push(i, j - 1, k)
            }
            if j + 1 < n[1] {
                push(i, j + 1, k)
            }
            if k > 0 {
                push(i, j, k - 1)
            }
            if k + 1 < n[2] {
                push(i, j, k + 1)
            }
        }
        sizes.push(count);
    }
    if sizes.is_empty() {
        return Err(FeaError::Input(format!(
            "no grid cell centre fell inside the part at {h_ask} mm elements: use a smaller element size"
        )));
    }
    let keep = (0..sizes.len()).max_by_key(|&c| sizes[c]).unwrap_or(0) as u32;
    let dropped_cells: usize = sizes
        .iter()
        .enumerate()
        .filter(|&(c, _)| c as u32 != keep)
        .map(|(_, s)| s)
        .sum();
    let cell_vol = h[0] * h[1] * h[2];
    // A sliver of an island is a report line; a tenth of the part is another part.
    let kept_cells = sizes[keep as usize];
    let lost_pct = dropped_cells as f64 / (dropped_cells + kept_cells) as f64 * 100.0;
    if lost_pct > FELL_APART_PCT {
        return Err(FeaError::FellApart {
            element_size: h_ask,
            pieces: sizes.len(),
            lost_pct,
            suggested_size: (h_ask / 2.0 * 100.0).round() / 100.0,
        });
    }

    // 5. nodes and tetrahedra
    let nn = [n[0] + 1, n[1] + 1, n[2] + 1];
    let gidx = |i: usize, j: usize, k: usize| (k * nn[1] + j) * nn[0] + i;
    let mut node_of = vec![u32::MAX; nn[0] * nn[1] * nn[2]];
    let mut nodes: Vec<V3> = Vec::new();
    let mut tets: Vec<[u32; 4]> = Vec::new();
    let mut cell_tet = vec![u32::MAX; cells_total];
    for k in 0..n[2] {
        for j in 0..n[1] {
            for i in 0..n[0] {
                let c = cidx(i, j, k);
                if comp[c] != keep {
                    continue;
                }
                let mut ids = [0u32; 8];
                for (b, id) in ids.iter_mut().enumerate() {
                    let off = corner(b);
                    let g = gidx(i + off[0], j + off[1], k + off[2]);
                    if node_of[g] == u32::MAX {
                        node_of[g] = nodes.len() as u32;
                        nodes.push([
                            lo[0] + (i + off[0]) as f64 * h[0],
                            lo[1] + (j + off[1]) as f64 * h[1],
                            lo[2] + (k + off[2]) as f64 * h[2],
                        ]);
                    }
                    *id = node_of[g];
                }
                cell_tet[c] = tets.len() as u32;
                for t in KUHN {
                    let mut tt = t.map(|b| ids[b]);
                    if tet_volume(tt.map(|v| nodes[v as usize])) < 0.0 {
                        tt.swap(2, 3);
                    }
                    tets.push(tt);
                }
            }
        }
    }

    // 6. boundary facets: tetrahedron faces used once
    let mut seen: HashMap<[u32; 3], (u32, u8)> = HashMap::with_capacity(tets.len() * 2);
    for (t, tet) in tets.iter().enumerate() {
        for f in 0..4u8 {
            let mut key = face_of(tet, f);
            key.sort_unstable();
            if seen.remove(&key).is_none() {
                seen.insert(key, (t as u32, f));
            }
        }
    }
    let mut boundary: Vec<Facet> = seen
        .into_values()
        .map(|(t, f)| Facet {
            nodes: face_of(&tets[t as usize], f),
            face: u32::MAX,
            area: [0.0; 3],
        })
        .collect();
    // A stable order (the hash map's is not), so a repeat run is bit-identical.
    boundary.sort_by_key(|f| {
        let mut k = f.nodes;
        k.sort_unstable();
        k
    });
    check_deadline(o.deadline, "building the tetrahedra")?;

    // 7. snap boundary nodes onto the surface
    let mut is_b = vec![false; nodes.len()];
    for f in &boundary {
        for &v in &f.nodes {
            is_b[v as usize] = true;
        }
    }
    let boundary_nodes = is_b.iter().filter(|&&b| b).count();
    let mut snapped = 0;
    let mut unsnapped = 0;
    let mut max_gap: f64 = 0.0;
    if o.snap {
        let mut node_tets: Vec<Vec<u32>> = vec![Vec::new(); nodes.len()];
        for (t, tet) in tets.iter().enumerate() {
            for &v in tet {
                if is_b[v as usize] {
                    node_tets[v as usize].push(t as u32);
                }
            }
        }
        let original: Vec<f64> = tets
            .iter()
            .map(|t| tet_volume(t.map(|v| nodes[v as usize])))
            .collect();
        let hmin = h[0].min(h[1]).min(h[2]);
        for v in 0..nodes.len() {
            if !is_b[v] {
                continue;
            }
            let Some(q) = domain.nearest(nodes[v]) else {
                unsnapped += 1;
                continue;
            };
            if q.distance <= 1e-9 * hmin {
                continue;
            }
            let old = nodes[v];
            if q.distance <= 0.75 * hmin {
                nodes[v] = q.point;
                let ok = node_tets[v].iter().all(|&t| {
                    let t = t as usize;
                    tet_volume(tets[t].map(|w| nodes[w as usize])) >= 0.2 * original[t]
                });
                if ok {
                    snapped += 1;
                    continue;
                }
                nodes[v] = old;
            }
            unsnapped += 1;
            max_gap = max_gap.max(q.distance);
        }
        check_deadline(o.deadline, "fitting the boundary to the surface")?;
    } else {
        for v in 0..nodes.len() {
            if is_b[v] {
                if let Some(q) = domain.nearest(nodes[v]) {
                    max_gap = max_gap.max(q.distance);
                }
            }
        }
    }

    // 8. which B-rep face each boundary triangle lies on
    for f in boundary.iter_mut() {
        let p = f.nodes.map(|v| nodes[v as usize]);
        let a = scale(cross(sub(p[1], p[0]), sub(p[2], p[0])), 0.5);
        f.area = a;
        let c = scale(
            [
                p[0][0] + p[1][0] + p[2][0],
                p[0][1] + p[1][1] + p[2][1],
                p[0][2] + p[1][2] + p[2][2],
            ],
            1.0 / 3.0,
        );
        if let Some(q) = domain.nearest(c) {
            f.face = q.face;
        }
    }

    let depth = if o.depth {
        Some(
            tets.iter()
                .map(|t| {
                    let p = t.map(|v| nodes[v as usize]);
                    let c = [0, 1, 2].map(|a| (p[0][a] + p[1][a] + p[2][a] + p[3][a]) / 4.0);
                    domain.nearest(c).map(|q| q.distance).unwrap_or(0.0)
                })
                .collect(),
        )
    } else {
        None
    };

    let mesh_volume: f64 = tets
        .iter()
        .map(|t| tet_volume(t.map(|v| nodes[v as usize])))
        .sum();
    let body_volume = domain.volume();
    let cells = tets.len() / 6;
    let report = MeshReport {
        element_size: h,
        asked_element_size: h_ask,
        cells,
        tets: tets.len(),
        nodes: nodes.len(),
        boundary_facets: boundary.len(),
        mesh_volume,
        body_volume,
        volume_error_pct: body_volume
            .filter(|&v| v > 0.0)
            .map(|v| (mesh_volume - v) / v * 100.0),
        boundary_nodes,
        snapped_nodes: snapped,
        unsnapped_nodes: unsnapped,
        max_surface_gap: max_gap,
        refined_cells: refined,
        classified_points: classified,
        dropped_islands: sizes.len() - 1,
        dropped_cells,
        dropped_volume: dropped_cells as f64 * cell_vol,
        ms: t0.elapsed().as_secs_f64() * 1e3,
    };
    Ok(TetMesh {
        nodes,
        tets,
        boundary,
        grid: Grid {
            origin: lo,
            h,
            n,
            cell_tet,
        },
        depth,
        report,
    })
}

/// The face of a tetrahedron opposite vertex `f`, wound outward (for a
/// positively oriented tetrahedron).
pub fn face_of(t: &[u32; 4], f: u8) -> [u32; 3] {
    match f {
        0 => [t[1], t[2], t[3]],
        1 => [t[0], t[3], t[2]],
        2 => [t[0], t[1], t[3]],
        _ => [t[0], t[2], t[1]],
    }
}

impl TetMesh {
    pub fn centroid(&self, t: usize) -> V3 {
        let p = self.tets[t].map(|v| self.nodes[v as usize]);
        [0, 1, 2].map(|a| (p[0][a] + p[1][a] + p[2][a] + p[3][a]) / 4.0)
    }
    pub fn volume(&self, t: usize) -> f64 {
        tet_volume(self.tets[t].map(|v| self.nodes[v as usize]))
    }
    /// Total outward area of the facets on `faces`, mm².
    pub fn face_area(&self, faces: &[u32]) -> f64 {
        self.boundary
            .iter()
            .filter(|f| faces.contains(&f.face))
            .map(|f| norm(f.area))
            .sum()
    }

    /// The tetrahedron holding `p` and its barycentric weights; outside the
    /// mesh (the staircase lies inside or outside the true surface by up to
    /// half a cell) the nearest one, with weights clamped onto it.
    pub fn locate(&self, p: V3) -> Option<(usize, [f64; 4])> {
        let c = self.grid.cell_of(p);
        let mut best: Option<(usize, [f64; 4], f64)> = None;
        for ring in 0..=2isize {
            for dk in -ring..=ring {
                for dj in -ring..=ring {
                    for di in -ring..=ring {
                        if di.abs().max(dj.abs()).max(dk.abs()) != ring {
                            continue;
                        }
                        let (i, j, k) =
                            (c[0] as isize + di, c[1] as isize + dj, c[2] as isize + dk);
                        if i < 0
                            || j < 0
                            || k < 0
                            || i >= self.grid.n[0] as isize
                            || j >= self.grid.n[1] as isize
                            || k >= self.grid.n[2] as isize
                        {
                            continue;
                        }
                        let first = self.grid.cell_tet
                            [self.grid.cell_index(i as usize, j as usize, k as usize)];
                        if first == u32::MAX {
                            continue;
                        }
                        for t in first as usize..first as usize + 6 {
                            let w = self.barycentric(t, p);
                            let worst = w.iter().cloned().fold(f64::INFINITY, f64::min);
                            if worst >= -1e-9 {
                                // Round-off can leave a weight at −1e−17: clamped, so an
                                // interpolated magnitude is never below its nodes' minimum.
                                return Some((t, clamp_weights(w)));
                            }
                            if best.is_none_or(|b| worst > b.2) {
                                best = Some((t, w, worst));
                            }
                        }
                    }
                }
            }
            if best.is_some() && ring >= 1 {
                break;
            }
        }
        best.map(|(t, w, _)| (t, clamp_weights(w)))
    }

    pub fn barycentric(&self, t: usize, p: V3) -> [f64; 4] {
        let q = self.tets[t].map(|v| self.nodes[v as usize]);
        let v = tet_volume(q);
        if v.abs() < 1e-300 {
            return [0.25; 4];
        }
        let w0 = tet_volume([p, q[1], q[2], q[3]]) / v;
        let w1 = tet_volume([q[0], p, q[2], q[3]]) / v;
        let w2 = tet_volume([q[0], q[1], p, q[3]]) / v;
        [w0, w1, w2, 1.0 - w0 - w1 - w2]
    }
}

/// Barycentric weights made non-negative and summing to one.
fn clamp_weights(w: [f64; 4]) -> [f64; 4] {
    let mut w = w.map(|x| x.max(0.0));
    let s: f64 = w.iter().sum();
    if s > 0.0 {
        for x in w.iter_mut() {
            *x /= s;
        }
    }
    w
}

/// The outward unit normal of a facet.
pub fn facet_normal(f: &Facet) -> V3 {
    unit(f.area).unwrap_or([0.0, 0.0, 1.0])
}
