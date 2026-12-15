//! Approximate hidden-line views from triangle meshes, for drawings in local
//! mode (no exact kernel in the browser: OCCT is server-only, ADR 0002).
//!
//! What is drawn: boundary edges, creases (faces meeting at more than
//! [`CREASE_DEG`]) and silhouettes (a front-facing and a back-facing
//! triangle meeting). Visibility is exact for the mesh: each drawn edge is
//! clipped, in the view plane, against every triangle that could cover it,
//! and the stretches lying behind a triangle are hidden. A facetted cylinder
//! therefore draws as its facets would in OpenSCAD's own preview: a polygon
//! end-on, its silhouette side-on. Circles are recognised from closed crease
//! loops that lie on a circle facing the viewer, so diameters, centre marks
//! and bolt circles work on them.
//!
//! Sections clip the mesh by each [`CutPiece`]'s half-spaces; the cut face
//! is the loop of the plane's intersection segments, and it hides what lies
//! behind it inside the loop.

use crate::cutpath::{CutPiece, HalfSpace};
use crate::geom::{self, Polyline, ViewGeometry, P2};
use crate::model::SourceRef;
use crate::projection::{
    v3_add, v3_cross, v3_dot, v3_mul, v3_norm, v3_sub, ProjectOptions, SectionCut, ViewFrame,
    ViewProvider, V3,
};
use crate::{DrawingError, Result};
use std::collections::HashMap;

/// Faces meeting at more than this angle draw a line between them.
pub const CREASE_DEG: f64 = 25.0;

/// A welded triangle mesh.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Mesh {
    pub positions: Vec<V3>,
    pub triangles: Vec<[u32; 3]>,
}

impl Mesh {
    /// Welds coincident vertices of a raw `positions`/`indices` soup (a
    /// renderer's flat-shaded mesh repeats corners per face).
    pub fn from_soup(positions: &[f32], indices: &[u32]) -> Mesh {
        let n = positions.len() / 3;
        let mut lo = [f64::MAX; 3];
        let mut hi = [f64::MIN; 3];
        for i in 0..n {
            for k in 0..3 {
                let v = f64::from(positions[3 * i + k]);
                lo[k] = lo[k].min(v);
                hi[k] = hi[k].max(v);
            }
        }
        let size = (0..3).map(|k| hi[k] - lo[k]).fold(0.0, f64::max).max(1e-9);
        let q = 1e-6 * size;
        let mut map: HashMap<[i64; 3], u32> = HashMap::new();
        let mut remap = vec![0u32; n];
        let mut mesh = Mesh::default();
        for (i, r) in remap.iter_mut().enumerate() {
            let p = [
                f64::from(positions[3 * i]),
                f64::from(positions[3 * i + 1]),
                f64::from(positions[3 * i + 2]),
            ];
            let key = p.map(|v| (v / q).round() as i64);
            *r = *map.entry(key).or_insert_with(|| {
                mesh.positions.push(p);
                (mesh.positions.len() - 1) as u32
            });
        }
        let tri = |a: usize, b: usize, c: usize, mesh: &mut Mesh| {
            let t = [remap[a], remap[b], remap[c]];
            if t[0] != t[1] && t[1] != t[2] && t[0] != t[2] {
                mesh.triangles.push(t);
            }
        };
        if indices.is_empty() {
            for t in 0..n / 3 {
                tri(3 * t, 3 * t + 1, 3 * t + 2, &mut mesh);
            }
        } else {
            for t in indices.as_chunks::<3>().0 {
                let [a, b, c] = t.map(|v| v as usize);
                if a < n && b < n && c < n {
                    tri(a, b, c, &mut mesh);
                }
            }
        }
        mesh
    }

    pub fn bbox(&self) -> Option<[V3; 2]> {
        let mut it = self.positions.iter();
        let first = *it.next()?;
        let (mut lo, mut hi) = (first, first);
        for p in it {
            for k in 0..3 {
                lo[k] = lo[k].min(p[k]);
                hi[k] = hi[k].max(p[k]);
            }
        }
        Some([lo, hi])
    }

    fn merged(parts: &[&Mesh]) -> Mesh {
        let mut m = Mesh::default();
        for p in parts {
            let base = m.positions.len() as u32;
            m.positions.extend(&p.positions);
            m.triangles
                .extend(p.triangles.iter().map(|t| t.map(|v| v + base)));
        }
        m
    }

    /// The part of the mesh inside half-space `h`, and the segments where
    /// the plane cut it.
    fn clip(&self, h: &HalfSpace) -> (Mesh, Vec<(V3, V3)>) {
        // Vertices exactly on the plane (a facetted circle's seam on a cut
        // through its centre) count as just inside, so every cut crosses
        // edges cleanly and the outline chains into loops.
        let size = self
            .bbox()
            .map(|[lo, hi]| (0..3).map(|k| hi[k] - lo[k]).fold(0.0, f64::max))
            .unwrap_or(1.0)
            .max(1e-9);
        let tiny = 1e-9 * size;
        let d: Vec<f64> = self
            .positions
            .iter()
            .map(|p| v3_dot(v3_sub(*p, h.point), h.normal))
            .map(|v| if v.abs() < tiny { tiny } else { v })
            .collect();
        let mut out = Mesh {
            positions: self.positions.clone(),
            triangles: Vec::new(),
        };
        let mut cuts = Vec::new();
        let mut cache: HashMap<(u32, u32), u32> = HashMap::new();
        let mut split = |a: u32, b: u32, out: &mut Mesh| -> u32 {
            let key = (a.min(b), a.max(b));
            *cache.entry(key).or_insert_with(|| {
                let (da, db) = (d[a as usize], d[b as usize]);
                let t = da / (da - db);
                let (pa, pb) = (self.positions[a as usize], self.positions[b as usize]);
                out.positions.push(v3_add(pa, v3_mul(v3_sub(pb, pa), t)));
                (out.positions.len() - 1) as u32
            })
        };
        for t in &self.triangles {
            let inside = t.map(|v| d[v as usize] >= 0.0);
            match inside.iter().filter(|x| **x).count() {
                3 => out.triangles.push(*t),
                0 => {}
                k => {
                    // Rotate so the odd vertex is first.
                    let odd = (0..3).find(|&i| inside[i] == (k == 1)).unwrap_or(0);
                    let (a, b, c) = (t[odd], t[(odd + 1) % 3], t[(odd + 2) % 3]);
                    let ab = split(a, b, &mut out);
                    let ac = split(a, c, &mut out);
                    if k == 1 {
                        out.triangles.push([a, ab, ac]);
                    } else {
                        out.triangles.push([ab, b, c]);
                        out.triangles.push([ab, c, ac]);
                    }
                    cuts.push((out.positions[ab as usize], out.positions[ac as usize]));
                }
            }
        }
        (out, cuts)
    }

    fn transformed(&self, f: impl Fn(V3) -> V3) -> Mesh {
        Mesh {
            positions: self.positions.iter().map(|p| f(*p)).collect(),
            triangles: self.triangles.clone(),
        }
    }
}

/// Meshes by source: `tab` for a whole tab, `tab\u{1}part` for one part.
#[derive(Debug, Clone, Default)]
pub struct MeshProvider {
    meshes: Vec<(String, Option<String>, Mesh)>,
}

impl MeshProvider {
    pub fn insert(&mut self, tab: &str, part: Option<&str>, mesh: Mesh) {
        self.meshes
            .retain(|(t, p, _)| !(t == tab && p.as_deref() == part));
        self.meshes
            .push((tab.to_string(), part.map(str::to_string), mesh));
    }

    pub fn clear(&mut self) {
        self.meshes.clear();
    }

    /// The mesh a source shows: its part, or every part of its tab.
    pub fn mesh(&self, src: &SourceRef) -> Result<Mesh> {
        let parts: Vec<&Mesh> = self
            .meshes
            .iter()
            .filter(|(t, p, _)| {
                *t == src.tab
                    && match src.part.as_deref() {
                        None | Some("") => true,
                        Some(want) => p.as_deref() == Some(want),
                    }
            })
            .map(|(_, _, m)| m)
            .collect();
        if parts.iter().all(|m| m.triangles.is_empty()) {
            return Err(DrawingError::Provider(format!(
                "no mesh for tab `{}`",
                src.tab
            )));
        }
        Ok(Mesh::merged(&parts))
    }

    pub fn bbox(&self, src: &SourceRef) -> Option<[V3; 2]> {
        self.mesh(src).ok()?.bbox()
    }
}

/// A plane face that hides what lies behind it inside its loops (the cut
/// face of a section), at view depth `depth`.
struct Cap {
    loops: Vec<Polyline>,
    depth: f64,
}

struct Projected {
    xy: Vec<P2>,
    z: Vec<f64>,
}

/// Edges to draw: (a, b, is_silhouette).
fn feature_edges(m: &Mesh, dir: V3) -> (Vec<(u32, u32, bool)>, Vec<V3>) {
    let normals: Vec<V3> = m
        .triangles
        .iter()
        .map(|t| {
            let [a, b, c] = t.map(|v| m.positions[v as usize]);
            v3_norm(v3_cross(v3_sub(b, a), v3_sub(c, a))).unwrap_or([0.0; 3])
        })
        .collect();
    let mut adj: HashMap<(u32, u32), Vec<u32>> = HashMap::new();
    for (i, t) in m.triangles.iter().enumerate() {
        for k in 0..3 {
            let (a, b) = (t[k], t[(k + 1) % 3]);
            adj.entry((a.min(b), a.max(b))).or_default().push(i as u32);
        }
    }
    let crease = CREASE_DEG.to_radians().cos();
    let mut out: Vec<(u32, u32, bool)> = adj
        .iter()
        .filter_map(|(&(a, b), ts)| match ts.as_slice() {
            [t1, t2] => {
                let (n1, n2) = (normals[*t1 as usize], normals[*t2 as usize]);
                if v3_dot(n1, n2) < crease {
                    Some((a, b, false))
                } else {
                    let (f1, f2) = (v3_dot(n1, dir), v3_dot(n2, dir));
                    ((f1 < 0.0) != (f2 < 0.0)).then_some((a, b, true))
                }
            }
            _ => Some((a, b, false)),
        })
        .collect();
    out.sort_unstable();
    (out, normals)
}

/// Even-odd point in loops.
fn inside_loops(p: P2, loops: &[Polyline]) -> bool {
    let mut c = false;
    for l in loops {
        let n = l.len();
        for i in 0..n {
            let (a, b) = (l[i], l[(i + 1) % n]);
            if (a[1] > p[1]) != (b[1] > p[1]) {
                let x = a[0] + (p[1] - a[1]) / (b[1] - a[1]) * (b[0] - a[0]);
                if p[0] < x {
                    c = !c;
                }
            }
        }
    }
    c
}

/// Inside the loops, or on their outline (within `tol`): what lies behind a
/// cut face's outline is covered by it, as coincident lines draw once.
fn covered_by_loops(p: P2, loops: &[Polyline], tol: f64) -> bool {
    inside_loops(p, loops)
        || loops.iter().any(|l| {
            let n = l.len();
            (0..n).any(|i| {
                let (a, b) = (l[i], l[(i + 1) % n]);
                let d = geom::sub(b, a);
                let len2 = geom::dot(d, d);
                let t = if len2 > 0.0 {
                    (geom::dot(geom::sub(p, a), d) / len2).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                geom::dist(p, geom::lerp(a, b, t)) < tol
            })
        })
}

/// Parameters along a–b where it crosses any loop edge.
fn loop_crossings(a: P2, b: P2, loops: &[Polyline], ts: &mut Vec<f64>) {
    let d = geom::sub(b, a);
    for l in loops {
        let n = l.len();
        for i in 0..n {
            let (p, q) = (l[i], l[(i + 1) % n]);
            let e = geom::sub(q, p);
            let den = geom::cross(d, e);
            if den.abs() < 1e-15 {
                continue;
            }
            let w = geom::sub(p, a);
            let t = geom::cross(w, e) / den;
            let u = geom::cross(w, d) / den;
            if (0.0..=1.0).contains(&t) && (0.0..=1.0).contains(&u) {
                ts.push(t);
            }
        }
    }
}

/// Hidden-line projection of `m` with `frame` about `origin`.
fn project_mesh(
    m: &Mesh,
    frame: &ViewFrame,
    origin: V3,
    options: &ProjectOptions,
    caps: &[Cap],
) -> ViewGeometry {
    let right = frame.right();
    let pr = Projected {
        xy: m
            .positions
            .iter()
            .map(|p| {
                let d = v3_sub(*p, origin);
                [v3_dot(d, right), v3_dot(d, frame.up)]
            })
            .collect(),
        z: m.positions
            .iter()
            .map(|p| v3_dot(v3_sub(*p, origin), frame.dir))
            .collect(),
    };
    let (edges, _) = feature_edges(m, frame.dir);
    let bb = geom::bbox_of(&pr.xy).unwrap_or([[0.0, 0.0], [1.0, 1.0]]);
    let size = geom::dist(bb[0], bb[1]).max(1e-6);
    let eps = 1e-5 * size;

    // Triangles by grid cell (their 2D boxes).
    let cells = 64.0;
    let cw = ((bb[1][0] - bb[0][0]) / cells).max(size / 4096.0);
    let ch = ((bb[1][1] - bb[0][1]) / cells).max(size / 4096.0);
    let cell = |p: P2| {
        (
            (((p[0] - bb[0][0]) / cw).floor() as i32).clamp(0, cells as i32),
            (((p[1] - bb[0][1]) / ch).floor() as i32).clamp(0, cells as i32),
        )
    };
    let mut grid: HashMap<(i32, i32), Vec<u32>> = HashMap::new();
    // Plane of each triangle in view space: z = ax + by + c (None when edge-on).
    let mut planes: Vec<Option<[f64; 3]>> = Vec::with_capacity(m.triangles.len());
    for (i, t) in m.triangles.iter().enumerate() {
        let [a, b, c] = t.map(|v| pr.xy[v as usize]);
        let area = geom::cross(geom::sub(b, a), geom::sub(c, a));
        if area.abs() < 1e-12 * size * size {
            planes.push(None);
            continue;
        }
        let [za, zb, zc] = t.map(|v| pr.z[v as usize]);
        // Solve for (A, B) from two edge differences.
        let (e1, e2) = (geom::sub(b, a), geom::sub(c, a));
        let (dz1, dz2) = (zb - za, zc - za);
        let ka = (dz1 * e2[1] - dz2 * e1[1]) / area;
        let kb = (e1[0] * dz2 - e2[0] * dz1) / area;
        planes.push(Some([ka, kb, za - ka * a[0] - kb * a[1]]));
        let lo = cell([a[0].min(b[0]).min(c[0]), a[1].min(b[1]).min(c[1])]);
        let hi = cell([a[0].max(b[0]).max(c[0]), a[1].max(b[1]).max(c[1])]);
        for x in lo.0..=hi.0 {
            for y in lo.1..=hi.1 {
                grid.entry((x, y)).or_default().push(i as u32);
            }
        }
    }

    let mut stamp = vec![u32::MAX; m.triangles.len()];
    let mut visible: Vec<(P2, P2)> = Vec::new();
    let mut hidden: Vec<(P2, P2)> = Vec::new();
    let mut silhouettes: Vec<(P2, P2)> = Vec::new();
    let mut hid: Vec<(f64, f64)> = Vec::new();
    for (ei, &(va, vb, sil)) in edges.iter().enumerate() {
        let (a, b) = (pr.xy[va as usize], pr.xy[vb as usize]);
        let (za, zb) = (pr.z[va as usize], pr.z[vb as usize]);
        if geom::dist(a, b) < 1e-12 * size {
            continue;
        }
        hid.clear();
        let lo = cell([a[0].min(b[0]), a[1].min(b[1])]);
        let hi = cell([a[0].max(b[0]), a[1].max(b[1])]);
        let d = geom::sub(b, a);
        for x in lo.0..=hi.0 {
            for y in lo.1..=hi.1 {
                let Some(ts) = grid.get(&(x, y)) else {
                    continue;
                };
                for &ti in ts {
                    if stamp[ti as usize] == ei as u32 {
                        continue;
                    }
                    stamp[ti as usize] = ei as u32;
                    let t = m.triangles[ti as usize];
                    if t.contains(&va) && t.contains(&vb) {
                        continue;
                    }
                    let Some([ka, kb, kc]) = planes[ti as usize] else {
                        continue;
                    };
                    // Clip the segment to the triangle (2D).
                    let [p0, p1, p2] = t.map(|v| pr.xy[v as usize]);
                    let orient = geom::cross(geom::sub(p1, p0), geom::sub(p2, p0)).signum();
                    let (mut t0, mut t1) = (0.0f64, 1.0f64);
                    let mut empty = false;
                    for (p, q) in [(p0, p1), (p1, p2), (p2, p0)] {
                        let e = geom::sub(q, p);
                        // inside: orient * cross(e, x - p) >= 0, linear in t.
                        let f0 = orient * geom::cross(e, geom::sub(a, p));
                        let f1 = orient * geom::cross(e, d);
                        if f1.abs() < 1e-18 {
                            if f0 < 0.0 {
                                empty = true;
                                break;
                            }
                        } else {
                            let r = -f0 / f1;
                            if f1 > 0.0 {
                                t0 = t0.max(r);
                            } else {
                                t1 = t1.min(r);
                            }
                        }
                    }
                    if empty || t1 - t0 < 1e-9 {
                        continue;
                    }
                    // Hidden where the edge is farther than the triangle: g(t) > 0.
                    let g = |t: f64| {
                        let p = geom::lerp(a, b, t);
                        za + (zb - za) * t - (ka * p[0] + kb * p[1] + kc) - eps
                    };
                    let (g0, g1) = (g(t0), g(t1));
                    match (g0 > 0.0, g1 > 0.0) {
                        (true, true) => hid.push((t0, t1)),
                        (false, false) => {}
                        (s0, _) => {
                            let tc = t0 + (t1 - t0) * g0 / (g0 - g1);
                            hid.push(if s0 { (t0, tc) } else { (tc, t1) });
                        }
                    }
                }
            }
        }
        for cap in caps {
            let mut ts = vec![0.0, 1.0];
            loop_crossings(a, b, &cap.loops, &mut ts);
            if (zb - za).abs() > 1e-15 {
                let tz = (cap.depth + eps - za) / (zb - za);
                if tz > 0.0 && tz < 1.0 {
                    ts.push(tz);
                }
            }
            ts.sort_by(f64::total_cmp);
            for w in ts.windows(2) {
                let tm = 0.5 * (w[0] + w[1]);
                let z = za + (zb - za) * tm;
                if z > cap.depth + eps
                    && covered_by_loops(geom::lerp(a, b, tm), &cap.loops, 10.0 * eps)
                {
                    hid.push((w[0], w[1]));
                }
            }
        }
        // Complement of the merged hidden intervals.
        hid.sort_by(|x, y| x.0.total_cmp(&y.0));
        let mut t = 0.0;
        // Slivers where an edge runs into a silhouette within the depth
        // tolerance are noise, not geometry.
        let min_t = 1e-3 * size / geom::dist(a, b);
        let push = |list: &mut Vec<(P2, P2)>, t0: f64, t1: f64| {
            if t1 - t0 > min_t {
                list.push((geom::lerp(a, b, t0), geom::lerp(a, b, t1)));
            }
        };
        let mut hidden_runs: Vec<(f64, f64)> = Vec::new();
        for &(h0, h1) in &hid {
            if h0 > t {
                push(if sil { &mut silhouettes } else { &mut visible }, t, h0);
            }
            match hidden_runs.last_mut() {
                Some(last) if h0 <= last.1 => last.1 = last.1.max(h1),
                _ => hidden_runs.push((h0.max(t), h1)),
            }
            t = t.max(h1);
        }
        push(if sil { &mut silhouettes } else { &mut visible }, t, 1.0);
        if options.hidden {
            for (h0, h1) in hidden_runs {
                push(&mut hidden, h0, h1);
            }
        }
    }

    let mut g = ViewGeometry {
        visible: chain(&visible, eps),
        outlines: chain(&silhouettes, eps),
        hidden: chain(&hidden, eps),
        origin,
        ..ViewGeometry::default()
    };
    for (i, pl) in g.visible.iter().chain(&g.outlines).enumerate() {
        g.edges.push((format!("m{i}"), pl.clone()));
    }
    // Circles: closed visible loops whose corners lie on a circle facing the viewer.
    let mut k = 0;
    for pl in &g.visible {
        if let Some((c, r)) = loop_circle(pl) {
            g.circles.push((format!("mc{k}"), c, r));
            k += 1;
        }
    }
    let mut ends: Vec<P2> = Vec::new();
    for pl in g.visible.iter().chain(&g.outlines) {
        for p in [pl[0], pl[pl.len() - 1]] {
            if !ends.iter().any(|q| geom::dist(*q, p) < eps * 10.0) {
                ends.push(p);
            }
        }
    }
    g.vertices = ends
        .into_iter()
        .enumerate()
        .map(|(i, p)| (format!("mv{i}"), p))
        .collect();
    g
}

/// A closed polyline of at least eight corners all on one circle.
fn loop_circle(pl: &Polyline) -> Option<(P2, f64)> {
    let n = pl.len();
    if n < 9 || geom::dist(pl[0], pl[n - 1]) > 1e-6 {
        return None;
    }
    let pts = &pl[..n - 1];
    let c = geom::mul(
        pts.iter().fold([0.0, 0.0], |s, p| geom::add(s, *p)),
        1.0 / pts.len() as f64,
    );
    let r = pts.iter().map(|p| geom::dist(*p, c)).sum::<f64>() / pts.len() as f64;
    let ok = r > 1e-6
        && pts
            .iter()
            .all(|p| (geom::dist(*p, c) - r).abs() < 1e-3 * r + 1e-6);
    ok.then_some((c, r))
}

/// Joins segments that share ends into polylines (fewer, longer items).
fn chain(segs: &[(P2, P2)], eps: f64) -> Vec<Polyline> {
    let q = (eps * 10.0).max(1e-9);
    let key = |p: P2| ((p[0] / q).round() as i64, (p[1] / q).round() as i64);
    // Pieces shorter than the joining tolerance would join a point to itself.
    let segs: Vec<(P2, P2)> = segs
        .iter()
        .copied()
        .filter(|(a, b)| key(*a) != key(*b))
        .collect();
    let segs = segs.as_slice();
    let mut at: HashMap<(i64, i64), Vec<usize>> = HashMap::new();
    for (i, (a, b)) in segs.iter().enumerate() {
        at.entry(key(*a)).or_default().push(i);
        at.entry(key(*b)).or_default().push(i);
    }
    let mut used = vec![false; segs.len()];
    let mut out = Vec::new();
    let next = |p: P2, used: &[bool], at: &HashMap<(i64, i64), Vec<usize>>| -> Option<usize> {
        let list = at.get(&key(p))?;
        // Only continue through simple joints (two segments meet).
        if list.len() != 2 {
            return None;
        }
        list.iter().copied().find(|&j| !used[j])
    };
    for i in 0..segs.len() {
        if used[i] {
            continue;
        }
        used[i] = true;
        let (a, b) = segs[i];
        let mut pl: std::collections::VecDeque<P2> = [a, b].into();
        let mut tail = b;
        while let Some(j) = next(tail, &used, &at) {
            used[j] = true;
            let (p, r) = segs[j];
            tail = if key(p) == key(tail) { r } else { p };
            pl.push_back(tail);
        }
        let mut head = a;
        while let Some(j) = next(head, &used, &at) {
            used[j] = true;
            let (p, r) = segs[j];
            head = if key(p) == key(head) { r } else { p };
            pl.push_front(head);
        }
        let mut pl: Polyline = pl.into();
        if pl.len() > 2 && key(pl[0]) == key(pl[pl.len() - 1]) {
            let first = pl[0];
            if let Some(last) = pl.last_mut() {
                *last = first;
            }
        }
        out.push(pl);
    }
    out
}

/// The slab a piece is cut from is open where its bounds clipped it, so its
/// cut outline stops there: joins the loose ends along each bound line, in
/// pairs along the line (inside, outside, inside...), so the cut face closes.
fn close_at_bounds(
    mut segs: Vec<(V3, V3)>,
    bounds: &[HalfSpace],
    plane: &HalfSpace,
    eps: f64,
) -> Vec<(V3, V3)> {
    let q = (eps * 10.0).max(1e-9);
    let key = |p: V3| p.map(|v| (v / q).round() as i64);
    segs.retain(|(a, b)| key(*a) != key(*b));
    let mut count: HashMap<[i64; 3], (usize, V3)> = HashMap::new();
    for (a, b) in &segs {
        for p in [*a, *b] {
            count.entry(key(p)).or_insert((0, p)).0 += 1;
        }
    }
    let mut ends: Vec<V3> = count
        .into_values()
        .filter(|(n, _)| *n == 1)
        .map(|(_, p)| p)
        .collect();
    ends.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    for h in bounds {
        let along = v3_cross(plane.normal, h.normal);
        let mut on: Vec<V3> = ends
            .iter()
            .copied()
            .filter(|p| v3_dot(v3_sub(*p, h.point), h.normal).abs() < 100.0 * eps)
            .collect();
        on.sort_by(|a, b| v3_dot(*a, along).total_cmp(&v3_dot(*b, along)));
        for pair in on.as_chunks::<2>().0 {
            segs.push((pair[0], pair[1]));
        }
    }
    segs
}

/// Chains 3D cut segments into closed loops, projected.
fn cut_loops(segs: &[(V3, V3)], frame: &ViewFrame, origin: V3, eps: f64) -> Vec<Polyline> {
    let flat: Vec<(P2, P2)> = segs
        .iter()
        .map(|(a, b)| (frame.project(*a, origin), frame.project(*b, origin)))
        .collect();
    chain(&flat, eps)
        .into_iter()
        .filter(|pl| pl.len() >= 4 && geom::dist(pl[0], pl[pl.len() - 1]) < eps * 20.0)
        .map(|mut pl| {
            pl.pop();
            pl
        })
        .collect()
}

impl ViewProvider for MeshProvider {
    fn project(
        &self,
        source: &SourceRef,
        frame: &ViewFrame,
        options: &ProjectOptions,
    ) -> Result<ViewGeometry> {
        let m = self.mesh(source)?;
        let [lo, hi] = m
            .bbox()
            .ok_or_else(|| DrawingError::Provider("empty mesh".into()))?;
        let origin = v3_mul(v3_add(lo, hi), 0.5);
        Ok(project_mesh(&m, frame, origin, options, &[]))
    }

    fn section(
        &self,
        source: &SourceRef,
        frame: &ViewFrame,
        cut: &SectionCut,
        origin: [f64; 3],
        options: &ProjectOptions,
    ) -> Result<ViewGeometry> {
        let m = self.mesh(source)?;
        let straight;
        let pieces: &[CutPiece] = if cut.pieces.is_empty() {
            straight = [CutPiece {
                plane: HalfSpace {
                    point: cut.point,
                    normal: cut.normal,
                },
                bounds: Vec::new(),
                revolve: None,
            }];
            &straight
        } else {
            &cut.pieces
        };
        let [lo, hi] = m
            .bbox()
            .ok_or_else(|| DrawingError::Provider("empty mesh".into()))?;
        let eps = 1e-5 * (0..3).map(|k| hi[k] - lo[k]).fold(0.0, f64::max).max(1e-6);
        let mut kept: Vec<Mesh> = Vec::new();
        let mut loops: Vec<Polyline> = Vec::new();
        let mut caps: Vec<Cap> = Vec::new();
        let base_depth = v3_dot(v3_sub(cut.point, origin), frame.dir);
        for p in pieces {
            let mut slab = m.clone();
            for b in &p.bounds {
                slab = slab.clip(b).0;
            }
            let (mut body, segs) = slab.clip(&p.plane);
            if let Some(d) = cut.depth.filter(|d| *d > 0.0) {
                body = body
                    .clip(&HalfSpace {
                        point: v3_add(p.plane.point, v3_mul(p.plane.normal, d)),
                        normal: v3_mul(p.plane.normal, -1.0),
                    })
                    .0;
            }
            let segs = close_at_bounds(segs, &p.bounds, &p.plane, eps);
            let (pf, po) = p.projection(frame, origin);
            let piece_loops = cut_loops(&segs, &pf, po, eps);
            if !piece_loops.is_empty() {
                let depth = if p.revolve.is_some() {
                    base_depth
                } else {
                    v3_dot(v3_sub(p.plane.point, origin), pf.dir)
                };
                caps.push(Cap {
                    loops: piece_loops.clone(),
                    depth,
                });
                loops.extend(piece_loops);
            }
            kept.push(match p.revolve {
                Some(r) => body.transformed(|x| r.apply(x)),
                None => body,
            });
        }
        let merged = Mesh::merged(&kept.iter().collect::<Vec<_>>());
        let opts = ProjectOptions {
            hidden: false,
            ..options.clone()
        };
        let mut g = project_mesh(&merged, frame, origin, &opts, &caps);
        crate::cutpath::drop_seam_lines(&mut g, frame, origin, &cut.seams);
        if !loops.is_empty() {
            g.hatch.push(loops);
        }
        Ok(g)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Orientation;
    use crate::projection::{orientation_frame, section_frame};

    /// A box [0,a]×[0,b]×[0,c] as 12 triangles (outward normals).
    fn cube(a: f64, b: f64, c: f64) -> Mesh {
        let p = |i: usize| {
            [
                if i & 1 == 0 { 0.0 } else { a },
                if i & 2 == 0 { 0.0 } else { b },
                if i & 4 == 0 { 0.0 } else { c },
            ]
        };
        let quads = [
            [0, 2, 3, 1], // z = 0 (down)
            [4, 5, 7, 6], // z = c (up)
            [0, 1, 5, 4], // y = 0
            [2, 6, 7, 3], // y = b
            [0, 4, 6, 2], // x = 0
            [1, 3, 7, 5], // x = a
        ];
        let mut m = Mesh {
            positions: (0..8).map(p).collect(),
            triangles: Vec::new(),
        };
        for q in quads {
            m.triangles.push([q[0], q[1], q[2]]);
            m.triangles.push([q[0], q[2], q[3]]);
        }
        m
    }

    /// A Z-axis cylinder of `n` facets, with its caps.
    fn cylinder(c: [f64; 2], r: f64, z0: f64, z1: f64, n: usize) -> Mesh {
        let mut m = Mesh::default();
        for i in 0..n {
            let a = std::f64::consts::TAU * i as f64 / n as f64;
            m.positions
                .push([c[0] + r * a.cos(), c[1] + r * a.sin(), z0]);
            m.positions
                .push([c[0] + r * a.cos(), c[1] + r * a.sin(), z1]);
        }
        m.positions.push([c[0], c[1], z0]);
        m.positions.push([c[0], c[1], z1]);
        let (b, t) = (2 * n as u32, 2 * n as u32 + 1);
        for i in 0..n as u32 {
            let j = (i + 1) % n as u32;
            let (lo_i, hi_i, lo_j, hi_j) = (2 * i, 2 * i + 1, 2 * j, 2 * j + 1);
            m.triangles.push([lo_i, lo_j, hi_j]);
            m.triangles.push([lo_i, hi_j, hi_i]);
            m.triangles.push([b, lo_j, lo_i]);
            m.triangles.push([t, hi_i, hi_j]);
        }
        m
    }

    fn provider(m: Mesh) -> MeshProvider {
        let mut p = MeshProvider::default();
        p.insert("t", None, m);
        p
    }

    fn src() -> SourceRef {
        SourceRef {
            tab: "t".into(),
            ..SourceRef::default()
        }
    }

    fn total(pls: &[Polyline]) -> f64 {
        pls.iter().map(|p| geom::polyline_length(p)).sum()
    }

    #[test]
    fn welding_joins_a_flat_shaded_soup() {
        let c = cube(1.0, 1.0, 1.0);
        let mut pos: Vec<f32> = Vec::new();
        for t in &c.triangles {
            for v in t {
                pos.extend(c.positions[*v as usize].map(|x| x as f32));
            }
        }
        let m = Mesh::from_soup(&pos, &[]);
        assert_eq!(m.positions.len(), 8);
        assert_eq!(m.triangles.len(), 12);
    }

    #[test]
    fn box_views_show_the_outline_and_hide_the_back_edges() {
        let p = provider(cube(40.0, 20.0, 10.0));
        let opts = ProjectOptions {
            hidden: true,
            ..ProjectOptions::default()
        };
        let front = p
            .project(&src(), &orientation_frame(&Orientation::Front), &opts)
            .unwrap();
        // Front: a 40 × 10 rectangle; the back edges coincide with it (hidden behind).
        assert!(
            (total(&front.visible) - 100.0).abs() < 1e-6,
            "{}",
            total(&front.visible)
        );
        let b = front.bounds();
        assert!((b[1][0] - b[0][0] - 40.0).abs() < 1e-9);
        // Isometric: the 9 edges facing the eye drawn, the 3 at the back corner hidden
        // (axis-aligned lengths foreshortened by √(2/3)).
        let iso = p
            .project(&src(), &orientation_frame(&Orientation::Isometric), &opts)
            .unwrap();
        let k = (2.0f64 / 3.0).sqrt();
        assert!((total(&iso.visible) + total(&iso.outlines) - 210.0 * k).abs() < 1e-3);
        assert!(
            (total(&iso.hidden) - 70.0 * k).abs() < 1e-3,
            "{}",
            total(&iso.hidden)
        );
    }

    #[test]
    fn a_boss_reads_as_a_circle_and_hides_inside_a_block() {
        let p = provider(cylinder([0.0, 0.0], 5.0, 0.0, 10.0, 32));
        let top = p
            .project(
                &src(),
                &orientation_frame(&Orientation::Top),
                &ProjectOptions::default(),
            )
            .unwrap();
        assert_eq!(top.circles.len(), 1, "{:?}", top.circles);
        let (_, c, r) = &top.circles[0];
        assert!(
            (r - 5.0).abs() < 1e-9 && c[0].abs() < 1e-9 && c[1].abs() < 1e-9,
            "{c:?} {r}"
        );
        // Side-on, the facets' silhouettes are its two outlines.
        let front = p
            .project(
                &src(),
                &orientation_frame(&Orientation::Front),
                &ProjectOptions::default(),
            )
            .unwrap();
        assert_eq!(front.outlines.len(), 2, "{:?}", front.outlines);
        // The same cylinder inside a block is hidden in every view.
        let inside = Mesh::merged(&[
            &cube(40.0, 20.0, 10.0),
            &cylinder([20.0, 10.0], 5.0, 2.0, 8.0, 32),
        ]);
        let p = provider(inside);
        for o in [Orientation::Front, Orientation::Top, Orientation::Isometric] {
            let g = p
                .project(&src(), &orientation_frame(&o), &ProjectOptions::default())
                .unwrap();
            assert!(g.outlines.is_empty() && g.circles.is_empty(), "{o:?}");
        }
    }

    #[test]
    fn a_section_hatches_the_cut_face_and_hides_behind_it() {
        let p = provider(cube(40.0, 20.0, 10.0));
        let top = orientation_frame(&Orientation::Top);
        let line = [[-30.0, 0.0], [30.0, 0.0]];
        let frame = section_frame(&top, &line);
        let origin = [20.0, 10.0, 5.0];
        let cut = SectionCut::plane(top.unproject(line[0], origin), frame.dir, None, false);
        let g = p
            .section(&src(), &frame, &cut, origin, &ProjectOptions::default())
            .unwrap();
        assert_eq!(g.hatch.len(), 1);
        let l = &g.hatch[0];
        assert_eq!(l.len(), 1);
        let area = {
            let n = l[0].len();
            (0..n)
                .map(|i| l[0][i][0] * l[0][(i + 1) % n][1] - l[0][(i + 1) % n][0] * l[0][i][1])
                .sum::<f64>()
                .abs()
                / 2.0
        };
        assert!((area - 400.0).abs() < 1e-6, "{area}");
        // The cut face's outline is drawn; the far box edges behind it are not.
        assert!(
            (total(&g.visible) - 100.0).abs() < 1e-6,
            "{}",
            total(&g.visible)
        );
    }

    #[test]
    fn a_stepped_section_closes_each_cut_face_at_the_jog() {
        let p = provider(cube(40.0, 20.0, 10.0));
        let top = orientation_frame(&Orientation::Top);
        let origin = [20.0, 10.0, 5.0];
        let path = [[-30.0, -3.0], [0.0, -3.0], [0.0, 3.0], [30.0, 3.0]];
        let frame = section_frame(&top, &[path[0], path[1]]);
        let mut cut = SectionCut::plane(top.unproject(path[0], origin), frame.dir, None, false);
        (cut.pieces, cut.seams) = crate::cutpath::cut_pieces(&top, origin, &path, false);
        let g = p
            .section(&src(), &frame, &cut, origin, &ProjectOptions::default())
            .unwrap();
        let loops = &g.hatch[0];
        assert_eq!(loops.len(), 2, "one closed face per cut: {loops:?}");
        let area: f64 = loops
            .iter()
            .map(|l| {
                let n = l.len();
                (0..n)
                    .map(|i| l[i][0] * l[(i + 1) % n][1] - l[(i + 1) % n][0] * l[i][1])
                    .sum::<f64>()
                    .abs()
                    / 2.0
            })
            .sum();
        assert!((area - 400.0).abs() < 1e-6, "{area}");
        // No line at the jog.
        assert!(!g
            .visible
            .iter()
            .any(|pl| pl.iter().all(|q| q[0].abs() < 1e-6)));
        // Both halves (left step at y=-3 and right step at y=+3, further from viewer)
        // must keep their visible cut-face outlines instead of being erased by the
        // first step's cap depth.
        let right_half_outline = g.visible.iter().any(|pl| {
            pl.iter().any(|q| q[0] > 5.0)
                && pl
                    .iter()
                    .any(|q| (q[1] - 5.0).abs() < 1e-4 || (q[1] + 5.0).abs() < 1e-4)
        });
        assert!(
            right_half_outline,
            "stepped cut face at deeper plane lost its visible outline: {:?}",
            g.visible
        );
    }

    #[test]
    fn a_cut_through_facet_vertices_still_closes() {
        // A 32-facet disc cut on y = 0, exactly through two of its corners.
        let p = provider(cylinder([0.0, 0.0], 50.0, 0.0, 12.0, 32));
        let top = orientation_frame(&Orientation::Top);
        let origin = [0.0, 0.0, 6.0];
        let line = [[-60.0, 0.0], [60.0, 0.0]];
        let frame = section_frame(&top, &line);
        let cut = SectionCut::plane(top.unproject(line[0], origin), frame.dir, None, false);
        let g = p
            .section(&src(), &frame, &cut, origin, &ProjectOptions::default())
            .unwrap();
        assert_eq!(g.hatch[0].len(), 1);
        let b = geom::bbox_of(&g.hatch[0][0]).unwrap();
        assert!(
            (b[1][0] - b[0][0] - 100.0).abs() < 1e-6 && (b[1][1] - b[0][1] - 12.0).abs() < 1e-6,
            "{b:?}"
        );
    }
}
