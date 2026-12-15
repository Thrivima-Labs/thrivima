//! R7-F: 3D MBD / PMI on a Component, modelled on SolidWorks MBD
//! (DimXpert). Items live in the Component's `pmi`
//! collection (written with `set_entry`, so every change is an op with an
//! exact inverse) and attach to faces and edges by persistent refs:
//!
//! * dimensions: linear (between two features, or an edge's length),
//!   diameter, radius, angle; nominal from the model unless overridden;
//!   tolerances as gc-drawing's `Tolerance`;
//! * GD&T feature control frames (gc-drawing's `FeatureControlFrame`,
//!   ISO 1101 / ASME Y14.5 symbols and modifiers), datums, surface finish
//!   and notes.
//!
//! [`evaluate`] measures and checks items against the rebuilt model,
//! [`propose`] suggests a scheme (datums, overall size, holes) for review,
//! and [`to_step`] writes the semantic subset as STEP AP242 and reads it
//! back to prove it is there.

use super::{edge_names, Body, BodyKind, Regen, R};
use crate::params::{parse_ref, Ref};
use gc_drawing::model::{
    FeatureControlFrame, FinishProcess, GdtSymbol, MaterialModifier, Tolerance,
};
use gc_occt::pmi::{self, DimensionType, PmiItem as KItem, PmiKind, Targets};
use gc_occt::{CurveType, NamedShape, SurfaceType};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

type V = [f64; 3];

fn sub(a: V, b: V) -> V {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: V, b: V) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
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
fn add_s(a: V, b: V, s: f64) -> V {
    [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s]
}
fn r6(x: f64) -> f64 {
    (x * 1e6).round() / 1e6
}

/// One stored PMI item (the `pmi` collection's value).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Item {
    /// `dimension`, `gdt`, `datum`, `surface_finish` or `note`.
    #[serde(rename = "type")]
    pub kind: String,
    /// Dimension kind: `linear`, `diameter`, `radius`, `angle` or `length`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dim: Option<String>,
    /// The feature(s) the item is on; for a dimension between two features, the first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub refs: Vec<String>,
    /// A dimension's second feature.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub refs2: Vec<String>,
    /// Nominal override (mm or degrees); the model's value when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<f64>,
    #[serde(default, skip_serializing_if = "is_no_tolerance")]
    pub tolerance: Tolerance,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub precision: Option<u8>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub frames: Vec<FeatureControlFrame>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub letter: Option<String>,
    /// Surface finish Ra (µm).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ra: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub process: Option<FinishProcess>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lay: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// Where the text sits (model mm); placed automatically when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position: Option<V>,
    /// Annotation view (`pmi_views` id) the item belongs to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

fn is_no_tolerance(t: &Tolerance) -> bool {
    matches!(t, Tolerance::None)
}

/// A resolved reference: what it is geometrically.
#[derive(Debug, Clone)]
enum Geo {
    Plane {
        body: usize,
        index: u32,
        point: V,
        normal: V,
    },
    /// Cylinder, cone, sphere, torus face; or a circular edge.
    Round {
        body: usize,
        index: u32,
        face: bool,
        center: V,
        axis: Option<V>,
        radius: f64,
    },
    Line {
        body: usize,
        index: u32,
        start: V,
        end: V,
    },
    Other {
        body: usize,
        index: u32,
        face: bool,
        point: V,
    },
}

impl Geo {
    fn body(&self) -> usize {
        match self {
            Geo::Plane { body, .. }
            | Geo::Round { body, .. }
            | Geo::Line { body, .. }
            | Geo::Other { body, .. } => *body,
        }
    }
    fn point(&self) -> V {
        match self {
            Geo::Plane { point, .. } | Geo::Other { point, .. } => *point,
            Geo::Round { center, .. } => *center,
            Geo::Line { start, end, .. } => [
                (start[0] + end[0]) / 2.0,
                (start[1] + end[1]) / 2.0,
                (start[2] + end[2]) / 2.0,
            ],
        }
    }
    fn is_face(&self) -> bool {
        match self {
            Geo::Plane { .. } => true,
            Geo::Round { face, .. } | Geo::Other { face, .. } => *face,
            Geo::Line { .. } => false,
        }
    }
    fn index(&self) -> u32 {
        match self {
            Geo::Plane { index, .. }
            | Geo::Round { index, .. }
            | Geo::Line { index, .. }
            | Geo::Other { index, .. } => *index,
        }
    }
}

fn resolve(rg: &Regen, r: &str) -> R<Geo> {
    match parse_ref(r) {
        Ref::Face(f) => {
            let (bi, fi) = rg.find_face(f).ok_or_else(|| {
                format!("{r} no longer exists; pick the face again (find_faces lists them)")
            })?;
            let d = rg.bodies[bi].face_descriptors();
            let fd = d.get(fi as usize).ok_or("face descriptor missing")?;
            Ok(match fd.surface {
                SurfaceType::Plane => Geo::Plane {
                    body: bi,
                    index: fi,
                    point: fd.centroid,
                    normal: fd.normal.unwrap_or([0.0, 0.0, 1.0]),
                },
                SurfaceType::Cylinder
                | SurfaceType::Cone
                | SurfaceType::Sphere
                | SurfaceType::Torus => {
                    let axis = fd.axis.as_ref().map(|a| a.dir);
                    // The centroid of a whole round face lies on its axis; a part of one does not.
                    let center = match &fd.axis {
                        Some(a) => {
                            let t = dot(sub(fd.centroid, a.origin), a.dir);
                            add_s(a.origin, a.dir, t)
                        }
                        None => fd.centroid,
                    };
                    Geo::Round {
                        body: bi,
                        index: fi,
                        face: true,
                        center,
                        axis,
                        radius: fd.radius.unwrap_or(0.0),
                    }
                }
                _ => Geo::Other {
                    body: bi,
                    index: fi,
                    face: true,
                    point: fd.centroid,
                },
            })
        }
        Ref::Edge(e) => {
            let (bi, ei) = rg.find_edge(e).ok_or_else(|| {
                format!("{r} no longer exists; pick the edge again (find_edges lists them)")
            })?;
            let d = rg.bodies[bi].shape.edges().map_err(|e| e.to_string())?;
            let ed = d.get(ei as usize).ok_or("edge descriptor missing")?;
            Ok(match (&ed.circle, ed.curve) {
                (Some(c), _) => Geo::Round {
                    body: bi,
                    index: ei,
                    face: false,
                    center: c.center,
                    axis: Some(c.axis),
                    radius: c.radius,
                },
                (None, CurveType::Line) => Geo::Line {
                    body: bi,
                    index: ei,
                    start: ed.start,
                    end: ed.end,
                },
                _ => Geo::Other {
                    body: bi,
                    index: ei,
                    face: false,
                    point: ed.mid,
                },
            })
        }
        _ => Err(format!(
            "`{r}`: PMI attaches to faces and edges (face:… or edge:…)"
        )),
    }
}

fn edge_len(rg: &Regen, g: &Geo) -> Option<f64> {
    let d = rg.bodies[g.body()].shape.edges().ok()?;
    d.get(g.index() as usize).map(|e| e.length)
}

/// Distance between two resolved features, the way a drafter measures it:
/// parallel planes along their normal, a hole axis to a plane or another
/// axis, otherwise the closest distance.
fn linear_between(rg: &Regen, a: &Geo, b: &Geo) -> R<f64> {
    let axis_of = |g: &Geo| match g {
        Geo::Round {
            center,
            axis: Some(ax),
            ..
        } => Some((*center, *ax)),
        Geo::Line { start, end, .. } => {
            let d = sub(*end, *start);
            let l = len(d);
            (l > 1e-12).then(|| (*start, [d[0] / l, d[1] / l, d[2] / l]))
        }
        _ => None,
    };
    match (a, b) {
        (
            Geo::Plane {
                point: p,
                normal: n,
                ..
            },
            Geo::Plane {
                point: q,
                normal: m,
                ..
            },
        ) if dot(*n, *m).abs() > 1.0 - 1e-9 => Ok(dot(sub(*q, *p), *n).abs()),
        (
            Geo::Plane {
                point: p,
                normal: n,
                ..
            },
            g,
        )
        | (
            g,
            Geo::Plane {
                point: p,
                normal: n,
                ..
            },
        ) if axis_of(g).is_some_and(|(_, d)| dot(d, *n).abs() < 1e-9) => {
            Ok(dot(sub(axis_of(g).unwrap().0, *p), *n).abs())
        }
        _ => {
            if let (Some((o1, d1)), Some((o2, d2))) = (axis_of(a), axis_of(b)) {
                if len(cross(d1, d2)) < 1e-9 {
                    let w = sub(o2, o1);
                    return Ok(len(sub(
                        w,
                        [d1[0] * dot(w, d1), d1[1] * dot(w, d1), d1[2] * dot(w, d1)],
                    )));
                }
            }
            let sa = shape_of(rg, a)?;
            let sb = shape_of(rg, b)?;
            Ok(sa.distance_to(&sb).map_err(|e| e.to_string())?.distance)
        }
    }
}

fn shape_of(rg: &Regen, g: &Geo) -> R<gc_occt::Shape> {
    let b = &rg.bodies[g.body()];
    if g.is_face() {
        b.shape.face(g.index())
    } else {
        b.shape.edge(g.index())
    }
    .map_err(|e| e.to_string())
}

fn dir_of(g: &Geo) -> Option<V> {
    match g {
        Geo::Plane { normal, .. } => Some(*normal),
        Geo::Line { start, end, .. } => {
            let d = sub(*end, *start);
            let l = len(d);
            (l > 1e-12).then(|| [d[0] / l, d[1] / l, d[2] / l])
        }
        Geo::Round { axis, .. } => *axis,
        Geo::Other { .. } => None,
    }
}

/// The model's value of a dimension (mm or degrees) and its targets.
fn measure(rg: &Regen, it: &Item) -> R<(f64, Vec<Geo>, Vec<Geo>)> {
    let first: Vec<Geo> = it.refs.iter().map(|r| resolve(rg, r)).collect::<R<_>>()?;
    let second: Vec<Geo> = it.refs2.iter().map(|r| resolve(rg, r)).collect::<R<_>>()?;
    let Some(a) = first.first() else {
        return Err("a dimension needs refs: the face or edge it measures".into());
    };
    let dim = it.dim.as_deref().unwrap_or("linear");
    let v = match dim {
        "diameter" | "radius" => match a {
            Geo::Round { radius, .. } if *radius > 0.0 => {
                if dim == "diameter" { 2.0 * radius } else { *radius }
            }
            _ => return Err(format!("a {dim} needs a round face (cylinder, sphere, cone) or a circular edge, not {}", it.refs[0])),
        },
        "length" => match a {
            Geo::Line { .. } | Geo::Round { face: false, .. } | Geo::Other { face: false, .. } => edge_len(rg, a).ok_or("edge length unavailable")?,
            _ => return Err("a length dimension measures an edge: give an edge ref".into()),
        },
        "linear" => match second.first() {
            Some(b) => linear_between(rg, a, b)?,
            None if !a.is_face() => edge_len(rg, a).ok_or("edge length unavailable")?,
            None => return Err("a linear dimension measures between two features: give refs and refs2 (or one edge for its length)".into()),
        },
        "angle" => {
            let b = second.first().ok_or("an angle needs refs and refs2: two planar faces or two straight edges")?;
            let (Some(d1), Some(d2)) = (dir_of(a), dir_of(b)) else {
                return Err("an angle needs planar faces or straight edges".into());
            };
            let c = dot(d1, d2).clamp(-1.0, 1.0);
            // Between faces the interior angle (a box corner is 90°); between lines the smaller one.
            if a.is_face() && b.is_face() { (-c).acos().to_degrees() } else { c.abs().acos().to_degrees() }
        }
        other => return Err(format!("unknown dimension kind `{other}`: linear, diameter, radius, angle or length")),
    };
    Ok((v, first, second))
}

fn fmt_num(v: f64, precision: Option<u8>) -> String {
    let p = precision.unwrap_or(2) as usize;
    let s = format!("{v:.p$}");
    if precision.is_some() || !s.contains('.') {
        return s;
    }
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// Tolerances keep their own digits (0.012 stays 0.012) unless a precision is set.
fn fmt_tol(v: f64, precision: Option<u8>) -> String {
    match precision {
        Some(_) => fmt_num(v, precision),
        None => format!("{v:.4}")
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_string(),
    }
}

fn signed(v: f64, p: Option<u8>) -> String {
    if v > 0.0 {
        format!("+{}", fmt_tol(v, p))
    } else if v < 0.0 {
        format!("−{}", fmt_tol(-v, p))
    } else {
        "0".into()
    }
}

/// Upper and lower deviations of a tolerance (mm), when it has them.
fn deviations(t: &Tolerance, nominal: f64) -> Option<(f64, f64)> {
    match t {
        Tolerance::Symmetric { value } => Some((*value, -*value)),
        Tolerance::Deviation { upper, lower } => Some((*upper, *lower)),
        Tolerance::Limits { upper, lower } => Some((upper - nominal, lower - nominal)),
        _ => None,
    }
}

fn dim_text(it: &Item, value: f64) -> String {
    let t = dim_text_plain(it, value);
    // `text` overrides what is printed; `<>` stands for the value (as on drawings).
    match &it.text {
        Some(o) if !o.trim().is_empty() => o.replace("<>", &t),
        _ => t,
    }
}

fn dim_text_plain(it: &Item, value: f64) -> String {
    let p = it.precision;
    let core = match it.dim.as_deref().unwrap_or("linear") {
        "diameter" => format!("⌀{}", fmt_num(value, p)),
        "radius" => format!("R{}", fmt_num(value, p)),
        "angle" => format!("{}°", fmt_num(value, p)),
        _ => fmt_num(value, p),
    };
    match &it.tolerance {
        Tolerance::None => core,
        Tolerance::Symmetric { value: t } => format!("{core} ±{}", fmt_tol(*t, p)),
        Tolerance::Deviation { upper, lower } => {
            format!("{core} {}/{}", signed(*upper, p), signed(*lower, p))
        }
        Tolerance::Limits { upper, lower } => {
            format!("{}/{}", fmt_tol(*upper, p), fmt_tol(*lower, p))
        }
        Tolerance::Fit { fit, .. } => format!("{core} {fit}"),
        Tolerance::Basic => format!("[{core}]"),
        Tolerance::Reference => format!("({core})"),
    }
}

pub fn symbol_code(s: GdtSymbol) -> u8 {
    match s {
        GdtSymbol::Straightness => 0,
        GdtSymbol::Flatness => 1,
        GdtSymbol::Circularity => 2,
        GdtSymbol::Cylindricity => 3,
        GdtSymbol::ProfileLine => 4,
        GdtSymbol::ProfileSurface => 5,
        GdtSymbol::Angularity => 6,
        GdtSymbol::Perpendicularity => 7,
        GdtSymbol::Parallelism => 8,
        GdtSymbol::Position => 9,
        GdtSymbol::Concentricity => 10,
        GdtSymbol::Symmetry => 11,
        GdtSymbol::CircularRunout => 12,
        GdtSymbol::TotalRunout => 13,
    }
}

/// Form tolerances need no datum; orientation, location and runout do.
fn needs_datum(s: GdtSymbol) -> bool {
    !matches!(
        s,
        GdtSymbol::Straightness
            | GdtSymbol::Flatness
            | GdtSymbol::Circularity
            | GdtSymbol::Cylindricity
            | GdtSymbol::ProfileLine
            | GdtSymbol::ProfileSurface
    )
}

fn frame_text(f: &FeatureControlFrame) -> String {
    let mut s = format!(
        "{}|{}{}",
        f.symbol.glyph(),
        if f.diameter_zone { "⌀" } else { "" },
        fmt_num(f.tolerance, Some(3))
            .trim_end_matches('0')
            .trim_end_matches('.')
    );
    s.push_str(f.material_modifier.glyph());
    for d in &f.datums {
        s.push('|');
        s.push_str(&d.letter);
        s.push_str(d.modifier.glyph());
    }
    s
}

/// Where the text goes when the item does not say: off the feature, along
/// its normal (planes), out from the axis (round faces), or up (edges).
fn auto_position(g: &Geo, size: f64, k: usize) -> V {
    let off = (size * 0.12).max(4.0) * (1.0 + 0.25 * (k % 4) as f64);
    // Items on one feature fan out: each turns a further step about the normal or axis.
    let perp = |a: V| -> (V, V) {
        let t = if a[2].abs() < 0.9 {
            [0.0, 0.0, 1.0]
        } else {
            [1.0, 0.0, 0.0]
        };
        let u = cross(a, t);
        let lu = len(u).max(1e-12);
        let u = [u[0] / lu, u[1] / lu, u[2] / lu];
        (u, cross(a, u))
    };
    let turn = k as f64 * 1.1;
    match g {
        Geo::Plane { point, normal, .. } => {
            let (u, v) = perp(*normal);
            let side = [
                u[0] * turn.cos() + v[0] * turn.sin(),
                u[1] * turn.cos() + v[1] * turn.sin(),
                u[2] * turn.cos() + v[2] * turn.sin(),
            ];
            add_s(add_s(*point, *normal, off), side, off * 0.5)
        }
        Geo::Round {
            center,
            axis,
            radius,
            ..
        } => {
            let (u, v) = perp(axis.unwrap_or([0.0, 0.0, 1.0]));
            let side = [
                u[0] * turn.cos() + v[0] * turn.sin(),
                u[1] * turn.cos() + v[1] * turn.sin(),
                u[2] * turn.cos() + v[2] * turn.sin(),
            ];
            add_s(*center, side, radius + off)
        }
        _ => add_s(g.point(), [0.0, 0.0, 1.0], off),
    }
}

fn model_size(rg: &Regen) -> f64 {
    rg.bodies
        .iter()
        .filter_map(|b| b.shape.bounding_box_fast().ok().flatten())
        .map(|x| {
            (0..3)
                .map(|i| (x.max[i] - x.min[i]).powi(2))
                .sum::<f64>()
                .sqrt()
        })
        .fold(0.0, f64::max)
        .max(10.0)
}

/// Check one item against the model; Err names the cause and the fix.
pub fn check(rg: &Regen, it: &Item) -> R<()> {
    match it.kind.as_str() {
        "dimension" => {
            let (v, ..) = measure(rg, it)?;
            if let Tolerance::Limits { upper, lower } = &it.tolerance {
                if upper < lower {
                    return Err(format!("limits: upper {upper} is below lower {lower}"));
                }
            }
            if let Tolerance::Deviation { upper, lower } = &it.tolerance {
                if upper < lower {
                    return Err(format!(
                        "tolerance: upper deviation {upper} is below the lower {lower}"
                    ));
                }
            }
            if let Some(n) = it.value {
                if !(n.is_finite() && n > 0.0) {
                    return Err(format!(
                        "value {n}: a nominal must be positive (the model measures {})",
                        fmt_num(v, Some(4))
                    ));
                }
            }
            Ok(())
        }
        "gdt" => {
            if it.refs.is_empty() {
                return Err(
                    "a feature control frame needs refs: the face or edge it controls".into(),
                );
            }
            for r in &it.refs {
                resolve(rg, r)?;
            }
            if it.frames.is_empty() {
                return Err("give at least one frame: { symbol, tolerance, datums }".into());
            }
            for f in &it.frames {
                if !(f.tolerance.is_finite() && f.tolerance > 0.0) {
                    return Err(format!(
                        "{:?}: the tolerance must be a positive number of mm",
                        f.symbol
                    ));
                }
                if needs_datum(f.symbol) && f.datums.is_empty() && f.symbol != GdtSymbol::Position {
                    return Err(format!("{:?} is an orientation or runout tolerance and needs at least one datum (e.g. datums: [\"A\"])", f.symbol));
                }
                let form = matches!(
                    f.symbol,
                    GdtSymbol::Straightness
                        | GdtSymbol::Flatness
                        | GdtSymbol::Circularity
                        | GdtSymbol::Cylindricity
                );
                if form && !f.datums.is_empty() {
                    return Err(format!(
                        "{:?} is a form tolerance and takes no datums",
                        f.symbol
                    ));
                }
                if f.material_modifier != MaterialModifier::None
                    && f.material_modifier != MaterialModifier::Rfs
                {
                    // MMC/LMC apply to features of size only.
                    let g = resolve(rg, &it.refs[0])?;
                    if !matches!(g, Geo::Round { .. }) {
                        return Err("MMC/LMC apply to a feature of size (a hole, a pin); this one is not round".into());
                    }
                }
            }
            Ok(())
        }
        "datum" => {
            let l = it.letter.as_deref().unwrap_or("");
            if l.is_empty()
                || l.len() > 2
                || !l.chars().all(|c| c.is_ascii_uppercase())
                || ["I", "O", "Q"].contains(&l)
            {
                return Err(format!(
                    "datum letter `{l}`: use capital letters A–Z (not I, O or Q)"
                ));
            }
            if it.refs.is_empty() {
                return Err(
                    "a datum needs refs: the face or edge that is the datum feature".into(),
                );
            }
            for r in &it.refs {
                resolve(rg, r)?;
            }
            Ok(())
        }
        "surface_finish" => {
            if !it.ra.is_some_and(|r| r.is_finite() && r > 0.0) {
                return Err("surface finish needs ra (µm), e.g. 1.6".into());
            }
            if it.refs.is_empty() {
                return Err("surface finish needs refs: the face it applies to".into());
            }
            for r in &it.refs {
                resolve(rg, r)?;
            }
            Ok(())
        }
        "note" => {
            if it.text.as_deref().is_none_or(|t| t.trim().is_empty()) {
                return Err("a note needs text".into());
            }
            for r in &it.refs {
                resolve(rg, r)?;
            }
            Ok(())
        }
        other => Err(format!(
            "unknown PMI type `{other}`: dimension, gdt, datum, surface_finish or note"
        )),
    }
}

/// Every item measured and checked against the model: status, the model's
/// value, display text, anchor and text position. Datum letters a frame
/// uses but no datum defines are warnings.
pub fn evaluate(rg: &Regen, items: &[(String, Value)]) -> Value {
    let size = model_size(rg);
    let letters: Vec<String> = items
        .iter()
        .filter_map(|(_, v)| serde_json::from_value::<Item>(v.clone()).ok())
        .filter(|i| i.kind == "datum")
        .filter_map(|i| i.letter)
        .collect();
    let mut out = Vec::new();
    for (k, (id, raw)) in items.iter().enumerate() {
        let it: Item = match serde_json::from_value(raw.clone()) {
            Ok(i) => i,
            Err(e) => {
                out.push(json!({ "id": id, "status": "error", "message": format!("not a PMI item: {e}") }));
                continue;
            }
        };
        let mut row = json!({ "id": id, "type": it.kind, "refs": it.refs });
        if !it.refs2.is_empty() {
            row["refs2"] = json!(it.refs2);
        }
        if let Some(n) = &it.name {
            row["name"] = json!(n);
        }
        if let Some(v) = &it.view {
            row["view"] = json!(v);
        }
        let mut warnings: Vec<String> = Vec::new();
        match check(rg, &it) {
            Err(e) => {
                row["status"] = json!("error");
                row["message"] = json!(e);
            }
            Ok(()) => {
                row["status"] = json!("ok");
                let first = it.refs.first().and_then(|r| resolve(rg, r).ok());
                let anchor = first.as_ref().map(Geo::point);
                match it.kind.as_str() {
                    "dimension" => {
                        if let Ok((m, _, second)) = measure(rg, &it) {
                            let nominal = it.value.unwrap_or(m);
                            row["dim"] = json!(it.dim.as_deref().unwrap_or("linear"));
                            row["measured"] = json!(r6(m));
                            row["nominal"] = json!(r6(nominal));
                            row["text"] = json!(dim_text(&it, nominal));
                            row["tolerance"] =
                                serde_json::to_value(&it.tolerance).unwrap_or(Value::Null);
                            if let Some(n) = it.value {
                                let (u, l) = deviations(&it.tolerance, n).unwrap_or((1e-4, -1e-4));
                                let d = m - n;
                                if d > u + 1e-9 || d < l - 1e-9 {
                                    warnings.push(format!("the model measures {} but the dimension says {}: change the model or the value", fmt_num(m, Some(4)), fmt_num(n, Some(4))));
                                }
                            }
                            if let Some(b) = second.first() {
                                row["anchor2"] = json!(b.point().map(r6));
                            }
                        }
                    }
                    "gdt" => {
                        row["frames"] = serde_json::to_value(&it.frames).unwrap_or(Value::Null);
                        row["text"] = json!(it
                            .frames
                            .iter()
                            .map(frame_text)
                            .collect::<Vec<_>>()
                            .join("\n"));
                        for f in &it.frames {
                            for d in &f.datums {
                                if !letters.contains(&d.letter) {
                                    warnings.push(format!("datum {} is not defined: add a datum {} on a face (add_pmi type datum)", d.letter, d.letter));
                                }
                            }
                        }
                    }
                    "datum" => {
                        row["letter"] = json!(it.letter);
                        row["text"] = json!(it.letter);
                        if letters
                            .iter()
                            .filter(|l| Some(*l) == it.letter.as_ref())
                            .count()
                            > 1
                        {
                            warnings.push(format!(
                                "datum {} is defined more than once",
                                it.letter.as_deref().unwrap_or("")
                            ));
                        }
                    }
                    "surface_finish" => {
                        row["ra"] = json!(it.ra);
                        row["text"] = json!(format!("Ra {}", fmt_num(it.ra.unwrap_or(0.0), None)));
                    }
                    _ => {
                        row["text"] = json!(it.text);
                    }
                }
                if let Some(a) = anchor {
                    row["anchor"] = json!(a.map(r6));
                }
                let pos = it
                    .position
                    .or_else(|| first.as_ref().map(|g| auto_position(g, size, k)));
                if let Some(p) = pos {
                    row["position"] = json!(p.map(r6));
                }
                if let Some(g) = &first {
                    row["body"] = json!(rg.bodies[g.body()].id);
                }
            }
        }
        if !warnings.is_empty() {
            row["status"] = json!("warning");
            row["warnings"] = json!(warnings);
        }
        out.push(row);
    }
    let errors = out.iter().filter(|r| r["status"] == "error").count();
    let warnings = out.iter().filter(|r| r["status"] == "warning").count();
    json!({ "ok": true, "items": out, "errors": errors, "warnings": warnings })
}

// ---------------------------------------------------------------- auto-dimension

fn solid_bodies<'a>(rg: &'a Regen, part: Option<&str>) -> R<Vec<&'a Body>> {
    let p = part
        .map(|p| p.strip_prefix("body:").unwrap_or(p))
        .filter(|p| !p.is_empty());
    let v: Vec<&Body> = rg
        .bodies
        .iter()
        .filter(|b| b.kind == BodyKind::Solid)
        .filter(|b| p.is_none_or(|p| b.id == p || b.name.eq_ignore_ascii_case(p)))
        .collect();
    if v.is_empty() {
        return Err(match p {
            Some(p) => format!("no solid part `{p}`"),
            None => "there is no solid part to annotate".into(),
        });
    }
    Ok(v)
}

/// A proposed PMI scheme for one part, for review before it is applied:
/// datums A, B, C on the largest mutually perpendicular planar faces
/// (flatness on A, perpendicularity on B), the overall size along each
/// datum direction, and every hole size with its count and a position
/// tolerance to A|B|C. Letters and features already used are left alone.
pub fn propose(rg: &Regen, part: Option<&str>, existing: &[(String, Value)]) -> R<Value> {
    let b = solid_bodies(rg, part)?[0];
    let bi = rg.bodies.iter().position(|x| x.id == b.id).unwrap_or(0);
    let descs = b.face_descriptors();
    let fref = |i: u32| {
        format!(
            "face:{}",
            b.faces.get(i as usize).cloned().unwrap_or_default()
        )
    };
    let used: Vec<Item> = existing
        .iter()
        .filter_map(|(_, v)| serde_json::from_value(v.clone()).ok())
        .collect();
    let taken_letters: Vec<String> = used
        .iter()
        .filter(|i| i.kind == "datum")
        .filter_map(|i| i.letter.clone())
        .collect();
    let mut planes: Vec<(u32, V, V, f64)> = descs
        .iter()
        .filter(|d| d.surface == SurfaceType::Plane)
        .filter_map(|d| Some((d.index, d.normal?, d.centroid, d.area)))
        .collect();
    planes.sort_by(|a, b| b.3.total_cmp(&a.3));
    let mut proposals: Vec<Value> = Vec::new();
    let mut add = |item: Item, reason: String| {
        proposals.push(
            json!({ "item": serde_json::to_value(&item).unwrap_or(Value::Null), "reason": reason }),
        );
    };
    // Datums: largest face, then the largest perpendicular to it, then to both.
    // Within 5° counts as perpendicular, so a moulded part's drafted walls qualify.
    let perpendicular = (5.0f64).to_radians().sin();
    let mut free_letters = "ABCDEFGHJKLMNPRSTUVWXYZ"
        .chars()
        .map(String::from)
        .filter(|l| !taken_letters.contains(l));
    let mut datums: Vec<(String, u32, V)> = Vec::new();
    let mut chosen: Vec<V> = Vec::new();
    for &(i, n, _, area) in &planes {
        if chosen.len() == 3 || !chosen.iter().all(|c| dot(*c, n).abs() < perpendicular) {
            continue;
        }
        chosen.push(n);
        let which = [
            "the largest",
            "the largest perpendicular",
            "the third perpendicular",
        ][datums.len().min(2)];
        if let Some(l) = used
            .iter()
            .find(|u| u.kind == "datum" && u.refs.first() == Some(&fref(i)))
            .and_then(|u| u.letter.clone())
        {
            datums.push((l, i, n));
            continue;
        }
        let Some(letter) = free_letters.next() else {
            break;
        };
        add(
            Item {
                kind: "datum".into(),
                letter: Some(letter.clone()),
                refs: vec![fref(i)],
                ..Default::default()
            },
            format!("datum {letter}: {which} planar face, {area:.0} mm²"),
        );
        datums.push((letter, i, n));
    }
    let letter_of = |k: usize| datums.get(k).map(|d| d.0.clone());
    if let Some((a, i, _)) = datums.first().cloned() {
        add(
            Item {
                kind: "gdt".into(),
                refs: vec![fref(i)],
                frames: vec![FeatureControlFrame {
                    symbol: GdtSymbol::Flatness,
                    diameter_zone: false,
                    tolerance: 0.05,
                    material_modifier: MaterialModifier::None,
                    modifiers: vec![],
                    datums: vec![],
                }],
                ..Default::default()
            },
            format!("flatness 0.05 on the primary datum {a}"),
        );
        if let Some((bl, j, _)) = datums.get(1).cloned() {
            add(
                Item {
                    kind: "gdt".into(),
                    refs: vec![fref(j)],
                    frames: vec![FeatureControlFrame {
                        symbol: GdtSymbol::Perpendicularity,
                        diameter_zone: false,
                        tolerance: 0.1,
                        material_modifier: MaterialModifier::None,
                        modifiers: vec![],
                        datums: vec![gc_drawing::model::DatumRef {
                            letter: a.clone(),
                            modifier: MaterialModifier::None,
                        }],
                    }],
                    ..Default::default()
                },
                format!("perpendicularity 0.1 of datum {bl} to {a}"),
            );
        }
    }
    // Overall size: the two outermost parallel planar faces along each datum direction.
    for (_, _, n) in &datums {
        let along: Vec<&(u32, V, V, f64)> = planes
            .iter()
            .filter(|p| dot(p.1, *n).abs() > 1.0 - 1e-9)
            .collect();
        let lo = along
            .iter()
            .min_by(|a, b| dot(a.2, *n).total_cmp(&dot(b.2, *n)));
        let hi = along
            .iter()
            .max_by(|a, b| dot(a.2, *n).total_cmp(&dot(b.2, *n)));
        if let (Some(lo), Some(hi)) = (lo, hi) {
            let d = dot(sub(hi.2, lo.2), *n);
            if d > 1e-6 {
                let already = used.iter().any(|u| {
                    u.kind == "dimension"
                        && ((u.refs.first() == Some(&fref(lo.0))
                            && u.refs2.first() == Some(&fref(hi.0)))
                            || (u.refs.first() == Some(&fref(hi.0))
                                && u.refs2.first() == Some(&fref(lo.0))))
                });
                if !already {
                    add(
                        Item {
                            kind: "dimension".into(),
                            dim: Some("linear".into()),
                            refs: vec![fref(lo.0)],
                            refs2: vec![fref(hi.0)],
                            tolerance: Tolerance::Symmetric { value: 0.1 },
                            ..Default::default()
                        },
                        format!("overall size {:.2} mm", d),
                    );
                }
            }
        }
    }
    // Holes: concave cylinders, grouped by radius; a hole feature's callout when there is one.
    let (mesh, _) = {
        let bb = b.shape.bounding_box_fast().ok().flatten();
        let diag = bb
            .map(|x| {
                (0..3)
                    .map(|i| (x.max[i] - x.min[i]).powi(2))
                    .sum::<f64>()
                    .sqrt()
            })
            .unwrap_or(100.0);
        (
            b.shape
                .analysis_mesh((diag * 0.002).clamp(0.05, 0.5), 0.3)
                .map_err(|e| e.to_string())?,
            diag,
        )
    };
    let mut concave = std::collections::HashMap::new();
    for &(f, s, c) in &mesh.face_ranges {
        let idx = &mesh.indices[s as usize..(s + c) as usize];
        if let Some(&i) = idx.first() {
            concave.insert(f, mesh.kmin[i as usize] < -1e-9);
        }
    }
    let mut groups: Vec<(f64, Vec<(u32, V)>)> = Vec::new();
    for d in descs
        .iter()
        .filter(|d| d.surface == SurfaceType::Cylinder && concave.get(&d.index) == Some(&true))
    {
        let (Some(r), Some(ax)) = (d.radius, d.axis.as_ref()) else {
            continue;
        };
        let center = add_s(ax.origin, ax.dir, dot(sub(d.centroid, ax.origin), ax.dir));
        // Split faces of one hole share its axis: count the hole once.
        let same_hole = |g: &(u32, V)| len(cross(sub(g.1, center), ax.dir)) < 1e-6;
        match groups.iter_mut().find(|g| (g.0 - r).abs() < 1e-6) {
            Some(g) if g.1.iter().any(same_hole) => {}
            Some(g) => g.1.push((d.index, center)),
            None => groups.push((r, vec![(d.index, center)])),
        }
    }
    let (a, bl, cl) = (letter_of(0), letter_of(1), letter_of(2));
    for (r, holes) in &groups {
        let first = holes[0].0;
        if used.iter().any(|u| u.refs.first() == Some(&fref(first))) {
            continue;
        }
        let callout = rg
            .holes
            .iter()
            .find(|h| {
                holes
                    .iter()
                    .any(|(_, c)| len(cross(sub(h.point, *c), h.axis)) < 1e-6)
            })
            .map(|h| h.callout.clone());
        let count = holes.len();
        add(
            Item {
                kind: "dimension".into(),
                dim: Some("diameter".into()),
                refs: vec![fref(first)],
                tolerance: Tolerance::Deviation {
                    upper: 0.1,
                    lower: 0.0,
                },
                text: (count > 1).then(|| format!("{count}× <>")),
                ..Default::default()
            },
            format!(
                "{}hole ⌀{:.2}{}",
                if count > 1 {
                    format!("{count}× ")
                } else {
                    String::new()
                },
                2.0 * r,
                callout.map(|c| format!(" ({c})")).unwrap_or_default()
            ),
        );
        if let Some(a) = &a {
            let datums: Vec<gc_drawing::model::DatumRef> =
                [Some(a.clone()), bl.clone(), cl.clone()]
                    .into_iter()
                    .flatten()
                    .map(|l| gc_drawing::model::DatumRef {
                        letter: l,
                        modifier: MaterialModifier::None,
                    })
                    .collect();
            add(
                Item {
                    kind: "gdt".into(),
                    refs: holes.iter().map(|h| fref(h.0)).collect(),
                    frames: vec![FeatureControlFrame {
                        symbol: GdtSymbol::Position,
                        diameter_zone: true,
                        tolerance: 0.1,
                        material_modifier: MaterialModifier::Mmc,
                        modifiers: vec![],
                        datums,
                    }],
                    ..Default::default()
                },
                format!(
                    "position ⌀0.1 Ⓜ of the {count} ⌀{:.2} hole{}",
                    2.0 * r,
                    if count > 1 { "s" } else { "" }
                ),
            );
        }
    }
    let _ = bi;
    Ok(
        json!({ "ok": true, "part": b.id, "proposals": proposals, "note": "Review, then apply the ones you want (auto_pmi apply: true applies all, or pick indices)." }),
    )
}

// ---------------------------------------------------------------- STEP AP242

/// STEP AP242 bytes with the semantic PMI (dimensions, tolerances, datums),
/// what was left out and why, and the PMI read back from those bytes with
/// each target matched to the model's face refs.
pub fn to_step(rg: &Regen, items: &[(String, Value)], part: Option<&str>) -> R<(Vec<u8>, Value)> {
    let parts = solid_bodies(rg, part)?;
    let index_of = |bi: usize| parts.iter().position(|p| p.id == rg.bodies[bi].id);
    let mut kitems: Vec<KItem> = Vec::new();
    let mut skipped: Vec<Value> = Vec::new();
    let mut expected = (0usize, 0usize, std::collections::BTreeSet::new());
    let targets = |gs: &[Geo]| -> Targets {
        let mut t = Targets::default();
        for g in gs {
            if g.is_face() {
                t.faces.push(g.index())
            } else {
                t.edges.push(g.index())
            }
        }
        t
    };
    for (id, raw) in items {
        let Ok(it) = serde_json::from_value::<Item>(raw.clone()) else {
            skipped.push(json!({ "id": id, "reason": "not a PMI item" }));
            continue;
        };
        if let Err(e) = check(rg, &it) {
            skipped.push(json!({ "id": id, "reason": e }));
            continue;
        }
        let first: Vec<Geo> = it.refs.iter().filter_map(|r| resolve(rg, r).ok()).collect();
        let Some(pi) = first.first().and_then(|g| index_of(g.body())) else {
            if !matches!(it.kind.as_str(), "note") {
                skipped.push(
                    json!({ "id": id, "reason": "its feature is on a part that is not exported" }),
                );
            }
            continue;
        };
        if first.iter().any(|g| index_of(g.body()) != Some(pi)) {
            skipped.push(json!({ "id": id, "reason": "its features are on more than one part" }));
            continue;
        }
        let label = it.name.clone().unwrap_or_else(|| id.clone());
        match it.kind.as_str() {
            "dimension" => {
                let (m, f, s) = measure(rg, &it)?;
                let nominal = it.value.unwrap_or(m);
                if matches!(it.tolerance, Tolerance::Fit { .. }) {
                    skipped.push(json!({ "id": id, "reason": "an ISO 286 fit is written as the nominal size only (no fit class in this export)", "partial": true }));
                }
                let kind = match it.dim.as_deref().unwrap_or("linear") {
                    "diameter" => DimensionType::Diameter,
                    "radius" => DimensionType::Radius,
                    "angle" => DimensionType::Angle,
                    "length" => DimensionType::Length,
                    _ if s.is_empty() => DimensionType::Length,
                    _ => DimensionType::Linear,
                };
                if s.iter().any(|g| index_of(g.body()) != Some(pi)) {
                    skipped.push(json!({ "id": id, "reason": "its features are on more than one part" }));
                    continue;
                }
                kitems.push(KItem {
                    part: pi as u32,
                    targets: targets(&f),
                    kind: PmiKind::Dimension { kind, second: targets(&s), value: nominal, tolerance: deviations(&it.tolerance, nominal) },
                    label,
                    text: it.position,
                });
                expected.0 += 1;
            }
            "gdt" => {
                for (k, fr) in it.frames.iter().enumerate() {
                    kitems.push(KItem {
                        part: pi as u32,
                        targets: targets(&first),
                        kind: PmiKind::Tolerance {
                            symbol: symbol_code(fr.symbol),
                            value: fr.tolerance,
                            diameter_zone: fr.diameter_zone,
                            material: match fr.material_modifier {
                                MaterialModifier::Mmc => 1,
                                MaterialModifier::Lmc => 2,
                                _ => 0,
                            },
                            datums: fr.datums.iter().map(|d| d.letter.clone()).collect(),
                        },
                        label: if it.frames.len() > 1 { format!("{label}.{}", k + 1) } else { label.clone() },
                        text: it.position,
                    });
                    expected.1 += 1;
                }
            }
            "datum" => {
                let l = it.letter.clone().unwrap_or_default();
                expected.2.insert(l.clone());
                kitems.push(KItem { part: pi as u32, targets: targets(&first), kind: PmiKind::Datum { letter: l }, label, text: it.position });
            }
            other => skipped.push(json!({ "id": id, "reason": format!("{} has no semantic form in AP242 through this exporter; it is in the PMI JSON side-car", other.replace('_', " ")) })),
        }
    }
    // R8-A: hole callouts and thread notes ride along as named diameter dimensions (pmi_notes.rs).
    let notes = super::pmi_notes::notes(rg, &parts);
    kitems.extend(notes.iter().map(|n| n.item.clone()));
    let named: Vec<NamedShape> = parts
        .iter()
        .map(|b| NamedShape {
            name: Some(b.name.clone()),
            shape: b.shape.clone(),
        })
        .collect();
    let (bytes, warnings) = pmi::write_step(&named, &kitems).map_err(|e| e.to_string())?;
    // Read the bytes back: the proof the PMI is in the file.
    let back = pmi::read_step(&bytes)
        .map_err(|e| format!("the written STEP could not be read back: {e}"))?;
    let match_ref = |p: V, face: bool| -> Option<String> {
        let mut best: Option<(f64, String)> = None;
        for b in &parts {
            if face {
                for d in b.face_descriptors() {
                    let dd = len(sub(d.centroid, p));
                    if best.as_ref().is_none_or(|x| dd < x.0) {
                        best = Some((
                            dd,
                            format!(
                                "face:{}",
                                b.faces.get(d.index as usize).cloned().unwrap_or_default()
                            ),
                        ));
                    }
                }
            } else if let Ok(es) = b.shape.edges() {
                let names = edge_names(b);
                for e in es {
                    let dd = len(sub(e.mid, p));
                    if best.as_ref().is_none_or(|x| dd < x.0) {
                        best = Some((
                            dd,
                            format!(
                                "edge:{}",
                                names.get(e.index as usize).cloned().unwrap_or_default()
                            ),
                        ));
                    }
                }
            }
        }
        best.filter(|x| x.0 < 1e-3).map(|x| x.1)
    };
    let read: Vec<Value> = back
        .iter()
        .map(|r| {
            json!({
                "class": r.class,
                "kind": r.kind,
                "value": r6(r.value),
                "tolerance": r.tolerance.map(|(u, l)| [r6(u), r6(l)]),
                "diameter_zone": r.diameter_zone,
                "material": (["", "MMC", "LMC"][r.material.min(2) as usize]),
                "name": r.name,
                "datums": r.datums,
                "targets": r.first.iter().map(|(p, f)| match_ref(*p, *f)).collect::<Vec<_>>(),
                "targets2": r.second.iter().map(|(p, f)| match_ref(*p, *f)).collect::<Vec<_>>(),
            })
        })
        .collect();
    let dims = back.iter().filter(|r| r.class == "dimension").count();
    let tols = back.iter().filter(|r| r.class == "tolerance").count();
    let letters: std::collections::BTreeSet<String> = back
        .iter()
        .filter(|r| r.class == "datum")
        .map(|r| r.name.clone())
        .collect();
    let attached = read.iter().all(|r| {
        r["targets"]
            .as_array()
            .is_some_and(|t| !t.is_empty() && t.iter().all(|x| !x.is_null()))
    });
    // R8-A: each note read back by its text.
    let note_rows: Vec<Value> = notes
        .iter()
        .map(|n| {
            let face = parts[n.item.part as usize].faces.get(n.item.targets.faces[0] as usize).cloned().unwrap_or_default();
            let back_ok = back.iter().any(|r| r.class == "dimension" && r.name == n.text);
            json!({ "text": n.text, "source": n.source, "feature": n.feature, "face": format!("face:{face}"), "read_back": back_ok })
        })
        .collect();
    let notes_ok = note_rows.iter().all(|r| r["read_back"] == true);
    let ok = dims == expected.0 + notes.len()
        && tols == expected.1
        && letters == expected.2
        && attached
        && notes_ok;
    let roundtrip = json!({
        "ok": ok,
        "dimensions": dims,
        "tolerances": tols,
        "datums": letters,
        "expected": { "dimensions": expected.0 + notes.len(), "tolerances": expected.1, "datums": expected.2, "notes": notes.len() },
        "notes": note_rows,
        "all_attached_to_model_faces": attached,
        "items": read,
    });
    Ok((
        bytes,
        json!({ "schema": "AP242", "warnings": warnings, "skipped": skipped, "roundtrip": roundtrip }),
    ))
}
