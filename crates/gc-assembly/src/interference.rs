//! Interference (clash), contact and clearance checks between instance
//! meshes, using parry3d-f64 triangle meshes with BVHs.
//!
//! A pair clashes when the solids overlap by more than `tolerance`; touching
//! faces (the normal result of a planar mate) are not clashes. The overlap
//! volume and penetration depth are estimated by sampling a grid over the
//! intersection of the two world bounding boxes and testing containment in
//! both solids (meshes must be closed and outward-oriented for this; open
//! meshes report surface crossings with zero volume). When the grid misses a
//! thin overlap, vertex penetration decides, so a faceted pin in a faceted
//! hole of the same size (surfaces cross by the chord sag) is not a clash.
//!
//! Geometry is shared: an assembly uses the same part many times, so a
//! [`Geometry`] (mesh + BVH) is built once and placed by several instances.

use crate::math::Frame;
use crate::model::Transform;
use parry3d_f64::bounding_volume::{Aabb, BoundingVolume};
use parry3d_f64::math::{Matrix, Pose, Rotation, Vector};
use parry3d_f64::query::{self, ClosestPoints, PointQuery};
use parry3d_f64::shape::{TriMesh, TriMeshFlags};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

/// Overlaps up to this deep (mm) count as touching: the chord sag of a
/// tessellated cylinder in a hole of the same size stays well below it.
pub const TOUCH_TOLERANCE: f64 = 0.02;

/// One instance's tessellation: flat xyz positions (part coordinates),
/// triangle indices, and the instance transform.
#[derive(Debug, Clone, Copy)]
pub struct MeshInstance<'a> {
    pub id: &'a str,
    pub positions: &'a [f64],
    pub indices: &'a [u32],
    pub transform: Transform,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Clash {
    pub a: String,
    pub b: String,
    /// Estimated overlap volume (mm³).
    pub volume_estimate: f64,
    /// Estimated penetration depth (mm): diameter of the largest sampled ball inside the overlap.
    pub penetration_depth: f64,
    /// A representative point of the overlap (assembly coordinates).
    pub point: [f64; 3],
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Clearance {
    /// 0 when the meshes touch or overlap.
    pub distance: f64,
    pub point_a: [f64; 3],
    pub point_b: [f64; 3],
}

/// Two meshes within a contact tolerance of each other.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Contact {
    pub a: String,
    pub b: String,
    /// Closest surface distance (mm); 0 when the surfaces cross or one solid
    /// contains the other.
    pub distance: f64,
    /// The solids interpenetrate deeper than [`TOUCH_TOLERANCE`] (the
    /// clash test on a coarse grid).
    pub overlap: bool,
    /// Estimated penetration depth when `overlap` (mm, as in [`Clash`]), else 0.
    pub depth: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct InterferenceOptions {
    /// Samples per axis for the volume estimate.
    pub resolution: usize,
    /// Overlaps thinner than this (mm) count as touching.
    pub tolerance: f64,
}

impl Default for InterferenceOptions {
    fn default() -> Self {
        InterferenceOptions {
            resolution: 16,
            tolerance: 1e-4,
        }
    }
}

/// A triangle mesh with its BVH, in part coordinates, shareable between instances.
pub struct Geometry {
    mesh: TriMesh,
    /// Closed and consistently oriented: inside/outside tests are meaningful.
    oriented: bool,
}

impl Geometry {
    /// `positions` are flat xyz; empty `indices` means a triangle soup
    /// (0, 1, 2, …). Out-of-range triangles are dropped; `None` when no
    /// triangle is left.
    pub fn new(positions: &[f64], indices: &[u32]) -> Option<Geometry> {
        let verts: Vec<Vector> = positions
            .as_chunks::<3>()
            .0
            .iter()
            .map(|p| Vector::new(p[0], p[1], p[2]))
            .collect();
        let nv = verts.len() as u32;
        let tris: Vec<[u32; 3]> = if indices.is_empty() {
            (0..nv / 3).map(|t| [3 * t, 3 * t + 1, 3 * t + 2]).collect()
        } else {
            indices
                .as_chunks::<3>()
                .0
                .iter()
                .copied()
                .filter(|t| t.iter().all(|&i| i < nv))
                .collect()
        };
        if tris.is_empty() {
            return None;
        }
        // Merging duplicates is what lets a soup (or a mesh split per face
        // for normals) be recognised as closed and oriented.
        let flags = TriMeshFlags::ORIENTED | TriMeshFlags::MERGE_DUPLICATE_VERTICES;
        match TriMesh::with_flags(verts.clone(), tris.clone(), flags) {
            Ok(mesh) => Some(Geometry {
                mesh,
                oriented: true,
            }),
            Err(_) => TriMesh::new(verts, tris).ok().map(|mesh| Geometry {
                mesh,
                oriented: false,
            }),
        }
    }

    pub fn is_oriented(&self) -> bool {
        self.oriented
    }

    pub fn triangle_count(&self) -> usize {
        self.mesh.indices().len()
    }
}

struct Item {
    id: String,
    geom: Arc<Geometry>,
    pose: Pose,
    aabb: Aabb,
}

/// Prepared meshes (BVHs built once) for repeated clash/contact/clearance queries.
pub struct CollisionSet {
    items: Vec<Item>,
    index: HashMap<String, usize>,
}

fn pose_of(t: &Transform) -> Pose {
    let f = Frame::from_transform(t);
    let col = |j: usize| Vector::new(f.r[(0, j)], f.r[(1, j)], f.r[(2, j)]);
    let m = Matrix::from_cols(col(0), col(1), col(2));
    Pose::from_parts(
        Vector::new(f.o.x, f.o.y, f.o.z),
        Rotation::from_mat3(&m).normalize(),
    )
}

fn arr(v: Vector) -> [f64; 3] {
    [v.x, v.y, v.z]
}

/// Samples per axis of the first, coarse overlap grid.
const COARSE: usize = 8;

/// Sample an n³ grid of cell centres over `region`; count the points inside
/// both solids deeper than `tol`. Returns (count, sum of those points,
/// deepest such distance, cell size).
///
/// A point outside a solid at distance D proves the whole ball of radius D
/// outside it (no surface is closer), so the scan along z skips every cell
/// centre within D: exact, and it removes most queries where the solids
/// barely overlap.
fn sample_overlap(
    a: &Item,
    b: &Item,
    region: &Aabb,
    n: usize,
    tol: f64,
) -> (usize, Vector, f64, Vector) {
    let (ga, gb) = (&a.geom.mesh, &b.geom.mesh);
    let step = region.extents() / n as f64;
    let mut count = 0usize;
    let mut sum = Vector::ZERO;
    let mut deepest = 0.0f64;
    for ix in 0..n {
        for iy in 0..n {
            let mut iz = 0;
            while iz < n {
                let p = region.mins
                    + Vector::new(
                        (ix as f64 + 0.5) * step.x,
                        (iy as f64 + 0.5) * step.y,
                        (iz as f64 + 0.5) * step.z,
                    );
                // Non-solid projection: nearest boundary point, with the
                // inside flag still set from the pseudo-normals.
                let pa = ga.project_point(&a.pose, p, false);
                let da = (p - pa.point).length();
                let outside = if !pa.is_inside {
                    Some(da)
                } else {
                    let pb = gb.project_point(&b.pose, p, false);
                    let db = (p - pb.point).length();
                    if pb.is_inside {
                        let d = da.min(db);
                        if d > tol {
                            count += 1;
                            sum += p;
                            deepest = deepest.max(d);
                        }
                        None
                    } else {
                        Some(db)
                    }
                };
                iz += 1;
                if let Some(d) = outside {
                    // Cells strictly closer than d along z are outside too.
                    if step.z > 0.0 {
                        let skip = (d / step.z).ceil() as usize;
                        iz += skip.saturating_sub(1);
                    }
                }
            }
        }
    }
    (count, sum, deepest, step)
}

/// Whether `outer` (closed and oriented) completely encloses `inner`.
fn contains_solid(outer: &Item, inner: &Item) -> Option<Vector> {
    if !outer.geom.oriented || !outer.aabb.contains(&inner.aabb) {
        return None;
    }
    let v = inner.geom.mesh.vertices().first()?;
    let p = inner.pose.transform_point(*v);
    outer
        .geom
        .mesh
        .project_point(&outer.pose, p, false)
        .is_inside
        .then_some(p)
}

/// Transform a world AABB into an item's local frame.
fn local_aabb(world: &Aabb, pose: &Pose) -> Aabb {
    let inv = pose.inverse();
    let lo = world.mins;
    let hi = world.maxs;
    let mut mins = Vector::splat(f64::INFINITY);
    let mut maxs = Vector::splat(f64::NEG_INFINITY);
    for ix in [lo.x, hi.x] {
        for iy in [lo.y, hi.y] {
            for iz in [lo.z, hi.z] {
                let p = inv.transform_point(Vector::new(ix, iy, iz));
                mins = mins.min(p);
                maxs = maxs.max(p);
            }
        }
    }
    Aabb::new(mins, maxs)
}

fn plane_clip_interval(
    tri: [Vector; 3],
    d: [f64; 3],
    dir: Vector,
) -> Option<(f64, Vector, f64, Vector)> {
    let mut pts = [Vector::ZERO; 6];
    let mut count = 0usize;
    for i in 0..3 {
        let j = (i + 1) % 3;
        let (di, dj) = (d[i], d[j]);
        if di.abs() <= 1e-12 {
            pts[count] = tri[i];
            count += 1;
        }
        if (di > 1e-12 && dj < -1e-12) || (di < -1e-12 && dj > 1e-12) {
            let t = di / (di - dj);
            pts[count] = tri[i] + (tri[j] - tri[i]) * t;
            count += 1;
        }
    }
    if count == 0 {
        return None;
    }
    let mut min_u = pts[0].dot(dir);
    let mut min_p = pts[0];
    let mut max_u = min_u;
    let mut max_p = pts[0];
    for &p in &pts[1..count] {
        let u = p.dot(dir);
        if u < min_u {
            min_u = u;
            min_p = p;
        }
        if u > max_u {
            max_u = u;
            max_p = p;
        }
    }
    Some((min_u, min_p, max_u, max_p))
}

/// Intersection segment `(s0, s1)` of two non-coplanar triangles, plus their outward unit normals.
fn tri_tri_segment(a: [Vector; 3], b: [Vector; 3]) -> Option<(Vector, Vector, Vector, Vector)> {
    let na = (a[1] - a[0]).cross(a[2] - a[0]);
    let nb = (b[1] - b[0]).cross(b[2] - b[0]);
    let la = na.length();
    let lb = nb.length();
    if la <= 1e-12 || lb <= 1e-12 {
        return None;
    }
    let (na_u, nb_u) = (na / la, nb / lb);
    let da = [
        (a[0] - b[0]).dot(nb_u),
        (a[1] - b[0]).dot(nb_u),
        (a[2] - b[0]).dot(nb_u),
    ];
    if (da[0] > 1e-12 && da[1] > 1e-12 && da[2] > 1e-12)
        || (da[0] < -1e-12 && da[1] < -1e-12 && da[2] < -1e-12)
    {
        return None;
    }
    let db = [
        (b[0] - a[0]).dot(na_u),
        (b[1] - a[0]).dot(na_u),
        (b[2] - a[0]).dot(na_u),
    ];
    if (db[0] > 1e-12 && db[1] > 1e-12 && db[2] > 1e-12)
        || (db[0] < -1e-12 && db[1] < -1e-12 && db[2] < -1e-12)
    {
        return None;
    }
    let dir = na_u.cross(nb_u);
    if dir.length_squared() <= 1e-12 {
        return None;
    }
    let (ua0, pa0, ua1, pa1) = plane_clip_interval(a, da, dir)?;
    let (ub0, pb0, ub1, pb1) = plane_clip_interval(b, db, dir)?;
    let (u0, s0) = if ua0 >= ub0 { (ua0, pa0) } else { (ub0, pb0) };
    let (u1, s1) = if ua1 <= ub1 { (ua1, pa1) } else { (ub1, pb1) };
    if u0 > u1 + 1e-12 {
        return None;
    }
    Some((s0, s1, na_u, nb_u))
}

/// Find the tight AABB of crossing triangle segments and probe inward from crossing seams.
fn crossing_detail(a: &Item, b: &Item, region: &Aabb, tol: f64) -> (Option<Aabb>, f64, Vector) {
    let (ga, gb) = (&a.geom.mesh, &b.geom.mesh);
    let (va, ia) = (ga.vertices(), ga.indices());
    let (vb, ib) = (gb.vertices(), gb.indices());
    let a_local = local_aabb(region, &a.pose);
    let mut tight: Option<Aabb> = None;
    let mut best_d = 0.0f64;
    let mut best_p = region.center();
    let probe_tol = tol.max(1e-6);

    for ta_id in ga.bvh().intersect_aabb(&a_local) {
        let [i0, i1, i2] = ia[ta_id as usize];
        let ta = [
            a.pose.transform_point(va[i0 as usize]),
            a.pose.transform_point(va[i1 as usize]),
            a.pose.transform_point(va[i2 as usize]),
        ];
        let ta_box = Aabb::new(ta[0].min(ta[1]).min(ta[2]), ta[0].max(ta[1]).max(ta[2]));
        if !ta_box.intersects(region) {
            continue;
        }
        let b_local = local_aabb(&ta_box, &b.pose);
        for tb_id in gb.bvh().intersect_aabb(&b_local) {
            let [j0, j1, j2] = ib[tb_id as usize];
            let tb = [
                b.pose.transform_point(vb[j0 as usize]),
                b.pose.transform_point(vb[j1 as usize]),
                b.pose.transform_point(vb[j2 as usize]),
            ];
            let Some((s0, s1, na_u, nb_u)) = tri_tri_segment(ta, tb) else {
                continue;
            };
            let seg_box = Aabb::new(s0.min(s1), s0.max(s1));
            tight = Some(match tight {
                Some(t) => t.merged(&seg_box),
                None => seg_box,
            });
            let inward = -na_u - nb_u;
            let len = inward.length();
            if len <= 1e-6 {
                continue;
            }
            let dir = inward / len;
            let cos_t = (-na_u).dot(dir).max(0.1);
            let m = (s0 + s1) * 0.5;
            let h0 = (0.55 * probe_tol) / cos_t;
            for scale in [1.0, 4.0] {
                let p = m + dir * (h0 * scale);
                let pa = ga.project_point(&a.pose, p, false);
                if !pa.is_inside {
                    continue;
                }
                let pb = gb.project_point(&b.pose, p, false);
                if !pb.is_inside {
                    continue;
                }
                let d = (p - pa.point).length().min((p - pb.point).length());
                if d > best_d {
                    best_d = d;
                    best_p = p;
                }
            }
        }
    }
    (tight, best_d, best_p)
}

/// Deepest vertex of `a` inside solid `b`, among `a`'s vertices in `region`.
fn vertex_depth(a: &Item, b: &Item, region: &Aabb) -> f64 {
    if !b.geom.oriented {
        return 0.0;
    }
    let mut deepest = 0.0f64;
    for v in a.geom.mesh.vertices() {
        let p = a.pose.transform_point(*v);
        if !region.contains_local_point(p) {
            continue;
        }
        let proj = b.geom.mesh.project_point(&b.pose, p, false);
        if proj.is_inside {
            deepest = deepest.max((p - proj.point).length());
        }
    }
    deepest
}

impl CollisionSet {
    /// Meshes with no triangles are skipped.
    pub fn new(meshes: &[MeshInstance]) -> CollisionSet {
        CollisionSet::from_shared(meshes.iter().filter_map(|m| {
            Geometry::new(m.positions, m.indices)
                .map(|g| (m.id.to_string(), Arc::new(g), m.transform))
        }))
    }

    /// Instances placing shared geometry: `(id, geometry, transform)`.
    /// A repeated id keeps its first entry.
    pub fn from_shared(
        instances: impl IntoIterator<Item = (String, Arc<Geometry>, Transform)>,
    ) -> CollisionSet {
        let mut items = Vec::new();
        let mut index = HashMap::new();
        for (id, geom, t) in instances {
            if index.contains_key(&id) {
                continue;
            }
            let pose = pose_of(&t);
            let aabb = geom.mesh.aabb(&pose);
            index.insert(id.clone(), items.len());
            items.push(Item {
                id,
                geom,
                pose,
                aabb,
            });
        }
        CollisionSet { items, index }
    }

    pub fn ids(&self) -> impl Iterator<Item = &str> {
        self.items.iter().map(|i| i.id.as_str())
    }

    fn index(&self, id: &str) -> Option<usize> {
        self.index.get(id).copied()
    }

    /// Pairs whose world boxes, grown by `margin`, overlap (sweep along x),
    /// or the given pairs (unknown ids dropped). Ordered i < j.
    fn candidates(&self, margin: f64, only: Option<&[[&str; 2]]>) -> Vec<(usize, usize)> {
        let near = |i: usize, j: usize| {
            self.items[i]
                .aabb
                .loosened(margin)
                .intersects(&self.items[j].aabb)
        };
        if let Some(pairs) = only {
            let mut seen = HashSet::new();
            let mut out = Vec::new();
            for [a, b] in pairs {
                if let (Some(i), Some(j)) = (self.index(a), self.index(b)) {
                    let (i, j) = (i.min(j), i.max(j));
                    if i != j && seen.insert((i, j)) && near(i, j) {
                        out.push((i, j));
                    }
                }
            }
            return out;
        }
        let mut order: Vec<usize> = (0..self.items.len()).collect();
        order.sort_by(|&a, &b| {
            self.items[a]
                .aabb
                .mins
                .x
                .total_cmp(&self.items[b].aabb.mins.x)
        });
        let mut out = Vec::new();
        for (k, &i) in order.iter().enumerate() {
            let end = self.items[i].aabb.maxs.x + margin;
            for &j in &order[k + 1..] {
                if self.items[j].aabb.mins.x > end {
                    break;
                }
                if near(i, j) {
                    out.push((i.min(j), i.max(j)));
                }
            }
        }
        out.sort_unstable();
        out
    }

    /// All clashing pairs (bounding-box broad phase, then mesh tests).
    pub fn clashes(&self, opts: &InterferenceOptions) -> Vec<Clash> {
        self.clashes_among(None, opts)
    }

    /// Clashes among all pairs, or only among `pairs` (ids) when given.
    pub fn clashes_among(
        &self,
        pairs: Option<&[[&str; 2]]>,
        opts: &InterferenceOptions,
    ) -> Vec<Clash> {
        self.candidates(0.0, pairs)
            .into_iter()
            .filter_map(|(i, j)| self.pair_clash(i, j, opts))
            .collect()
    }

    /// Every pair whose meshes come within `tolerance` mm: touching or
    /// overlapping (for proposing rigid groups: a screw head resting on a
    /// plate, a shank in its hole).
    pub fn contacts(&self, tolerance: f64) -> Vec<Contact> {
        self.contacts_among(None, tolerance)
    }

    /// [`CollisionSet::contacts`] among all pairs, or only among `pairs`.
    pub fn contacts_among(&self, pairs: Option<&[[&str; 2]]>, tolerance: f64) -> Vec<Contact> {
        let tol = tolerance.max(0.0);
        self.candidates(tol, pairs)
            .into_iter()
            .filter_map(|(i, j)| self.pair_contact(i, j, tol))
            .collect()
    }

    fn pair_contact(&self, i: usize, j: usize, tol: f64) -> Option<Contact> {
        let (a, b) = (&self.items[i], &self.items[j]);
        let (ga, gb) = (&a.geom.mesh, &b.geom.mesh);
        // Overlap is the clash test on the coarse grid: vertex depth alone
        // misses flush parts, whose vertices sit on the other's faces.
        let depth = || {
            let quick = InterferenceOptions {
                resolution: COARSE,
                tolerance: TOUCH_TOLERANCE,
            };
            self.pair_clash(i, j, &quick)
                .map_or(0.0, |c| c.penetration_depth)
        };
        let (distance, depth) = match query::closest_points(&a.pose, ga, &b.pose, gb, tol).ok()? {
            ClosestPoints::Intersecting => (0.0, depth()),
            ClosestPoints::WithinMargin(pa, pb) => ((pb - pa).length(), 0.0),
            ClosestPoints::Disjoint => {
                // Surfaces apart, but one solid may hold the other whole.
                if contains_solid(a, b).is_none() && contains_solid(b, a).is_none() {
                    return None;
                }
                (0.0, depth())
            }
        };
        Some(Contact {
            a: a.id.clone(),
            b: b.id.clone(),
            distance,
            overlap: depth > 0.0,
            depth,
        })
    }

    fn pair_clash(&self, i: usize, j: usize, opts: &InterferenceOptions) -> Option<Clash> {
        let (a, b) = (&self.items[i], &self.items[j]);
        let region = a.aabb.intersection(&b.aabb)?;
        let ext = region.extents();
        if ext.x.min(ext.y).min(ext.z) <= opts.tolerance {
            return None; // at most touching
        }
        let (ga, gb) = (&a.geom.mesh, &b.geom.mesh);
        let crossing = query::intersection_test(&a.pose, ga, &b.pose, gb)
            .map(|r| r.intersecting)
            .unwrap_or(false);
        let solid = a.geom.oriented && b.geom.oriented;
        if !crossing && !solid {
            return None;
        }
        if !solid {
            let c = region.center();
            return Some(Clash {
                a: a.id.clone(),
                b: b.id.clone(),
                volume_estimate: 0.0,
                penetration_depth: 0.0,
                point: arr(c),
            });
        }
        // Coarse grid first: most crossing pairs in an assembly are
        // fasteners in holes whose facets cross by the chord sag, and those
        // find nothing deeper than the tolerance. Only pairs with a real
        // overlap pay for the full grid (for the volume estimate).
        let n = opts.resolution.max(2);
        let coarse = sample_overlap(a, b, &region, n.min(COARSE), opts.tolerance);
        let (count, sum, deepest, step) = if coarse.0 > 0 && n > COARSE {
            sample_overlap(a, b, &region, n, opts.tolerance)
        } else {
            coarse
        };
        if count == 0 {
            if !crossing {
                return None;
            }
            // Surfaces cross but the coarse grid over `region` missed: check
            // vertices first, then narrow onto the actual crossing triangle
            // segments (catches thin/diagonal crossing solids whose vertices
            // all lie outside each other without false-positiving chord sag).
            let v_depth = vertex_depth(a, b, &region).max(vertex_depth(b, a, &region));
            if v_depth > opts.tolerance {
                return Some(Clash {
                    a: a.id.clone(),
                    b: b.id.clone(),
                    volume_estimate: 0.0,
                    penetration_depth: v_depth,
                    point: arr(region.center()),
                });
            }
            let (tight, best_d, best_p) = crossing_detail(a, b, &region, opts.tolerance);
            if let Some(tb) = tight {
                let te = tb.extents();
                if te.x.min(te.y).min(te.z) > opts.tolerance {
                    let (tc, tsum, tdeep, tstep) = sample_overlap(a, b, &tb, n, opts.tolerance);
                    if tc > 0 {
                        let cell = tstep.x * tstep.y * tstep.z;
                        return Some(Clash {
                            a: a.id.clone(),
                            b: b.id.clone(),
                            volume_estimate: tc as f64 * cell,
                            penetration_depth: 2.0 * tdeep,
                            point: arr(tsum / tc as f64),
                        });
                    }
                }
            }
            let depth = 2.0 * best_d;
            if depth <= opts.tolerance {
                return None;
            }
            return Some(Clash {
                a: a.id.clone(),
                b: b.id.clone(),
                volume_estimate: 0.0,
                penetration_depth: depth,
                point: arr(best_p),
            });
        }
        let cell = step.x * step.y * step.z;
        Some(Clash {
            a: a.id.clone(),
            b: b.id.clone(),
            volume_estimate: count as f64 * cell,
            penetration_depth: 2.0 * deepest,
            point: arr(sum / count as f64),
        })
    }

    /// Minimum distance between two prepared meshes (`None` if an id is unknown).
    pub fn min_distance(&self, a: &str, b: &str) -> Option<Clearance> {
        let (ia, ib) = (self.index(a)?, self.index(b)?);
        let (a, b) = (&self.items[ia], &self.items[ib]);
        let max = a.aabb.merged(&b.aabb).extents().length() * 2.0 + 1.0;
        match query::closest_points(&a.pose, &a.geom.mesh, &b.pose, &b.geom.mesh, max).ok()? {
            ClosestPoints::Intersecting => {
                let c = a
                    .aabb
                    .intersection(&b.aabb)
                    .map(|r| r.center())
                    .unwrap_or(a.aabb.center());
                Some(Clearance {
                    distance: 0.0,
                    point_a: arr(c),
                    point_b: arr(c),
                })
            }
            ClosestPoints::WithinMargin(pa, pb) => {
                if let Some(p) = contains_solid(a, b).or_else(|| contains_solid(b, a)) {
                    return Some(Clearance {
                        distance: 0.0,
                        point_a: arr(p),
                        point_b: arr(p),
                    });
                }
                Some(Clearance {
                    distance: (pb - pa).length(),
                    point_a: arr(pa),
                    point_b: arr(pb),
                })
            }
            ClosestPoints::Disjoint => {
                contains_solid(a, b)
                    .or_else(|| contains_solid(b, a))
                    .map(|p| Clearance {
                        distance: 0.0,
                        point_a: arr(p),
                        point_b: arr(p),
                    })
            }
        }
    }
}

/// Clashing pairs among `meshes`.
pub fn interference(meshes: &[MeshInstance], opts: &InterferenceOptions) -> Vec<Clash> {
    CollisionSet::new(meshes).clashes(opts)
}

/// Clearance between two meshes.
pub fn min_distance(a: &MeshInstance, b: &MeshInstance) -> Option<Clearance> {
    CollisionSet::new(&[*a, *b]).min_distance(a.id, b.id)
}
