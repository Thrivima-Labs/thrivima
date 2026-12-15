//! R7-D: feature recognition on any body, imported STEP included: holes
//! (diameter, depth, through or blind, counterbore, countersink), fillets
//! (radius, convex or concave), chamfers and bosses, from face geometry and
//! the angles across edges. The result rides on the regeneration's face JSON
//! (`class`, `group`, `role`, `rec`), which `find_faces` and
//! `recognize_features` (ai-core faceQuery.ts) read.

use gc_occt::{FaceDescriptor, FaceMeasure, Shape, SurfaceType};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

/// Faces meeting at less than this many degrees are tangent.
const TANGENT_DEG: f64 = 3.0;
/// A round face sweeping less than this is a partial one (a fillet, not a bore).
const PARTIAL_SWEEP_DEG: f64 = 175.0;
/// Pieces of a boss must add up to this much of a turn.
const FULL_SWEEP_DEG: f64 = 300.0;
/// A bore broken open by a slot or an edge still counts as a hole past this
/// (a slot's round end is exactly half a turn).
const OPEN_HOLE_DEG: f64 = 185.0;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Group {
    /// `hole3`, `fillet1`: unique within the body.
    pub id: String,
    /// `hole`, `fillet`, `chamfer`, `boss`.
    pub kind: &'static str,
    /// Face indices, with each face's role (`bore`, `bottom`, `tip`,
    /// `counterbore`, `countersink`, `floor`, `side`, `top`, `face`).
    pub faces: Vec<(u32, &'static str)>,
    /// Measured parameters (mm, degrees).
    pub params: Value,
}

#[derive(Debug, Default)]
pub struct Recognized {
    pub groups: Vec<Group>,
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn len(a: [f64; 3]) -> f64 {
    dot(a, a).sqrt()
}
fn r4(v: f64) -> f64 {
    (v * 1e4).round() / 1e4
}

struct Input<'a> {
    d: &'a [FaceDescriptor],
    m: &'a [FaceMeasure],
    /// Per face: (neighbour, signed dihedral degrees, edge index).
    adj: Vec<Vec<(u32, f64, u32)>>,
    edges: Vec<gc_occt::EdgeDescriptor>,
    scale: f64,
}

impl Input<'_> {
    fn round(&self, f: usize) -> bool {
        matches!(self.d[f].surface, SurfaceType::Cylinder | SurfaceType::Cone)
    }

    /// Same axis line (parallel and through each other).
    fn coaxial(&self, a: usize, b: usize) -> bool {
        let (Some(x), Some(y)) = (self.d[a].axis, self.d[b].axis) else {
            return false;
        };
        if len(cross(x.dir, y.dir)) > 1e-6 {
            return false;
        }
        let rel = sub(y.origin, x.origin);
        let off = sub(rel, scaled(x.dir, dot(rel, x.dir)));
        len(off) <= 1e-5 * self.scale.max(1.0)
    }

    fn same_round(&self, a: usize, b: usize) -> bool {
        self.d[a].surface == self.d[b].surface
            && self.coaxial(a, b)
            && match (self.d[a].radius, self.d[b].radius) {
                (Some(x), Some(y)) => (x - y).abs() <= 1e-6 * (1.0 + x.abs()),
                _ => false,
            }
    }

    fn sweep_deg(&self, f: usize) -> Option<f64> {
        self.m.get(f).and_then(|m| m.sweep).map(f64::to_degrees)
    }

    /// The radius a face rounds an edge with, when it can be a fillet.
    fn blend_radius(&self, f: usize) -> Option<f64> {
        let d = &self.d[f];
        match d.surface {
            SurfaceType::Cylinder | SurfaceType::Sphere => d.radius,
            SurfaceType::Torus => d.minor_radius,
            SurfaceType::BSpline
            | SurfaceType::Offset
            | SurfaceType::Other
            | SurfaceType::SurfaceOfExtrusion => {
                let (k0, k1) = self.m.get(f)?.curvature?;
                let (small, big) = if k0.abs() < k1.abs() {
                    (k0, k1)
                } else {
                    (k1, k0)
                };
                (big.abs() > 1e-9 && small.abs() < 0.05 * big.abs()).then(|| 1.0 / big.abs())
            }
            _ => None,
        }
    }

    fn tangent_others(&self, f: usize) -> Vec<u32> {
        let mut out: Vec<u32> = self.adj[f]
            .iter()
            .filter(|(nb, a, _)| a.abs() < TANGENT_DEG && !self.same_round(f, *nb as usize))
            .map(|(nb, _, _)| *nb)
            .collect();
        out.sort_unstable();
        out.dedup();
        out
    }

    fn is_fillet(&self, f: usize) -> Option<f64> {
        let r = self.blend_radius(f)?;
        let revolved = matches!(
            self.d[f].surface,
            SurfaceType::Cylinder | SurfaceType::Torus | SurfaceType::Sphere
        );
        if revolved && self.sweep_deg(f).is_none_or(|s| s >= PARTIAL_SWEEP_DEG) {
            return None;
        }
        let need = if matches!(self.d[f].surface, SurfaceType::Sphere | SurfaceType::Torus) {
            1
        } else {
            2
        };
        (self.tangent_others(f).len() >= need).then_some(r)
    }

    /// Circle radii of a face's boundary edges about the face's own axis.
    fn rim_radii(&self, f: usize, faces_edges: &[u32]) -> Vec<f64> {
        let _ = f;
        faces_edges
            .iter()
            .filter_map(|&e| self.edges.get(e as usize))
            .filter_map(|e| e.circle.map(|c| c.radius))
            .collect()
    }
}

fn scaled(v: [f64; 3], s: f64) -> [f64; 3] {
    [v[0] * s, v[1] * s, v[2] * s]
}

/// Plain union-find.
struct Sets(Vec<usize>);
impl Sets {
    fn find(&mut self, x: usize) -> usize {
        let mut r = x;
        while self.0[r] != r {
            r = self.0[r];
        }
        let mut y = x;
        while self.0[y] != r {
            let n = self.0[y];
            self.0[y] = r;
            y = n;
        }
        r
    }
    fn join(&mut self, a: usize, b: usize) {
        let (x, y) = (self.find(a), self.find(b));
        if x != y {
            self.0[y.max(x)] = y.min(x);
        }
    }
}

/// Recognise holes, fillets, chamfers and bosses on a body (R7-I: DFM uses it too).
pub fn recognize(shape: &Shape, descs: &[FaceDescriptor]) -> Recognized {
    match shape.face_measures() {
        Ok(m) => recognize_with(shape, descs, m),
        Err(_) => Recognized::default(),
    }
}

fn recognize_with(
    shape: &Shape,
    descs: &[FaceDescriptor],
    measures: Vec<FaceMeasure>,
) -> Recognized {
    let n = descs.len();
    let (Ok(dihedrals), Ok(table), Ok(edges)) =
        (shape.edge_dihedrals(), shape.edge_faces(), shape.edges())
    else {
        return Recognized::default();
    };
    if measures.len() != n {
        return Recognized::default();
    }
    let mut adj: Vec<Vec<(u32, f64, u32)>> = vec![Vec::new(); n];
    let mut face_edges: Vec<Vec<u32>> = vec![Vec::new(); n];
    for (e, fs) in table.iter().enumerate() {
        for &f in fs {
            if (f as usize) < n {
                face_edges[f as usize].push(e as u32);
            }
        }
        let mut fs = fs.clone();
        fs.sort_unstable();
        fs.dedup();
        if let ([a, b], Some(Some(ang))) = (fs.as_slice(), dihedrals.get(e)) {
            if (*a as usize) < n && (*b as usize) < n {
                adj[*a as usize].push((*b, *ang, e as u32));
                adj[*b as usize].push((*a, *ang, e as u32));
            }
        }
    }
    let scale = descs.iter().map(|d| len(d.bbox.size())).fold(0.0, f64::max);
    let inp = Input {
        d: descs,
        m: &measures,
        adj,
        edges,
        scale,
    };
    let mut out = Recognized::default();
    let mut taken = vec![false; n];
    let mut counters: BTreeMap<&'static str, usize> = BTreeMap::new();
    let mut next_id = |kind: &'static str| {
        let c = counters.entry(kind).or_insert(0);
        *c += 1;
        format!("{kind}{c}")
    };

    // ---- fillets: partial round faces tangent to two other faces; a chain of
    // them with one radius is one fillet.
    let fillet_r: Vec<Option<f64>> = (0..n).map(|f| inp.is_fillet(f)).collect();
    let mut sets = Sets((0..n).collect());
    for f in 0..n {
        let Some(r) = fillet_r[f] else { continue };
        for &(nb, a, _) in &inp.adj[f] {
            if let Some(r2) = fillet_r[nb as usize] {
                if a.abs() < TANGENT_DEG && (r - r2).abs() <= 1e-6 * (1.0 + r) {
                    sets.join(f, nb as usize);
                }
            }
        }
    }
    let mut fillet_groups: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for f in (0..n).filter(|&f| fillet_r[f].is_some()) {
        fillet_groups.entry(sets.find(f)).or_default().push(f);
    }
    for (_, faces) in fillet_groups {
        let r = fillet_r[faces[0]].unwrap_or_default();
        let convex = faces.iter().filter(|&&f| !inp.m[f].concave).count() * 2 >= faces.len();
        for &f in &faces {
            taken[f] = true;
        }
        out.groups.push(Group {
            id: next_id("fillet"),
            kind: "fillet",
            faces: faces.iter().map(|&f| (f as u32, "face")).collect(),
            params: json!({ "radius": r4(r), "convex": convex }),
        });
    }

    // ---- holes and bosses: full turns of coaxial round faces, joined by the
    // edges they share, plus the flat faces that close or step them.
    for concave in [true, false] {
        let kind = if concave { "hole" } else { "boss" };
        let member = |f: usize| !taken[f] && inp.round(f) && inp.m[f].concave == concave;
        let mut sets = Sets((0..n).collect());
        for f in (0..n).filter(|&f| member(f)) {
            for &(nb, _, _) in &inp.adj[f] {
                let nb = nb as usize;
                if member(nb) && inp.coaxial(f, nb) {
                    sets.join(f, nb);
                }
            }
        }
        // A counterbore meets its hole through the flat floor between them.
        for g in (0..n).filter(|&g| inp.d[g].surface == SurfaceType::Plane) {
            let around: Vec<usize> = inp.adj[g]
                .iter()
                .map(|(nb, _, _)| *nb as usize)
                .filter(|&nb| member(nb))
                .collect();
            for (k, &a) in around.iter().enumerate() {
                for &b in &around[k + 1..] {
                    let square = inp.d[g]
                        .normal
                        .zip(inp.d[a].axis)
                        .is_some_and(|(nrm, ax)| (dot(nrm, ax.dir).abs() - 1.0).abs() < 1e-6);
                    if square && inp.coaxial(a, b) {
                        sets.join(a, b);
                    }
                }
            }
        }
        let mut groups: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
        for f in (0..n).filter(|&f| member(f)) {
            groups.entry(sets.find(f)).or_default().push(f);
        }
        for (_, members) in groups {
            let cyls: Vec<usize> = members
                .iter()
                .copied()
                .filter(|&f| inp.d[f].surface == SurfaceType::Cylinder)
                .collect();
            let Some(r) = cyls
                .iter()
                .filter_map(|&f| inp.d[f].radius)
                .min_by(f64::total_cmp)
            else {
                continue;
            };
            let bore: Vec<usize> = cyls
                .iter()
                .copied()
                .filter(|&f| {
                    inp.d[f]
                        .radius
                        .is_some_and(|x| (x - r).abs() <= 1e-6 * (1.0 + r))
                })
                .collect();
            let turn: f64 = bore.iter().filter_map(|&f| inp.sweep_deg(f)).sum();
            if turn
                < if concave {
                    OPEN_HOLE_DEG
                } else {
                    FULL_SWEEP_DEG
                }
            {
                continue;
            }
            let axis = inp.d[bore[0]].axis.expect("round faces have an axis");
            let span = |fs: &[usize]| -> (f64, f64) {
                let mut lo = f64::INFINITY;
                let mut hi = f64::NEG_INFINITY;
                for &f in fs {
                    if let Some((a, b)) = inp.m[f].span {
                        // Spans are measured from each face's own axis origin.
                        let shift = dot(
                            sub(
                                inp.d[f].axis.map(|x| x.origin).unwrap_or(axis.origin),
                                axis.origin,
                            ),
                            axis.dir,
                        );
                        let flip = inp.d[f]
                            .axis
                            .map(|x| dot(x.dir, axis.dir))
                            .unwrap_or(1.0)
                            .signum();
                        let (a, b) = (shift + a * flip, shift + b * flip);
                        lo = lo.min(a.min(b));
                        hi = hi.max(a.max(b));
                    }
                }
                (lo, hi)
            };
            let (b0, b1) = span(&bore);
            let mut faces: Vec<(u32, &'static str)> = Vec::new();
            for &f in &members {
                let role = if bore.contains(&f) {
                    if concave {
                        "bore"
                    } else {
                        "side"
                    }
                } else if inp.d[f].surface == SurfaceType::Cone {
                    let radii = inp.rim_radii(f, &face_edges[f]);
                    if radii.iter().all(|&x| x <= r * 1.01) {
                        "tip"
                    } else {
                        "countersink"
                    }
                } else if concave {
                    "counterbore"
                } else {
                    "side"
                };
                faces.push((f as u32, role));
            }
            // Flat faces square to the axis, centred on it, touching a member.
            let mut flats: Vec<usize> = Vec::new();
            for &f in &members {
                for &(nb, _, _) in &inp.adj[f] {
                    let g = nb as usize;
                    let d = &inp.d[g];
                    if taken[g]
                        || members.contains(&g)
                        || flats.contains(&g)
                        || d.surface != SurfaceType::Plane
                    {
                        continue;
                    }
                    let Some(nrm) = d.normal else { continue };
                    if (dot(nrm, axis.dir).abs() - 1.0).abs() > 1e-6 {
                        continue;
                    }
                    let rel = sub(d.centroid, axis.origin);
                    let off = len(sub(rel, scaled(axis.dir, dot(rel, axis.dir))));
                    if off > 1e-4 * (1.0 + r) {
                        continue;
                    }
                    flats.push(g);
                }
            }
            let mut blind = false;
            let mut top = None;
            for &g in &flats {
                let disc = std::f64::consts::PI * r * r;
                let area = inp.d[g].area;
                let role = if area <= disc * 1.05 {
                    if concave {
                        blind = true;
                        "bottom"
                    } else {
                        top = Some(g);
                        "top"
                    }
                } else if concave && members.len() > bore.len() {
                    "floor"
                } else {
                    continue;
                };
                faces.push((g as u32, role));
            }
            blind |= faces.iter().any(|(_, role)| *role == "tip");
            for &(f, _) in &faces {
                taken[f as usize] = true;
            }
            let mut params = json!({
                "diameter": r4(2.0 * r),
                "axis": { "origin": axis.origin.map(r4), "dir": axis.dir.map(r4) },
            });
            if concave {
                params["depth"] = json!(r4(b1 - b0));
                if turn < FULL_SWEEP_DEG {
                    // Broken open on one side (cut by a slot or an edge).
                    params["open_deg"] = json!(r4(360.0 - turn.min(360.0)));
                }
                params["through"] = json!(!blind);
                let cb: Vec<usize> = members
                    .iter()
                    .copied()
                    .filter(|&f| {
                        faces
                            .iter()
                            .any(|&(g, role)| g as usize == f && role == "counterbore")
                    })
                    .collect();
                if let Some(big) = cb.iter().copied().max_by(|&a, &b| {
                    inp.d[a]
                        .radius
                        .unwrap_or(0.0)
                        .total_cmp(&inp.d[b].radius.unwrap_or(0.0))
                }) {
                    let (c0, c1) = span(&[big]);
                    params["counterbore"] = json!({ "diameter": r4(2.0 * inp.d[big].radius.unwrap_or(0.0)), "depth": r4(c1 - c0) });
                }
                if let Some(&cs) = members.iter().find(|&&f| {
                    faces
                        .iter()
                        .any(|&(g, role)| g as usize == f && role == "countersink")
                }) {
                    let dmax = inp
                        .rim_radii(cs, &face_edges[cs])
                        .into_iter()
                        .fold(0.0, f64::max)
                        * 2.0;
                    let angle = inp.d[cs].semi_angle.map(|a| r4(2.0 * a.abs().to_degrees()));
                    params["countersink"] = json!({ "diameter": r4(dmax), "angle_deg": angle });
                }
            } else {
                let (s0, s1) = span(&members);
                params["height"] = json!(r4(s1 - s0));
                params["capped"] = json!(top.is_some());
            }
            out.groups.push(Group {
                id: next_id(kind),
                kind,
                faces,
                params,
            });
        }
    }

    // ---- chamfers: flat (or conical) strips whose two long sides meet their
    // neighbours at a slant on outside corners.
    let open: Vec<usize> = (0..n).filter(|&f| !taken[f]).collect();
    for f in open {
        let d = &inp.d[f];
        let slanted: Vec<(f64, u32)> = inp.adj[f]
            .iter()
            .filter(|(_, a, _)| (15.0..=75.0).contains(a))
            .map(|&(_, a, e)| (a, e))
            .collect();
        if slanted.len() < 2 {
            continue;
        }
        let lens: Vec<f64> = slanted
            .iter()
            .filter_map(|&(_, e)| inp.edges.get(e as usize).map(|x| x.length))
            .collect();
        let long = lens.iter().copied().fold(0.0, f64::max);
        if long <= 1e-9 {
            continue;
        }
        let ok = match d.surface {
            SurfaceType::Plane => {
                // Two straight sides that run side by side.
                let dirs: Vec<[f64; 3]> = slanted
                    .iter()
                    .filter_map(|&(_, e)| inp.edges.get(e as usize).and_then(|x| x.direction))
                    .collect();
                let parallel = dirs.len() >= 2 && len(cross(dirs[0], dirs[1])) < 1e-3;
                let width = d.area / long;
                parallel && width < 0.5 * long
            }
            SurfaceType::Cone => !inp.m[f].concave,
            _ => false,
        };
        if !ok {
            continue;
        }
        let width = if d.surface == SurfaceType::Plane {
            d.area / long
        } else {
            let (a, b) = inp.m[f].span.unwrap_or_default();
            (b - a).abs() / d.semi_angle.map(f64::cos).unwrap_or(1.0).max(1e-9)
        };
        let mean = slanted.iter().map(|(a, _)| a).sum::<f64>() / slanted.len() as f64;
        taken[f] = true;
        out.groups.push(Group {
            id: next_id("chamfer"),
            kind: "chamfer",
            faces: vec![(f as u32, "face")],
            params: json!({
                "width": r4(width),
                // An even chamfer's setback on each face.
                "distance": r4(width / (2.0 * mean.to_radians().cos())),
                "angle_deg": r4(mean),
            }),
        });
    }
    out
}

/// The JSON fields the face rows carry: class, group, role and the group's
/// parameters, plus the sweep and concavity of round faces.
/// Add the recognition fields to a body's face rows (regeneration JSON),
/// matched by `ref` against the body's face names.
pub fn annotate(shape: &Shape, descs: &[FaceDescriptor], names: &[String], rows: &mut [Value]) {
    let Ok(measures) = shape.face_measures() else {
        return;
    };
    let rec = recognize_with(shape, descs, measures.clone());
    let index: std::collections::HashMap<&str, u32> = names
        .iter()
        .enumerate()
        .map(|(i, n)| (n.as_str(), i as u32))
        .collect();
    for row in rows.iter_mut() {
        let Some(i) = row["ref"]
            .as_str()
            .and_then(|r| r.strip_prefix("face:"))
            .and_then(|n| index.get(n))
        else {
            continue;
        };
        for (k, v) in face_fields(&rec, Some(&measures), *i) {
            row[k] = v;
        }
    }
}

pub fn face_fields(
    rec: &Recognized,
    measures: Option<&[FaceMeasure]>,
    face: u32,
) -> Vec<(&'static str, Value)> {
    let mut out = Vec::new();
    if let Some(m) = measures.and_then(|m| m.get(face as usize)) {
        if let Some(s) = m.sweep {
            out.push(("sweep_deg", json!(r4(s.to_degrees()))));
        }
        if m.sweep.is_some() || m.curvature.is_some_and(|(a, b)| a.abs() + b.abs() > 1e-12) {
            out.push(("concave", json!(m.concave)));
        }
    }
    for g in &rec.groups {
        if let Some(&(_, role)) = g.faces.iter().find(|(f, _)| *f == face) {
            out.push(("class", json!(g.kind)));
            out.push(("group", json!(g.id)));
            out.push(("role", json!(role)));
            let mut p = g.params.clone();
            p["kind"] = json!(g.kind);
            p["id"] = json!(g.id);
            out.push(("rec", p));
            break;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use gc_occt::{BooleanOp, BooleanOptions, Frame};

    fn z_frame(at: [f64; 3]) -> Frame {
        Frame::with_x(at, [0.0, 0.0, 1.0], [1.0, 0.0, 0.0])
    }

    fn cut(a: Shape, b: Shape) -> Shape {
        a.boolean(BooleanOp::Cut, &[b], &BooleanOptions::default())
            .unwrap()
            .shape
    }

    #[test]
    fn plate_with_holes_fillets_and_a_boss() {
        // 60×40×10 plate; a Ø3 through hole, a Ø5 blind hole 4 deep, a Ø6
        // counterbore over a Ø3.4 hole, a 2 mm fillet on one vertical edge and
        // a Ø8 boss 5 high on top.
        let mut s = Shape::cuboid([0.0; 3], [60.0, 40.0, 10.0]).unwrap();
        s = cut(
            s,
            Shape::cylinder(1.5, 12.0, Some(&z_frame([10.0, 10.0, -1.0]))).unwrap(),
        );
        s = cut(
            s,
            Shape::cylinder(2.5, 5.0, Some(&z_frame([20.0, 10.0, 6.0]))).unwrap(),
        );
        s = cut(
            s,
            Shape::cylinder(1.7, 12.0, Some(&z_frame([30.0, 10.0, -1.0]))).unwrap(),
        );
        s = cut(
            s,
            Shape::cylinder(3.0, 4.0, Some(&z_frame([30.0, 10.0, 7.0]))).unwrap(),
        );
        s = s
            .boolean(
                BooleanOp::Fuse,
                &[Shape::cylinder(4.0, 5.0, Some(&z_frame([45.0, 25.0, 10.0]))).unwrap()],
                &BooleanOptions::default(),
            )
            .unwrap()
            .shape;
        let edges = s.edges().unwrap();
        let vertical = edges
            .iter()
            .find(|e| {
                e.direction.is_some_and(|d| d[2].abs() > 0.99)
                    && (e.start[0] - 60.0).abs() < 1e-9
                    && (e.start[1] - 40.0).abs() < 1e-9
            })
            .unwrap()
            .index;
        s = s.fillet(&[vertical], 2.0).unwrap().shape;
        let rec = recognize(&s, &s.faces().unwrap());
        let holes: Vec<&Group> = rec.groups.iter().filter(|g| g.kind == "hole").collect();
        assert_eq!(holes.len(), 3, "{:#?}", rec.groups);
        let by_d = |d: f64| {
            holes
                .iter()
                .find(|g| (g.params["diameter"].as_f64().unwrap() - d).abs() < 1e-9)
                .unwrap()
        };
        let h3 = by_d(3.0);
        assert_eq!(h3.params["through"], json!(true));
        assert_eq!(h3.params["depth"], json!(10.0));
        let h5 = by_d(5.0);
        assert_eq!(h5.params["through"], json!(false));
        assert_eq!(h5.params["depth"], json!(4.0));
        let cb = by_d(3.4);
        assert_eq!(cb.params["counterbore"]["diameter"], json!(6.0));
        assert_eq!(cb.params["counterbore"]["depth"], json!(3.0));
        assert_eq!(cb.params["depth"], json!(7.0));
        let fillets: Vec<&Group> = rec.groups.iter().filter(|g| g.kind == "fillet").collect();
        assert_eq!(fillets.len(), 1, "{:#?}", rec.groups);
        assert_eq!(fillets[0].params["radius"], json!(2.0));
        assert_eq!(fillets[0].params["convex"], json!(true));
        let bosses: Vec<&Group> = rec.groups.iter().filter(|g| g.kind == "boss").collect();
        assert_eq!(bosses.len(), 1, "{:#?}", rec.groups);
        assert_eq!(bosses[0].params["diameter"], json!(8.0));
        assert_eq!(bosses[0].params["height"], json!(5.0));
    }

    #[test]
    fn chamfer_is_found() {
        let b = Shape::cuboid([0.0; 3], [20.0, 20.0, 10.0]).unwrap();
        let c = b.chamfer(&[0], 1.0).unwrap().shape;
        let rec = recognize(&c, &c.faces().unwrap());
        let ch: Vec<&Group> = rec.groups.iter().filter(|g| g.kind == "chamfer").collect();
        assert_eq!(ch.len(), 1, "{:#?}", rec.groups);
        assert!((ch[0].params["width"].as_f64().unwrap() - 2f64.sqrt()).abs() < 1e-3);
        assert!((ch[0].params["angle_deg"].as_f64().unwrap() - 45.0).abs() < 1e-6);
        // A plain box has nothing to recognise.
        assert!(recognize(&b, &b.faces().unwrap()).groups.is_empty());
    }
}

#[cfg(test)]
mod step_tests {
    /// `GC_RECOGNIZE_STEP=<file.step> cargo test -p gc-features recognize_step -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn recognize_step() {
        let Ok(path) = std::env::var("GC_RECOGNIZE_STEP") else {
            return;
        };
        let parts = gc_occt::io::read_step_file(std::path::Path::new(&path)).unwrap();
        for p in parts {
            let t = std::time::Instant::now();
            let d = p.shape.faces().unwrap();
            let rec = super::recognize(&p.shape, &d);
            let mut kinds = std::collections::BTreeMap::new();
            for g in &rec.groups {
                *kinds
                    .entry((
                        g.kind,
                        g.params
                            .get("diameter")
                            .or(g.params.get("radius"))
                            .map(|v| v.to_string())
                            .unwrap_or_default(),
                    ))
                    .or_insert(0) += 1;
            }
            eprintln!(
                "{:?} faces={} in {:?}: {:?}",
                p.name,
                d.len(),
                t.elapsed(),
                kinds
            );
        }
    }
}
