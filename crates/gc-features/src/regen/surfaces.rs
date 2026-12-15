//! R7-A surface modelling: Knit, Trim surface, Offset surface, Surface
//! fillet, Boundary surface, Fill and Extend surface (modelled on
//! SolidWorks' Surfaces tab).
//!
//! Surfaces are picked as `body:<id>` (every face of a surface body) or
//! `face:<name>` (one face, also of a solid). Features that change surface
//! bodies keep the first body's id, so later `body:` references still hold;
//! faces copied from bodies that stay get names prefixed with the feature id.
//!
//! Every feature leaves a structured report in its status `data` (free
//! edges and gaps, trim pieces with a point on each, patch deviation), which
//! the MCP tools return as-is.

use super::{dedupe, edge_names, occ, perr, propagate, scale, Body, BodyKind, Params, Regen, R};
use crate::params::{parse_ref, Ref};
use gc_core::Feature;
use gc_occt::surfaces::{Continuity, FillEdge, FillResult};
use gc_occt::{OpResult, Profile, Shape, TopoKind};
use serde_json::{json, Value};

/// Feature kinds this module builds.
pub(super) fn handles(kind: &str) -> bool {
    matches!(
        kind,
        "knit"
            | "trim"
            | "offset_surface"
            | "surface_fillet"
            | "boundary_surface"
            | "fill"
            | "extend_surface"
    )
}

/// Free edges of a body, for the edge list sent to the app (`free: true`).
pub(super) fn free_edge_set(b: &Body) -> std::collections::HashSet<u32> {
    if b.kind == BodyKind::Solid {
        return Default::default();
    }
    b.shape
        .free_edges()
        .unwrap_or_default()
        .into_iter()
        .collect()
}

/// What a Surfaces field picked in one body.
pub(super) struct Pick {
    pub(super) body: usize,
    /// Face indices; every face when `whole`.
    pub(super) faces: Vec<u32>,
    pub(super) whole: bool,
}

/// A connected piece of a split surface.
struct Piece {
    faces: Vec<u32>,
    area: f64,
    /// A point on the piece (nearest to its centroid).
    point: [f64; 3],
}

pub(super) fn r3(v: [f64; 3]) -> Value {
    json!([round(v[0]), round(v[1]), round(v[2])])
}

pub(super) fn round(x: f64) -> f64 {
    (x * 1e4).round() / 1e4
}

fn side_of(p: [f64; 3], on: [f64; 3], n: [f64; 3]) -> f64 {
    (0..3).map(|k| (p[k] - on[k]) * n[k]).sum()
}

pub(super) fn continuity(c: &str) -> Continuity {
    match c {
        "tangent" => Continuity::Tangent,
        "curvature" => Continuity::Curvature,
        _ => Continuity::Contact,
    }
}

/// Curves grouped into sections: consecutive curves of one sketch (or one
/// curve feature) chain into one section; any other ref is its own.
fn sections(refs: &[String]) -> Vec<Vec<String>> {
    let key = |r: &str| match parse_ref(r) {
        Ref::SketchLine { sketch, .. } => Some(format!("s:{sketch}")),
        Ref::Curve(c) => Some(format!("c:{}", c.split(':').next().unwrap_or(c))),
        _ => None,
    };
    let mut out: Vec<Vec<String>> = Vec::new();
    let mut last: Option<String> = None;
    for r in refs {
        let k = key(r);
        match (&k, &last, out.last_mut()) {
            (Some(a), Some(b), Some(cur)) if a == b => cur.push(r.clone()),
            _ => out.push(vec![r.clone()]),
        }
        last = k;
    }
    out
}

/// Connected pieces of `shape` from region ids, with areas and a point on each.
fn pieces(shape: &Shape, regions: &[u32]) -> R<Vec<Piece>> {
    let faces = occ(shape.faces())?;
    let n = regions.iter().map(|r| *r as usize + 1).max().unwrap_or(0);
    let mut out: Vec<Piece> = (0..n)
        .map(|_| Piece {
            faces: vec![],
            area: 0.0,
            point: [0.0; 3],
        })
        .collect();
    let mut sums = vec![[0.0; 3]; n];
    for (f, r) in faces.iter().zip(regions) {
        let p = &mut out[*r as usize];
        p.faces.push(f.index);
        p.area += f.area;
        for (s, c) in sums[*r as usize].iter_mut().zip(f.centroid) {
            *s += c * f.area;
        }
    }
    for (i, p) in out.iter_mut().enumerate() {
        let c = sums[i].map(|s| s / p.area.max(1e-300));
        let big = p
            .faces
            .iter()
            .copied()
            .max_by(|a, b| faces[*a as usize].area.total_cmp(&faces[*b as usize].area))
            .unwrap_or(0);
        let inner = shape
            .face(big)
            .ok()
            .and_then(|f| f.inner_point().ok().flatten());
        p.point = match inner {
            Some(n) => n.point,
            None => occ(shape.face_distance_to_point(big, c))
                .map(|d| d.point_on_a)
                .unwrap_or(c),
        };
    }
    Ok(out)
}

/// Names of faces kept out of a split: the split numbered the pieces of one
/// face (`name#2`…); a piece that is now alone gets the face's own name back.
fn renumber(shape: &Shape, names: Vec<String>, before: &[String]) -> Vec<String> {
    let mut out: Vec<String> = names
        .into_iter()
        .map(|n| match n.rsplit_once('#') {
            Some((base, k))
                if !before.contains(&n)
                    && before.iter().any(|b| b == base)
                    && k.chars().all(|c| c.is_ascii_digit()) =>
            {
                base.to_string()
            }
            _ => n,
        })
        .collect();
    dedupe(shape, &mut out);
    out
}

/// A compound of these faces of `shape`, with their names.
pub(super) fn faces_of(
    shape: &Shape,
    faces: &[u32],
    names: &[String],
    fid: &str,
) -> R<(Shape, Vec<String>)> {
    let list = faces
        .iter()
        .map(|&f| occ(shape.face(f)))
        .collect::<R<Vec<_>>>()?;
    let out = occ(Shape::compound(&list))?;
    let n = names_by_identity(&out, shape, names, fid);
    Ok((out, n))
}

/// Names of `shape`'s faces taken from the identical faces of `from`.
fn names_by_identity(shape: &Shape, from: &Shape, names: &[String], fid: &str) -> Vec<String> {
    let src: Vec<Shape> = (0..from.count(TopoKind::Face) as u32)
        .filter_map(|i| from.face(i).ok())
        .collect();
    (0..shape.count(TopoKind::Face) as u32)
        .map(|i| {
            shape
                .face(i)
                .ok()
                .and_then(|f| src.iter().position(|g| g.is_same(&f)))
                .and_then(|k| names.get(k).cloned())
                .unwrap_or_else(|| format!("{fid}.f{i}"))
        })
        .collect()
}

impl Regen {
    pub(super) fn surface_feature(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        match f.kind.as_str() {
            "knit" => self.knit(f, p),
            "trim" => self.trim(f, p),
            "offset_surface" => self.offset_surface(f, p),
            "surface_fillet" => self.surface_fillet(f, p),
            "boundary_surface" => self.boundary_surface(f, p),
            "fill" => self.fill(f, p),
            "extend_surface" => self.extend_surface(f, p),
            other => Err(format!("unknown feature type `{other}`")),
        }
    }

    // ------------------------------------------------------------ inputs

    /// Faces a Surfaces field names, grouped by body in pick order.
    pub(super) fn surface_picks(&self, refs: &[String]) -> R<Vec<Pick>> {
        let mut out: Vec<Pick> = Vec::new();
        for r in refs {
            let (bi, face) = match parse_ref(r) {
                Ref::Body(b) => (
                    self.body_index(b)
                        .ok_or_else(|| format!("part `{b}` no longer exists"))?,
                    None,
                ),
                Ref::Face(name) => {
                    let (bi, fi) = self
                        .find_face(name)
                        .ok_or_else(|| format!("face `{name}` no longer exists"))?;
                    (bi, Some(fi))
                }
                _ => {
                    return Err(format!(
                        "`{r}` is not a surface: pass body:<id> of a surface or a face:… ref"
                    ))
                }
            };
            let all = self.bodies[bi].shape.count(TopoKind::Face) as u32;
            let pick = match out.iter_mut().position(|p| p.body == bi) {
                Some(i) => &mut out[i],
                None => {
                    out.push(Pick {
                        body: bi,
                        faces: vec![],
                        whole: false,
                    });
                    out.last_mut().expect("pushed")
                }
            };
            match face {
                None => {
                    pick.faces = (0..all).collect();
                    pick.whole = true;
                }
                Some(fi) if !pick.faces.contains(&fi) => pick.faces.push(fi),
                Some(_) => {}
            }
            pick.whole |= pick.faces.len() as u32 == all;
        }
        Ok(out)
    }

    /// The shape a pick stands for (the body itself, or a compound of the
    /// picked faces) and its face names. Faces of a body that stays (a solid,
    /// or a surface only partly picked) are copies, so their names get the
    /// feature's prefix.
    pub(super) fn pick_shape(&self, pick: &Pick, fid: &str) -> R<(Shape, Vec<String>)> {
        let b = &self.bodies[pick.body];
        let (shape, names) = if pick.whole {
            (b.shape.clone(), b.faces.clone())
        } else {
            faces_of(&b.shape, &pick.faces, &b.faces, fid)?
        };
        if self.consumed(pick) {
            Ok((shape, names))
        } else {
            Ok((
                shape,
                names.into_iter().map(|n| format!("{fid}.{n}")).collect(),
            ))
        }
    }

    /// A surface body picked whole is replaced by the result.
    pub(super) fn consumed(&self, pick: &Pick) -> bool {
        pick.whole && self.bodies[pick.body].kind == BodyKind::Surface
    }

    /// Put the result in place of the consumed bodies (the first keeps its id
    /// and name), or add it as a new body.
    pub(super) fn put_result(
        &mut self,
        fid: &str,
        consumed: &[usize],
        shape: Shape,
        mut names: Vec<String>,
        kind: BodyKind,
        hint: &str,
    ) -> R<String> {
        dedupe(&shape, &mut names);
        let mut consumed = consumed.to_vec();
        consumed.sort_unstable();
        consumed.dedup();
        let Some(&first) = consumed.first() else {
            self.push_new(fid, hint, shape, names, kind)?;
            return Ok(self.bodies.last().map(|b| b.id.clone()).unwrap_or_default());
        };
        // A surface that became a solid is a part now (SolidWorks' "Try to form solid" names it a solid body).
        let solids = self
            .bodies
            .iter()
            .filter(|b| b.kind == BodyKind::Solid)
            .count();
        let b = &mut self.bodies[first];
        if kind == BodyKind::Solid && b.kind == BodyKind::Surface && b.name.starts_with("Surface ")
        {
            b.name = format!("Part {}", solids + 1);
        }
        b.shape = shape;
        b.faces = names;
        b.kind = kind;
        b.sheet = None;
        b.pre = None;
        let id = b.id.clone();
        for &i in consumed.iter().skip(1).rev() {
            self.bodies.remove(i);
        }
        Ok(id)
    }

    fn body_named(&self, id: &str) -> Option<&Body> {
        self.bodies.iter().find(|b| b.id == id)
    }

    /// Free edges of a body as refs with length and midpoint, for reports.
    pub(super) fn free_edge_report(&self, id: &str, free: &[u32]) -> Vec<Value> {
        let Some(b) = self.body_named(id) else {
            return vec![];
        };
        let names = edge_names(b);
        let descs = b.shape.edges().unwrap_or_default();
        free.iter()
            .filter_map(|&e| {
                let d = descs.get(e as usize)?;
                Some(json!({ "ref": format!("edge:{}", names.get(e as usize)?), "length_mm": round(d.length), "mid_mm": r3(d.mid) }))
            })
            .collect()
    }

    // ------------------------------------------------------------ knit

    fn knit(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let picks = self.surface_picks(p.required_refs("surfaces").map_err(perr)?)?;
        let tol = p.length("tolerance").map_err(perr)?;
        if tol <= 0.0 {
            return Err("Gap tolerance must be more than 0 mm".into());
        }
        let mut inputs = Vec::new();
        let mut names = Vec::new();
        let mut consumed = Vec::new();
        for pick in &picks {
            let (s, n) = self.pick_shape(pick, fid)?;
            inputs.push(s);
            names.push(n);
            if self.consumed(pick) {
                consumed.push(pick.body);
            }
        }
        let want_solid = p.bool("solid");
        let before: usize = inputs
            .iter()
            .map(|s| s.free_edges().map(|f| f.len()).unwrap_or(0))
            .sum();
        let k = occ(Shape::knit(&inputs, tol, want_solid))?;
        let refs: Vec<&[String]> = names.iter().map(Vec::as_slice).collect();
        let out_names = propagate(&k.op, &refs, &[], fid, "knit");
        let kind = if k.solid {
            BodyKind::Solid
        } else {
            BodyKind::Surface
        };
        let edges = k.op.shape.edges().unwrap_or_default();
        let gaps = gaps(&k.op.shape, &k.free_edges, &edges, tol);
        let id = self.put_result(
            fid,
            &consumed,
            k.op.shape.clone(),
            out_names,
            kind,
            if k.solid { "Part" } else { "Surface" },
        )?;
        let free = self.free_edge_report(&id, &k.free_edges);
        let open_length: f64 = k
            .free_edges
            .iter()
            .filter_map(|&e| edges.get(e as usize))
            .map(|d| d.length)
            .sum();
        let suggested = gaps.first().map(|g| g.0 * 1.25);
        self.feature_data.insert(
            fid.to_string(),
            json!({
                "body": id,
                "closed": k.closed,
                "solid": k.solid,
                "shells": k.shells,
                "free_edges": free,
                "open_length_mm": round(open_length),
                "gaps": gaps.iter().take(10).map(|(d, at)| json!({ "gap_mm": round(*d), "at_mm": r3(*at) })).collect::<Vec<_>>(),
                "suggested_tolerance_mm": suggested.map(round),
                "open_edges_before": before,
                "open_edges_after": k.free_edges.len(),
                "seams_stitched": before.saturating_sub(k.free_edges.len()) / 2,
                "largest_gap_mm": gaps.first().map(|g| round(g.0)).unwrap_or(0.0),
            }),
        );
        if want_solid && !k.solid {
            let mut msg = if k.closed {
                "the knit closed but its shell is not a valid solid".to_string()
            } else {
                format!(
                    "the knit is still open ({} free edge{}, {:.3} mm long), so no solid was made",
                    k.free_edges.len(),
                    if k.free_edges.len() == 1 { "" } else { "s" },
                    open_length
                )
            };
            match suggested {
                Some(s) => msg.push_str(&format!(
                    "; the largest gap is {:.4} mm: raise Gap tolerance to {:.4} mm",
                    s / 1.25,
                    s
                )),
                None if !k.closed => msg.push_str("; close the opening with Fill, then knit again"),
                None => {}
            }
            return Ok(Some(msg));
        }
        if k.shells > 1 {
            return Ok(Some(format!(
                "the surfaces knit into {} separate pieces; check that their edges meet",
                k.shells
            )));
        }
        Ok(None)
    }

    // ------------------------------------------------------------ trim

    fn trim(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let mut targets = Vec::new();
        for pick in self.surface_picks(p.required_refs("surfaces").map_err(perr)?)? {
            let b = &self.bodies[pick.body];
            if b.kind != BodyKind::Surface {
                return Err(format!(
                    "{} is a solid: Trim surface cuts surface bodies. Copy the face first with Offset surface (distance 0), or cut the solid with Split part",
                    b.name
                ));
            }
            targets.push(pick.body);
        }
        let tool_type = p.choice("tool_type");
        let keep = p.choice("keep");
        let points: Vec<[f64; 3]> = p
            .json("points")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|v| {
                        let v = v.as_array()?;
                        Some([
                            v.first()?.as_f64()?,
                            v.get(1)?.as_f64()?,
                            v.get(2)?.as_f64()?,
                        ])
                    })
                    .collect()
            })
            .unwrap_or_default();
        let big = self.through_length();
        // The tool that cuts, and (for closed curves) the solid that says inside.
        let (tool, inside): (Option<Shape>, Option<Shape>) = match tool_type {
            "surface" => {
                let picks = self.surface_picks(p.required_refs("tool").map_err(perr)?)?;
                if picks.iter().any(|t| targets.contains(&t.body)) {
                    return Err("a surface cannot trim itself: pick another surface as the tool, or use Trim with: Each other".into());
                }
                let shapes = picks
                    .iter()
                    .map(|t| self.pick_shape(t, fid).map(|x| x.0))
                    .collect::<R<Vec<_>>>()?;
                let tool = occ(Shape::compound(&shapes))?;
                let inside = occ(tool.free_edges())?
                    .is_empty()
                    .then(|| occ(Shape::knit(&shapes, 1e-6, true)))
                    .transpose()?;
                (Some(tool), inside.filter(|k| k.solid).map(|k| k.op.shape))
            }
            "plane" => {
                let fr = self.plane_frame(Self::first_ref(p, "plane")?)?;
                let face = occ(Profile::new(gc_occt::Frame::with_x(fr.origin, fr.n, fr.x))
                    .with_rect([-big, -big], [big, big])
                    .face())?;
                (Some(face), None)
            }
            "curve" => {
                let refs = p.required_refs("curves").map_err(perr)?;
                let wire = self.exact_path(refs)?;
                let dir = match p.refs("direction").first() {
                    Some(r) => self.axis(r)?.1,
                    None => self.sketch_frame_of(&refs[0]).map(|fr| fr.n).map_err(|_| {
                        "Direction is empty and the curves are not in a sketch: pick a direction (an axis, edge or face)".to_string()
                    })?,
                };
                let v = scale(dir, 2.0 * big);
                let wall = occ(occ(wire.translated(scale(dir, -big)))?.extrude(v))?.shape;
                let inside = if is_closed_wire(&wire)? {
                    let face = occ(Shape::faces_from_wires(&wire))?;
                    Some(occ(occ(face.translated(scale(dir, -big)))?.extrude(v))?.shape)
                } else {
                    None
                };
                (Some(wall), inside)
            }
            "mutual" => {
                if targets.len() < 2 {
                    return Err("Trim with each other needs at least two surfaces".into());
                }
                (None, None)
            }
            other => return Err(format!("unknown trim tool `{other}`")),
        };
        if matches!(keep, "inside" | "outside") && inside.is_none() {
            return Err("Keep inside/outside needs a closed tool (a closed sketch loop or a closed surface); use front/back or pick points".into());
        }
        if matches!(keep, "front" | "back" | "inside" | "outside") && tool_type == "mutual" {
            return Err(
                "With Trim with: Each other, choose the pieces to keep by pick points".into(),
            );
        }

        // Split every target first, so each pick point can choose the nearest piece of any of them.
        struct Cut {
            bi: usize,
            shape: Shape,
            names: Vec<String>,
            parts: Vec<Piece>,
        }
        let mut cuts: Vec<Cut> = Vec::new();
        let mut untouched = Vec::new();
        let mut kept_shapes: Vec<(usize, Shape, Vec<String>)> = Vec::new();
        for &bi in &targets {
            let tool_i = match &tool {
                Some(t) => t.clone(),
                None => {
                    let others: Vec<Shape> = targets
                        .iter()
                        .filter(|&&o| o != bi)
                        .map(|&o| self.bodies[o].shape.clone())
                        .collect();
                    occ(Shape::compound(&others))?
                }
            };
            let b = &self.bodies[bi];
            let res = occ(b.shape.split(std::slice::from_ref(&tool_i)))?;
            let names = propagate(&res, &[&b.faces, &[]], &[], fid, "trim");
            let regions = occ(res.shape.surface_regions(&tool_i, 1e-4))?;
            let parts = pieces(&res.shape, &regions)?;
            if parts.len() < 2 {
                untouched.push(b.name.clone());
                if tool_type == "mutual" {
                    kept_shapes.push((bi, b.shape.clone(), b.faces.clone()));
                }
                continue;
            }
            cuts.push(Cut {
                bi,
                shape: res.shape,
                names,
                parts,
            });
        }
        let mut chosen: Vec<Vec<bool>> = cuts.iter().map(|c| vec![false; c.parts.len()]).collect();
        if matches!(keep, "points" | "not_points") {
            for q in &points {
                let mut best = (f64::INFINITY, usize::MAX, usize::MAX);
                for (ci, c) in cuts.iter().enumerate() {
                    for (pi, part) in c.parts.iter().enumerate() {
                        for &fi in &part.faces {
                            if let Ok(d) = c.shape.face_distance_to_point(fi, *q) {
                                if d.distance < best.0 {
                                    best = (d.distance, ci, pi);
                                }
                            }
                        }
                    }
                }
                if best.1 != usize::MAX {
                    chosen[best.1][best.2] = true;
                }
            }
        }
        let mut report = Vec::new();
        let mut empty = Vec::new();
        for (ci, c) in cuts.iter().enumerate() {
            let mut kept_faces = Vec::new();
            for (i, part) in c.parts.iter().enumerate() {
                let side = match &tool {
                    Some(t) => occ(t.nearest_with_normal(part.point))?
                        .map(|n| side_of(part.point, n.point, n.normal))
                        .unwrap_or(0.0),
                    None => 0.0,
                };
                let within = inside
                    .as_ref()
                    .map(|s| occ(s.classify_point(part.point)))
                    .transpose()?;
                let keep_it = match keep {
                    "front" => side > 0.0,
                    "back" => side < 0.0,
                    "inside" => within == Some(1),
                    "outside" => within == Some(-1),
                    "points" => chosen[ci][i],
                    "not_points" => !chosen[ci][i],
                    other => return Err(format!("unknown keep option `{other}`")),
                };
                if keep_it {
                    kept_faces.extend(part.faces.iter().copied());
                }
                report.push(json!({
                    "surface": self.bodies[c.bi].id,
                    "piece": i,
                    "area_mm2": round(part.area),
                    "point_mm": r3(part.point),
                    "side": if tool.is_none() { "n/a" } else if side > 0.0 { "front" } else if side < 0.0 { "back" } else { "on" },
                    "inside": within.map(|w| w == 1),
                    "kept": keep_it,
                }));
            }
            if kept_faces.is_empty() {
                empty.push(self.bodies[c.bi].name.clone());
                continue;
            }
            let (shape, fnames) = faces_of(&c.shape, &kept_faces, &c.names, fid)?;
            let fnames = renumber(&shape, fnames, &self.bodies[c.bi].faces);
            kept_shapes.push((c.bi, shape, fnames));
        }
        // Every piece is reported before any refusal, so the dialog and agents can choose from them.
        if !empty.is_empty() {
            self.feature_data
                .insert(fid.to_string(), json!({ "pieces": report }));
            if keep == "points" && points.is_empty() {
                return Err("Keep is set to pieces at points but none are picked: tick the pieces to keep, or click them on the model (agents: pass points [[x, y, z], …], each piece's point_mm is in the report)".into());
            }
            return Err(format!(
                "no piece of {} is kept with Keep: {keep}; the report lists every piece with its side and a point (use Keep: pieces at points with those points)",
                empty.join(", ")
            ));
        }
        self.feature_data
            .insert(fid.to_string(), json!({ "pieces": report }));
        if tool_type == "mutual" {
            // SolidWorks' mutual trim leaves one knitted surface.
            let shapes: Vec<Shape> = kept_shapes.iter().map(|k| k.1.clone()).collect();
            let names: Vec<&[String]> = kept_shapes.iter().map(|k| k.2.as_slice()).collect();
            let k = occ(Shape::knit(&shapes, 1e-4, false))?;
            let out_names = propagate(&k.op, &names, &[], fid, "trim");
            let consumed: Vec<usize> = kept_shapes.iter().map(|k| k.0).collect();
            self.put_result(
                fid,
                &consumed,
                k.op.shape,
                out_names,
                BodyKind::Surface,
                "Surface",
            )?;
        } else {
            for (bi, shape, mut names) in kept_shapes {
                dedupe(&shape, &mut names);
                let b = &mut self.bodies[bi];
                b.shape = shape;
                b.faces = names;
                b.pre = None;
            }
        }
        if untouched.len() == targets.len() {
            return Err(format!("the tool does not cross {}: nothing to trim; extend the tool or the surface so they intersect", untouched.join(", ")));
        }
        if !untouched.is_empty() {
            return Ok(Some(format!(
                "the tool does not cross {}",
                untouched.join(", ")
            )));
        }
        Ok(None)
    }

    // ------------------------------------------------------------ offset

    fn offset_surface(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let d = p.length("distance").map_err(perr)?;
        let picks = self.surface_picks(p.required_refs("surfaces").map_err(perr)?)?;
        let mut shapes = Vec::new();
        let mut names = Vec::new();
        let mut limit: Option<f64> = None;
        let tol = p.length("tolerance").map_err(perr)?;
        let mut worst: f64 = 0.0;
        for pick in &picks {
            let b = &self.bodies[pick.body];
            let (mut s, mut n) = if pick.whole && b.kind == BodyKind::Surface {
                (b.shape.clone(), b.faces.clone())
            } else {
                faces_of(&b.shape, &pick.faces, &b.faces, fid)?
            };
            if s.count(TopoKind::Face) > 1 && b.kind != BodyKind::Surface {
                // Faces picked from a solid: one shell, so the offset joins along shared edges.
                let k = occ(Shape::knit(std::slice::from_ref(&s), 1e-6, false))?;
                n = propagate(&k.op, &[&n], &[], fid, "offset");
                s = k.op.shape;
            }
            let curv = occ(s.curvature())?;
            if let Some(m) = curv.max_offset(d) {
                limit = Some(limit.map_or(m, |l: f64| l.min(m)));
                if d.abs() >= m - 1e-9 {
                    return Err(self_intersects(d, m));
                }
            }
            let res = occ(s.offset_surface(d)).map_err(|e| match limit {
                Some(m) => format!("{e}: {}", self_intersects(d, m)),
                None => format!("{e}; try a smaller distance"),
            })?;
            // Measured: every result face's inner point should be |d| from the input.
            if d.abs() > 1e-9 {
                for fi in 0..res.shape.count(TopoKind::Face) as u32 {
                    let Some(q) = occ(res.shape.face(fi))?.inner_point().ok().flatten() else {
                        continue;
                    };
                    let err = (occ(s.distance_to_point(q.point))?.distance - d.abs()).abs();
                    worst = worst.max(err);
                }
            }
            let mut out = offset_names(&res, &n, fid);
            dedupe(&res.shape, &mut out);
            shapes.push(res.shape);
            names.extend(out);
        }
        let shape = if shapes.len() == 1 {
            shapes.pop().expect("one")
        } else {
            occ(Shape::compound(&shapes))?
        };
        if worst > tol {
            return Err(format!(
                "the offset is off by up to {worst:.4} mm from {:.4} mm (tolerance {tol} mm); the surface may be too curved for this distance",
                d.abs()
            ));
        }
        let id = self.put_result(fid, &[], shape, names, BodyKind::Surface, "Surface")?;
        self.feature_data.insert(
            fid.to_string(),
            json!({ "body": id, "distance_mm": round(d), "max_distance_mm": limit.map(round), "measured_error_mm": worst }),
        );
        Ok(None)
    }

    // ------------------------------------------------------------ surface fillet

    fn surface_fillet(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let r = p.length("radius").map_err(perr)?;
        if r <= 0.0 {
            return Err("Radius must be more than 0 mm".into());
        }
        let s1 = self.surface_picks(p.required_refs("side1").map_err(perr)?)?;
        let s2 = self.surface_picks(p.required_refs("side2").map_err(perr)?)?;
        let trim = p.bool("trim");
        let side_shape = |me: &Self, picks: &[Pick]| -> R<(Shape, Vec<String>)> {
            let mut shapes = Vec::new();
            let mut names = Vec::new();
            for pk in picks {
                let (s, n) = me.pick_shape(pk, fid)?;
                shapes.push(s);
                names.extend(n);
            }
            if shapes.len() == 1 {
                Ok((shapes.pop().expect("one"), names))
            } else {
                let c = occ(Shape::compound(&shapes))?;
                Ok((c, names))
            }
        };
        let (a, an) = side_shape(self, &s1)?;
        let (b, bn) = side_shape(self, &s2)?;
        // Keep the piece of each side that lies in front of the other's normal (flip: behind).
        let keep = |s: &Shape,
                    names: &[String],
                    other: &Shape,
                    flip: bool|
         -> R<(Shape, Vec<String>)> {
            let res = occ(s.split(std::slice::from_ref(other)))?;
            let fnames = propagate(&res, &[names, &[]], &[], fid, "fillet");
            let regions = occ(res.shape.surface_regions(other, 1e-4))?;
            let parts = pieces(&res.shape, &regions)?;
            if parts.len() < 2 {
                return Err("the two sides do not cross, so there is no corner to round: extend one (Extend surface) until they intersect".into());
            }
            let mut faces = Vec::new();
            for part in &parts {
                let side = occ(other.nearest_with_normal(part.point))?
                    .map(|n| side_of(part.point, n.point, n.normal))
                    .unwrap_or(0.0);
                if (side > 0.0) != flip && side != 0.0 {
                    faces.extend(part.faces.iter().copied());
                }
            }
            if faces.is_empty() {
                return Err(
                    "no part of a side lies on the chosen side of the other: flip a side".into(),
                );
            }
            let (shape, n) = faces_of(&res.shape, &faces, &fnames, fid)?;
            let n = renumber(&shape, n, names);
            Ok((shape, n))
        };
        let (ka, kan) = keep(&a, &an, &b, p.bool("flip2"))?;
        let (kb, kbn) = keep(&b, &bn, &a, p.bool("flip1"))?;
        let k = occ(Shape::knit(&[ka, kb], 1e-4, false))?;
        let knit_names = propagate(&k.op, &[&kan, &kbn], &[], fid, "fillet");
        let shell = k.op.shape.clone();
        // The edges where the two sides meet: one face from each.
        let origin: Vec<Option<usize>> = (0..shell.count(TopoKind::Face) as u32)
            .map(|fi| k.op.history.face_origins(fi).first().map(|o| o.input))
            .collect();
        let corner: Vec<u32> = occ(shell.edge_faces())?
            .iter()
            .enumerate()
            .filter(|(_, fs)| fs.len() == 2 && origin[fs[0] as usize] != origin[fs[1] as usize])
            .map(|(e, _)| e as u32)
            .collect();
        if corner.is_empty() {
            return Err(
                "the two sides do not meet along an edge after trimming; check that they cross"
                    .into(),
            );
        }
        let body_tmp = Body {
            id: String::new(),
            name: String::new(),
            shape: shell.clone(),
            faces: knit_names.clone(),
            kind: BodyKind::Surface,
            sheet: None,
            color: None,
            pre: None,
        };
        let enames = edge_names(&body_tmp);
        let res = occ(shell.fillet(&corner, r)).map_err(|e| {
            format!("{e}: the radius {r} mm may be too large for the surfaces; try a smaller one")
        })?;
        let names = propagate(&res, &[&knit_names], &[enames], fid, "fillet");
        if trim {
            let consumed: Vec<usize> = s1
                .iter()
                .chain(&s2)
                .filter(|pk| self.consumed(pk))
                .map(|pk| pk.body)
                .collect();
            let id = self.put_result(
                fid,
                &consumed,
                res.shape,
                names,
                BodyKind::Surface,
                "Surface",
            )?;
            self.feature_data.insert(
                fid.to_string(),
                json!({ "body": id, "radius_mm": round(r), "trimmed": true }),
            );
        } else {
            // Only the round: the faces the fillet generated.
            let round_faces: Vec<u32> = (0..res.shape.count(TopoKind::Face) as u32)
                .filter(|&fi| res.history.face_origins(fi).iter().all(|o| !o.from_face))
                .collect();
            let (shape, n) = faces_of(&res.shape, &round_faces, &names, fid)?;
            let id = self.put_result(fid, &[], shape, n, BodyKind::Surface, "Surface")?;
            self.feature_data.insert(
                fid.to_string(),
                json!({ "body": id, "radius_mm": round(r), "trimmed": false }),
            );
        }
        Ok(None)
    }

    // ------------------------------------------------------------ boundary and fill

    /// Boundary edges for a fill: edge refs bring their face (for tangency);
    /// sketch and curve refs bring their curves.
    fn fill_edges(&self, refs: &[String], cont: Continuity) -> R<(Vec<FillEdge>, Vec<usize>)> {
        let mut out = Vec::new();
        let mut bodies = Vec::new();
        for r in refs {
            match parse_ref(r) {
                Ref::Edge(e) => {
                    let (bi, ei) = self
                        .find_edge(e)
                        .ok_or_else(|| format!("edge `{e}` no longer exists"))?;
                    let shape = &self.bodies[bi].shape;
                    let faces = occ(shape.faces_of_edge(ei))?;
                    let face = (faces.len() == 1)
                        .then(|| occ(shape.face(faces[0])))
                        .transpose()?;
                    out.push(FillEdge {
                        edge: occ(shape.edge(ei))?,
                        face,
                        continuity: cont,
                    });
                    if !bodies.contains(&bi) {
                        bodies.push(bi);
                    }
                }
                _ => {
                    for piece in self.path_pieces(r)? {
                        for i in 0..piece.count(TopoKind::Edge) as u32 {
                            out.push(FillEdge {
                                edge: occ(piece.edge(i))?,
                                face: None,
                                continuity: Continuity::Contact,
                            });
                        }
                    }
                }
            }
        }
        Ok((out, bodies))
    }

    fn guides(&self, refs: &[String]) -> R<Vec<Shape>> {
        let mut out = Vec::new();
        for r in refs {
            out.extend(self.path_pieces(r)?);
        }
        Ok(out)
    }

    fn patch_report(
        &mut self,
        fid: &str,
        id: &str,
        patch: &FillResult,
        cont: Continuity,
    ) -> Option<String> {
        self.feature_data.insert(
            fid.to_string(),
            json!({
                "body": id,
                "deviation_mm": patch.g0,
                "tangent_deviation_deg": (cont != Continuity::Contact).then(|| round(patch.g1.to_degrees())),
                "curvature_deviation": (cont == Continuity::Curvature).then_some(patch.g2),
            }),
        );
        let size = self.through_length();
        if patch.g0 > (1e-5 * size).max(0.01) {
            return Some(format!(
                "the patch is up to {:.4} mm from its boundary; add guide curves, or use Contact continuity",
                patch.g0
            ));
        }
        if cont != Continuity::Contact && patch.g1.to_degrees() > 1.0 {
            return Some(format!(
                "tangency is off by up to {:.2}° along the boundary; add guide curves, or split the boundary into smoother edges",
                patch.g1.to_degrees()
            ));
        }
        None
    }

    fn fill(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let cont = continuity(p.choice("continuity"));
        let (mut edges, bodies) = self.fill_edges(p.required_refs("edges").map_err(perr)?, cont)?;
        // Per-edge levels over the continuity above (g0, g1, g2 in boundary order).
        let per: Vec<&str> = p
            .text("per_edge")
            .split(',')
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .collect();
        if per.len() > edges.len() {
            return Err(format!(
                "Per edge lists {} levels but the boundary has {} edges",
                per.len(),
                edges.len()
            ));
        }
        for (e, t) in edges.iter_mut().zip(&per) {
            e.continuity = match t.to_ascii_lowercase().as_str() {
                "g0" | "contact" => Continuity::Contact,
                "g1" | "tangent" => Continuity::Tangent,
                "g2" | "curvature" => Continuity::Curvature,
                other => return Err(format!("Per edge: `{other}` is not g0, g1 or g2")),
            };
            if e.continuity != Continuity::Contact && e.face.is_none() {
                return Err(format!("Per edge asks {t} of a boundary edge with no face beside it (a sketch curve): only open edges of a surface can be tangent or curvature-continuous"));
            }
        }
        let strongest = edges
            .iter()
            .filter(|e| e.face.is_some())
            .map(|e| e.continuity)
            .max_by_key(|c| *c as u8)
            .unwrap_or(Continuity::Contact);
        if cont != Continuity::Contact && per.is_empty() && edges.iter().all(|e| e.face.is_none()) {
            return Err("Tangent and curvature continuity need model edges with a face beside them (free edges of a surface); with sketch curves use Contact".into());
        }
        let cont = if per.is_empty() { cont } else { strongest };
        let guides = self.guides(p.refs("guides"))?;
        let points: Vec<[f64; 3]> = p
            .json("points")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|v| {
                        let v = v.as_array()?;
                        Some([
                            v.first()?.as_f64()?,
                            v.get(1)?.as_f64()?,
                            v.get(2)?.as_f64()?,
                        ])
                    })
                    .collect()
            })
            .unwrap_or_default();
        let patch = occ(Shape::fill_through(&edges, &guides, &points)).map_err(|e| format!("{e}; the boundary edges must form one closed loop (find_edges free: true lists a surface's open edges)"))?;
        // Measured: how close the patch comes to its guide curves and points.
        let mut guide_dev: f64 = 0.0;
        for gsh in &guides {
            for run in occ(gsh.edge_samples(0.02))? {
                for q in run {
                    guide_dev = guide_dev.max(occ(patch.shape.distance_to_point(q))?.distance);
                }
            }
        }
        for q in &points {
            guide_dev = guide_dev.max(occ(patch.shape.distance_to_point(*q))?.distance);
        }
        let patch_names = vec![format!("{fid}.patch")];
        let id = if p.bool("merge") && !bodies.is_empty() {
            let mut shapes = Vec::new();
            let mut names = Vec::new();
            let mut consumed = Vec::new();
            for &bi in &bodies {
                let b = &self.bodies[bi];
                if b.kind == BodyKind::Surface {
                    shapes.push(b.shape.clone());
                    names.push(b.faces.clone());
                    consumed.push(bi);
                }
            }
            shapes.push(patch.shape.clone());
            names.push(patch_names.clone());
            let k = occ(Shape::knit(&shapes, (patch.g0 * 2.0).max(1e-4), false))?;
            let refs: Vec<&[String]> = names.iter().map(Vec::as_slice).collect();
            let out = propagate(&k.op, &refs, &[], fid, "fill");
            self.put_result(
                fid,
                &consumed,
                k.op.shape,
                out,
                BodyKind::Surface,
                "Surface",
            )?
        } else {
            self.put_result(
                fid,
                &[],
                patch.shape.clone(),
                patch_names,
                BodyKind::Surface,
                "Surface",
            )?
        };
        let warn = self.patch_report(fid, &id, &patch, cont);
        if let Some(d) = self.feature_data.get_mut(fid) {
            if !guides.is_empty() || !points.is_empty() {
                d["guide_deviation_mm"] = json!(guide_dev);
            }
        }
        // Features made since Per edge exists refuse a patch that misses its constraints.
        if f.params.contains_key("per_edge") {
            if guide_dev > 0.05 {
                return Err(format!("the patch passes {guide_dev:.4} mm from its guide curves or points (limit 0.05 mm); add guide curves nearer them or loosen the boundary"));
            }
            if let Some(w) = warn {
                return Err(w);
            }
            return Ok(None);
        }
        Ok(warn)
    }

    fn boundary_surface(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let d1 = sections(p.required_refs("direction1").map_err(perr)?);
        let d2 = sections(p.refs("direction2"));
        let cont = continuity(p.choice("continuity"));
        if d2.is_empty() {
            // One direction: a surface through the sections in order (a loft).
            if d1.len() < 2 {
                return Err("a boundary surface needs two or more sections in direction 1 (curves of one sketch form one section), or curves in both directions".into());
            }
            let wires = d1
                .iter()
                .map(|sec| self.exact_path(sec))
                .collect::<R<Vec<_>>>()?;
            // Two sections: straight between them; ruled keeps planes and cylinders analytic (offsets and shells stay robust).
            let res = occ(Shape::loft(&wires, false, wires.len() == 2))?;
            let names = (0..res.shape.count(TopoKind::Face))
                .map(|i| format!("{fid}.surf.{i}"))
                .collect();
            let id = self.put_result(fid, &[], res.shape, names, BodyKind::Surface, "Surface")?;
            self.feature_data.insert(
                fid.to_string(),
                json!({ "body": id, "deviation_mm": 0.0, "mode": "loft", "sections": d1.len() }),
            );
            return Ok(None);
        }
        // Two directions: the outer sections bound the patch, the inner ones guide it.
        let ends = |v: &[Vec<String>]| -> (Vec<String>, Vec<String>) {
            match v.len() {
                0 => (vec![], vec![]),
                1 => (v[0].clone(), vec![]),
                n => (
                    v[0].iter().chain(&v[n - 1]).cloned().collect(),
                    v[1..n - 1].concat(),
                ),
            }
        };
        let (b1, g1) = ends(&d1);
        let (b2, g2) = ends(&d2);
        let boundary: Vec<String> = b1.into_iter().chain(b2).collect();
        // Features made since Gap tolerance exists: 2–4 boundary curves in
        // contact and no guides give an exact Coons patch, and an open loop
        // is refused with its gap.
        if f.params.contains_key("tolerance")
            && g1.is_empty()
            && g2.is_empty()
            && cont == Continuity::Contact
        {
            let tol = p.length("tolerance").map_err(perr)?;
            let mut curves = Vec::new();
            for r in &boundary {
                curves.extend(self.path_pieces(r)?);
            }
            let n: usize = curves.iter().map(|c| c.count(TopoKind::Edge)).sum();
            if (2..=4).contains(&n) {
                let c = occ(Shape::coons(&curves, tol))?;
                let Some(face) = c.face else {
                    let name = |i: usize| {
                        boundary
                            .get(i)
                            .cloned()
                            .unwrap_or_else(|| format!("curve {}", i + 1))
                    };
                    return Err(format!(
                        "the boundary is open: a {:.3} mm gap between the end of {} and the start of {}, at ({:.3}, {:.3}, {:.3}); close it, or raise Gap tolerance above {:.3} mm",
                        c.gap,
                        name(c.gap_from),
                        name(c.gap_to),
                        c.gap_at[0],
                        c.gap_at[1],
                        c.gap_at[2],
                        c.gap
                    ));
                };
                let id = self.put_result(
                    fid,
                    &[],
                    face,
                    vec![format!("{fid}.surf.0")],
                    BodyKind::Surface,
                    "Surface",
                )?;
                self.feature_data.insert(
                    fid.to_string(),
                    json!({ "body": id, "mode": "coons", "area_mm2": round(c.area), "corner_gap_mm": c.gap, "deviation_mm": 0.0 }),
                );
                return Ok(None);
            }
        }
        let (edges, _) = self.fill_edges(&boundary, cont)?;
        let guides = self.guides(&g1.into_iter().chain(g2).collect::<Vec<_>>())?;
        let patch = occ(Shape::fill(&edges, &guides)).map_err(|e| format!("{e}; the first and last sections of each direction must meet end to end in a closed loop"))?;
        let id = self.put_result(
            fid,
            &[],
            patch.shape.clone(),
            vec![format!("{fid}.surf.0")],
            BodyKind::Surface,
            "Surface",
        )?;
        Ok(self.patch_report(fid, &id, &patch, cont))
    }

    // ------------------------------------------------------------ extend

    fn extend_surface(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        // Up to a surface: extend well past it, then cut the extension where it crosses.
        let target = if p.choice("end") == "surface" {
            let picks = self.surface_picks(p.required_refs("target").map_err(perr)?)?;
            let shapes = picks
                .iter()
                .map(|t| self.pick_shape(t, fid).map(|x| x.0))
                .collect::<R<Vec<_>>>()?;
            Some(occ(Shape::compound(&shapes))?)
        } else {
            None
        };
        let d = if target.is_some() {
            2.0 * self.through_length()
        } else {
            p.length("distance").map_err(perr)?
        };
        if d <= 0.0 {
            return Err("Distance must be more than 0 mm".into());
        }
        let cont = if p.choice("shape") == "linear" {
            Continuity::Tangent
        } else {
            Continuity::Curvature
        };
        // (body, a point on the edge) per pick: the edge is found again after earlier extensions moved its ends.
        let mut todo: Vec<(String, [f64; 3])> = Vec::new();
        for r in p.required_refs("edges").map_err(perr)? {
            let Ref::Edge(e) = parse_ref(r) else {
                return Err(format!(
                    "`{r}` is not an edge: pick free edges of a surface (find_edges free: true)"
                ));
            };
            let (bi, ei) = self
                .find_edge(e)
                .ok_or_else(|| format!("edge `{e}` no longer exists"))?;
            let b = &self.bodies[bi];
            if b.kind != BodyKind::Surface {
                return Err(format!(
                    "{} is a solid: Extend surface grows surface bodies",
                    b.name
                ));
            }
            if !occ(b.shape.free_edges())?.contains(&ei) {
                return Err(format!("`{r}` is shared by two faces: only open edges of a surface can be extended (find_edges free: true lists them)"));
            }
            todo.push((b.id.clone(), occ(b.shape.edges())?[ei as usize].mid));
        }
        for (id, at) in todo {
            let bi = self.body_index(&id).ok_or("the surface no longer exists")?;
            let b = &self.bodies[bi];
            let mut best = (f64::INFINITY, 0);
            for e in occ(b.shape.free_edges())? {
                let d = occ(b.shape.edge_distance_to_point(e, at))?.distance;
                if d < best.0 {
                    best = (d, e);
                }
            }
            let ei = best.1;
            let fi = occ(b.shape.faces_of_edge(ei))?[0];
            let face = occ(b.shape.face(fi))?;
            let mut grown = occ(face.extend_face(&occ(b.shape.edge(ei))?, d, cont))?;
            if let Some(t) = &target {
                // Keep the piece that holds the original face.
                let keep_at = occ(face.inner_point())?
                    .map(|n| n.point)
                    .ok_or("the surface is too thin to extend")?;
                let res = occ(grown.split(std::slice::from_ref(t)))?;
                let regions = occ(res.shape.surface_regions(t, 1e-4))?;
                let parts = pieces(&res.shape, &regions)?;
                if parts.len() < 2 {
                    return Err(format!("extending {} does not reach the target surface within {:.0} mm; extend the target or pick another edge", b.name, d));
                }
                let mut best = (f64::INFINITY, 0usize);
                for (i, part) in parts.iter().enumerate() {
                    for &fi2 in &part.faces {
                        let dd = occ(res.shape.face_distance_to_point(fi2, keep_at))?.distance;
                        if dd < best.0 {
                            best = (dd, i);
                        }
                    }
                }
                let kept = &parts[best.1].faces;
                grown = if kept.len() == 1 {
                    occ(res.shape.face(kept[0]))?
                } else {
                    occ(Shape::knit(
                        &kept
                            .iter()
                            .map(|&k| occ(res.shape.face(k)))
                            .collect::<R<Vec<_>>>()?,
                        1e-4,
                        false,
                    ))?
                    .op
                    .shape
                };
            }
            let n = b.shape.count(TopoKind::Face) as u32;
            let (shape, names) = if n == 1 {
                (grown, b.faces.clone())
            } else {
                let mut shapes = vec![grown];
                let mut names = vec![vec![b.faces[fi as usize].clone()]];
                for g in (0..n).filter(|&g| g != fi) {
                    shapes.push(occ(b.shape.face(g))?);
                    names.push(vec![b.faces[g as usize].clone()]);
                }
                let k = occ(Shape::knit(&shapes, 1e-4, false))?;
                let refs: Vec<&[String]> = names.iter().map(Vec::as_slice).collect();
                (
                    k.op.shape.clone(),
                    propagate(&k.op, &refs, &[], fid, "extend"),
                )
            };
            self.put_result(fid, &[bi], shape, names, BodyKind::Surface, "Surface")?;
        }
        self.feature_data.insert(
            fid.to_string(),
            if target.is_some() {
                json!({ "end": "surface" })
            } else {
                json!({ "distance_mm": round(d) })
            },
        );
        Ok(None)
    }
}

fn self_intersects(d: f64, m: f64) -> String {
    format!(
        "offsetting {:.4} mm self-intersects: the surface curves with a radius of {:.4} mm on that side. Use a distance under {:.4} mm, or offset the other way (a {} distance)",
        d.abs(),
        m,
        m,
        if d > 0.0 { "negative" } else { "positive" }
    )
}

/// Offset faces are new faces: `<feature>.offset.<source face>`.
fn offset_names(res: &OpResult, names: &[String], fid: &str) -> Vec<String> {
    (0..res.shape.count(TopoKind::Face) as u32)
        .map(|f| {
            res.history
                .face_origins(f)
                .iter()
                .find(|o| o.from_face)
                .and_then(|o| names.get(o.index as usize))
                .map(|n| format!("{fid}.offset.{n}"))
                .unwrap_or_else(|| format!("{fid}.offset.f{f}"))
        })
        .collect()
}

/// Pairs of free edges a little apart: the gaps a larger tolerance would
/// close (largest first, with where they are).
fn gaps(
    shape: &Shape,
    free: &[u32],
    edges: &[gc_occt::EdgeDescriptor],
    tol: f64,
) -> Vec<(f64, [f64; 3])> {
    let mut out = Vec::new();
    if free.len() > 80 {
        return out;
    }
    let shapes: Vec<Option<Shape>> = free.iter().map(|&e| shape.edge(e).ok()).collect();
    for i in 0..free.len() {
        for j in i + 1..free.len() {
            let (Some(a), Some(b)) = (&shapes[i], &shapes[j]) else {
                continue;
            };
            let (la, lb) = (
                edges[free[i] as usize].length,
                edges[free[j] as usize].length,
            );
            // Two edges that run side by side: their midpoints are close, not just an end.
            let Ok(d) = a.distance_to_point(edges[free[j] as usize].mid) else {
                continue;
            };
            let Ok(d2) = b.distance_to_point(edges[free[i] as usize].mid) else {
                continue;
            };
            let gap = d.distance.max(d2.distance);
            if gap > tol && gap < 0.1 * la.min(lb) {
                out.push((gap, edges[free[i] as usize].mid));
            }
        }
    }
    out.sort_by(|a, b| b.0.total_cmp(&a.0));
    out
}

/// True when the wire's free ends meet (a closed loop).
fn is_closed_wire(w: &Shape) -> R<bool> {
    let e = occ(w.edges())?;
    if e.len() == 1 {
        return Ok(e[0].closed);
    }
    // Every vertex of a closed chain is shared by two edges.
    Ok(occ(w.vertices())?.len() == e.len())
}
