//! R7-I: the DFM checks on one body. Each returns the issues it found as
//! [`Found`] (the run adds ids, sources and waivers), with a fix hint the
//! ai-core planners read: `set_param` (a driving parameter, preferred),
//! `add_feature` (a Fillet, a Draft), a direct edit (`offset_face`) as the
//! last resort, `move_hole` (a sketch circle), or `advice` only.

use super::super::analysis::{self, bvh::Bvh, AnalysisRequest};
use super::super::recognize::{self, Group, Recognized};
use super::super::sheet::FlatSeg;
use super::super::{Body, Regen, R};
use super::{CheckDef, DocContext, Found};
use crate::params::Params;
use gc_core::{Document, Feature, TabKind};
use gc_occt::{BBox, EdgeDescriptor, FaceDescriptor, SurfaceType};
use serde_json::{json, Value};
use std::cell::OnceCell;

use super::packs::Resolved;

mod holes; // R8-A

type V = [f64; 3];

fn dot(a: V, b: V) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn sub(a: V, b: V) -> V {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn cross(a: V, b: V) -> V {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn len(a: V) -> f64 {
    dot(a, a).sqrt()
}
fn unit(a: V) -> Option<V> {
    let l = len(a);
    (l > 1e-12).then(|| [a[0] / l, a[1] / l, a[2] / l])
}
fn add_s(a: V, b: V, s: f64) -> V {
    [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s]
}
/// Up to the next 0.1 mm.
fn up01(x: f64) -> f64 {
    ((x - 1e-9) * 10.0).ceil() / 10.0
}
/// Down to the 0.05 mm below.
fn down005(x: f64) -> f64 {
    ((x + 1e-9) * 20.0).floor() / 20.0
}
fn fmt(x: f64) -> String {
    // `+ 0.0` turns -0 into 0 ("Draft -0°" reads as a different number).
    let r = (x * 1000.0).round() / 1000.0 + 0.0;
    format!("{r}")
}

/// Faces meeting at more than this (concave) are a sharp inside corner.
const SHARP_DEG: f64 = 3.0;
/// Parallel within about 5°.
const PARALLEL: f64 = 0.996;
/// Horizontal holes up to this diameter bridge when printed (typical).
pub(crate) const BRIDGE_HOLE: f64 = 10.0;

pub(crate) enum Outcome {
    Done(Vec<Found>),
    NotApplicable(String),
    /// Not run in this tier (it needs data the idle pass computes).
    Stale(String),
}

/// Per face: (ref, thinnest wall behind it in mm, area).
type Wall = (String, Option<f64>, f64);

struct Topo {
    edges: Vec<EdgeDescriptor>,
    faces_of: Vec<Vec<u32>>,
    dihedral: Vec<Option<f64>>,
    names: Vec<String>,
}

/// The tessellation the mesh-based checks (overhang, access) measure on;
/// `fresh`: made on a copy, leaving the shape's own triangulation alone.
pub(crate) fn dfm_mesh(b: &Body, fresh: bool) -> R<gc_occt::Mesh> {
    let diag = b
        .shape
        .bounding_box()
        .ok()
        .flatten()
        .map(|x| len(x.size()))
        .unwrap_or(100.0);
    let lin = (diag * 0.001).clamp(0.01, 0.2);
    if fresh {
        b.shape.mesh_fresh(lin, 0.2)
    } else {
        b.shape.mesh(lin, 0.2)
    }
    .map_err(|e| e.to_string())
}

pub(crate) struct Ctx<'a> {
    rg: &'a Regen,
    doc: &'a Document,
    tab: &'a str,
    b: &'a Body,
    cx: &'a DocContext,
    descs: Vec<FaceDescriptor>,
    topo: OnceCell<Option<Topo>>,
    rec: OnceCell<Recognized>,
    thick: OnceCell<Result<Vec<Wall>, String>>,
    bbox: OnceCell<Option<BBox>>,
}

impl<'a> Ctx<'a> {
    pub fn new(
        rg: &'a Regen,
        doc: &'a Document,
        tab: &'a str,
        b: &'a Body,
        cx: &'a DocContext,
    ) -> Ctx<'a> {
        Ctx {
            rg,
            doc,
            tab,
            b,
            cx,
            descs: b.face_descriptors(),
            topo: OnceCell::new(),
            rec: OnceCell::new(),
            thick: OnceCell::new(),
            bbox: OnceCell::new(),
        }
    }

    pub fn descs(&self) -> &[FaceDescriptor] {
        &self.descs
    }

    fn face_ref(&self, f: u32) -> String {
        format!(
            "face:{}",
            self.b
                .faces
                .get(f as usize)
                .cloned()
                .unwrap_or_else(|| format!("{}.f{f}", self.b.id))
        )
    }

    fn topo(&self) -> Option<&Topo> {
        self.topo
            .get_or_init(|| {
                let s = &self.b.shape;
                Some(Topo {
                    edges: s.edges().ok()?,
                    faces_of: s.edge_faces().ok()?,
                    dihedral: s.edge_dihedrals().ok()?,
                    names: super::edge_name_list(self.b),
                })
            })
            .as_ref()
    }

    fn rec(&self) -> &Recognized {
        self.rec
            .get_or_init(|| recognize::recognize(&self.b.shape, &self.descs))
    }

    fn bbox(&self) -> Option<BBox> {
        *self
            .bbox
            .get_or_init(|| self.b.shape.bounding_box().ok().flatten())
    }

    fn groups(&self, kind: &str) -> Vec<&Group> {
        self.rec()
            .groups
            .iter()
            .filter(|g| g.kind == kind)
            .collect()
    }

    fn group_of(&self, f: u32) -> Option<&Group> {
        self.rec()
            .groups
            .iter()
            .find(|g| g.faces.iter().any(|(x, _)| *x == f))
    }

    fn features(&self) -> Option<&'a std::collections::BTreeMap<String, Feature>> {
        match self.doc.tabs.get(self.tab).map(|t| &t.kind) {
            Some(TabKind::PartStudio(ps)) => Some(&ps.features),
            _ => None,
        }
    }

    /// The feature a face's persistent name starts with.
    fn feature_of(&self, face_ref: &str) -> Option<&'a Feature> {
        let name = face_ref.strip_prefix("face:").unwrap_or(face_ref);
        let fid = name.split('.').next()?;
        self.features()?.get(fid)
    }

    /// The Extrude or Rib whose side a face is (or was, before a Shell or
    /// Boolean renamed it `sh.shell.ex.side.l1`): its draft drives the face.
    fn drafted_by(&self, face_ref: &str) -> Option<&'a Feature> {
        let name = face_ref.strip_prefix("face:").unwrap_or(face_ref);
        let segs: Vec<&str> = name.split(['.', '|']).collect();
        let fs = self.features()?;
        segs.windows(2).rev().find_map(|w| {
            let f = fs.get(w[0])?;
            let ok = (f.kind == "extrude" && w[1] == "side") || (f.kind == "rib" && w[1] == "rib");
            (ok && self.feature_ok(f)).then_some(f)
        })
    }

    /// The Shell that hollowed this body, if any (its faces carry its id).
    fn shell_of_body(&self) -> Option<&'a Feature> {
        let fs = self.features()?;
        fs.values()
            .filter(|f| f.kind == "shell" && self.feature_ok(f))
            .find(|f| {
                self.b
                    .faces
                    .iter()
                    .any(|n| n.starts_with(&format!("{}.", f.id)))
            })
    }

    fn length_param(&self, f: &Feature, key: &str) -> Option<f64> {
        let def = gc_core::features::find(&f.kind)?;
        Params {
            feature: f,
            def: &def,
            vars: &self.rg.vars,
        }
        .length(key)
        .ok()
    }

    fn feature_ok(&self, f: &Feature) -> bool {
        !f.suppressed
            && self
                .rg
                .status
                .get(&f.id)
                .is_some_and(|s| s.status != "error")
    }

    /// Per face: (ref, min wall mm, area). Ray cast once per body (R7-F thickness).
    fn thickness(&self) -> Result<&Vec<Wall>, String> {
        self.thick
            .get_or_init(|| {
                let req: AnalysisRequest =
                    serde_json::from_value(json!({ "kind": "thickness", "part": self.b.id }))
                        .map_err(|e| e.to_string())?;
                let out = analysis::analyze(self.rg, &req)?;
                let faces = out["bodies"][0]["faces"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default();
                Ok(faces
                    .iter()
                    .map(|f| {
                        let r = f["ref"].as_str().unwrap_or("").to_string();
                        let area = self
                            .b
                            .faces
                            .iter()
                            .position(|n| format!("face:{n}") == r)
                            .and_then(|i| self.descs.get(i))
                            .map(|d| d.area)
                            .unwrap_or(0.0);
                        (r, f["min_mm"].as_f64(), area)
                    })
                    .collect())
            })
            .as_ref()
            .map_err(Clone::clone)
    }

    /// A face at least `t` wide (4 × area / perimeter, the width of a strip
    /// and close to it for a rectangle): a strip such as a wall's rim sees
    /// its own wall edge-on, so its ray-cast "thickness" is not a section.
    fn wide(&self, face_ref: &str, t: f64) -> bool {
        let Some(i) = self
            .b
            .faces
            .iter()
            .position(|n| format!("face:{n}") == face_ref)
        else {
            return true;
        };
        let Some(topo) = self.topo() else { return true };
        let per: f64 = topo
            .faces_of
            .iter()
            .enumerate()
            .filter(|(_, fs)| fs.contains(&(i as u32)))
            .filter_map(|(e, _)| topo.edges.get(e))
            .map(|e| e.length)
            .sum();
        per <= 0.0 || 4.0 * self.descs[i].area / per >= t
    }

    /// The nominal wall: the profile's, a Shell's, else (idle pass) the area-weighted median of measured walls.
    fn nominal_wall(
        &self,
        cheap: bool,
        skip: &dyn Fn(&str) -> bool,
    ) -> Result<Option<(f64, &'static str)>, String> {
        if let Some(w) = self.cx.profile.nominal_wall.filter(|w| *w > 0.0) {
            return Ok(Some((w, "profile")));
        }
        if let Some(fs) = self.features() {
            if let Some(t) = fs
                .values()
                .filter(|f| f.kind == "shell" && self.feature_ok(f))
                .find_map(|f| self.length_param(f, "thickness"))
            {
                return Ok(Some((t, "shell")));
            }
        }
        if cheap {
            return Ok(None);
        }
        let mut v: Vec<(f64, f64)> = self
            .thickness()?
            .iter()
            .filter(|(r, _, _)| !skip(r))
            .filter_map(|(_, t, a)| t.filter(|t| *t > 0.0).map(|t| (t, *a)))
            .collect();
        if v.is_empty() {
            return Ok(None);
        }
        v.sort_by(|a, b| a.0.total_cmp(&b.0));
        let total: f64 = v.iter().map(|x| x.1).sum();
        let mut acc = 0.0;
        for (t, a) in &v {
            acc += a;
            if acc >= total / 2.0 {
                return Ok(Some((*t, "measured")));
            }
        }
        Ok(v.last().map(|x| (x.0, "measured")))
    }

    fn access(&self) -> Vec<(String, V)> {
        let list = self
            .cx
            .profile
            .access
            .clone()
            .unwrap_or_else(|| vec!["+z".into(), "-z".into()]);
        list.into_iter()
            .filter_map(|s| {
                let t = s.trim().to_lowercase();
                let (sign, axis) = match t.as_bytes() {
                    [b'-', a] => (-1.0, *a),
                    [b'+', a] | [a] => (1.0, *a),
                    _ => return None,
                };
                let v = match axis {
                    b'x' => [sign, 0.0, 0.0],
                    b'y' => [0.0, sign, 0.0],
                    b'z' => [0.0, 0.0, sign],
                    _ => return None,
                };
                Some((
                    format!("{}{}", if sign > 0.0 { "+" } else { "-" }, axis as char),
                    v,
                ))
            })
            .collect()
    }

    pub fn run(&mut self, def: &CheckDef, rs: &Resolved, cheap: bool) -> R<Outcome> {
        let kind = def.id.split_once('.').map(|x| x.1).unwrap_or(def.id);
        if def.process == "sheet_metal" {
            return self.sheet(kind, rs);
        }
        match (def.process, kind) {
            ("injection_molding", "draft") => self.draft(rs),
            ("injection_molding", "undercut") => self.undercut(rs),
            (_, "wall") => self.wall(rs, def.process == "injection_molding"),
            ("injection_molding", "rib") => self.rib(rs, cheap),
            ("injection_molding", "corner") => self.im_corner(rs),
            ("injection_molding", "hole") => self.holes(rs, "im"),
            ("cnc_milling", "hole") => self.holes(rs, "cnc"),
            ("cnc_milling", "corner") => self.cnc_corner(rs),
            ("cnc_milling", "reach") => self.reach(rs),
            ("cnc_milling", "access") => self.access_check(rs),
            (_, "overhang") => self.overhang(rs),
            (_, "feature") => self.small(rs),
            (_, "fit") => self.fit(rs),
            // R8-A: holes and threads (checks/holes.rs).
            (_, "tap_wall") => self.tap_wall(rs),
            (_, "thread_engagement") => self.thread_engagement(rs),
            (_, "drill_floor") => self.drill_floor(rs),
            (_, "head_wall") => self.head_wall(rs),
            ("cnc_milling", "tap_runout") => self.tap_runout(rs),
            _ => Err(format!("no implementation for {}", def.id)),
        }
    }

    // ------------------------------------------------------------ moulding

    fn draft_out(&self, min_angle: f64, undercut: bool) -> R<Value> {
        let mut req = json!({ "kind": "draft", "part": self.b.id, "min_angle_deg": min_angle, "undercut": undercut });
        if let Some(p) = &self.cx.profile.pull {
            req["direction"] = p.clone();
        }
        let req: AnalysisRequest = serde_json::from_value(req).map_err(|e| e.to_string())?;
        analysis::analyze(self.rg, &req)
    }

    /// A planar face next to `faces` square to the pull, lowest along it: the Draft's neutral plane.
    fn neutral(&self, faces: &[u32], d: V) -> Option<String> {
        let t = self.topo()?;
        let mut best: Option<(f64, u32)> = None;
        for (e, fs) in t.faces_of.iter().enumerate() {
            let _ = e;
            if !fs.iter().any(|f| faces.contains(f)) {
                continue;
            }
            for &g in fs {
                if faces.contains(&g) {
                    continue;
                }
                let dg = &self.descs[g as usize];
                if dg.surface == SurfaceType::Plane
                    && dg.normal.is_some_and(|n| dot(n, d).abs() > 0.9999)
                {
                    let h = dot(dg.centroid, d);
                    if best.is_none_or(|b| h < b.0) {
                        best = Some((h, g));
                    }
                }
            }
        }
        best.map(|(_, g)| self.face_ref(g))
    }

    fn draft(&self, rs: &Resolved) -> R<Outcome> {
        let min = rs.get("draft_min_deg").unwrap_or(0.5);
        let rec = rs.get("draft_rec_deg").unwrap_or(min).max(min);
        let out = self.draft_out(rec, false)?;
        let d: V = serde_json::from_value(out["direction"].clone()).unwrap_or([0.0, 0.0, 1.0]);
        let mut found = Vec::new();
        for f in out["bodies"][0]["faces"].as_array().into_iter().flatten() {
            if f["class"] != "requires_draft" {
                continue;
            }
            let (lo, hi) = (
                f["min_deg"].as_f64().unwrap_or(0.0),
                f["max_deg"].as_f64().unwrap_or(0.0),
            );
            let m = if lo >= 0.0 {
                lo
            } else if hi <= 0.0 {
                -hi
            } else {
                0.0
            };
            let r = f["ref"].as_str().unwrap_or("").to_string();
            let error = m < min - 1e-6;
            let (rule, limit) = if error {
                ("draft_min_deg", min)
            } else {
                ("draft_rec_deg", rec)
            };
            let fix = match self.drafted_by(&r) {
                Some(feat) => json!({
                    "kind": "set_param", "feature": feat.id, "feature_name": feat.name, "key": "draft", "value": format!("{} deg", fmt(rec)),
                    "alternatives": [{ "value": format!("{} deg", fmt(-rec)) }],
                    "label": format!("Draft {}° on {}", fmt(rec), feat.name), "merge": format!("param:{}:draft", feat.id),
                }),
                _ => {
                    let idx = self
                        .b
                        .faces
                        .iter()
                        .position(|n| format!("face:{n}") == r)
                        .map(|i| i as u32);
                    let neutral = idx
                        .and_then(|i| self.neutral(&[i], d))
                        .or_else(|| (d[2].abs() > 0.9999).then(|| "plane:top".to_string()));
                    match neutral {
                        Some(n) => json!({
                            "kind": "add_feature", "feature_kind": "draft",
                            "params": { "faces": [r], "neutral": [n], "angle": format!("{} deg", fmt(rec)) },
                            "alternatives": [{ "params": { "angle": format!("{} deg", fmt(-rec)) } }],
                            "label": format!("Draft {}°", fmt(rec)), "merge": format!("draft:{n}:{}", fmt(rec)),
                        }),
                        None => {
                            json!({ "kind": "advice", "text": format!("Add a Draft of {}° to this face.", fmt(rec)) })
                        }
                    }
                }
            };
            found.push(Found {
                severity: rs.severity(rule),
                rule,
                title: format!("Draft {}° < {}°", fmt(m), fmt(limit)),
                message: format!("{} has {}° of draft along the pull; it needs at least {}° ({}° recommended) to come out of the mould.", r, fmt(m), fmt(min), fmt(rec)),
                measured: Some(m),
                limit: Some(limit),
                unit: "deg",
                bound: "min",
                refs: vec![r.clone()],
                features: self.feature_of(&r).map(|f| vec![f.id.clone()]).unwrap_or_default(),
                fix: Some(fix),
                ..Found::default()
            });
        }
        Ok(Outcome::Done(found))
    }

    fn undercut(&self, rs: &Resolved) -> R<Outcome> {
        let rec = rs.get("draft_rec_deg").unwrap_or(1.0);
        let max = rs.get("undercut_area_max").unwrap_or(0.0);
        let out = self.draft_out(rec, true)?;
        let mut found = Vec::new();
        for f in out["bodies"][0]["faces"].as_array().into_iter().flatten() {
            let Some(a) = f["undercut_area_mm2"].as_f64() else {
                continue;
            };
            let total = f["area_mm2"].as_f64().unwrap_or(a);
            if a <= max.max(0.01).max(0.005 * total) {
                continue;
            }
            let r = f["ref"].as_str().unwrap_or("").to_string();
            found.push(Found {
                severity: rs.severity("undercut_area_max"),
                rule: "undercut_area_max",
                title: format!("Undercut {} mm²", fmt((a * 100.0).round() / 100.0)),
                message: format!("{r} is trapped by the mould on {:.2} mm² whichever half pulls away: it needs a side action or a different shape.", a),
                measured: Some(a),
                limit: Some(max),
                unit: "mm²",
                bound: "max",
                refs: vec![r],
                fix: Some(json!({ "kind": "advice", "text": "Add a side action (slide) or a pass-through core, or reshape so the face releases along the pull." })),
                ..Found::default()
            });
        }
        Ok(Outcome::Done(found))
    }

    fn wall(&self, rs: &Resolved, with_max: bool) -> R<Outcome> {
        let Some(min) = rs.get("wall_min") else {
            return Ok(Outcome::NotApplicable(
                "no minimum wall for this material".into(),
            ));
        };
        let rows = self.thickness()?;
        let mut found = Vec::new();
        let mut thick: Vec<(String, f64)> = Vec::new();
        let max = if with_max { rs.get("wall_max") } else { None };
        for (r, t, _) in rows {
            let Some(t) = *t else { continue };
            if t < min - 1e-6 {
                let feat = self.shell_of_body().or_else(|| self.feature_of(r));
                let fix = match feat {
                    Some(f) if f.kind == "shell" => {
                        json!({ "kind": "set_param", "feature": f.id, "feature_name": f.name, "key": "thickness", "value": format!("{} mm", fmt(up01(min))), "label": format!("{} thickness {} mm", f.name, fmt(up01(min))), "merge": format!("param:{}:thickness", f.id) })
                    }
                    _ => {
                        json!({ "kind": "add_feature", "feature_kind": "offset_face", "direct": true, "params": { "faces": [r], "distance": format!("{} mm", fmt(up01(min - t + 0.05))) }, "label": format!("Thicken wall to {} mm", fmt(min)) })
                    }
                };
                found.push(Found {
                    severity: rs.severity("wall_min"),
                    rule: "wall_min",
                    title: format!("Wall {} mm < {} mm", fmt(t), fmt(min)),
                    message: format!(
                        "The wall behind {r} is {} mm thick; {} needs at least {} mm.",
                        fmt(t),
                        rs.pack.label,
                        fmt(min)
                    ),
                    measured: Some(t),
                    limit: Some(min),
                    unit: "mm",
                    bound: "min",
                    refs: vec![r.clone()],
                    features: feat.map(|f| vec![f.id.clone()]).unwrap_or_default(),
                    fix: Some(fix),
                    ..Found::default()
                });
            } else if max.is_some_and(|m| t > m + 1e-6) && self.wide(r, t) {
                thick.push((r.clone(), t));
            }
        }
        if let (Some(m), false) = (max, thick.is_empty()) {
            let worst = thick.iter().map(|x| x.1).fold(0.0, f64::max);
            found.push(Found {
                severity: rs.severity("wall_max"),
                rule: "wall_max",
                title: format!("Thick section {} mm > {} mm", fmt(worst), fmt(m)),
                message: format!("{} faces sit on sections thicker than {} mm (up to {} mm): they sink and warp. Core them out or shell the part.", thick.len(), fmt(m), fmt(worst)),
                measured: Some(worst),
                limit: Some(m),
                unit: "mm",
                bound: "max",
                refs: thick.into_iter().map(|x| x.0).collect(),
                fix: Some(json!({ "kind": "advice", "text": "Shell the part or core out the thick sections to a uniform wall." })),
                ..Found::default()
            });
        }
        Ok(Outcome::Done(found))
    }

    fn rib(&self, rs: &Resolved, cheap: bool) -> R<Outcome> {
        let max = rs.get("rib_ratio_max").unwrap_or(0.6);
        let ribs: Vec<&Feature> = self
            .features()
            .map(|fs| {
                fs.values()
                    .filter(|f| f.kind == "rib" && self.feature_ok(f))
                    .collect()
            })
            .unwrap_or_default();
        let on: Vec<(&Feature, Vec<String>)> = ribs
            .into_iter()
            .map(|f| {
                (
                    f,
                    self.b
                        .faces
                        .iter()
                        .filter(|n| n.starts_with(&format!("{}.rib.", f.id)))
                        .map(|n| format!("face:{n}"))
                        .collect::<Vec<_>>(),
                )
            })
            .filter(|(_, faces)| !faces.is_empty())
            .collect();
        if on.is_empty() {
            return Ok(Outcome::NotApplicable(
                "no Rib features on this part".into(),
            ));
        }
        let rib_ids: Vec<String> = on
            .iter()
            .map(|(f, _)| format!("face:{}.rib.", f.id))
            .collect();
        let skip = |r: &str| rib_ids.iter().any(|p| r.starts_with(p.as_str()));
        let Some((wall, from)) = self.nominal_wall(cheap, &skip)? else {
            return Ok(if cheap {
                Outcome::Stale("The nominal wall is measured when the app is idle; set nominal_wall in the profile (or use a Shell) to check on every edit.".into())
            } else {
                Outcome::NotApplicable("no wall to compare the ribs with".into())
            });
        };
        let mut found = Vec::new();
        for (f, faces) in on {
            let Some(t) = self.length_param(f, "thickness") else {
                continue;
            };
            let ratio = t / wall;
            if ratio > max + 1e-6 {
                let to = down005(max * wall).max(0.05);
                found.push(Found {
                    severity: rs.severity("rib_ratio_max"),
                    rule: "rib_ratio_max",
                    title: format!("Rib t/w = {} (max {})", fmt((ratio * 100.0).round() / 100.0), fmt(max)),
                    message: format!("{} is {} mm thick on a {} mm wall ({from}): {}% of the wall, over {}%. It sinks the face opposite.", f.name, fmt(t), fmt(wall), (ratio * 100.0).round(), (max * 100.0).round()),
                    measured: Some(ratio),
                    limit: Some(max),
                    unit: "ratio",
                    bound: "max",
                    refs: faces,
                    features: vec![f.id.clone()],
                    fix: Some(json!({ "kind": "set_param", "feature": f.id, "feature_name": f.name, "key": "thickness", "value": format!("{} mm", fmt(to)), "label": format!("{} thickness {} mm", f.name, fmt(to)), "merge": format!("param:{}:thickness", f.id) })),
                    ..Found::default()
                });
            }
        }
        Ok(Outcome::Done(found))
    }

    /// Concave sharp edges (not inside a hole), and concave fillets.
    fn concave_edges(&self) -> Vec<(u32, [u32; 2])> {
        let Some(t) = self.topo() else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for (e, fs) in t.faces_of.iter().enumerate() {
            let (Some(Some(a)), [f0, f1]) = (t.dihedral.get(e), fs.as_slice()) else {
                continue;
            };
            if *a > -SHARP_DEG || f0 == f1 {
                continue;
            }
            let (g0, g1) = (self.group_of(*f0), self.group_of(*f1));
            if g0
                .zip(g1)
                .is_some_and(|(x, y)| x.id == y.id && x.kind == "hole")
            {
                continue;
            }
            out.push((e as u32, [*f0, *f1]));
        }
        out
    }

    fn fillet_fix(&self, faces: &[String], radius: f64) -> Value {
        match faces.first().and_then(|r| self.feature_of(r)) {
            Some(f) if f.kind == "fillet" => {
                json!({ "kind": "set_param", "feature": f.id, "feature_name": f.name, "key": "radius", "value": format!("{} mm", fmt(radius)), "label": format!("{} radius {} mm", f.name, fmt(radius)), "merge": format!("param:{}:radius", f.id) })
            }
            _ => {
                json!({ "kind": "advice", "text": format!("Make this inside radius at least {} mm (edit the sketch arc or the feature that made it).", fmt(radius)) })
            }
        }
    }

    fn im_corner(&self, rs: &Resolved) -> R<Outcome> {
        let lim = rs.get("inside_radius_min").unwrap_or(0.5);
        let t = self.topo().ok_or("could not read the part's edges")?;
        let mut found = Vec::new();
        for (e, [f0, f1]) in self.concave_edges() {
            let er = format!(
                "edge:{}",
                t.names.get(e as usize).cloned().unwrap_or_default()
            );
            found.push(Found {
                severity: rs.severity("inside_radius_min"),
                rule: "inside_radius_min",
                title: format!("Sharp corner R0 < {} mm", fmt(lim)),
                message: format!("The inside corner {er} is sharp: it concentrates stress and slows the flow. Round it to at least {} mm.", fmt(lim)),
                measured: Some(0.0),
                limit: Some(lim),
                unit: "mm",
                bound: "min",
                refs: vec![self.face_ref(f0), self.face_ref(f1)],
                edges: vec![er.clone()],
                at: t.edges.get(e as usize).map(|x| x.mid),
                fix: Some(json!({ "kind": "add_feature", "feature_kind": "fillet", "params": { "edges": [er], "radius": format!("{} mm", fmt(lim)) }, "label": format!("Fillet R{}", fmt(lim)), "merge": format!("fillet:{}", fmt(lim)) })),
                ..Found::default()
            });
        }
        for g in self.groups("fillet") {
            let (r, convex) = (
                g.params["radius"].as_f64().unwrap_or(0.0),
                g.params["convex"].as_bool().unwrap_or(true),
            );
            if convex || r >= lim - 1e-6 {
                continue;
            }
            let faces: Vec<String> = g.faces.iter().map(|(f, _)| self.face_ref(*f)).collect();
            found.push(Found {
                severity: rs.severity("inside_radius_min"),
                rule: "inside_radius_min",
                title: format!("Inside radius R{} < {} mm", fmt(r), fmt(lim)),
                message: format!(
                    "This inside fillet is R{} mm; round inside corners to at least {} mm.",
                    fmt(r),
                    fmt(lim)
                ),
                measured: Some(r),
                limit: Some(lim),
                unit: "mm",
                bound: "min",
                fix: Some(self.fillet_fix(&faces, lim)),
                features: faces
                    .first()
                    .and_then(|x| self.feature_of(x))
                    .map(|f| vec![f.id.clone()])
                    .unwrap_or_default(),
                refs: faces,
                ..Found::default()
            });
        }
        Ok(Outcome::Done(found))
    }

    fn holes(&self, rs: &Resolved, which: &str) -> R<Outcome> {
        let mut found = Vec::new();
        for g in self.groups("hole") {
            let (d, depth) = (
                g.params["diameter"].as_f64().unwrap_or(0.0),
                g.params["depth"].as_f64().unwrap_or(0.0),
            );
            let through = g.params["through"].as_bool().unwrap_or(true);
            if d <= 0.0 {
                continue;
            }
            let ratio = depth / d;
            let (rule, limit) = if which == "im" {
                let m = rs.get("hole_depth_ratio_max").unwrap_or(3.0);
                if through || ratio <= m + 1e-6 {
                    continue;
                }
                ("hole_depth_ratio_max", m)
            } else {
                let (rec, max) = (
                    rs.get("hole_depth_ratio_rec").unwrap_or(4.0),
                    rs.get("hole_depth_ratio_max").unwrap_or(10.0),
                );
                if ratio > max + 1e-6 {
                    ("hole_depth_ratio_max", max)
                } else if ratio > rec + 1e-6 {
                    ("hole_depth_ratio_rec", rec)
                } else {
                    continue;
                }
            };
            let faces: Vec<String> = g.faces.iter().map(|(f, _)| self.face_ref(*f)).collect();
            found.push(Found {
                severity: rs.severity(rule),
                rule,
                title: format!("Hole Ø{} depth {}× Ø (max {})", fmt(d), fmt((ratio * 10.0).round() / 10.0), fmt(limit)),
                message: format!("A {}hole Ø{} mm is {} mm deep: {}× its diameter, over {}×.", if through { "" } else { "blind " }, fmt(d), fmt(depth), fmt((ratio * 100.0).round() / 100.0), fmt(limit)),
                measured: Some(ratio),
                limit: Some(limit),
                unit: "ratio",
                bound: "max",
                features: faces.first().and_then(|x| self.feature_of(x)).map(|f| vec![f.id.clone()]).unwrap_or_default(),
                refs: faces,
                fix: Some(json!({ "kind": "advice", "text": if which == "im" { "Make the hole through (cored from both sides), shallower, or wider." } else { "Make the hole shallower or wider, or drill from both sides." } })),
                ..Found::default()
            });
        }
        Ok(Outcome::Done(found))
    }

    // ------------------------------------------------------------ milling

    fn cutter(&self, rs: &Resolved) -> (f64, Option<f64>, String) {
        match self.cx.cutters.first() {
            Some(c) => (
                c.diameter,
                c.stickout,
                format!(
                    "{} (Ø{} mm, {} tool library)",
                    c.name,
                    fmt(c.diameter),
                    c.tab
                ),
            ),
            None => {
                let d = rs.get("cutter_diameter").unwrap_or(6.0);
                (
                    d,
                    None,
                    format!("a Ø{} mm end mill (no CAM tool library)", fmt(d)),
                )
            }
        }
    }

    /// Extent of a face or edge along `a`.
    fn extent(&self, pts: &[V], a: V) -> (f64, f64) {
        pts.iter()
            .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), p| {
                (lo.min(dot(*p, a)), hi.max(dot(*p, a)))
            })
    }

    /// Inside vertical corners: (sharp edge or fillet group, radius, axis, depth, refs, edges).
    #[allow(clippy::type_complexity)]
    fn vertical_corners(
        &self,
    ) -> Vec<(
        Option<u32>,
        Option<&Group>,
        f64,
        V,
        f64,
        Vec<String>,
        Vec<String>,
    )> {
        let axes = self.access();
        let Some(bb) = self.bbox() else {
            return Vec::new();
        };
        // The top of the part along a setup direction (where the tool comes in).
        let top_of = |a: V| {
            (0..3)
                .map(|i| {
                    if a[i] >= 0.0 {
                        bb.max[i] * a[i]
                    } else {
                        bb.min[i] * a[i]
                    }
                })
                .sum::<f64>()
        };
        let mut out = Vec::new();
        let Some(t) = self.topo() else { return out };
        for (e, [f0, f1]) in self.concave_edges() {
            let Some(ed) = t.edges.get(e as usize) else {
                continue;
            };
            let Some(dir) = ed.direction else { continue };
            // Along a setup direction: the side of the cutter cannot make it.
            let Some((_, a)) = axes.iter().find(|(_, a)| dot(dir, *a).abs() > PARALLEL) else {
                continue;
            };
            let (lo, _) = self.extent(&[ed.start, ed.end], *a);
            let depth = top_of(*a) - lo;
            let er = format!(
                "edge:{}",
                t.names.get(e as usize).cloned().unwrap_or_default()
            );
            out.push((
                Some(e),
                None,
                0.0,
                *a,
                depth,
                vec![self.face_ref(f0), self.face_ref(f1)],
                vec![er],
            ));
        }
        for g in self.groups("fillet") {
            if g.params["convex"].as_bool().unwrap_or(true) {
                continue;
            }
            let f = g.faces[0].0 as usize;
            let d = &self.descs[f];
            let Some(ax) = d.axis else { continue };
            if d.surface != SurfaceType::Cylinder {
                continue;
            }
            let Some((_, a)) = axes.iter().find(|(_, a)| dot(ax.dir, *a).abs() > PARALLEL) else {
                continue;
            };
            let pts: Vec<V> = g
                .faces
                .iter()
                .flat_map(|(f, _)| {
                    [
                        self.descs[*f as usize].bbox.min,
                        self.descs[*f as usize].bbox.max,
                    ]
                })
                .collect();
            let (lo, _) = self.extent(&pts, *a);
            let depth = top_of(*a) - lo;
            let r = g.params["radius"].as_f64().unwrap_or(0.0);
            out.push((
                None,
                Some(g),
                r,
                *a,
                depth,
                g.faces.iter().map(|(f, _)| self.face_ref(*f)).collect(),
                Vec::new(),
            ));
        }
        out
    }

    fn cnc_corner(&self, rs: &Resolved) -> R<Outcome> {
        let (dia, _, tool) = self.cutter(rs);
        let rt = dia / 2.0 * rs.get("corner_radius_vs_tool").unwrap_or(1.0);
        let k = rs.get("corner_radius_depth_ratio").unwrap_or(1.0 / 3.0);
        let mut found = Vec::new();
        for (edge, g, r, _a, depth, faces, edges) in self.vertical_corners() {
            let want = up01((rt + 0.2).max(depth * k));
            let (rule, limit) = if r < rt - 1e-6 {
                ("corner_radius_vs_tool", rt)
            } else if r < depth * k - 1e-3 {
                ("corner_radius_depth_ratio", depth * k)
            } else {
                continue;
            };
            let fix = match (edge, g) {
                (Some(_), _) => {
                    json!({ "kind": "add_feature", "feature_kind": "fillet", "params": { "edges": edges, "radius": format!("{} mm", fmt(want)) }, "label": format!("Fillet R{}", fmt(want)), "merge": format!("fillet:{}", fmt(want)) })
                }
                _ => self.fillet_fix(&faces, want),
            };
            let title = if edge.is_some() {
                format!("Sharp inside corner R0 < R{}", fmt(limit))
            } else {
                format!("Inside corner R{} < R{}", fmt(r), fmt(limit))
            };
            let message = if rule == "corner_radius_vs_tool" {
                format!("An inside vertical corner of R{} mm, {} mm deep: {} leaves R{} mm at least. Make it R{} mm or more.", fmt(r), fmt(depth), tool, fmt(rt), fmt(want))
            } else {
                format!("An inside corner of R{} mm in a cavity {} mm deep: radius at least a third of the depth ({} mm) machines faster and cleaner.", fmt(r), fmt(depth), fmt(depth * k))
            };
            found.push(Found {
                severity: rs.severity(rule),
                rule,
                title,
                message,
                measured: Some(r),
                limit: Some(limit),
                unit: "mm",
                bound: "min",
                features: faces
                    .first()
                    .and_then(|x| self.feature_of(x))
                    .filter(|f| f.kind == "fillet")
                    .map(|f| vec![f.id.clone()])
                    .unwrap_or_default(),
                refs: faces,
                edges,
                fix: Some(fix),
                ..Found::default()
            });
        }
        Ok(Outcome::Done(found))
    }

    fn reach(&self, rs: &Resolved) -> R<Outcome> {
        let (dia, stick, tool) = self.cutter(rs);
        let max = rs.get("reach_ratio_max").unwrap_or(4.0);
        let mut found = Vec::new();
        for (edge, _g, r, _a, depth, faces, edges) in self.vertical_corners() {
            if edge.is_some() {
                continue; // a sharp corner is the corner check's error
            }
            let need = dia.min(2.0 * r).max(1e-3);
            let ratio = depth / need;
            if let Some(s) = stick.filter(|s| depth > *s + 1e-6) {
                found.push(Found {
                    severity: "error",
                    rule: "reach_ratio_max",
                    title: format!("Depth {} mm > stick-out {} mm", fmt(depth), fmt(s)),
                    message: format!("This corner is {} mm below the top; {} sticks out only {} mm.", fmt(depth), tool, fmt(s)),
                    measured: Some(depth),
                    limit: Some(s),
                    unit: "mm",
                    bound: "max",
                    refs: faces,
                    edges,
                    fix: Some(json!({ "kind": "advice", "text": "Use a longer tool, or make the cavity shallower." })),
                    ..Found::default()
                });
            } else if ratio > max + 1e-6 {
                found.push(Found {
                    severity: rs.severity("reach_ratio_max"),
                    rule: "reach_ratio_max",
                    title: format!("Depth {}× tool Ø (max {}×)", fmt((ratio * 10.0).round() / 10.0), fmt(max)),
                    message: format!("A corner of R{} mm needs a Ø{} mm tool at most, {} mm deep: {}× its diameter.", fmt(r), fmt(need), fmt(depth), fmt((ratio * 100.0).round() / 100.0)),
                    measured: Some(ratio),
                    limit: Some(max),
                    unit: "ratio",
                    bound: "max",
                    refs: faces,
                    edges,
                    fix: Some(json!({ "kind": "advice", "text": "Open the corner radius up (a bigger tool reaches deeper) or make the cavity shallower." })),
                    ..Found::default()
                });
            }
        }
        Ok(Outcome::Done(found))
    }

    fn mesh(&self) -> R<gc_occt::Mesh> {
        dfm_mesh(self.b, false)
    }

    fn access_check(&self, rs: &Resolved) -> R<Outcome> {
        let axes = self.access();
        let m = self.mesh()?;
        let bvh = Bvh::from_mesh(&m.positions, &m.indices);
        let diag = self.bbox().map(|x| len(x.size())).unwrap_or(100.0);
        let off = diag * 1e-6;
        let p = |i: u32| {
            let k = i as usize * 3;
            [
                m.positions[k] as f64,
                m.positions[k + 1] as f64,
                m.positions[k + 2] as f64,
            ]
        };
        let max = rs.get("inaccessible_area_max").unwrap_or(0.0);
        let mut found = Vec::new();
        for &(f, s, cnt) in &m.face_ranges {
            let mut bad = 0.0;
            let mut total = 0.0;
            for t in m.indices[s as usize..(s + cnt) as usize].as_chunks::<3>().0 {
                let (a, b, c) = (p(t[0]), p(t[1]), p(t[2]));
                let n = cross(sub(b, a), sub(c, a));
                let area = len(n) / 2.0;
                let Some(n) = unit(n) else { continue };
                total += area;
                let cen = [
                    (a[0] + b[0] + c[0]) / 3.0,
                    (a[1] + b[1] + c[1]) / 3.0,
                    (a[2] + b[2] + c[2]) / 3.0,
                ];
                let o = add_s(cen, n, off * 10.0);
                let reach = axes
                    .iter()
                    .any(|(_, d)| dot(n, *d) >= -1e-3 && bvh.ray(o, *d, off).is_none());
                if !reach {
                    bad += area;
                }
            }
            if bad > max.max(0.05).max(0.005 * total) {
                let r = self.face_ref(f);
                let dirs: Vec<String> = axes.iter().map(|x| x.0.to_uppercase()).collect();
                found.push(Found {
                    severity: rs.severity("inaccessible_area_max"),
                    rule: "inaccessible_area_max",
                    title: format!("Unreachable {} mm² ({})", fmt((bad * 100.0).round() / 100.0), dirs.join(", ")),
                    message: format!("{r}: {:.2} mm² cannot be reached from the setup directions {} (3-axis).", bad, dirs.join(", ")),
                    measured: Some(bad),
                    limit: Some(max),
                    unit: "mm²",
                    bound: "max",
                    refs: vec![r],
                    fix: Some(json!({ "kind": "advice", "text": "Add a setup direction (set_dfm_profile access), use a T-slot or side tool, or change the shape." })),
                    ..Found::default()
                });
            }
        }
        Ok(Outcome::Done(found))
    }

    // ------------------------------------------------------------ printing

    fn build_dir(&self) -> V {
        self.cx
            .profile
            .build_direction
            .and_then(unit)
            .unwrap_or([0.0, 0.0, 1.0])
    }

    /// Per face: (overhanging area, worst angle from vertical) for build direction `bd`.
    pub(crate) fn overhangs(
        m: &gc_occt::Mesh,
        bd: V,
        lim: f64,
        skip: &[u32],
    ) -> Vec<(u32, f64, f64)> {
        let p = |i: u32| {
            let k = i as usize * 3;
            [
                m.positions[k] as f64,
                m.positions[k + 1] as f64,
                m.positions[k + 2] as f64,
            ]
        };
        let nv = |i: u32| {
            let k = i as usize * 3;
            [
                m.normals[k] as f64,
                m.normals[k + 1] as f64,
                m.normals[k + 2] as f64,
            ]
        };
        let bed = (0..m.positions.len() / 3)
            .map(|i| dot(p(i as u32), bd))
            .fold(f64::INFINITY, f64::min);
        let mut out = Vec::new();
        for &(f, s, cnt) in &m.face_ranges {
            if skip.contains(&f) {
                continue;
            }
            let (mut bad, mut worst) = (0.0, 0.0f64);
            for t in m.indices[s as usize..(s + cnt) as usize].as_chunks::<3>().0 {
                let (a, b, c) = (p(t[0]), p(t[1]), p(t[2]));
                let mut n = cross(sub(b, a), sub(c, a));
                let area = len(n) / 2.0;
                let avg = [0, 1, 2].map(|k| nv(t[0])[k] + nv(t[1])[k] + nv(t[2])[k]);
                if dot(n, avg) < 0.0 {
                    n = [-n[0], -n[1], -n[2]];
                }
                let Some(n) = unit(n) else { continue };
                // On the bed: the plate holds it.
                if (dot(a, bd) + dot(b, bd) + dot(c, bd)) / 3.0 - bed < 0.01 {
                    continue;
                }
                let down = -dot(n, bd);
                if down <= 0.0 {
                    continue;
                }
                let phi = down.clamp(0.0, 1.0).asin().to_degrees();
                if phi > lim + 1e-3 {
                    bad += area;
                    worst = worst.max(phi);
                }
            }
            if bad >= 0.5 {
                out.push((f, bad, worst));
            }
        }
        out
    }

    fn overhang(&self, rs: &Resolved) -> R<Outcome> {
        let lim = rs.get("overhang_max_deg").unwrap_or(45.0);
        let bd = self.build_dir();
        let m = self.mesh()?;
        let skip: Vec<u32> = self
            .groups("hole")
            .iter()
            .filter(|g| {
                g.params["diameter"]
                    .as_f64()
                    .is_some_and(|d| d <= BRIDGE_HOLE)
            })
            .flat_map(|g| g.faces.iter().map(|x| x.0))
            .collect();
        let list = Self::overhangs(&m, bd, lim, &skip);
        // The fix turns the print: the axis direction with the least overhang (none, ideally).
        let fix = if list.is_empty() {
            Value::Null
        } else {
            let now: f64 = list.iter().map(|x| x.1).sum();
            let names = ["+X", "-X", "+Y", "-Y", "+Z", "-Z"];
            let dirs: [V; 6] = [
                [1.0, 0.0, 0.0],
                [-1.0, 0.0, 0.0],
                [0.0, 1.0, 0.0],
                [0.0, -1.0, 0.0],
                [0.0, 0.0, 1.0],
                [0.0, 0.0, -1.0],
            ];
            let best = dirs
                .iter()
                .zip(names)
                .filter(|(d, _)| dot(**d, bd) < 0.999)
                .map(|(d, n)| {
                    (
                        *d,
                        n,
                        Self::overhangs(&m, *d, lim, &skip)
                            .iter()
                            .map(|x| x.1)
                            .sum::<f64>(),
                    )
                })
                .min_by(|a, b| a.2.total_cmp(&b.2));
            match best {
                Some((d, n, area)) if area < now - 1e-6 => json!({
                    "kind": "set_profile", "key": "build_direction", "value": d,
                    "label": format!("Print with {n} up ({} mm² of overhang{})", fmt((area * 10.0).round() / 10.0), if area < 1e-6 { ", none" } else { "" }),
                    "merge": "profile:build_direction",
                    "advice": "Turn the part, chamfer the overhang to 45°, or print with supports.",
                }),
                _ => {
                    json!({ "kind": "advice", "text": "Chamfer the overhang to 45° or print with supports: no other orientation has less overhang." })
                }
            }
        };
        let found = list
            .into_iter()
            .map(|(f, bad, worst)| {
                let r = self.face_ref(f);
                Found {
                    severity: rs.severity("overhang_max_deg"),
                    rule: "overhang_max_deg",
                    title: format!("Overhang {}° > {}°", fmt(worst.round()), fmt(lim)),
                    message: format!("{r} overhangs {}° from vertical over {:.1} mm² (build direction {:?}): it needs support.", fmt(worst.round()), bad, bd),
                    measured: Some(worst.round()),
                    limit: Some(lim),
                    unit: "deg",
                    bound: "max",
                    refs: vec![r],
                    fix: Some(fix.clone()),
                    ..Found::default()
                }
            })
            .collect();
        Ok(Outcome::Done(found))
    }

    fn small(&self, rs: &Resolved) -> R<Outcome> {
        let (hmin, fmin) = (
            rs.get("min_hole").unwrap_or(1.0),
            rs.get("min_feature").unwrap_or(1.0),
        );
        let mut found = Vec::new();
        for (kind, lim, rule) in [("hole", hmin, "min_hole"), ("boss", fmin, "min_feature")] {
            for g in self.groups(kind) {
                let d = g.params["diameter"].as_f64().unwrap_or(0.0);
                if d <= 0.0 || d >= lim - 1e-6 {
                    continue;
                }
                let main: Vec<u32> = g
                    .faces
                    .iter()
                    .filter(|(_, r)| matches!(*r, "bore" | "side"))
                    .map(|x| x.0)
                    .collect();
                let faces: Vec<String> = g.faces.iter().map(|(f, _)| self.face_ref(*f)).collect();
                let mains: Vec<String> = main.iter().map(|f| self.face_ref(*f)).collect();
                let feat = faces.first().and_then(|r| self.feature_of(r));
                let to = up01(lim);
                let fix = match feat {
                    Some(f)
                        if kind == "hole"
                            && f.kind == "hole"
                            && matches!(f.params.get("type"), Some(gc_core::ParamValue::Choice(t)) if t == "drilled") =>
                    {
                        json!({
                            "kind": "set_param", "feature": f.id, "feature_name": f.name, "key": "diameter", "value": format!("{} mm", fmt(to)),
                            "label": format!("{} Ø{} mm", f.name, fmt(to)), "merge": format!("param:{}:diameter", f.id),
                        })
                    }
                    _ => json!({
                        "kind": "add_feature", "feature_kind": "offset_face", "direct": true,
                        "params": { "faces": mains, "distance": format!("{} mm", fmt(if kind == "hole" { -(to - d) / 2.0 } else { (to - d) / 2.0 })) },
                        "label": format!("{} Ø{} → Ø{}", if kind == "hole" { "Hole" } else { "Pin" }, fmt(d), fmt(to)),
                    }),
                };
                found.push(Found {
                    severity: rs.severity(rule),
                    rule,
                    title: format!(
                        "{} Ø{} < Ø{}",
                        if kind == "hole" { "Hole" } else { "Pin" },
                        fmt(d),
                        fmt(lim)
                    ),
                    message: format!(
                        "A {} of Ø{} mm is under the {} mm {} prints reliably.",
                        if kind == "hole" {
                            "hole"
                        } else {
                            "pin or boss"
                        },
                        fmt(d),
                        fmt(lim),
                        rs.pack.label
                    ),
                    measured: Some(d),
                    limit: Some(lim),
                    unit: "mm",
                    bound: "min",
                    features: feat.map(|f| vec![f.id.clone()]).unwrap_or_default(),
                    refs: faces,
                    fix: Some(fix),
                    ..Found::default()
                });
            }
        }
        Ok(Outcome::Done(found))
    }

    fn fit(&self, rs: &Resolved) -> R<Outcome> {
        let bb = self.bbox().ok_or("the part has no extent")?;
        let s = bb.size();
        let v = [
            rs.get("build_x").unwrap_or(f64::MAX),
            rs.get("build_y").unwrap_or(f64::MAX),
            rs.get("build_z").unwrap_or(f64::MAX),
        ];
        if (0..3).all(|i| s[i] <= v[i] + 1e-6) {
            return Ok(Outcome::Done(Vec::new()));
        }
        let (mut ss, mut vs) = (s, v);
        ss.sort_by(f64::total_cmp);
        vs.sort_by(f64::total_cmp);
        let turned = (0..3).all(|i| ss[i] <= vs[i] + 1e-6);
        let (i, over) = (0..3)
            .map(|i| (i, s[i] - v[i]))
            .fold((0, f64::NEG_INFINITY), |a, b| if b.1 > a.1 { b } else { a });
        let axis = ["X", "Y", "Z"][i];
        let rule = ["build_x", "build_y", "build_z"][i];
        let _ = over;
        Ok(Outcome::Done(vec![Found {
            severity: if turned { "warning" } else { rs.severity(rule) },
            rule,
            title: if turned {
                format!("Fits only turned: {axis} {} > {} mm", fmt(s[i]), fmt(v[i]))
            } else {
                format!("Too big: {axis} {} > {} mm", fmt(s[i]), fmt(v[i]))
            },
            message: format!(
                "The part is {} × {} × {} mm; the build volume is {} × {} × {} mm. {}",
                fmt(s[0]),
                fmt(s[1]),
                fmt(s[2]),
                fmt(v[0]),
                fmt(v[1]),
                fmt(v[2]),
                if turned {
                    "It fits when turned on its side."
                } else {
                    "It does not fit in any orientation: split it or use a bigger printer."
                }
            ),
            measured: Some(s[i]),
            limit: Some(v[i]),
            unit: "mm",
            bound: "max",
            refs: vec![format!("body:{}", self.b.id)],
            fix: Some(
                json!({ "kind": "advice", "text": if turned { "Turn the part in the slicer so its longest side lies along the longest axis." } else { "Split the part, or set your printer's build volume with set_dfm_profile." } }),
            ),
            ..Found::default()
        }]))
    }

    // ------------------------------------------------------------ sheet metal

    fn sheet(&self, kind: &str, rs: &Resolved) -> R<Outcome> {
        let Some(sm) = &self.b.sheet else {
            return Ok(if kind == "flat" {
                Outcome::Done(vec![Found {
                    severity: "warning",
                    rule: "sheet_rules",
                    title: "Not a sheet-metal part".into(),
                    message: format!("{} is not modelled as sheet metal, so it has no flat pattern or bend table. Convert it (Convert to sheet metal) or pick another process.", self.b.name),
                    refs: vec![format!("body:{}", self.b.id)],
                    unit: "",
                    bound: "min",
                    fix: Some(json!({ "kind": "advice", "text": "Use Convert to sheet metal on the part, or choose another process." })),
                    ..Found::default()
                }])
            } else {
                Outcome::NotApplicable("not a sheet-metal part".into())
            });
        };
        let t = sm.thickness;
        let model = &sm.model;
        match kind {
            "flat" => Ok(Outcome::Done(
                model
                    .checks
                    .iter()
                    .map(|c| Found {
                        severity: if matches!(c.kind, "short_flange" | "extra_material") {
                            "warning"
                        } else {
                            "error"
                        },
                        rule: "sheet_rules",
                        title: c.kind.replace('_', " "),
                        message: c.message.clone(),
                        measured: c.value,
                        unit: if c.kind == "short_flange" {
                            "mm"
                        } else if matches!(c.kind, "overlap") {
                            "mm²"
                        } else if matches!(c.kind, "collision" | "extra_material") {
                            "mm³"
                        } else {
                            ""
                        },
                        bound: "min",
                        refs: c.bend.iter().cloned().collect(),
                        features: c.feature.iter().cloned().collect(),
                        fix: Some(json!({ "kind": "advice", "text": c.fix })),
                        ..Found::default()
                    })
                    .collect(),
            )),
            "bend_radius" => {
                let Some(flat) = &model.flat else {
                    return Ok(Outcome::NotApplicable("no flat pattern".into()));
                };
                let k = rs.get("bend_radius_min_ratio").unwrap_or(1.0);
                let lim = k * t;
                let base = self.features().and_then(|fs| fs.get(&model.base_feature));
                Ok(Outcome::Done(
                    flat.bends
                        .iter()
                        .filter(|b| b.radius < lim - 1e-6)
                        .map(|b| Found {
                            severity: rs.severity("bend_radius_min_ratio"),
                            rule: "bend_radius_min_ratio",
                            title: format!("Bend {} R{} < {} mm", b.id, fmt(b.radius), fmt(lim)),
                            message: format!("Bend {} has an inside radius of {} mm on {} mm sheet: under {}× the thickness the outside can crack.", b.id, fmt(b.radius), fmt(t), fmt(k)),
                            measured: Some(b.radius),
                            limit: Some(lim),
                            unit: "mm",
                            bound: "min",
                            refs: b.faces.clone(),
                            features: vec![b.feature.clone()],
                            fix: Some(match base {
                                Some(f) => json!({ "kind": "set_param", "feature": f.id, "feature_name": f.name, "key": "bend_radius", "value": format!("{} mm", fmt(up01(lim))), "label": format!("Bend radius {} mm", fmt(up01(lim))), "merge": format!("param:{}:bend_radius", f.id) }),
                                None => json!({ "kind": "advice", "text": format!("Set the bend radius to {} mm or more.", fmt(lim)) }),
                            }),
                            ..Found::default()
                        })
                        .collect(),
                ))
            }
            "hole_size" | "hole_bend" => {
                let Some(flat) = &model.flat else {
                    return Ok(Outcome::NotApplicable("no flat pattern".into()));
                };
                let holes: Vec<([f64; 2], f64)> = flat
                    .loops
                    .iter()
                    .filter(|l| !l.outer)
                    .filter_map(|l| match l.edges.as_slice() {
                        [FlatSeg::Circle { center, radius }] => Some((*center, *radius)),
                        _ => None,
                    })
                    .collect();
                let mut found = Vec::new();
                for (c, r) in holes {
                    let bores = self.bores_for(r);
                    if kind == "hole_size" {
                        let k = rs.get("min_hole_ratio").unwrap_or(1.0);
                        if 2.0 * r < k * t - 1e-6 {
                            let faces: Vec<String> =
                                bores.iter().map(|f| self.face_ref(*f)).collect();
                            let to = up01(k * t);
                            found.push(Found {
                                severity: rs.severity("min_hole_ratio"),
                                rule: "min_hole_ratio",
                                title: format!("Hole Ø{} < {} mm", fmt(2.0 * r), fmt(k * t)),
                                message: format!("A hole of Ø{} mm in {} mm sheet: holes smaller than the thickness tear or need drilling.", fmt(2.0 * r), fmt(t)),
                                measured: Some(2.0 * r),
                                limit: Some(k * t),
                                unit: "mm",
                                bound: "min",
                                fix: Some(json!({ "kind": "add_feature", "feature_kind": "offset_face", "direct": true, "params": { "faces": faces, "distance": format!("{} mm", fmt(-(to - 2.0 * r) / 2.0)) }, "label": format!("Hole Ø{} → Ø{}", fmt(2.0 * r), fmt(to)) })),
                                refs: faces,
                                at: None,
                                ..Found::default()
                            });
                        }
                        continue;
                    }
                    let k = rs.get("hole_bend_t").unwrap_or(2.5);
                    for b in &flat.bends {
                        let lim = k * t + b.radius;
                        let d = region_distance(c, b.start, b.end) - r;
                        if d >= lim - 1e-6 {
                            continue;
                        }
                        // The bore in the folded part: same radius, nearest the bend (3D).
                        let bend_face = self
                            .b
                            .faces
                            .iter()
                            .position(|n| format!("face:{n}") == b.face);
                        let mut pick: Option<(f64, u32, V)> = None;
                        if let Some(bf) = bend_face.and_then(|i| self.b.shape.face(i as u32).ok()) {
                            for &f in &bores {
                                let Ok(fs) = self.b.shape.face(f) else {
                                    continue;
                                };
                                let Ok(dist) = fs.distance_to(&bf) else {
                                    continue;
                                };
                                let away =
                                    unit(sub(dist.point_on_a, dist.point_on_b)).unwrap_or([0.0; 3]);
                                let score = (dist.distance - d.max(0.0)).abs();
                                if pick.is_none_or(|p| score < p.0) {
                                    pick = Some((score, f, away));
                                }
                            }
                        }
                        let faces: Vec<String> =
                            pick.map(|p| vec![self.face_ref(p.1)]).unwrap_or_default();
                        let mut refs = faces.clone();
                        refs.push(b.face.clone());
                        let shortfall = up01(lim - d + 0.05);
                        found.push(Found {
                            severity: rs.severity("hole_bend_t"),
                            rule: "hole_bend_t",
                            title: format!("Hole {} mm from bend {} (min {} mm)", fmt(d.max(0.0)), b.id, fmt(lim)),
                            message: format!("A Ø{} mm hole's edge is {} mm from bend {} in the flat: under {}·t + r = {} mm it stretches when bent.", fmt(2.0 * r), fmt(d.max(0.0)), b.id, fmt(k), fmt(lim)),
                            measured: Some(d.max(0.0)),
                            limit: Some(lim),
                            unit: "mm",
                            bound: "min",
                            features: faces.first().and_then(|x| self.feature_of(x)).map(|f| vec![f.id.clone()]).unwrap_or_default(),
                            fix: Some(match pick {
                                Some((_, _, away)) => json!({ "kind": "move_hole", "faces": faces, "direction": away.map(|x| (x * 1e6).round() / 1e6), "distance": shortfall, "label": format!("Move hole {} mm from bend {}", fmt(shortfall), b.id) }),
                                None => json!({ "kind": "advice", "text": format!("Move the hole {} mm further from the bend.", fmt(shortfall)) }),
                            }),
                            refs,
                            ..Found::default()
                        });
                    }
                }
                Ok(Outcome::Done(found))
            }
            other => Err(format!("no sheet check `{other}`")),
        }
    }

    /// Bore faces of round holes of radius `r` in the folded part.
    fn bores_for(&self, r: f64) -> Vec<u32> {
        self.descs
            .iter()
            .filter(|d| {
                d.surface == SurfaceType::Cylinder && d.radius.is_some_and(|x| (x - r).abs() < 1e-4)
            })
            .filter(|d| self.group_of(d.index).is_some_and(|g| g.kind == "hole"))
            .map(|d| d.index)
            .collect()
    }
}

/// Distance from a point to the bend region between its start and end lines (0 inside).
fn region_distance(p: [f64; 2], a: [[f64; 2]; 2], b: [[f64; 2]; 2]) -> f64 {
    let seg = |s: [[f64; 2]; 2]| {
        let d = [s[1][0] - s[0][0], s[1][1] - s[0][1]];
        let l2 = (d[0] * d[0] + d[1] * d[1]).max(1e-18);
        let t = (((p[0] - s[0][0]) * d[0] + (p[1] - s[0][1]) * d[1]) / l2).clamp(0.0, 1.0);
        ((p[0] - s[0][0] - d[0] * t).powi(2) + (p[1] - s[0][1] - d[1] * t).powi(2)).sqrt()
    };
    // Inside the strip: on opposite sides of the two lines and within their length.
    let side = |s: [[f64; 2]; 2]| {
        (s[1][0] - s[0][0]) * (p[1] - s[0][1]) - (s[1][1] - s[0][1]) * (p[0] - s[0][0])
    };
    let (sa, sb) = (side(a), side([b[0], b[1]]));
    let along = {
        let d = [a[1][0] - a[0][0], a[1][1] - a[0][1]];
        let l2 = (d[0] * d[0] + d[1] * d[1]).max(1e-18);
        ((p[0] - a[0][0]) * d[0] + (p[1] - a[0][1]) * d[1]) / l2
    };
    let same_dir = {
        let da = [a[1][0] - a[0][0], a[1][1] - a[0][1]];
        let db = [b[1][0] - b[0][0], b[1][1] - b[0][1]];
        da[0] * db[0] + da[1] * db[1] > 0.0
    };
    let between = if same_dir {
        sa * sb < 0.0
    } else {
        sa * sb > 0.0
    };
    if between && (0.0..=1.0).contains(&along) {
        return 0.0;
    }
    seg(a).min(seg(b))
}
