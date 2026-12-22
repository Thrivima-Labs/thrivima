//! R7-D: direct-edit features (Delete, Move, Offset and Replace face) and
//! Dome (modelled on SolidWorks'). They are parametric
//! features in the tree that edit a body's faces directly, so they work on
//! imported parts that have no history.
//!
//! Faces that survive keep their names through the kernel history; faces an
//! edit rebuilds without history (a moved hole, a replaced face) take back
//! the name of the face they stand in for, matched by geometry.

use super::{
    add, cross, dedupe, dot, norm, occ, perr, propagate, scale, sub, BodyKind, Params, Regen, R,
};
use crate::params::{parse_ref, Ref};
use gc_core::Feature;
use gc_occt::{BooleanOp, BooleanOptions, FaceDescriptor, OpResult, Shape, SurfaceType};
use std::collections::BTreeMap;

/// Picked faces of one body: (index, name).
type Picked = Vec<(u32, String)>;

/// Feature kinds this module builds.
pub(super) fn handles(kind: &str) -> bool {
    matches!(
        kind,
        "delete_face" | "move_face" | "offset_face" | "offset" | "replace_face" | "dome"
    )
}

fn len(v: [f64; 3]) -> f64 {
    dot(v, v).sqrt()
}

/// Row-major 4x4 applied to a point (`w` = 1) or a direction (`w` = 0).
fn apply(m: &[f64; 16], p: [f64; 3], w: f64) -> [f64; 3] {
    let mut o = [0.0; 3];
    for (i, oi) in o.iter_mut().enumerate() {
        *oi = m[i * 4] * p[0] + m[i * 4 + 1] * p[1] + m[i * 4 + 2] * p[2] + m[i * 4 + 3] * w;
    }
    o
}

/// The face a result face stands in for, by geometry: same surface, same
/// plane (or the same axis and radius), or a moved copy of it.
fn same_place(a: &FaceDescriptor, b: &FaceDescriptor, tol: f64) -> bool {
    if a.surface != b.surface {
        return false;
    }
    match a.surface {
        SurfaceType::Plane => match (a.normal, b.normal) {
            (Some(n), Some(m)) => {
                dot(n, m) > 1.0 - 1e-9 && dot(sub(a.centroid, b.centroid), n).abs() < tol
            }
            _ => false,
        },
        SurfaceType::Cylinder | SurfaceType::Cone | SurfaceType::Sphere | SurfaceType::Torus => {
            match (a.axis, b.axis, a.radius, b.radius) {
                (Some(x), Some(y), Some(r), Some(s)) => {
                    let rel = sub(y.origin, x.origin);
                    let off = sub(rel, scale(x.dir, dot(rel, x.dir)));
                    len(cross(x.dir, y.dir)) < 1e-9 && len(off) < tol && (r - s).abs() < tol
                }
                _ => false,
            }
        }
        _ => {
            len(sub(a.centroid, b.centroid)) < tol && (a.area - b.area).abs() < tol * (1.0 + a.area)
        }
    }
}

/// Give result faces that came out unnamed (`{fid}.f…`) the names of the
/// `wanted` faces they match, each name once.
fn adopt_names(
    fid: &str,
    shape: &Shape,
    names: &mut [String],
    wanted: &[(String, FaceDescriptor)],
) {
    let Ok(now) = shape.faces() else { return };
    let unnamed = format!("{fid}.f");
    for (i, d) in now.iter().enumerate() {
        if !names.get(i).is_some_and(|n| n.starts_with(&unnamed)) {
            continue;
        }
        if let Some((name, _)) = wanted
            .iter()
            .find(|(n, w)| same_place(w, d, 1e-6) && !names.contains(n))
        {
            names[i] = name.clone();
        }
    }
}

impl Regen {
    pub(super) fn direct_feature(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        match f.kind.as_str() {
            "delete_face" => self.delete_face(f, p),
            "move_face" => self.move_face(f, p),
            "offset_face" => self.offset_face(f, p),
            "offset" => self.offset_solid(f, p),
            "replace_face" => self.replace_face(f, p),
            "dome" => self.dome(f, p),
            other => Err(format!("unknown feature type `{other}`")),
        }
    }

    /// The picked faces, by body: (face index, name) in pick order.
    fn picked_faces(&self, refs: &[String]) -> R<BTreeMap<usize, Vec<(u32, String)>>> {
        let mut out: BTreeMap<usize, Vec<(u32, String)>> = BTreeMap::new();
        for r in refs {
            let Ref::Face(name) = parse_ref(r) else {
                return Err(format!(
                    "`{r}` is not a face; pick faces (find_faces lists them)"
                ));
            };
            let (bi, fi) = self.find_face(name).ok_or_else(|| {
                format!("face `{name}` no longer exists — reselect it (find_faces lists the current faces)")
            })?;
            let real = self.bodies[bi].faces[fi as usize].clone();
            let list = out.entry(bi).or_default();
            if !list.iter().any(|(i, _)| *i == fi) {
                list.push((fi, real));
            }
        }
        Ok(out)
    }

    /// Current index of a named face on body `bi`.
    fn index_on(&self, bi: usize, name: &str) -> R<u32> {
        self.bodies[bi]
            .faces
            .iter()
            .position(|n| n == name)
            .map(|i| i as u32)
            .ok_or_else(|| format!("face `{name}` was lost by an earlier step of this feature"))
    }

    /// Store an edit's result on body `bi`, carrying names through history.
    fn take(
        &mut self,
        bi: usize,
        fid: &str,
        gen: &str,
        res: OpResult,
        wanted: &[(String, FaceDescriptor)],
    ) {
        let mut names = propagate(&res, &[&self.bodies[bi].faces], &[], fid, gen);
        adopt_names(fid, &res.shape, &mut names, wanted);
        dedupe(&res.shape, &mut names);
        self.bodies[bi].shape = res.shape;
        self.bodies[bi].faces = names;
    }

    fn descs_named(&self, bi: usize) -> Vec<(String, FaceDescriptor)> {
        let b = &self.bodies[bi];
        b.face_descriptors()
            .into_iter()
            .enumerate()
            .filter_map(|(i, d)| b.faces.get(i).map(|n| (n.clone(), d)))
            .collect()
    }

    fn quoted(names: &[String]) -> String {
        names
            .iter()
            .map(|n| format!("face:{n}"))
            .collect::<Vec<_>>()
            .join(", ")
    }

    // ------------------------------------------------------------ delete

    fn delete_face(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let mode = match p.choice("mode") {
            "" => "heal",
            m => m,
        };
        let picked = self.picked_faces(p.required_refs("faces").map_err(perr)?)?;
        let mut skipped: Vec<String> = Vec::new();
        for (bi, faces) in picked {
            let names: Vec<String> = faces.into_iter().map(|(_, n)| n).collect();
            match mode {
                "heal" => skipped.extend(self.heal(fid, bi, names, p.bool("partial"))?),
                "cap" | "open" => {
                    let idx: Vec<u32> = names
                        .iter()
                        .map(|n| self.index_on(bi, n))
                        .collect::<R<_>>()?;
                    let res = occ(self.bodies[bi].shape.remove_faces(&idx, mode == "cap"))
                        .map_err(|e| format!("{e} — try Heal, or Leave open"))?;
                    self.take(bi, fid, "cap", res, &[]);
                    if mode == "open" {
                        self.bodies[bi].kind = BodyKind::Surface;
                    }
                }
                other => return Err(format!("unknown mode `{other}` (heal, cap or open)")),
            }
        }
        Ok((!skipped.is_empty()).then(|| {
            format!(
                "kept {} face(s) that cannot heal: {}",
                skipped.len(),
                Self::quoted(&skipped)
            )
        }))
    }

    /// Remove faces with healing; with `partial`, faces that block it are
    /// left in place and returned.
    fn heal(
        &mut self,
        fid: &str,
        bi: usize,
        mut pending: Vec<String>,
        partial: bool,
    ) -> R<Vec<String>> {
        let mut skipped = Vec::new();
        let mut one_by_one = false;
        while !pending.is_empty() {
            let batch: Vec<String> = if one_by_one {
                vec![pending[0].clone()]
            } else {
                pending.clone()
            };
            let idx: Vec<u32> = batch
                .iter()
                .map(|n| self.index_on(bi, n))
                .collect::<R<_>>()?;
            match self.bodies[bi].shape.defeature(&idx) {
                Ok(res) => {
                    self.take(bi, fid, "heal", res, &[]);
                    pending.retain(|n| !batch.contains(n));
                }
                Err(e) => {
                    let blocked: Vec<String> = gc_occt::direct::blocked_faces(&e)
                        .into_iter()
                        .filter_map(|i| idx.iter().position(|&x| x == i).map(|k| batch[k].clone()))
                        .collect();
                    if !partial {
                        let who = if blocked.is_empty() {
                            Self::quoted(&batch)
                        } else {
                            Self::quoted(&blocked)
                        };
                        return Err(format!(
                            "{who} cannot be removed: the faces around them cannot grow to close the gap ({e}). Select every face of what should go (a hole's bore and bottom, all faces of a fillet), choose Cap or Leave open, or turn on Skip faces that cannot heal"
                        ));
                    }
                    // OCCT names every face of a batch it gave up on; one at a time tells them apart.
                    if blocked.is_empty() || (blocked.len() == batch.len() && batch.len() > 1) {
                        if batch.len() == 1 {
                            skipped.push(batch[0].clone());
                            pending.remove(0);
                        }
                        one_by_one = true;
                    } else {
                        pending.retain(|n| !blocked.contains(n));
                        skipped.extend(blocked);
                    }
                }
            }
        }
        Ok(skipped)
    }

    // ------------------------------------------------------------ offset solid

    fn offset_solid(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let mut d = p.length("distance").map_err(perr)?;
        if p.bool("flip") {
            d = -d;
        }
        if d.abs() < 1e-9 {
            return Ok(Some("the distance is 0, so nothing changes".into()));
        }
        let arc_join = !matches!(p.choice("join"), "intersection" | "sharp");
        let refs = p.required_refs("bodies").map_err(perr)?;
        let mut indices: Vec<usize> = Vec::new();
        for r in refs {
            let Ref::Body(id) = parse_ref(r) else {
                return Err(format!("`{r}` is not a part"));
            };
            let bi = self
                .body_index(id)
                .ok_or_else(|| format!("part `{id}` no longer exists"))?;
            if !indices.contains(&bi) {
                indices.push(bi);
            }
        }
        for bi in indices {
            let res = occ(self.bodies[bi].shape.offset_solid(d, arc_join))?;
            self.take(bi, &f.id, "offset", res, &[]);
        }
        Ok(None)
    }

    // ------------------------------------------------------------ offset

    fn offset_face(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let mut d = p.length("distance").map_err(perr)?;
        if p.bool("flip") {
            d = -d;
        }
        if d.abs() < 1e-9 {
            return Ok(Some("the distance is 0, so nothing moves".into()));
        }
        let mut notes: Vec<String> = Vec::new();
        for (bi, faces) in self.picked_faces(p.required_refs("faces").map_err(perr)?)? {
            // Round faces (bores, bosses) change radius by an exact boolean about their axis, which
            // holds on imported parts where the general offset gives up; the rest offset in one go.
            let descs = self.bodies[bi].face_descriptors();
            let (rounds, flat): (Picked, Picked) = faces.into_iter().partition(|(i, _)| {
                descs
                    .get(*i as usize)
                    .is_some_and(|x| x.surface == SurfaceType::Cylinder)
            });
            if !flat.is_empty() {
                let items: Vec<(String, f64)> = flat.into_iter().map(|(_, n)| (n, d)).collect();
                self.offset_planar(&f.id, bi, &items, &mut notes)?;
            }
            if !rounds.is_empty() {
                self.offset_rounds(&f.id, bi, &rounds, d)?;
            }
        }
        Ok((!notes.is_empty()).then(|| notes.join("; ")))
    }

    /// Offset faces by per-face distances; when the general offset gives up
    /// (imported parts), flat faces move by growing or trimming the part
    /// within their outline, the neighbours following the normal, with a note.
    fn offset_planar(
        &mut self,
        fid: &str,
        bi: usize,
        items: &[(String, f64)],
        notes: &mut Vec<String>,
    ) -> R<()> {
        let idx: Vec<u32> = items
            .iter()
            .map(|(n, _)| self.index_on(bi, n))
            .collect::<R<_>>()?;
        let offs: Vec<f64> = items.iter().map(|(_, d)| *d).collect();
        let names: Vec<String> = items.iter().map(|(n, _)| n.clone()).collect();
        let fail = |why: String| {
            format!("{why} — offsetting {} fails; try a smaller distance, or add the neighbouring face that cannot follow", Self::quoted(&names))
        };
        let e = match self.bodies[bi].shape.offset_faces(&idx, &offs) {
            Ok(res) => {
                self.take(bi, fid, "offset", res, &[]);
                return Ok(());
            }
            Err(e) => e,
        };
        let descs = self.bodies[bi].face_descriptors();
        if !idx.iter().all(|i| {
            descs
                .get(*i as usize)
                .is_some_and(|x| x.surface == SurfaceType::Plane)
        }) {
            return Err(fail(e.to_string()));
        }
        for (name, d) in items {
            let i = self.index_on(bi, name)?;
            let fd = self.bodies[bi].face_descriptors()[i as usize].clone();
            let n = fd.normal.ok_or("a flat face has no normal")?;
            let target = occ(occ(self.bodies[bi].shape.face(i))?.translated(scale(n, *d)))?;
            let reach = self.through_length();
            let res = self.bodies[bi]
                .shape
                .replace_face(i, &target, reach)
                .map_err(|e2| fail(format!("{e}; {e2}")))?;
            let mut wanted: Vec<(String, FaceDescriptor)> = self
                .descs_named(bi)
                .into_iter()
                .filter(|(m, _)| m != name)
                .collect();
            let mut moved = fd.clone();
            moved.centroid = add(moved.centroid, scale(n, *d));
            wanted.insert(0, (name.clone(), moved));
            self.take(bi, fid, "offset", res, &wanted);
        }
        notes.push(format!("{} moved with the neighbours extended along the normal (the general offset gave up: {e})", Self::quoted(&names)));
        Ok(())
    }

    /// Offset cylindrical faces by `d` (positive adds material): per axis and
    /// radius, cut or add the ring between the old and the new radius over
    /// the faces' extent along the axis. Exact, and concentric by construction.
    fn offset_rounds(&mut self, fid: &str, bi: usize, faces: &[(u32, String)], d: f64) -> R<()> {
        let measures = occ(self.bodies[bi].shape.face_measures())?;
        let descs = self.bodies[bi].face_descriptors();
        // Group the pieces of one bore or boss (same axis line and radius).
        let mut groups: Vec<(gc_occt::Axis, f64, bool, f64, f64, Vec<String>)> = Vec::new();
        for (i, name) in faces {
            let (Some(x), Some(m)) = (descs.get(*i as usize), measures.get(*i as usize)) else {
                continue;
            };
            let (Some(ax), Some(r), Some((t0, t1))) = (x.axis, x.radius, m.span) else {
                continue;
            };
            let dir = norm(ax.dir);
            let found = groups.iter_mut().find(|g| {
                let rel = sub(ax.origin, g.0.origin);
                let off = sub(rel, scale(g.0.dir, dot(rel, g.0.dir)));
                len(cross(g.0.dir, dir)) < 1e-9 && len(off) < 1e-6 && (g.1 - r).abs() < 1e-6
            });
            // Spans are along each face's own axis; bring them onto the group's.
            match found {
                Some(g) => {
                    let shift = dot(sub(ax.origin, g.0.origin), g.0.dir);
                    let flip = dot(dir, g.0.dir).signum();
                    let (a, b) = (shift + t0 * flip, shift + t1 * flip);
                    g.3 = g.3.min(a.min(b));
                    g.4 = g.4.max(a.max(b));
                    g.5.push(name.clone());
                }
                None => groups.push((
                    gc_occt::Axis {
                        origin: ax.origin,
                        dir,
                    },
                    r,
                    m.concave,
                    t0.min(t1),
                    t0.max(t1),
                    vec![name.clone()],
                )),
            }
        }
        for (ax, r, hole, t0, t1, names) in groups {
            // A hole's material is outside its bore: adding material shrinks it.
            let r2 = if hole { r - d } else { r + d };
            if r2 <= 1e-6 {
                return Err(format!(
                    "{} would close up: the offset is larger than its radius ({r} mm)",
                    Self::quoted(&names)
                ));
            }
            let base = add(ax.origin, scale(ax.dir, t0));
            let frame = gc_occt::Frame::with_x(base, ax.dir, super::r6::perpendicular(ax.dir));
            let h = t1 - t0;
            let cyl = |rad: f64| occ(Shape::cylinder(rad, h, Some(&frame)));
            let (big, small) = (r.max(r2), r.min(r2));
            let ring = || -> R<Shape> {
                Ok(occ(cyl(big)?.boolean(
                    BooleanOp::Cut,
                    &[cyl(small)?],
                    &BooleanOptions::default(),
                ))?
                .shape)
            };
            let adds = d > 0.0;
            // Enlarging a hole or growing a boss: a whole cylinder will do (its inside is already void or solid).
            let tool = if hole != adds { cyl(big)? } else { ring()? };
            let op = if adds {
                BooleanOp::Fuse
            } else {
                BooleanOp::Cut
            };
            let before = self.descs_named(bi);
            let res = occ(self.bodies[bi].shape.boolean(
                op,
                std::slice::from_ref(&tool),
                &BooleanOptions::default(),
            ))
            .map_err(|e| format!("{e} — {} could not be offset", Self::quoted(&names)))?;
            // The new round faces keep the old faces' names.
            let wanted: Vec<(String, FaceDescriptor)> = before
                .into_iter()
                .filter(|(n, _)| names.contains(n))
                .map(|(n, mut x)| {
                    x.radius = Some(r2);
                    (n, x)
                })
                .collect();
            let tool_names: Vec<String> = (0..tool.count(gc_occt::TopoKind::Face))
                .map(|k| format!("{fid}.f{k}"))
                .collect();
            let mut names2 = propagate(
                &res,
                &[&self.bodies[bi].faces, &tool_names],
                &[],
                fid,
                "offset",
            );
            adopt_names(fid, &res.shape, &mut names2, &wanted);
            dedupe(&res.shape, &mut names2);
            self.bodies[bi].shape = res.shape;
            self.bodies[bi].faces = names2;
        }
        Ok(())
    }

    // ------------------------------------------------------------ move

    fn move_face(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let sign = if p.bool("flip") { -1.0 } else { 1.0 };
        let rotate = p.choice("method") == "rotate";
        let mut notes = Vec::new();
        for (bi, faces) in self.picked_faces(p.required_refs("faces").map_err(perr)?)? {
            let descs = self.bodies[bi].face_descriptors();
            let planar = faces.iter().all(|(i, _)| {
                descs
                    .get(*i as usize)
                    .is_some_and(|d| d.surface == SurfaceType::Plane)
            });
            if !rotate {
                let dist = p.length("distance").map_err(perr)? * sign;
                let dir = match p.refs("direction").first() {
                    Some(r) => Some(self.axis(r)?.1),
                    None => None,
                };
                if planar {
                    // A flat face moved sideways stays in its plane: only the
                    // part of the move along its normal changes the part.
                    let mut idx = Vec::new();
                    let mut offs = Vec::new();
                    for (i, name) in &faces {
                        let n = descs[*i as usize]
                            .normal
                            .ok_or("a flat face has no normal")?;
                        let off = dir.map_or(dist, |v| dot(norm(v), n) * dist);
                        if off.abs() < 1e-9 {
                            notes.push(format!(
                                "face:{name} slides within its own plane, so it does not change"
                            ));
                            continue;
                        }
                        idx.push(*i);
                        offs.push(off);
                    }
                    if idx.is_empty() {
                        continue;
                    }
                    let items: Vec<(String, f64)> = idx
                        .iter()
                        .zip(&offs)
                        .filter_map(|(i, o)| {
                            faces
                                .iter()
                                .find(|(j, _)| j == i)
                                .map(|(_, n)| (n.clone(), *o))
                        })
                        .collect();
                    self.offset_planar(fid, bi, &items, &mut notes)?;
                } else {
                    let v = dir.ok_or(
                        "pick a direction: round faces (a hole, a boss) move as a whole along it",
                    )?;
                    let m = gc_occt::ops::translation_matrix(scale(norm(v), dist));
                    self.move_feature(fid, bi, &faces, &m)?;
                }
            } else {
                let (o, d) = self.axis(&p.required_refs("axis").map_err(perr)?[0])?;
                let ang = p.angle("angle").map_err(perr)?.to_radians() * sign;
                let m = occ(gc_occt::ops::rotation_matrix(o, d, ang))?;
                if planar {
                    for (_, name) in &faces {
                        let i = self.index_on(bi, name)?;
                        let fd = self.bodies[bi].face_descriptors()[i as usize].clone();
                        let n = fd.normal.ok_or("a flat face has no normal")?;
                        let (o2, n2) = (apply(&m, fd.centroid, 1.0), apply(&m, n, 0.0));
                        let res = if len(cross(n, n2)) < 1e-9 {
                            let off = dot(sub(o2, fd.centroid), n);
                            if off.abs() < 1e-9 {
                                notes.push(format!(
                                    "face:{name} turns within its own plane, so it does not change"
                                ));
                                continue;
                            }
                            self.bodies[bi].shape.offset_faces(&[i], &[off])
                        } else {
                            self.bodies[bi].shape.tilt_face(i, o2, n2)
                        };
                        let res = occ(res).map_err(|e| format!("{e} — try a smaller angle"))?;
                        self.take(bi, fid, "move", res, &[]);
                    }
                } else {
                    self.move_feature(fid, bi, &faces, &m)?;
                }
            }
        }
        Ok((!notes.is_empty()).then(|| notes.join("; ")))
    }

    /// Move a set of faces that make one feature (a hole, a boss): take it
    /// out by healing, then cut or add its volume back at the new place.
    fn move_feature(
        &mut self,
        fid: &str,
        bi: usize,
        faces: &[(u32, String)],
        m: &[f64; 16],
    ) -> R<()> {
        let before = self.descs_named(bi);
        let orig = self.bodies[bi].shape.clone();
        let idx: Vec<u32> = faces.iter().map(|(i, _)| *i).collect();
        let healed = self.bodies[bi].shape.defeature(&idx).map_err(|e| {
            format!(
                "{e} — Move face moves a hole or a boss by taking it out and putting it back: select all of its faces (bore and bottom, side and top)"
            )
        })?;
        let opts = BooleanOptions::default();
        let taken_out =
            occ(healed
                .shape
                .boolean(BooleanOp::Cut, std::slice::from_ref(&orig), &opts))?
            .shape;
        let put_on =
            occ(orig.boolean(BooleanOp::Cut, std::slice::from_ref(&healed.shape), &opts))?.shape;
        self.take(bi, fid, "move", healed, &[]);
        for (piece, op) in [(taken_out, BooleanOp::Cut), (put_on, BooleanOp::Fuse)] {
            if piece.volume().unwrap_or(0.0) < 1e-9 {
                continue;
            }
            let moved = occ(piece.transform(m))?.shape;
            let tool_names: Vec<String> = (0..moved.count(gc_occt::TopoKind::Face))
                .map(|k| format!("{fid}.f{k}"))
                .collect();
            let res = occ(self.bodies[bi]
                .shape
                .boolean(op, std::slice::from_ref(&moved), &opts))
            .map_err(|e| format!("{e} — the feature does not fit at its new place"))?;
            let mut names = propagate(
                &res,
                &[&self.bodies[bi].faces, &tool_names],
                &[],
                fid,
                "move",
            );
            // The moved faces are the picked ones, one move further on.
            let wanted: Vec<(String, FaceDescriptor)> = faces
                .iter()
                .filter_map(|(i, n)| {
                    before
                        .iter()
                        .find(|(m2, _)| m2 == n)
                        .map(|(_, d)| (*i, n, d))
                })
                .map(|(_, n, d)| {
                    let mut d = d.clone();
                    d.centroid = apply(m, d.centroid, 1.0);
                    d.normal = d.normal.map(|v| apply(m, v, 0.0));
                    d.axis = d.axis.map(|a| gc_occt::Axis {
                        origin: apply(m, a.origin, 1.0),
                        dir: apply(m, a.dir, 0.0),
                    });
                    (n.clone(), d)
                })
                .collect();
            adopt_names(fid, &res.shape, &mut names, &wanted);
            dedupe(&res.shape, &mut names);
            self.bodies[bi].shape = res.shape;
            self.bodies[bi].faces = names;
        }
        Ok(())
    }

    // ------------------------------------------------------------ replace

    fn replace_face(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let target = Self::first_ref(p, "target")?.to_string();
        let offset = p.length("offset").map_err(perr)?;
        let picked = self.picked_faces(p.required_refs("faces").map_err(perr)?)?;
        // A plane (origin, normal) or a face of any shape.
        let (plane, surface) = match parse_ref(&target) {
            Ref::Face(name) => {
                let (bi, fi) = self.find_face(name).ok_or_else(|| {
                    format!("target face `{name}` no longer exists — reselect it")
                })?;
                let d = self.bodies[bi].face_descriptors()[fi as usize].clone();
                if picked
                    .get(&bi)
                    .is_some_and(|l| l.iter().any(|(i, _)| *i == fi))
                {
                    return Err(
                        "the target is one of the faces to replace; pick another face or a plane"
                            .into(),
                    );
                }
                match (d.surface, d.normal) {
                    (SurfaceType::Plane, Some(n)) => (Some((d.centroid, n)), None),
                    _ => (None, Some(occ(self.bodies[bi].shape.face(fi))?)),
                }
            }
            _ => {
                let fr = self.plane_frame(&target)?;
                (Some((fr.origin, fr.n)), None)
            }
        };
        if surface.is_some() && offset.abs() > 1e-12 {
            return Err("an offset needs a flat target: set Offset to 0, or pick a plane".into());
        }
        let reach = self.through_length();
        for (bi, faces) in picked {
            for (_, name) in &faces {
                let i = self.index_on(bi, name)?;
                let before = self.descs_named(bi);
                let fd = before[i as usize].1.clone();
                let n = fd
                    .normal
                    .filter(|_| fd.surface == SurfaceType::Plane)
                    .ok_or_else(|| format!("face:{name} is not flat; Replace face works on flat faces (try Offset face)"))?;
                let res = if let Some((o, nt)) = plane {
                    let o = sub(o, scale(n, -offset));
                    if len(cross(n, nt)) < 1e-9 {
                        let d = dot(sub(o, fd.centroid), n);
                        if d.abs() < 1e-9 {
                            continue;
                        }
                        self.bodies[bi].shape.offset_faces(&[i], &[d])
                    } else {
                        self.bodies[bi].shape.tilt_face(i, o, nt)
                    }
                } else {
                    let s = surface.as_ref().expect("a target surface");
                    self.bodies[bi].shape.replace_face(i, s, reach)
                };
                let res = occ(res).map_err(|e| {
                    format!("{e} — face:{name} cannot reach the target; check that it lies across the face, or pick a closer one")
                })?;
                // The face left on the target takes the replaced face's name.
                let mut wanted: Vec<(String, FaceDescriptor)> =
                    before.into_iter().filter(|(m, _)| m != name).collect();
                let landed = res.shape.faces().ok().and_then(|now| {
                    now.into_iter()
                        .filter(|d| match plane {
                            Some((o, nt)) => {
                                let o = sub(o, scale(n, -offset));
                                d.normal.is_some_and(|m| len(cross(m, nt)) < 1e-6)
                                    && dot(sub(d.centroid, o), nt).abs() < 1e-5
                            }
                            None => d.surface != SurfaceType::Plane,
                        })
                        .max_by(|a, b| a.area.total_cmp(&b.area))
                });
                if let Some(d) = landed {
                    wanted.insert(0, (name.clone(), d));
                }
                self.take(bi, fid, "replace", res, &wanted);
            }
        }
        Ok(None)
    }

    // ------------------------------------------------------------ dome

    fn dome(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let r = Self::first_ref(p, "face")?;
        let name = r.strip_prefix("face:").unwrap_or(r);
        let (bi, fi) = self
            .find_face(name)
            .ok_or_else(|| format!("face `{name}` no longer exists — reselect it"))?;
        let h = p.length("height").map_err(perr)?;
        let reverse = p.bool("reverse");
        let tool = occ(self.bodies[bi].shape.dome(
            fi,
            h,
            p.bool("elliptical"),
            p.bool("continuous"),
            reverse,
        ))
        .map_err(|e| {
            format!("{e} — the dome needs a flat face with one outline and a height above 0")
        })?;
        let mut names: Vec<String> = occ(tool.faces())?
            .iter()
            .map(|d| {
                if d.surface == SurfaceType::Plane {
                    format!("{fid}.base")
                } else {
                    format!("{fid}.dome")
                }
            })
            .collect();
        dedupe(&tool, &mut names);
        let body = format!("body:{}", self.bodies[bi].id);
        self.apply_op(
            fid,
            if reverse { "remove" } else { "add" },
            tool,
            names,
            &[body],
        )?;
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use crate::regen::regenerate;
    use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
    use std::collections::BTreeMap;

    fn expr(v: &str) -> ParamValue {
        ParamValue::Expr(v.into())
    }
    fn refs(v: &[&str]) -> ParamValue {
        ParamValue::Refs(v.iter().map(|s| s.to_string()).collect())
    }

    type Spec<'a> = (&'a str, &'a str, Vec<(&'a str, ParamValue)>);

    fn doc(features: Vec<Spec<'_>>) -> Document {
        let mut ps = PartStudio::default();
        for (k, (id, kind, params)) in features.into_iter().enumerate() {
            ps.features.insert(
                id.to_string(),
                Feature {
                    id: id.into(),
                    kind: kind.into(),
                    name: id.into(),
                    order: format!("a{k:03}"),
                    suppressed: false,
                    params: params
                        .into_iter()
                        .map(|(k, v)| (k.to_string(), v))
                        .collect(),
                },
            );
        }
        let mut d = Document::new("d", "t");
        d.tabs.insert(
            "ps".into(),
            Tab {
                id: "ps".into(),
                name: "Component".into(),
                order: "a".into(),
                kind: TabKind::PartStudio(ps),
            },
        );
        d
    }

    fn scad(src: &str) -> (&'static str, &'static str, Vec<(&'static str, ParamValue)>) {
        (
            "base",
            "scad",
            vec![
                ("source", ParamValue::Text(src.into())),
                ("operation", ParamValue::Choice("new".into())),
            ],
        )
    }

    fn volume(d: &Document) -> (f64, BTreeMap<String, crate::regen::FeatureStatus>) {
        let rg = regenerate(d, "ps", None).unwrap();
        let v = rg.bodies.iter().map(|b| b.shape.volume().unwrap()).sum();
        (v, rg.status.clone())
    }

    fn face_of(d: &Document, pred: impl Fn(&gc_occt::FaceDescriptor) -> bool) -> String {
        let rg = regenerate(d, "ps", None).unwrap();
        let b = &rg.bodies[0];
        let descs = b.face_descriptors();
        let i = descs.iter().position(pred).expect("face");
        format!("face:{}", b.faces[i])
    }

    #[test]
    fn features_rebuild_with_exact_volumes() {
        let base = || {
            scad("difference(){cube([20,20,10]); translate([10,10,-1]) cylinder(r=1.5,h=12,$fn=64);}")
        };
        let d0 = doc(vec![base()]);
        let (v0, _) = volume(&d0);
        let top = face_of(&d0, |d| {
            d.centroid[2] > 9.99 && d.surface == gc_occt::SurfaceType::Plane
        });
        let side = face_of(&d0, |d| d.centroid[0] > 19.99);
        // Move the top face up by 5.
        let d = doc(vec![
            base(),
            (
                "m",
                "move_face",
                vec![("faces", refs(&[&top])), ("distance", expr("5 mm"))],
            ),
        ]);
        let (v, st) = volume(&d);
        assert_eq!(st["m"].status, "ok", "{st:?}");
        // The pin is a 64-gon in SCAD; the area cancels: the hole runs through.
        assert!((v - v0 * 1.5).abs() < 1e-6, "{v} vs {}", v0 * 1.5);
        // Offset the side wall out by 2: 20×10 more each mm.
        let d = doc(vec![
            base(),
            (
                "o",
                "offset_face",
                vec![("faces", refs(&[&side])), ("distance", expr("2 mm"))],
            ),
        ]);
        let (v, st) = volume(&d);
        assert_eq!(st["o"].status, "ok", "{st:?}");
        assert!((v - (v0 + 400.0)).abs() < 1e-6);
        // Replace the top by the plane z = 4 (a principal plane offset is a Plane feature; use the side
        // wall of a second part instead: a face 4 mm up).
        let d = doc(vec![
            base(),
            (
                "p",
                "plane",
                vec![
                    ("reference", refs(&["plane:top"])),
                    ("offset", expr("4 mm")),
                ],
            ),
            (
                "r",
                "replace_face",
                vec![("faces", refs(&[&top])), ("target", refs(&["feature:p"]))],
            ),
        ]);
        let (v, st) = volume(&d);
        assert_eq!(st["r"].status, "ok", "{st:?}");
        assert!((v - v0 * 0.4).abs() < 1e-6, "{v}");
        // The face keeps its name, so a feature after it still finds it.
        let rg = regenerate(&d, "ps", None).unwrap();
        assert!(
            rg.bodies[0]
                .faces
                .iter()
                .any(|n| format!("face:{n}") == top),
            "{:?}",
            rg.bodies[0].faces
        );
    }

    #[test]
    fn delete_a_fillet_and_dome_a_disc() {
        let base = scad("cylinder(r=20,h=5);");
        let d0 = doc(vec![base.clone()]);
        let top = face_of(&d0, |d| {
            d.centroid[2] > 4.99 && d.surface == gc_occt::SurfaceType::Plane
        });
        let d = doc(vec![
            base,
            (
                "dm",
                "dome",
                vec![("face", refs(&[&top])), ("height", expr("10 mm"))],
            ),
        ]);
        let (v, st) = volume(&d);
        assert_eq!(st["dm"].status, "ok", "{st:?}");
        let disc = std::f64::consts::PI * 400.0 * 5.0;
        let cap = std::f64::consts::PI * 10.0 * (3.0 * 400.0 + 100.0) / 6.0;
        assert!(
            (v - disc - cap).abs() < 1e-6 * disc,
            "{v} vs {}",
            disc + cap
        );

        let b = scad("cube([20,20,10]);");
        let d0 = doc(vec![b.clone()]);
        let edge = {
            let rg = regenerate(&d0, "ps", None).unwrap();
            format!("edge:{}", crate::regen::edge_names(&rg.bodies[0])[0])
        };
        let with_fillet = vec![
            b.clone(),
            (
                "fi",
                "fillet",
                vec![("edges", refs(&[&edge])), ("radius", expr("2 mm"))],
            ),
        ];
        let df = doc(with_fillet.clone());
        let round = face_of(&df, |d| d.surface == gc_occt::SurfaceType::Cylinder);
        let mut all = with_fillet;
        all.push(("del", "delete_face", vec![("faces", refs(&[&round]))]));
        let (v, st) = volume(&doc(all));
        assert_eq!(st["del"].status, "ok", "{st:?}");
        assert!((v - 4000.0).abs() < 1e-6, "{v}");
        // A face whose neighbours cannot close the gap is named in the error.
        let top = face_of(&d0, |d| d.centroid[2] > 9.99);
        let (_, st) = volume(&doc(vec![
            b,
            ("del", "delete_face", vec![("faces", refs(&[&top]))]),
        ]));
        assert_eq!(st["del"].status, "error");
        assert!(
            st["del"].message.as_deref().unwrap_or("").contains(&top),
            "{st:?}"
        );
    }
}
