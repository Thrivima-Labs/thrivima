//! Surfacing features on top of R7-A: Match surface, Blend surface, Fair
//! surface, Unstitch, Untrim surface and Reverse normal.
//!
//! Match and blend promise a continuity (G0/G1/G2). After building they
//! sew the new surface to its neighbour and measure the seam with the
//! edge-continuity analysis; a seam that misses the promise is an error that
//! names the pair and the measured residual, never a quiet success. The
//! limits: position within the feature's tolerance, tangent within
//! [`ANGLE_LIMIT_DEG`], curvature within [`CURVATURE_LIMIT`].

use super::surfaces::{continuity, r3, round, Pick};
use super::{dedupe, occ, perr, propagate, Body, BodyKind, Params, Regen, R};
use crate::params::{parse_ref, Ref};
use gc_core::Feature;
use gc_occt::surfaces::Continuity;
use gc_occt::surfacing::{seam_continuity, SeamReport};
use gc_occt::{Shape, TopoKind};
use serde_json::{json, Value};

/// Largest angle between the normals across a G1 or G2 seam (degrees).
pub(super) const ANGLE_LIMIT_DEG: f64 = 0.1;
/// Largest |k₂/k₁ − 1| across a G2 seam.
pub(super) const CURVATURE_LIMIT: f64 = 0.05;
/// Samples per seam edge for the measurement.
const SEAM_SAMPLES: u32 = 48;

/// Feature kinds this module builds.
pub(super) fn handles(kind: &str) -> bool {
    matches!(
        kind,
        "match_surface"
            | "blend_surface"
            | "fair_surface"
            | "unstitch"
            | "untrim"
            | "reverse_normal"
    )
}

fn g(c: Continuity) -> &'static str {
    match c {
        Continuity::Contact => "G0",
        Continuity::Tangent => "G1",
        Continuity::Curvature => "G2",
    }
}

/// The seam's measured numbers for a report.
pub(super) fn seam_json(r: &SeamReport) -> Value {
    let finite = |x: f64| {
        if x.is_finite() {
            json!(round(x))
        } else {
            Value::Null
        }
    };
    json!({
        "samples": r.samples,
        "gap_mm": r.max_gap,
        "tangent_deg": round(r.max_angle_deg),
        "curvature_ratio_min": finite(r.curvature_ratio_min),
        "curvature_ratio_max": finite(r.curvature_ratio_max),
        "curvature_deviation_pct": finite(100.0 * r.curvature_deviation),
        "worst_at_mm": r3(r.worst_at),
        "k_per_mm": [r.worst_k[0], r.worst_k[1]],
    })
}

/// Why a seam misses `c`, in numbers; `None` when it meets it.
pub(super) fn seam_failure(r: &SeamReport, c: Continuity, gap: f64) -> Option<String> {
    if r.meets(c, gap, ANGLE_LIMIT_DEG, CURVATURE_LIMIT) {
        return None;
    }
    let mut why = Vec::new();
    if r.max_gap > gap {
        why.push(format!(
            "the edges are up to {:.4} mm apart (tolerance {gap} mm)",
            r.max_gap
        ));
    }
    if c != Continuity::Contact && r.max_angle_deg >= ANGLE_LIMIT_DEG {
        why.push(format!(
            "the tangents differ by up to {:.3}° (limit {ANGLE_LIMIT_DEG}°)",
            r.max_angle_deg
        ));
    }
    if c == Continuity::Curvature && r.curvature_deviation > CURVATURE_LIMIT {
        let [ka, kb] = r.worst_k;
        why.push(format!(
            "the curvature across the seam is {} on one side and {} on the other at ({:.2}, {:.2}, {:.2}), {} (limit {:.0} %)",
            radius(ka),
            radius(kb),
            r.worst_at[0],
            r.worst_at[1],
            r.worst_at[2],
            if r.curvature_deviation.is_finite() {
                format!("{:.1} % apart", 100.0 * r.curvature_deviation)
            } else {
                "one side flat".to_string()
            },
            100.0 * CURVATURE_LIMIT
        ));
    }
    Some(why.join("; "))
}

fn radius(k: f64) -> String {
    if k.abs() < 1e-5 {
        "flat".into()
    } else {
        format!("R {:.2} mm", 1.0 / k.abs())
    }
}

/// An edge ref: body, edge index, the edge and its one face (a free edge).
struct FreeEdge {
    body: usize,
    edge: Shape,
    face_index: u32,
    face: Shape,
}

impl Regen {
    pub(super) fn surfacing_feature(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        match f.kind.as_str() {
            "match_surface" => self.match_surface(f, p),
            "blend_surface" => self.blend_surface(f, p),
            "fair_surface" => self.fair_surface(f, p),
            "unstitch" => self.unstitch(f, p),
            "untrim" => self.untrim(f, p),
            "reverse_normal" => self.reverse_normal(f, p),
            other => Err(format!("unknown feature type `{other}`")),
        }
    }

    fn free_edge(&self, r: &str, what: &str) -> R<FreeEdge> {
        let Ref::Edge(e) = parse_ref(r) else {
            return Err(format!("{what} `{r}` is not an edge: pick an open edge of a surface (find_edges free: true)"));
        };
        let (bi, ei) = self
            .find_edge(e)
            .ok_or_else(|| format!("{what} `{e}` no longer exists"))?;
        let shape = &self.bodies[bi].shape;
        let faces = occ(shape.faces_of_edge(ei))?;
        if faces.len() != 1 {
            return Err(format!(
                "{what} `{e}` is shared by {} faces: pick an open edge of a surface (find_edges free: true lists them)",
                faces.len()
            ));
        }
        Ok(FreeEdge {
            body: bi,
            edge: occ(shape.edge(ei))?,
            face_index: faces[0],
            face: occ(shape.face(faces[0]))?,
        })
    }

    fn face_name(&self, body: usize, face: u32) -> String {
        let b = &self.bodies[body];
        let n = b.faces.get(face as usize).cloned().unwrap_or_default();
        format!("{} (face:{n})", b.name)
    }

    /// Put `new_face` in place of face `fi` of surface body `bi`, re-knitting
    /// the body's other faces around it.
    fn replace_surface_face(
        &mut self,
        fid: &str,
        bi: usize,
        fi: u32,
        new_face: Shape,
        tag: &str,
    ) -> R<String> {
        let b = &self.bodies[bi];
        let n = b.shape.count(TopoKind::Face) as u32;
        let (shape, names) = if n == 1 {
            (new_face, b.faces.clone())
        } else {
            let mut shapes = vec![new_face];
            let mut names = vec![vec![b.faces[fi as usize].clone()]];
            for g in (0..n).filter(|&g| g != fi) {
                shapes.push(occ(b.shape.face(g))?);
                names.push(vec![b.faces[g as usize].clone()]);
            }
            let k = occ(Shape::knit(&shapes, 1e-4, false))?;
            let refs: Vec<&[String]> = names.iter().map(Vec::as_slice).collect();
            (k.op.shape.clone(), propagate(&k.op, &refs, &[], fid, tag))
        };
        self.put_result(fid, &[bi], shape, names, BodyKind::Surface, "Surface")
    }

    // ------------------------------------------------------------ match

    fn match_surface(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let c = continuity(p.choice("continuity"));
        let tol = p.length("tolerance").map_err(perr)?;
        if tol <= 0.0 {
            return Err("Tolerance must be more than 0 mm".into());
        }
        let edge_ref = p.required_refs("edge").map_err(perr)?[0].clone();
        let target_ref = p.required_refs("target").map_err(perr)?[0].clone();
        let mv = self.free_edge(&edge_ref, "Edge to move")?;
        let tg = self.free_edge(&target_ref, "Edge to meet")?;
        if mv.body == tg.body && mv.face_index == tg.face_index {
            return Err("the edge to move and the edge to meet are on the same face: pick an edge of another surface to meet".into());
        }
        if self.bodies[mv.body].kind != BodyKind::Surface {
            return Err(format!(
                "{} is a solid: Match surface reshapes surface bodies (copy the face with Offset surface 0 first)",
                self.bodies[mv.body].name
            ));
        }
        let pair = format!(
            "{} → {}",
            self.face_name(mv.body, mv.face_index),
            self.face_name(tg.body, tg.face_index)
        );
        let m = occ(mv.face.match_to(&mv.edge, &tg.edge, &tg.face, c, 0))
            .map_err(|e| format!("{} match of {pair} is not possible: {e}", g(c)))?;
        let seam = occ(seam_continuity(
            &tg.face,
            &m.face,
            tol.max(1e-4),
            SEAM_SAMPLES,
        ))
        .map_err(|e| format!("{} match of {pair}: {e}", g(c)))?;
        let report = json!({
            "continuity": g(c),
            "pair": pair,
            "seam": seam_json(&seam),
            "moved_mm": round(m.moved),
            "stations": m.stations,
            "limits": { "gap_mm": tol, "tangent_deg": ANGLE_LIMIT_DEG, "curvature_pct": 100.0 * CURVATURE_LIMIT },
        });
        self.feature_data.insert(fid.to_string(), report.clone());
        if let Some(why) = seam_failure(&seam, c, tol) {
            return Err(format!("{} not achieved for {pair}: {why}", g(c)));
        }
        let id = self.replace_surface_face(fid, mv.body, mv.face_index, m.face, "match")?;
        let mut report = report;
        report["body"] = json!(id);
        self.feature_data.insert(fid.to_string(), report);
        Ok(None)
    }

    // ------------------------------------------------------------ blend

    fn blend_surface(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let c = continuity(p.choice("continuity"));
        let e1 = p.required_refs("edge1").map_err(perr)?[0].clone();
        let e2 = p.required_refs("edge2").map_err(perr)?[0].clone();
        let a = self.free_edge(&e1, "First edge")?;
        let b = self.free_edge(&e2, "Second edge")?;
        let t1 = p.scalar("tension1").map_err(perr)?;
        let t2 = p.scalar("tension2").map_err(perr)?;
        if t1 <= 0.0 || t2 <= 0.0 {
            return Err("Tension must be more than 0 (1 is the gap's length)".into());
        }
        let pair = format!(
            "{} and {}",
            self.face_name(a.body, a.face_index),
            self.face_name(b.body, b.face_index)
        );
        let face = occ(Shape::blend_surface(
            &a.edge,
            &a.face,
            &b.edge,
            &b.face,
            c,
            [t1, t2],
            0,
        ))
        .map_err(|e| format!("{} blend between {pair} is not possible: {e}", g(c)))?;
        let sa = occ(seam_continuity(&a.face, &face, 1e-4, SEAM_SAMPLES))?;
        let sb = occ(seam_continuity(&b.face, &face, 1e-4, SEAM_SAMPLES))?;
        let mut report = json!({
            "continuity": g(c),
            "pair": pair,
            "seam1": seam_json(&sa),
            "seam2": seam_json(&sb),
            "area_mm2": round(occ(face.area())?),
            "limits": { "gap_mm": 1e-3, "tangent_deg": ANGLE_LIMIT_DEG, "curvature_pct": 100.0 * CURVATURE_LIMIT },
        });
        self.feature_data.insert(fid.to_string(), report.clone());
        for (s, side) in [
            (&sa, self.face_name(a.body, a.face_index)),
            (&sb, self.face_name(b.body, b.face_index)),
        ] {
            if let Some(why) = seam_failure(s, c, 1e-3) {
                return Err(format!("{} blend not achieved against {side}: {why}", g(c)));
            }
        }
        let name = vec![format!("{fid}.blend")];
        let id = if p.bool("knit") {
            // One surface: both sides (when they are surface bodies) and the blend.
            let mut shapes = Vec::new();
            let mut names: Vec<Vec<String>> = Vec::new();
            let mut consumed = Vec::new();
            for bi in [a.body, b.body] {
                if consumed.contains(&bi) || self.bodies[bi].kind != BodyKind::Surface {
                    continue;
                }
                shapes.push(self.bodies[bi].shape.clone());
                names.push(self.bodies[bi].faces.clone());
                consumed.push(bi);
            }
            shapes.push(face);
            names.push(name);
            let k = occ(Shape::knit(&shapes, 1e-3, false))?;
            let refs: Vec<&[String]> = names.iter().map(Vec::as_slice).collect();
            let out = propagate(&k.op, &refs, &[], fid, "blend");
            self.put_result(
                fid,
                &consumed,
                k.op.shape,
                out,
                BodyKind::Surface,
                "Surface",
            )?
        } else {
            self.put_result(fid, &[], face, name, BodyKind::Surface, "Surface")?
        };
        report["body"] = json!(id);
        self.feature_data.insert(fid.to_string(), report);
        Ok(None)
    }

    // ------------------------------------------------------------ fair

    fn fair_surface(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let budget = p.length("max_deviation").map_err(perr)?;
        if budget <= 0.0 {
            return Err("Maximum deviation must be more than 0 mm".into());
        }
        let keep = if p.choice("keep") == "tangent" { 2 } else { 1 };
        let picks = self.surface_picks(p.required_refs("surfaces").map_err(perr)?)?;
        let mut faces = Vec::new();
        for pick in &picks {
            let b = &self.bodies[pick.body];
            if b.kind != BodyKind::Surface {
                return Err(format!("{} is a solid: Fair surface smooths surface bodies (copy the face with Offset surface 0 first)", b.name));
            }
            let id = b.id.clone();
            for &fi in &pick.faces {
                faces.push((id.clone(), fi));
            }
        }
        let mut rows = Vec::new();
        for (id, fi) in faces {
            let bi = self.body_index(&id).ok_or("the surface no longer exists")?;
            let face = occ(self.bodies[bi].shape.face(fi))?;
            let label = self.face_name(bi, fi);
            let fr = occ(face.fair(budget, keep)).map_err(|e| format!("{label}: {e}"))?;
            if fr.max_deviation > budget * (1.0 + 1e-6) {
                return Err(format!(
                    "{label}: fairing moved the surface {:.4} mm, over the {budget} mm budget",
                    fr.max_deviation
                ));
            }
            rows.push(json!({
                "face": label,
                "peak_curvature_before": fr.peak_before,
                "peak_curvature_after": fr.peak_after,
                "peak_reduction_pct": round(100.0 * fr.peak_reduction()),
                "max_deviation_mm": round(fr.max_deviation),
                "avg_deviation_mm": round(fr.avg_deviation),
                "steps": fr.iterations,
            }));
            self.replace_surface_face(fid, bi, fi, fr.face, "fair")?;
        }
        self.feature_data.insert(
            fid.to_string(),
            json!({ "budget_mm": budget, "faces": rows }),
        );
        Ok(None)
    }

    // ------------------------------------------------------------ unstitch, untrim, reverse

    fn unstitch(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let picks = self.surface_picks(p.required_refs("surfaces").map_err(perr)?)?;
        let mut made = Vec::new();
        // Highest body index first, so removing one does not shift the others.
        let mut picks: Vec<Pick> = picks;
        picks.sort_by_key(|p| std::cmp::Reverse(p.body));
        for pick in &picks {
            let b = &self.bodies[pick.body];
            if b.kind != BodyKind::Surface {
                return Err(format!(
                    "{} is a solid: Unstitch splits surface bodies into faces",
                    b.name
                ));
            }
            if !pick.whole {
                return Err(format!(
                    "pick the whole surface (body:{}) to unstitch",
                    b.id
                ));
            }
            let (id, name) = (b.id.clone(), b.name.clone());
            let n = b.shape.count(TopoKind::Face) as u32;
            let mut pieces = Vec::new();
            for fi in 0..n {
                // A copy, so the pieces share no edges.
                let face = occ(occ(b.shape.face(fi))?.offset_surface(0.0))?.shape;
                pieces.push((face, b.faces[fi as usize].clone()));
            }
            let mut it = pieces.into_iter();
            let (first, first_name) = it.next().ok_or("the surface has no faces")?;
            let b = &mut self.bodies[pick.body];
            b.shape = first;
            b.faces = vec![first_name];
            b.pre = None;
            let mut ids = vec![id.clone()];
            for (k, (face, fname)) in it.enumerate() {
                let nid = format!("{fid}.{}", k + 1);
                self.bodies.push(Body {
                    id: nid.clone(),
                    name: format!("{name} ({})", k + 2),
                    shape: face,
                    faces: vec![fname],
                    kind: BodyKind::Surface,
                    sheet: None,
                    color: None,
                    pre: None,
                });
                ids.push(nid);
            }
            made.push(json!({ "from": id, "faces": n, "bodies": ids }));
        }
        self.feature_data
            .insert(fid.to_string(), json!({ "unstitched": made }));
        Ok(None)
    }

    fn untrim(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let natural = p.choice("mode") == "natural";
        let picks = self.surface_picks(p.required_refs("surfaces").map_err(perr)?)?;
        let mut todo = Vec::new();
        for pick in &picks {
            let b = &self.bodies[pick.body];
            if b.kind != BodyKind::Surface {
                return Err(format!(
                    "{} is a solid: Untrim works on surface bodies",
                    b.name
                ));
            }
            for &fi in &pick.faces {
                todo.push((b.id.clone(), fi));
            }
        }
        let mut rows = Vec::new();
        for (id, fi) in todo {
            let bi = self.body_index(&id).ok_or("the surface no longer exists")?;
            let face = occ(self.bodies[bi].shape.face(fi))?;
            let before = occ(face.area())?;
            let out = occ(face.untrim(natural))?;
            let after = occ(out.area())?;
            rows.push(json!({ "face": self.face_name(bi, fi), "area_before_mm2": round(before), "area_after_mm2": round(after) }));
            self.replace_surface_face(fid, bi, fi, out, "untrim")?;
        }
        self.feature_data.insert(
            fid.to_string(),
            json!({ "mode": if natural { "natural" } else { "holes" }, "faces": rows }),
        );
        Ok(None)
    }

    fn reverse_normal(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let picks = self.surface_picks(p.required_refs("surfaces").map_err(perr)?)?;
        let mut count = 0;
        for pick in &picks {
            let b = &self.bodies[pick.body];
            if b.kind != BodyKind::Surface {
                return Err(format!(
                    "{} is a solid: its faces always face outwards; Reverse normal turns surface bodies",
                    b.name
                ));
            }
            let shape = if pick.whole {
                occ(b.shape.reversed())?
            } else {
                occ(b.shape.reverse_faces(&pick.faces))?
            };
            count += pick.faces.len();
            let mut names = b.faces.clone();
            dedupe(&shape, &mut names);
            let b = &mut self.bodies[pick.body];
            b.shape = shape;
            b.faces = names;
            b.pre = None;
        }
        self.feature_data
            .insert(fid.to_string(), json!({ "faces_reversed": count }));
        Ok(None)
    }
}
