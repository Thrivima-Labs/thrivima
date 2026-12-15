//! R7-B: sheet metal. The rules of a sheet-metal part (thickness, bend
//! radius, K-factor or bend allowance/deduction, gauge, reliefs), its flat
//! pattern and bend table as data, the bend checks, and the Unfold and Fold
//! features. Flanges, hems, sketched bends, jogs and Convert live in
//! `sheet/build.rs`; the DXF/SVG/JSON writers in `sheet/export.rs`.
//!
//! The rules live on the part, and the flat pattern and bend table are a
//! live result of the rebuild, so they never go stale. Bend allowance
//! follows SolidWorks' options.
//!
//! The flat pattern is developed from the folded B-rep itself
//! (`gc_occt::sheet`), so every cut made in the folded state (a hole drilled
//! through a bend) shows in the flat exactly.

use super::{
    add, cross, dot, norm, norm_len3, occ, perr, propagate, scale, sub, Body, BodyKind, Params,
    Regen, SheetMetal, R,
};
use crate::params::{parse_ref, Ref};
use gc_core::Feature;
use gc_occt::{BooleanOp, BooleanOptions, FlatCurve, Shape, Unfolded};
use serde::Serialize;
use std::collections::HashMap;
use std::rc::Rc;

mod build;
pub mod export;
mod form;
pub mod gauge;

/// Feature kinds this module regenerates (besides `flange` and `hem`).
pub fn handles(kind: &str) -> bool {
    matches!(
        kind,
        "sketched_bend" | "jog" | "convert_sheet_metal" | "unfold" | "fold" | "sheet_form"
    )
}

// ---------------------------------------------------------------- rules

/// The rules every bend of a part follows.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Rules {
    pub material: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gauge: Option<String>,
    pub thickness: f64,
    pub bend_radius: f64,
    pub k_factor: f64,
    /// How the bend allowance was given: `k_factor`, `bend_allowance` or `bend_deduction`.
    pub allowance: String,
    /// The 90° bend allowance or deduction that was typed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allowance_value: Option<f64>,
    pub relief: String,
    pub relief_ratio: f64,
    pub corner_relief: String,
    pub corner_relief_size: f64,
    pub min_flange: f64,
    /// Where thickness, radius and K came from ("typed", "gauge table: …").
    pub source: String,
}

impl Default for Rules {
    fn default() -> Self {
        Rules {
            material: "custom".into(),
            gauge: None,
            thickness: 1.5,
            bend_radius: 1.5,
            k_factor: 0.44,
            allowance: "k_factor".into(),
            allowance_value: None,
            relief: "rectangular".into(),
            relief_ratio: 1.0,
            corner_relief: "square".into(),
            corner_relief_size: 0.0,
            min_flange: 2.5 * 1.5 + 1.5,
            source: "typed".into(),
        }
    }
}

/// K-factor from a 90° bend allowance.
pub fn k_from_allowance(ba: f64, r: f64, t: f64) -> f64 {
    (ba / std::f64::consts::FRAC_PI_2 - r) / t
}

/// K-factor from a 90° bend deduction (BD = 2 · OSSB − BA, OSSB = r + t at 90°).
pub fn k_from_deduction(bd: f64, r: f64, t: f64) -> f64 {
    k_from_allowance(2.0 * (r + t) - bd, r, t)
}

impl Rules {
    /// The rules on a `sheet_metal` feature (or one with the same keys).
    pub fn from_params(p: &Params<'_>) -> R<Rules> {
        let material = match p.choice("material") {
            "" => "custom",
            m => m,
        };
        let gauge = match p.choice("gauge") {
            "" | "none" => None,
            g => Some(g),
        };
        let mut r = Rules {
            material: material.to_string(),
            relief: match p.choice("relief") {
                "" => "rectangular".into(),
                x => x.to_string(),
            },
            relief_ratio: p.scalar("relief_ratio").unwrap_or(1.0),
            corner_relief: match p.choice("corner_relief") {
                "" => "square".into(),
                x => x.to_string(),
            },
            corner_relief_size: p.length("corner_relief_size").unwrap_or(0.0).max(0.0),
            allowance: match p.choice("allowance") {
                "" => "k_factor".into(),
                a => a.to_string(),
            },
            ..Rules::default()
        };
        match (material, gauge) {
            ("custom", _) | (_, None) => {
                r.thickness = p.length("thickness").map_err(perr)?;
                r.bend_radius = p.length("bend_radius").map_err(perr)?;
                r.k_factor = p.scalar("k_factor").map_err(perr)?;
                r.source = "typed".into();
            }
            (m, Some(g)) => {
                let row = gauge::lookup(m, g)?;
                r.gauge = Some(row.gauge.to_string());
                r.thickness = row.thickness;
                r.bend_radius = row.bend_radius;
                r.k_factor = row.k_factor;
                r.source = format!("gauge table: {} {} ga", row.material, row.gauge);
            }
        }
        if r.thickness.is_nan() || r.thickness <= 0.0 {
            return Err("sheet thickness must be positive".into());
        }
        if r.bend_radius < 0.0 {
            return Err("bend radius cannot be negative".into());
        }
        match r.allowance.as_str() {
            "bend_allowance" | "bend_deduction" => {
                let v = p.length("allowance_value").map_err(perr)?;
                let k = if r.allowance == "bend_allowance" {
                    k_from_allowance(v, r.bend_radius, r.thickness)
                } else {
                    k_from_deduction(v, r.bend_radius, r.thickness)
                };
                if !(0.0..=1.0).contains(&k) {
                    return Err(format!(
                        "a 90° bend {} of {v} mm at {} mm thick, {} mm radius means a K-factor of {k:.3}, outside 0 to 1; check the value (the neutral axis must lie inside the sheet)",
                        if r.allowance == "bend_allowance" { "allowance" } else { "deduction" },
                        r.thickness,
                        r.bend_radius
                    ));
                }
                r.allowance_value = Some(v);
                r.k_factor = k;
            }
            _ => {}
        }
        if !(0.0..=1.0).contains(&r.k_factor) {
            return Err(format!(
                "K-factor {} must be between 0 and 1 (0.44 suits mild steel)",
                r.k_factor
            ));
        }
        r.min_flange = p
            .length_opt("min_flange")
            .map_err(perr)?
            .unwrap_or(2.5 * r.thickness + r.bend_radius);
        Ok(r)
    }
}

// ---------------------------------------------------------------- model

/// Sheet-metal data beyond the base (flattened into `SheetMetal`'s JSON).
#[derive(Debug, Clone, Default, Serialize)]
pub struct Model {
    /// The feature that holds the rules (`sheet_metal` or `convert_sheet_metal`).
    pub base_feature: String,
    pub rules: Rules,
    /// Name of the face that stays put in the flat (side A).
    pub fixed_face: String,
    pub flat: Option<Flat>,
    pub checks: Vec<Check>,
    /// Straight outer edges a flange or hem can start from.
    pub edges: Vec<FlangeEdge>,
    /// The Unfold feature that laid the part flat (Fold clears it).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unfolded_by: Option<String>,
    #[serde(skip)]
    state: Option<Rc<UnfoldState>>,
    /// Volume bounds added by `sheet_form` features (louvers/lances) outside the flat pattern.
    #[serde(skip)]
    pub(super) formed_volume_min: f64,
    #[serde(skip)]
    pub(super) formed_volume_max: f64,
}

/// What Fold needs to refold an unfolded part.
struct UnfoldState {
    folded: Shape,
    folded_names: Vec<String>,
    flat: Shape,
    unfold: Unfolded,
}

impl std::fmt::Debug for UnfoldState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("UnfoldState")
    }
}

/// The flat pattern, in the flat frame (mm).
#[derive(Debug, Clone, Serialize)]
pub struct Flat {
    /// Origin, x, y and normal (side A) of the flat in the part.
    pub frame: super::Frame,
    pub min: [f64; 2],
    pub max: [f64; 2],
    /// Width and height of the flat's bounding box.
    pub size: [f64; 2],
    pub area: f64,
    /// Outer boundary first, then holes.
    pub loops: Vec<FlatLoop>,
    pub bends: Vec<BendRow>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FlatLoop {
    pub outer: bool,
    /// Closed polyline (first point not repeated).
    pub points: Vec<[f64; 2]>,
    /// The exact edges: lines, arcs, circles, else polylines.
    pub edges: Vec<FlatSeg>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum FlatSeg {
    Line {
        a: [f64; 2],
        b: [f64; 2],
    },
    /// Counter-clockwise from `start_deg` to `end_deg`.
    Arc {
        center: [f64; 2],
        radius: f64,
        start_deg: f64,
        end_deg: f64,
    },
    Circle {
        center: [f64; 2],
        radius: f64,
    },
    Polyline {
        points: Vec<[f64; 2]>,
    },
}

/// One row of the bend table.
#[derive(Debug, Clone, Serialize)]
pub struct BendRow {
    /// `B1`, `B2`… in unfold order.
    pub id: String,
    /// The bend's side-A face (`face:…`): the bend's persistent reference.
    pub face: String,
    /// Every side-A face of the bend (a hole across it splits it).
    pub faces: Vec<String>,
    pub feature: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub feature_name: Option<String>,
    /// `up` folds towards the viewer of the flat (side A), `down` away.
    pub direction: &'static str,
    pub angle: f64,
    pub radius: f64,
    pub k_factor: f64,
    pub allowance: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deduction: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outside_setback: Option<f64>,
    pub length: f64,
    /// Centre line, and the bend region's start and end lines, in the flat.
    pub line: [[f64; 2]; 2],
    pub start: [[f64; 2]; 2],
    pub end: [[f64; 2]; 2],
}

/// An outer edge of the sheet: between a face of the sheet and a thickness face.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FlangeEdge {
    /// `edge:…`
    pub r#ref: String,
    /// The sheet face it lies on (a flange bends towards that face's side).
    pub face: String,
    pub length: f64,
    pub start: [f64; 3],
    pub end: [f64; 3],
    pub mid: [f64; 3],
    /// Canonical direction along the edge (`start` → `end`, matching `start_offset` → `end_offset`).
    pub dir: [f64; 3],
    /// Facing like the fixed face (`a`), the other way (`b`), or on a flange (`flange`).
    pub side: &'static str,
    /// On the face's outer boundary (not the rim of a hole or cut-out).
    pub outline: bool,
}

/// Checks whether planar face `fi_s` is locally `t` wide along `-nm` at edge `ei`, even if
/// `fi_s` merged coplanarly with an adjacent wall or was trimmed by a tapered/chamfered cut.
#[allow(clippy::too_many_arguments)]
fn is_local_thickness_face(
    shape: &Shape,
    fds: &[gc_occt::FaceDescriptor],
    eds: &[gc_occt::EdgeDescriptor],
    ei: u32,
    ed: &gc_occt::EdgeDescriptor,
    dir: [f64; 3],
    nm: [f64; 3],
    fi_s: u32,
    t: f64,
) -> bool {
    let Ok(s_edges) = shape.edges_of_face(fi_s) else {
        return false;
    };
    let [mut a0, mut a1] = [dot(ed.start, dir), dot(ed.end, dir)];
    if a0 > a1 {
        std::mem::swap(&mut a0, &mut a1);
    }
    let tol = 1e-3 * t.max(1.0);
    for ek in s_edges {
        if ek == ei {
            continue;
        }
        let Some(ek_d) = eds.get(ek as usize) else {
            continue;
        };
        let Some(ek_dir) = ek_d.direction else {
            continue;
        };
        if dot(ek_dir, dir).abs() <= 0.9999 {
            continue;
        }
        let delta = sub(ek_d.mid, ed.mid);
        let d_perp = sub(delta, scale(dir, dot(delta, dir)));
        if norm_len3(add(d_perp, scale(nm, t))) > tol {
            continue;
        }
        let [mut b0, mut b1] = [dot(ek_d.start, dir), dot(ek_d.end, dir)];
        if b0 > b1 {
            std::mem::swap(&mut b0, &mut b1);
        }
        if a1.min(b1) - a0.max(b0) <= 1e-3 {
            continue;
        }
        if let Ok(adj) = shape.faces_of_edge(ek) {
            if adj.into_iter().any(|fi_opp| {
                fi_opp != fi_s
                    && fds
                        .get(fi_opp as usize)
                        .and_then(|d| d.normal)
                        .is_some_and(|no| dot(no, nm) < -0.9999)
            }) {
                return true;
            }
        }
    }
    false
}

/// The two faces at a straight edge: (sheet face normal, thickness face normal, sheet face index),
/// or None when it is not an outer edge of a `t`-thick sheet.
pub(super) fn edge_faces_of(
    shape: &Shape,
    fds: &[gc_occt::FaceDescriptor],
    eds: &[gc_occt::EdgeDescriptor],
    ei: u32,
    dir: [f64; 3],
    t: f64,
    prefer: [f64; 3],
) -> Option<([f64; 3], [f64; 3], u32)> {
    let ed = eds.get(ei as usize)?;
    let mut cands = Vec::new();
    for fi in shape.faces_of_edge(ei).ok()? {
        let fd = &fds[fi as usize];
        let (Some(nrm), gc_occt::SurfaceType::Plane) = (fd.normal, fd.surface) else {
            return None;
        };
        let perp = norm(cross(nrm, dir));
        let vs = shape.face(fi).ok()?.vertices().ok()?;
        let (lo, hi) = vs.iter().fold((f64::MAX, f64::MIN), |(lo, hi), v| {
            (lo.min(dot(*v, perp)), hi.max(dot(*v, perp)))
        });
        cands.push((nrm, ((hi - lo) - t).abs() < 1e-4 * t.max(1.0), fi));
    }
    if cands.len() != 2 {
        return None;
    }
    let mut is_t = [cands[0].1, cands[1].1];
    // When planar thickness faces merge across corners/steps or meet tapered cuts, check local `t`
    // width at edge `ei` via the parallel edge on the opposite sheet face.
    if dot(cands[0].0, cands[1].0).abs() < 1e-3 {
        if !is_t[0] {
            is_t[0] =
                is_local_thickness_face(shape, fds, eds, ei, ed, dir, cands[1].0, cands[0].2, t);
        }
        if !is_t[1] {
            is_t[1] =
                is_local_thickness_face(shape, fds, eds, ei, ed, dir, cands[0].0, cands[1].2, t);
        }
    }
    match (is_t[0], is_t[1]) {
        (false, true) => Some((cands[0].0, cands[1].0, cands[0].2)),
        (true, false) => Some((cands[1].0, cands[0].0, cands[1].2)),
        (true, true) if dot(cands[0].0, prefer).abs() > dot(cands[1].0, prefer).abs() => {
            Some((cands[0].0, cands[1].0, cands[0].2))
        }
        (true, true) => Some((cands[1].0, cands[0].0, cands[1].2)),
        _ => None,
    }
}

fn flange_edges(body: &Body, sm: &SheetMetal) -> Vec<FlangeEdge> {
    let (Ok(eds), Ok(fds)) = (body.shape.edges(), body.shape.faces()) else {
        return vec![];
    };
    if eds.len() > 600 {
        return vec![];
    }
    let names = super::edge_names(body);
    let side_a = fixed_face_index(body, sm)
        .and_then(|i| fds.get(i as usize))
        .and_then(|d| d.normal.map(|n| (n, d.centroid)));
    let mut outer_mids: HashMap<u32, Vec<[f64; 3]>> = HashMap::new();
    let mut out = Vec::new();
    for e in &eds {
        let Some(e_dir) = e.direction else { continue };
        let Some((n, s, fi)) = edge_faces_of(
            &body.shape,
            &fds,
            &eds,
            e.index,
            e_dir,
            sm.thickness,
            sm.frame.n,
        ) else {
            continue;
        };
        let dir = norm(cross(n, s));
        let (start, end) = if dot(e_dir, dir) >= 0.0 {
            (e.start, e.end)
        } else {
            (e.end, e.start)
        };
        let side = match side_a {
            Some((na, _)) if dot(n, na) > 0.9999 => "a",
            Some((na, _)) if dot(n, na) < -0.9999 => "b",
            _ => "flange",
        };
        let mids = outer_mids.entry(fi).or_insert_with(|| {
            body.shape
                .face(fi)
                .and_then(|f| f.outer_wire())
                .and_then(|w| w.edges())
                .map(|es| es.iter().map(|x| x.mid).collect())
                .unwrap_or_default()
        });
        let outline = mids.iter().any(|m| norm_len3(sub(*m, e.mid)) < 1e-6);
        out.push(FlangeEdge {
            outline,
            r#ref: format!(
                "edge:{}",
                names.get(e.index as usize).cloned().unwrap_or_default()
            ),
            face: format!(
                "face:{}",
                body.faces.get(fi as usize).cloned().unwrap_or_default()
            ),
            length: e.length,
            start,
            end,
            mid: e.mid,
            dir,
            side,
        });
    }
    // Keep outer perimeter edges before hole/cutout rims so truncation never drops boundary edges.
    out.sort_by_key(|e| {
        (
            !e.outline,
            match e.side {
                "a" => 0,
                "flange" => 1,
                _ => 2,
            },
        )
    });
    out
}

/// A structured warning about the part (bend checks).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Check {
    /// `overlap`, `short_flange`, `relief_missing`, `collision`, `extra_material`,
    /// `not_developable`, `unfold_failed`.
    pub kind: &'static str,
    pub message: String,
    /// What to change.
    pub fix: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bend: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub feature: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<[f64; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<f64>,
}

impl Check {
    fn new(kind: &'static str, message: String, fix: impl Into<String>) -> Check {
        Check {
            kind,
            message,
            fix: fix.into(),
            bend: None,
            feature: None,
            at: None,
            value: None,
        }
    }
}

/// Outside setback (r + t) · tan(θ / 2), with θ capped at 90° (measured from
/// the outside tangent past 90°, as SolidWorks does).
pub fn outside_setback(r: f64, t: f64, theta: f64) -> f64 {
    (r + t) * (theta.min(std::f64::consts::FRAC_PI_2) / 2.0).tan()
}

/// The new sheet of a `sheet_metal` base feature.
pub(super) fn base_sheet(
    p: &Params<'_>,
    fid: &str,
    frame: super::Frame,
    outline: Vec<[f64; 2]>,
) -> R<SheetMetal> {
    let rules = Rules::from_params(p)?;
    Ok(SheetMetal {
        thickness: rules.thickness,
        bend_radius: rules.bend_radius,
        k_factor: rules.k_factor,
        frame,
        outline,
        flanges: vec![],
        model: Model {
            base_feature: fid.to_string(),
            fixed_face: format!("{fid}.end"),
            rules,
            ..Model::default()
        },
    })
}

// ---------------------------------------------------------------- flat & checks

fn fixed_face_index(body: &Body, sm: &SheetMetal) -> Option<u32> {
    let want = sm.model.fixed_face.as_str();
    let descs = body.face_descriptors();
    // A face split by later cuts keeps its name on every piece (`name#2`…): the biggest stays.
    let by_name = body
        .faces
        .iter()
        .enumerate()
        .filter(|(_, n)| *n == want || (n.starts_with(want) && n[want.len()..].starts_with('#')))
        .filter_map(|(i, _)| descs.get(i))
        .filter(|d| d.surface == gc_occt::SurfaceType::Plane)
        .max_by(|a, b| a.area.total_cmp(&b.area));
    if let Some(d) = by_name {
        return Some(d.index);
    }
    // The fixed face was cut away: the biggest flat face facing the same way.
    descs
        .iter()
        .filter(|d| d.surface == gc_occt::SurfaceType::Plane)
        .filter(|d| d.normal.is_some_and(|n| dot(n, sm.frame.n) > 0.9999))
        .max_by(|a, b| a.area.total_cmp(&b.area))
        .map(|d| d.index)
}

fn angle_deg(c: [f64; 2], p: [f64; 2]) -> f64 {
    (p[1] - c[1]).atan2(p[0] - c[0]).to_degrees()
}

fn seg_of(e: &gc_occt::FlatEdge) -> FlatSeg {
    match &e.curve {
        FlatCurve::Line(a, b) => FlatSeg::Line { a: *a, b: *b },
        FlatCurve::Circle { center, radius } => FlatSeg::Circle {
            center: *center,
            radius: *radius,
        },
        FlatCurve::Arc {
            start,
            mid,
            end,
            center,
            radius,
        } => {
            let (a0, am, a1) = (
                angle_deg(*center, *start),
                angle_deg(*center, *mid),
                angle_deg(*center, *end),
            );
            // Counter-clockwise from a0 passes through am before a1?
            let ccw_span = |from: f64, to: f64| (to - from).rem_euclid(360.0);
            let (s, e) = if ccw_span(a0, am) <= ccw_span(a0, a1) {
                (a0, a1)
            } else {
                (a1, a0)
            };
            FlatSeg::Arc {
                center: *center,
                radius: *radius,
                start_deg: s,
                end_deg: e,
            }
        }
        FlatCurve::Other => FlatSeg::Polyline {
            points: e.points.clone(),
        },
    }
}

/// Is `p` inside the flat (inside an outer loop and outside every hole)?
pub fn flat_contains(flat: &Flat, p: [f64; 2]) -> bool {
    fn inside(poly: &[[f64; 2]], p: [f64; 2]) -> bool {
        let mut c = false;
        let n = poly.len();
        for i in 0..n {
            let (a, b) = (poly[i], poly[(i + 1) % n]);
            if (a[1] > p[1]) != (b[1] > p[1]) {
                let x = a[0] + (p[1] - a[1]) / (b[1] - a[1]) * (b[0] - a[0]);
                if p[0] < x {
                    c = !c;
                }
            }
        }
        c
    }
    let mut n = 0i32;
    for l in &flat.loops {
        if inside(&l.points, p) {
            n += if l.outer { 1 } else { -1 };
        }
    }
    n > 0
}

fn feature_of_face(face: &str) -> &str {
    face.split('.').next().unwrap_or(face)
}

fn flat_of(u: &Unfolded, faces: &[String], sm: &SheetMetal, names: &super::FeatureNames) -> Flat {
    let mut loops: Vec<FlatLoop> = Vec::new();
    let mut current: Option<u32> = None;
    for e in &u.edges {
        if current != Some(e.loop_index) {
            loops.push(FlatLoop {
                outer: e.outer,
                points: vec![],
                edges: vec![],
            });
            current = Some(e.loop_index);
        }
        let l = loops.last_mut().expect("a loop");
        for p in &e.points {
            if l.points
                .last()
                .is_none_or(|q| (q[0] - p[0]).hypot(q[1] - p[1]) > 1e-9)
            {
                l.points.push(*p);
            }
        }
        l.edges.push(seg_of(e));
    }
    for l in &mut loops {
        if l.points.len() > 1 {
            let (a, b) = (l.points[0], *l.points.last().expect("points"));
            if (a[0] - b[0]).hypot(a[1] - b[1]) < 1e-9 {
                l.points.pop();
            }
        }
    }
    // A hole drilled before a bend comes back from the bend as free-form pieces: one circle again.
    for l in &mut loops {
        if l.outer
            || l.points.len() < 8
            || l.edges.iter().all(|e| matches!(e, FlatSeg::Circle { .. }))
        {
            continue;
        }
        // The centre: an exact arc of the loop's when it has one, else a least-squares circle.
        let (c, r) = match l.edges.iter().find_map(|e| match e {
            FlatSeg::Arc { center, radius, .. } => Some((*center, *radius)),
            _ => None,
        }) {
            Some(cr) => cr,
            None => match fit_circle(&l.points) {
                Some(cr) => cr,
                None => continue,
            },
        };
        if l.points
            .iter()
            .all(|p| ((p[0] - c[0]).hypot(p[1] - c[1]) - r).abs() < 1e-5)
        {
            l.edges = vec![FlatSeg::Circle {
                center: c,
                radius: r,
            }];
        }
    }
    loops.sort_by_key(|l| !l.outer);
    let (mut min, mut max) = ([f64::MAX; 2], [f64::MIN; 2]);
    for l in &loops {
        for p in &l.points {
            for k in 0..2 {
                min[k] = min[k].min(p[k]);
                max[k] = max[k].max(p[k]);
            }
        }
    }
    let t = sm.thickness;
    let bends = u
        .bends
        .iter()
        .enumerate()
        .map(|(i, b)| {
            let face = faces.get(b.face as usize).cloned().unwrap_or_default();
            let feature = feature_of_face(&face).to_string();
            let theta = b.angle;
            let ba = theta * b.neutral_radius;
            let ossb =
                (theta < std::f64::consts::PI - 1e-6).then(|| (b.radius + t) * (theta / 2.0).tan());
            BendRow {
                id: format!("B{}", i + 1),
                face: format!("face:{face}"),
                faces: vec![format!("face:{face}")],
                feature_name: names.get(&feature).cloned(),
                feature,
                direction: if b.up { "up" } else { "down" },
                angle: theta.to_degrees(),
                radius: b.radius,
                k_factor: (b.neutral_radius - b.radius) / t,
                allowance: ba,
                deduction: ossb.map(|o| 2.0 * o - ba),
                outside_setback: ossb,
                length: b.length,
                line: b.center,
                start: b.start,
                end: b.end,
            }
        })
        .collect();
    let bends = merge_bends(bends);
    let y = super::cross(u.frame.z, u.frame.x);
    Flat {
        frame: super::Frame {
            origin: u.frame.origin,
            x: u.frame.x,
            y,
            n: u.frame.z,
        },
        min,
        max,
        size: [max[0] - min[0], max[1] - min[1]],
        area: u.area,
        loops,
        bends,
    }
}

/// Least-squares circle through points (Kåsa): centre and radius.
fn fit_circle(pts: &[[f64; 2]]) -> Option<([f64; 2], f64)> {
    // Solve for a, b, c in x² + y² = 2ax + 2by + c, relative to the first point for conditioning.
    let o = pts[0];
    let (mut m, mut v) = ([[0.0; 3]; 3], [0.0; 3]);
    for p in pts {
        let (x, y) = (p[0] - o[0], p[1] - o[1]);
        let row = [2.0 * x, 2.0 * y, 1.0];
        let rhs = x * x + y * y;
        for i in 0..3 {
            for j in 0..3 {
                m[i][j] += row[i] * row[j];
            }
            v[i] += row[i] * rhs;
        }
    }
    let det = |m: &[[f64; 3]; 3]| {
        m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
            - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
            + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
    };
    let d = det(&m);
    if d.abs() < 1e-300 {
        return None;
    }
    let solve = |k: usize| {
        let mut mk = m;
        for (i, row) in mk.iter_mut().enumerate() {
            row[k] = v[i];
        }
        det(&mk) / d
    };
    let (a, b, c) = (solve(0), solve(1), solve(2));
    let r2 = c + a * a + b * b;
    (r2 > 0.0).then(|| ([a + o[0], b + o[1]], r2.sqrt()))
}

/// A bend cut in two by a hole across it is one bend: rows on one line merge.
fn merge_bends(rows: Vec<BendRow>) -> Vec<BendRow> {
    let mut out: Vec<BendRow> = Vec::new();
    for r in rows {
        let d = [r.line[1][0] - r.line[0][0], r.line[1][1] - r.line[0][1]];
        let len = d[0].hypot(d[1]).max(1e-12);
        let dir = [d[0] / len, d[1] / len];
        let on_line = |p: [f64; 2], q: [f64; 2]| {
            ((p[0] - q[0]) * dir[1] - (p[1] - q[1]) * dir[0]).abs() < 1e-6
        };
        let same = out.iter_mut().find(|o| {
            o.direction == r.direction
                && (o.angle - r.angle).abs() < 1e-6
                && (o.radius - r.radius).abs() < 1e-6
                && on_line(o.line[0], r.line[0])
                && on_line(o.line[1], r.line[0])
                && on_line(o.start[0], r.start[0])
        });
        match same {
            None => out.push(r),
            Some(o) => {
                // Extend every line of `o` over both, along the bend.
                let t = |p: [f64; 2]| p[0] * dir[0] + p[1] * dir[1];
                let span = |a: [[f64; 2]; 2], b: [[f64; 2]; 2]| {
                    let pts = [a[0], a[1], b[0], b[1]];
                    let lo = *pts
                        .iter()
                        .min_by(|x, y| t(**x).total_cmp(&t(**y)))
                        .expect("points");
                    let hi = *pts
                        .iter()
                        .max_by(|x, y| t(**x).total_cmp(&t(**y)))
                        .expect("points");
                    [lo, hi]
                };
                o.line = span(o.line, r.line);
                o.start = span(o.start, r.start);
                o.end = span(o.end, r.end);
                o.length = t(o.line[1]) - t(o.line[0]);
                o.faces.extend(r.faces);
            }
        }
    }
    for (i, o) in out.iter_mut().enumerate() {
        o.id = format!("B{}", i + 1);
    }
    out
}

fn expected_sheet_volume(u: &Unfolded, t: f64) -> f64 {
    let bend_area: f64 = u.bends.iter().map(|b| b.flat_area).sum();
    t * (u.faces_area - bend_area)
        + u.bends
            .iter()
            .map(|b| b.flat_area * t * (b.radius + t / 2.0) / b.neutral_radius.max(1e-9))
            .sum::<f64>()
}

fn opposite_fixed_face_index(body: &Body, fi_a: u32, sm: &SheetMetal) -> Option<u32> {
    let descs = body.face_descriptors();
    let da = descs.get(fi_a as usize)?;
    let na = da.normal?;
    let t = sm.thickness;
    descs
        .iter()
        .filter(|d| d.index != fi_a && d.surface == gc_occt::SurfaceType::Plane)
        .filter(|d| d.normal.is_some_and(|nb| dot(nb, na) < -0.9999))
        .filter(|d| (dot(sub(da.centroid, d.centroid), na) - t).abs() < 1e-3 * t.max(1.0))
        .max_by(|a, b| a.area.total_cmp(&b.area))
        .map(|d| d.index)
}

fn checks_of(u: &Unfolded, flat: &Flat, body: &Body, sm: &SheetMetal, fi_a: u32) -> Vec<Check> {
    let t = sm.thickness;
    let mut out: Vec<Check> = u
        .warnings
        .iter()
        .map(|w| {
            Check::new(
                "not_developable",
                format!("Not in the flat pattern: {w}."),
                "Use flat faces and cylindrical bends only, or remove the rounded or curved face (edge fillets on a sheet are not bends).",
            )
        })
        .collect();
    let overlap = u.faces_area - u.area;
    if overlap > 1e-4 * u.area.max(1.0) + 1e-3 {
        let mut c = Check::new(
            "overlap",
            format!("The flat pattern overlaps itself by {overlap:.2} mm²: flanges or tabs land on each other when unfolded, so it cannot be cut from one sheet."),
            "Use open corners or corner relief where flanges meet, or shorten or offset the flanges that overlap.",
        );
        c.value = Some(overlap);
        out.push(c);
    }
    let frame = &flat.frame;
    let to2 = |p: [f64; 3]| {
        let d = sub(p, frame.origin);
        [dot(d, frame.x), dot(d, frame.y)]
    };
    let dist_to_line = |p: [f64; 2], l: [[f64; 2]; 2]| {
        let d = [l[1][0] - l[0][0], l[1][1] - l[0][1]];
        let len = d[0].hypot(d[1]).max(1e-12);
        ((p[0] - l[0][0]) * d[1] - (p[1] - l[0][1]) * d[0]).abs() / len
    };
    for b in &u.bends {
        let name = format!(
            "face:{}",
            body.faces
                .get(b.face as usize)
                .map(String::as_str)
                .unwrap_or("")
        );
        let Some(row) = flat.bends.iter().find(|r| r.faces.contains(&name)) else {
            continue;
        };
        // Short flange: the flat after the bend, plus the outside setback.
        if b.angle < 170f64.to_radians() {
            for (fi, f) in u.faces.iter().enumerate() {
                if f.bend || f.parent != Some(b.face) {
                    continue;
                }
                let Ok(ff) = u.faces_flat.face(fi as u32) else {
                    continue;
                };
                let plate = ff
                    .vertices()
                    .unwrap_or_default()
                    .into_iter()
                    .map(|v| dist_to_line(to2(v), b.end))
                    .fold(0.0, f64::max);
                let outside = plate + outside_setback(b.radius, t, b.angle);
                if outside < sm.model.rules.min_flange - 1e-6 {
                    let mut c = Check::new(
                        "short_flange",
                        format!(
                            "The flange after bend {} is {outside:.2} mm long (outside), shorter than the {:.2} mm minimum for {t} mm sheet with r {} (2.5 t + r): a press brake cannot hold it.",
                            row.id, sm.model.rules.min_flange, b.radius
                        ),
                        format!("Make it at least {:.2} mm, or lower Minimum flange in the sheet rules if your shop can bend it.", sm.model.rules.min_flange),
                    );
                    c.bend = Some(row.face.clone());
                    c.feature = Some(row.feature.clone());
                    c.value = Some(outside);
                    out.push(c);
                }
            }
        }
        // Relief: material that goes on past the end of a bend tears.
        let c = b.center;
        let d = [c[1][0] - c[0][0], c[1][1] - c[0][1]];
        let len = d[0].hypot(d[1]);
        if len > 1e-9 {
            let delta = (0.25 * t).max(0.05);
            let dir = [d[0] / len, d[1] / len];
            for p in [
                [c[0][0] - dir[0] * delta, c[0][1] - dir[1] * delta],
                [c[1][0] + dir[0] * delta, c[1][1] + dir[1] * delta],
            ] {
                if flat_contains(flat, p) {
                    let mut ch = Check::new(
                        "relief_missing",
                        format!(
                            "Bend {} ends inside material at ({:.2}, {:.2}) in the flat: the sheet tears there when it is bent.",
                            row.id, p[0], p[1]
                        ),
                        "Add a bend relief (sheet rules: Bend relief rectangular or obround), a corner relief where flanges meet, or run the bend to the edge.",
                    );
                    ch.bend = Some(row.face.clone());
                    ch.feature = Some(row.feature.clone());
                    ch.at = Some(p);
                    out.push(ch);
                }
            }
        }
    }
    // Collision: folding conserves the flat's material (exactly so at K = 0.5);
    // less material than the flat means folded walls overlap and were merged.
    if u.warnings.is_empty() {
        let exp_a = expected_sheet_volume(u, t);
        if let Ok(v) = body.shape.volume() {
            let mut expected = exp_a;
            let tol0 = 0.003 * exp_a + 1e-3;
            if (v - exp_a).abs() > tol0 {
                if let Some(fi_b) = opposite_fixed_face_index(body, fi_a, sm) {
                    let fr = gc_occt::Frame::with_x(sm.frame.origin, sm.frame.n, sm.frame.x);
                    if let Ok(u_b) = body.shape.sheet_unfold(fi_b, &fr, t, sm.k_factor) {
                        if u_b.warnings.is_empty() {
                            // Average Side A & Side B expected volumes so angled miter bevels and
                            // chamfered wall edges don't trigger false collision/extra_material.
                            expected = 0.5 * (exp_a + expected_sheet_volume(&u_b, t));
                        }
                    }
                }
            }
            let expected_lo = expected + sm.model.formed_volume_min;
            let expected_hi = expected + sm.model.formed_volume_max;
            let tol = 0.003 * expected_hi + 1e-3;
            if v < expected_lo - tol {
                let mut c = Check::new(
                    "collision",
                    format!(
                        "Material collides when folded: the part is {:.1} mm³ smaller than its flat pattern, so walls, flanges or bends overlap.",
                        expected_lo - v
                    ),
                    "Use open corners or offsets where flanges meet, shorten the colliding flanges, or add corner relief.",
                );
                c.value = Some(expected_lo - v);
                out.push(c);
            } else if v > expected_hi + tol {
                let mut c = Check::new(
                    "extra_material",
                    format!(
                        "The part has {:.1} mm³ that is not in the flat pattern: material not joined to the sheet along a face, or not sheet of this thickness (bosses, ribs).",
                        v - expected_hi
                    ),
                    "Model it as a separate part, or remove it before unfolding.",
                );
                c.value = Some(v - expected_hi);
                out.push(c);
            }
        }
    }
    out
}

impl Regen {
    /// After the last feature: flat pattern, bend table and bend checks of every sheet.
    pub(super) fn sheet_finish(&mut self) {
        let names = self.feature_names.clone();
        for b in &mut self.bodies {
            let Some(sm) = b.sheet.clone() else { continue };
            if sm.model.unfolded_by.is_some() {
                continue;
            }
            let mut checks = sm.model.checks.clone();
            let flat = match fixed_face_index(b, &sm) {
                None => {
                    checks.push(Check::new(
                        "unfold_failed",
                        "The flat pattern needs a flat face of the sheet to stay fixed, and none is left.".into(),
                        "Keep a flat face of the base flange, or convert the part again with a fixed face.",
                    ));
                    None
                }
                Some(fi) => {
                    let fr = gc_occt::Frame::with_x(sm.frame.origin, sm.frame.n, sm.frame.x);
                    match b.shape.sheet_unfold(fi, &fr, sm.thickness, sm.k_factor) {
                        Ok(u) => {
                            let flat = flat_of(&u, &b.faces, &sm, &names);
                            checks.extend(checks_of(&u, &flat, b, &sm, fi));
                            Some(flat)
                        }
                        Err(e) => {
                            checks.push(Check::new(
                                "unfold_failed",
                                format!("The part does not unfold: {e}."),
                                "Check that it is one sheet of constant thickness with cylindrical bends.",
                            ));
                            None
                        }
                    }
                }
            };
            let edges = flange_edges(b, &sm);
            if let Some(s) = b.sheet.as_mut() {
                s.model.flat = flat;
                s.model.checks = checks;
                s.model.edges = edges;
            }
        }
    }

    /// The sheet body a feature works on: `body` ref, else the first sheet.
    fn sheet_body(&self, p: &Params<'_>, want_unfolded: Option<bool>) -> R<usize> {
        if let Some(r) = p.refs("body").first() {
            let Ref::Body(id) = parse_ref(r) else {
                return Err(format!("`{r}` is not a part"));
            };
            let bi = self
                .body_index(id)
                .ok_or_else(|| format!("part `{id}` no longer exists — reselect it"))?;
            if self.bodies[bi].sheet.is_none() {
                return Err(format!(
                    "{} is not a sheet-metal part",
                    self.bodies[bi].name
                ));
            }
            return Ok(bi);
        }
        self.bodies
            .iter()
            .position(|b| {
                b.sheet.as_ref().is_some_and(|s| {
                    want_unfolded.is_none_or(|w| s.model.unfolded_by.is_some() == w)
                })
            })
            .ok_or_else(|| match want_unfolded {
                Some(true) => "no unfolded sheet-metal part to fold: add Unfold first".to_string(),
                _ => {
                    "no sheet-metal part: start one with Sheet metal base or Convert to sheet metal"
                        .to_string()
                }
            })
    }

    pub(super) fn sheet_feature(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        match f.kind.as_str() {
            "sketched_bend" => self.sketched_bend(f, p),
            "jog" => self.jog(f, p),
            "convert_sheet_metal" => self.convert_sheet_metal(f, p),
            "unfold" => self.unfold_feature(f, p),
            "fold" => self.fold_feature(f, p),
            "sheet_form" => self.sheet_form(f, p),
            other => Err(format!("unknown sheet-metal feature `{other}`")),
        }
    }

    fn unfold_feature(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let bi = self.sheet_body(p, Some(false))?;
        let sm = self.bodies[bi].sheet.clone().expect("sheet body");
        let fi = fixed_face_index(&self.bodies[bi], &sm)
            .ok_or("the sheet has no flat face left to keep fixed")?;
        let fr = gc_occt::Frame::with_x(sm.frame.origin, sm.frame.n, sm.frame.x);
        let u = occ(self.bodies[bi]
            .shape
            .sheet_unfold(fi, &fr, sm.thickness, sm.k_factor))?;
        let flat = flat_of(&u, &self.bodies[bi].faces, &sm, &self.feature_names);
        let checks = checks_of(&u, &flat, &self.bodies[bi], &sm, fi);
        // Name the flat's faces: side A, side B, and the edges' walls.
        let n = u.frame.z;
        let o = u.frame.origin;
        let descs = occ(u.flat.faces())?;
        let mut names: Vec<String> = descs
            .iter()
            .map(|d| match d.normal {
                Some(m) if dot(m, n) > 0.9999 && dot(sub(d.centroid, o), n).abs() < 1e-6 => {
                    format!("{fid}.top")
                }
                Some(m) if dot(m, n) < -0.9999 => format!("{fid}.bottom"),
                _ => format!("{fid}.side"),
            })
            .collect();
        super::dedupe(&u.flat, &mut names);
        let state = UnfoldState {
            folded: self.bodies[bi].shape.clone(),
            folded_names: self.bodies[bi].faces.clone(),
            flat: u.flat.clone(),
            unfold: u.clone(),
        };
        let b = &mut self.bodies[bi];
        b.shape = u.flat;
        b.faces = names;
        let s = b.sheet.as_mut().expect("sheet");
        s.model.unfolded_by = Some(fid.to_string());
        s.model.state = Some(Rc::new(state));
        s.model.flat = Some(flat);
        s.model.checks = checks;
        Ok(None)
    }

    fn fold_feature(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let bi = self.sheet_body(p, Some(true))?;
        let sm = self.bodies[bi].sheet.clone().expect("sheet body");
        let state = sm
            .model
            .state
            .clone()
            .ok_or("this part was not unfolded in this Component")?;
        let t = sm.thickness;
        let now = self.bodies[bi].shape.clone();
        let opts = BooleanOptions {
            fuzzy: Some(1e-6),
            parallel: true,
        };
        // What the flat lost since Unfold, carried onto each flat and bend.
        let removed = occ(state
            .flat
            .boolean(BooleanOp::Cut, std::slice::from_ref(&now), &opts))?
        .shape;
        let added =
            occ(now.boolean(BooleanOp::Cut, std::slice::from_ref(&state.flat), &opts))?.shape;
        let mut note = None;
        if added.volume().unwrap_or(0.0) > 1e-6 {
            note = Some(
                "material added while the part was flat is not folded (only cuts are)".to_string(),
            );
        }
        let n = state.unfold.frame.z;
        let mut tools: Vec<Shape> = Vec::new();
        if removed.volume().unwrap_or(0.0) > 1e-9 {
            for (i, rec) in state.unfold.faces.iter().enumerate() {
                let face = occ(state.unfold.faces_flat.face(i as u32))?;
                // The region of this face through the thickness (a hair more, for clean booleans).
                let region = occ(face.extrude(super::scale(n, -(t + 2e-4))))?.shape;
                let region = occ(region.translated(super::scale(n, 1e-4)))?;
                let piece =
                    occ(removed.boolean(BooleanOp::Common, std::slice::from_ref(&region), &opts))?
                        .shape;
                if piece.volume().unwrap_or(0.0) <= 1e-9 {
                    continue;
                }
                if rec.bend {
                    let Some(b) = state.unfold.bends.iter().find(|b| b.face == rec.face) else {
                        continue;
                    };
                    // The piece's side-A faces, wrapped onto the bend.
                    let top: Vec<Shape> = occ(piece.faces())?
                        .iter()
                        .filter(|d| {
                            d.normal.is_some_and(|m| dot(m, n) > 0.9999)
                                && dot(sub(d.centroid, state.unfold.frame.origin), n).abs() < 1e-6
                        })
                        .filter_map(|d| piece.face(d.index).ok())
                        .collect();
                    if top.is_empty() {
                        note = Some("a cut that does not reach the top of the flat across a bend is not folded".into());
                        continue;
                    }
                    let flat_fr = gc_occt::Frame::with_x(b.flat_origin, n, b.flat_s);
                    let bend_fr = gc_occt::Frame::with_x(b.fold_origin, b.fold_n, b.fold_s);
                    let faces = occ(Shape::compound(&top))?;
                    tools.push(occ(faces.sheet_wrap(
                        &flat_fr,
                        &bend_fr,
                        b.radius,
                        t,
                        b.neutral_radius,
                        b.up,
                    ))?);
                } else if let Some(m) = rec.to_folded {
                    tools.push(occ(piece.transform(&m))?.shape);
                }
            }
        }
        let b = &mut self.bodies[bi];
        if tools.is_empty() {
            b.shape = state.folded.clone();
            b.faces = state.folded_names.clone();
        } else {
            let res = occ(state.folded.boolean(BooleanOp::Cut, &tools, &opts))?;
            let names = propagate(&res, &[&state.folded_names], &[], fid, "fold");
            b.shape = res.shape;
            b.faces = names;
        }
        let s = b.sheet.as_mut().expect("sheet");
        s.model.unfolded_by = None;
        s.model.state = None;
        s.model.checks.clear();
        Ok(note)
    }
}

/// The flat solid of a sheet body laid in world XY (flat x → X, y → Y, side A up at Z 0),
/// and its bend centre lines there: a drawing's flat-pattern view.
pub fn flat_in_world(b: &Body) -> R<(Shape, Vec<[[f64; 3]; 2]>)> {
    let sm = b.sheet.as_ref().ok_or("not a sheet-metal part")?;
    let flat = sm.model.flat.as_ref().ok_or_else(|| {
        sm.model
            .checks
            .iter()
            .find(|c| c.kind == "unfold_failed")
            .map(|c| c.message.clone())
            .unwrap_or_else(|| "the part has no flat pattern".into())
    })?;
    let solid = if sm.model.unfolded_by.is_some() {
        b.shape.clone()
    } else {
        let fi = fixed_face_index(b, sm).ok_or("the sheet has no flat face left to keep fixed")?;
        let fr = gc_occt::Frame::with_x(sm.frame.origin, sm.frame.n, sm.frame.x);
        occ(b.shape.sheet_unfold(fi, &fr, sm.thickness, sm.k_factor))?.flat
    };
    let f = &flat.frame;
    let mut m = gc_occt::ops::IDENTITY;
    for (i, axis) in [f.x, f.y, f.n].iter().enumerate() {
        for k in 0..3 {
            m[i * 4 + k] = axis[k];
        }
        m[i * 4 + 3] = -dot(*axis, f.origin);
    }
    let shape = occ(solid.transform(&m))?.shape;
    let bends = flat
        .bends
        .iter()
        .map(|r| {
            [
                [r.line[0][0], r.line[0][1], 0.0],
                [r.line[1][0], r.line[1][1], 0.0],
            ]
        })
        .collect();
    Ok((shape, bends))
}

/// Bodies that are sheets (for the server and exports).
pub fn sheet_bodies(rg: &Regen) -> impl Iterator<Item = &Body> {
    rg.bodies
        .iter()
        .filter(|b| b.kind == BodyKind::Sheet || b.sheet.is_some())
}
