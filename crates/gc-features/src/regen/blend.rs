//! Fillet and Chamfer: edge blends. A fillet is a constant radius (with
//! "skip edges that fail") or a radius that varies along each edge; a chamfer
//! is one equal distance, two distances, or a distance and an angle.
//!
//! The defaults (constant radius, equal distance) call exactly the kernel
//! operations they always did, so saved documents rebuild unchanged.

use super::{diagnostics, edge_names, occ, perr, propagate, Params, Regen, R};
use crate::params::{parse_ref, Ref};
use gc_core::Feature;
use gc_occt::{ChamferSize, OpResult, Shape};
use std::collections::BTreeMap;

/// How a fillet is sized.
enum FilletSize {
    Constant(f64),
    /// (position 0..1 along each contour, radius), rising from 0 to 1.
    Variable(Vec<(f64, f64)>),
}

impl FilletSize {
    fn largest(&self) -> f64 {
        match self {
            Self::Constant(r) => *r,
            Self::Variable(law) => law.iter().map(|x| x.1).fold(0.0, f64::max),
        }
    }
    fn build(&self, s: &Shape, edges: &[u32]) -> gc_occt::Result<OpResult> {
        match self {
            Self::Constant(r) => s.fillet(edges, *r),
            Self::Variable(law) => s.fillet_law(edges, law),
        }
    }
}

fn fillet_size(p: &Params<'_>) -> R<FilletSize> {
    let r = p.length("radius").map_err(perr)?;
    if p.choice("type") != "variable" {
        return Ok(FilletSize::Constant(r));
    }
    let r2 = p.length("radius2").map_err(perr)?;
    let mut law = vec![(0.0, r)];
    law.extend(radius_points(p, "radii")?);
    law.push((1.0, r2));
    if p.bool("flip") {
        law = law.into_iter().rev().map(|(t, r)| (1.0 - t, r)).collect();
    }
    Ok(FilletSize::Variable(law))
}

/// "0.25: 3 mm; 0.5 = 4 mm": radii at positions strictly between 0 (the
/// start) and 1 (the end), sorted. Entries split at `;`, or at commas
/// outside brackets; position and radius at the first `:` or `=`.
fn radius_points(p: &Params<'_>, key: &str) -> R<Vec<(f64, f64)>> {
    let text = p.text(key).trim();
    if text.is_empty() {
        return Ok(vec![]);
    }
    let mut entries = Vec::new();
    let (mut depth, mut start) = (0i32, 0usize);
    for (i, c) in text.char_indices() {
        match c {
            '(' | '[' => depth += 1,
            ')' | ']' => depth -= 1,
            ';' | ',' if depth == 0 => {
                entries.push(&text[start..i]);
                start = i + 1;
            }
            _ => {}
        }
    }
    entries.push(&text[start..]);
    let bad = |e: &str, why: &str| {
        format!("Radii along edge: `{}` {why} (write position: radius, e.g. 0.5: 4 mm; positions between 0 and 1)", e.trim())
    };
    let mut out: Vec<(f64, f64)> = Vec::new();
    for e in entries.into_iter().filter(|e| !e.trim().is_empty()) {
        let Some(at) = e.find([':', '=']) else {
            return Err(bad(e, "has no position"));
        };
        let t = p.vars.eval(&e[..at]).map_err(|x| bad(e, &x.to_string()))?;
        let r = p
            .vars
            .eval(&e[at + 1..])
            .map_err(|x| bad(e, &x.to_string()))?;
        if !t.dim.is_scalar() || !(t.value > 0.0 && t.value < 1.0) {
            return Err(bad(e, "needs a position between 0 and 1"));
        }
        if !(r.dim.is_scalar() || r.dim == gc_core::units::Dim::LENGTH)
            || r.value.is_nan()
            || r.value <= 0.0
        {
            return Err(bad(e, "needs a radius above 0"));
        }
        out.push((t.value, r.value));
    }
    out.sort_by(|a, b| a.0.total_cmp(&b.0));
    if out.windows(2).any(|w| (w[1].0 - w[0].0).abs() < 1e-9) {
        return Err("Radii along edge: two radii at the same position".into());
    }
    Ok(out)
}

fn chamfer_size(p: &Params<'_>) -> R<Option<ChamferSize>> {
    Ok(match p.choice("type") {
        "two" => Some(ChamferSize::TwoDistances(
            p.length("distance2").map_err(perr)?,
        )),
        "angle" => Some(ChamferSize::DistanceAngle(
            p.angle("angle").map_err(perr)?.to_radians(),
        )),
        _ => None,
    })
}

impl Regen {
    pub(super) fn edge_blend(
        &mut self,
        fid: &str,
        f: &Feature,
        p: &Params<'_>,
    ) -> R<Option<String>> {
        let fillet = f.kind == "fillet";
        let (size, sized) = if fillet {
            (Some(fillet_size(p)?), None)
        } else {
            (None, chamfer_size(p)?)
        };
        let distance = if fillet {
            0.0
        } else {
            p.length("distance").map_err(perr)?
        };
        // Per body: (edge, the picked face it came from). A chamfer measures its
        // first distance on that face.
        let mut by_body: BTreeMap<usize, Vec<(u32, Option<u32>)>> = BTreeMap::new();
        for r in p.required_refs("edges").map_err(perr)? {
            match parse_ref(r) {
                Ref::Edge(e) => {
                    let (bi, ei) = self
                        .find_edge(e)
                        .ok_or_else(|| format!("edge `{e}` no longer exists — reselect it"))?;
                    by_body.entry(bi).or_default().push((ei, None));
                }
                Ref::Face(face) => {
                    // A face selects all of its edges.
                    let (bi, fi) = self.find_face(face).ok_or("face no longer exists")?;
                    let edges = occ(self.bodies[bi].shape.edges_of_face(fi))?;
                    by_body
                        .entry(bi)
                        .or_default()
                        .extend(edges.into_iter().map(|e| (e, Some(fi))));
                }
                _ => {}
            }
        }
        let skip = fillet && p.bool("skip_failing");
        let mut warnings = Vec::new();
        let mut data = serde_json::Map::new();
        let mut skipped_data: Vec<serde_json::Value> = Vec::new();
        let mut ends: Vec<serde_json::Value> = Vec::new();
        for (bi, mut picked) in by_body {
            // Sorted and deduplicated as before; an edge picked directly wins over a face's.
            picked.sort_by_key(|&(e, f)| (e, f.is_some()));
            picked.dedup_by_key(|x| x.0);
            let edges: Vec<u32> = picked.iter().map(|x| x.0).collect();
            let sides: Vec<Option<u32>> = picked.iter().map(|x| x.1).collect();
            let enames = edge_names(&self.bodies[bi]);
            let b = &self.bodies[bi];
            let res = if let Some(size) = &size {
                let variable = matches!(size, FilletSize::Variable(_));
                let r = size.largest();
                // Judged at its largest radius, a variable fillet's failure reads like a constant one's.
                let lead = if variable {
                    format!("Variable fillet (judged at its largest radius, {r} mm): ")
                } else {
                    String::new()
                };
                if variable {
                    if let Ok(pts) = b.shape.fillet_law_ends(&edges) {
                        // Where `radius` (start) and `radius2` (end) sit, after flip.
                        let flip = p.bool("flip");
                        ends.extend(pts.into_iter().map(|(a, z)| {
                            let (s, e) = if flip { (z, a) } else { (a, z) };
                            serde_json::json!({ "start": s, "end": e })
                        }));
                    }
                }
                let build = |e: &[u32]| size.build(&b.shape, e);
                let cached = skip
                    .then(|| diagnostics::fillet_skip_cached(b, &edges, r, !variable, &build))
                    .flatten();
                if let Some((res, skipped, maxes)) = cached {
                    if !skipped.is_empty() {
                        warnings.push(diagnostics::skipped_warning_text(
                            b,
                            &skipped,
                            &maxes,
                            edges.len(),
                            r,
                        ));
                        for &e in &skipped {
                            let m = maxes.iter().find(|(x, _)| *x == e).and_then(|(_, m)| *m);
                            skipped_data.push(serde_json::json!({
                                "edge": format!("edge:{}", enames.get(e as usize).cloned().unwrap_or_default()),
                                "max_radius_mm": m,
                            }));
                        }
                    }
                    res
                } else {
                    match size.build(&b.shape, &edges) {
                        Ok(res) => res,
                        Err(e) if skip => {
                            let (res, skipped, maxes) =
                                diagnostics::fillet_skipping(b, &edges, r, !variable, e, &build)
                                    .map_err(|e| format!("{lead}{e}"))?;
                            if !skipped.is_empty() {
                                warnings.push(diagnostics::skipped_warning_text(
                                    b,
                                    &skipped,
                                    &maxes,
                                    edges.len(),
                                    r,
                                ));
                                // Machine-readable for agents: which edges were left, and what each takes.
                                for &e in &skipped {
                                    let m =
                                        maxes.iter().find(|(x, _)| *x == e).and_then(|(_, m)| *m);
                                    skipped_data.push(serde_json::json!({
                                        "edge": format!("edge:{}", enames.get(e as usize).cloned().unwrap_or_default()),
                                        "max_radius_mm": m,
                                    }));
                                }
                            }
                            res
                        }
                        Err(e) => {
                            return Err(format!(
                                "{lead}{}",
                                diagnostics::fillet_failure(b, &edges, r, &e)
                            ))
                        }
                    }
                }
            } else {
                let flip = p.bool("flip");
                match sized {
                    // The diagnostic probes symmetric chamfers, so it only fits the plain case.
                    None => b
                        .shape
                        .chamfer(&edges, distance)
                        .map_err(|e| diagnostics::chamfer_failure(b, &edges, distance, &e))?,
                    Some(s) => b
                        .shape
                        .chamfer_sized(&edges, &sides, distance, s, flip)
                        .map_err(|e| format!("{e} (try a smaller size or fewer edges)"))?,
                }
            };
            let names = propagate(&res, &[&b.faces], &[enames], fid, &f.kind);
            self.bodies[bi].shape = res.shape;
            self.bodies[bi].faces = names;
        }
        if !skipped_data.is_empty() {
            data.insert("skipped".into(), skipped_data.into());
        }
        if !ends.is_empty() {
            data.insert("ends".into(), ends.into());
        }
        if !data.is_empty() {
            self.feature_data
                .insert(fid.to_string(), serde_json::Value::Object(data));
        }
        Ok((!warnings.is_empty()).then(|| warnings.join("; ")))
    }
}
