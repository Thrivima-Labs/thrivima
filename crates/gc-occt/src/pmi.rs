//! R7-F: semantic PMI in STEP AP242 through XDE's GD&T table: dimensions,
//! geometric tolerances and datums attached to faces and edges of the parts,
//! and reading them back (with where their targets are) to check an export.

use crate::error::Result;
use crate::ffi;
use crate::io::{NamedShape, TempFile};
use crate::shape::{shape_list, Shape, Vec3};

/// Dimension kinds STEP carries semantically.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DimensionType {
    /// Between two targets (a location), or across one (a size).
    Linear,
    Diameter,
    Radius,
    Angle,
    /// The length of an edge.
    Length,
}

/// The target of a PMI item: faces and edges of one part (`part` indexes the
/// shapes passed to [`write_step`]).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Targets {
    pub faces: Vec<u32>,
    pub edges: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum PmiKind {
    Dimension {
        kind: DimensionType,
        /// Second target of a location dimension (between two features).
        second: Targets,
        value: f64,
        /// Signed deviations (upper, lower).
        tolerance: Option<(f64, f64)>,
    },
    Tolerance {
        /// gc-drawing's GdtSymbol order: straightness .. total runout (0..=13).
        symbol: u8,
        value: f64,
        diameter_zone: bool,
        /// 0 none, 1 MMC, 2 LMC.
        material: u8,
        /// Datum letters, primary first.
        datums: Vec<String>,
    },
    Datum {
        letter: String,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct PmiItem {
    pub part: u32,
    pub targets: Targets,
    pub kind: PmiKind,
    /// Label written as the item's semantic name.
    pub label: String,
    /// Where the text sits (model mm), if known.
    pub text: Option<Vec3>,
}

/// One PMI item found in a STEP file.
#[derive(Debug, Clone, PartialEq)]
pub struct PmiRead {
    /// "dimension", "tolerance" or "datum".
    pub class: &'static str,
    /// "linear", "diameter", ... ; "flatness", "position", ... ; "datum".
    pub kind: String,
    pub value: f64,
    pub tolerance: Option<(f64, f64)>,
    pub diameter_zone: bool,
    pub material: u8,
    /// Semantic name, or the datum's letter.
    pub name: String,
    pub datums: Vec<String>,
    /// Centres of the targets (faces by area, edges by length), and whether each is a face.
    pub first: Vec<(Vec3, bool)>,
    pub second: Vec<(Vec3, bool)>,
}

fn targets_of(points: &[f64], kinds: &[u8]) -> Vec<(Vec3, bool)> {
    points
        .as_chunks::<3>()
        .0
        .iter()
        .zip(kinds)
        // TopAbs_FACE is 4.
        .map(|(p, &k)| (*p, k == 4))
        .collect()
}

/// STEP AP242 bytes of `parts` with `items` as semantic PMI, plus warnings
/// for items the writer had to leave out.
pub fn write_step(parts: &[NamedShape], items: &[PmiItem]) -> Result<(Vec<u8>, Vec<String>)> {
    let shapes: Vec<Shape> = parts.iter().map(|p| p.shape.clone()).collect();
    let names: Vec<String> = parts
        .iter()
        .map(|p| p.name.clone().unwrap_or_default())
        .collect();
    let raw: Vec<ffi::PmiWriteItem> = items
        .iter()
        .map(|it| {
            let mut w = ffi::PmiWriteItem {
                kind: 0,
                body: it.part,
                faces: it.targets.faces.clone(),
                edges: it.targets.edges.clone(),
                faces2: Vec::new(),
                edges2: Vec::new(),
                subtype: 0,
                value: 0.0,
                upper: 0.0,
                lower: 0.0,
                has_tol: false,
                zone_diameter: false,
                material: 0,
                datums: Vec::new(),
                name: it.label.clone(),
                text: it
                    .text
                    .map(|p| ffi::P3 {
                        x: p[0],
                        y: p[1],
                        z: p[2],
                    })
                    .unwrap_or_default(),
                has_text: it.text.is_some(),
            };
            match &it.kind {
                PmiKind::Dimension {
                    kind,
                    second,
                    value,
                    tolerance,
                } => {
                    w.subtype = match kind {
                        DimensionType::Linear => 0,
                        DimensionType::Diameter => 1,
                        DimensionType::Radius => 2,
                        DimensionType::Angle => 3,
                        DimensionType::Length => 4,
                    };
                    w.faces2 = second.faces.clone();
                    w.edges2 = second.edges.clone();
                    w.value = *value;
                    if let Some((u, l)) = tolerance {
                        w.has_tol = true;
                        w.upper = *u;
                        w.lower = *l;
                    }
                }
                PmiKind::Tolerance {
                    symbol,
                    value,
                    diameter_zone,
                    material,
                    datums,
                } => {
                    w.kind = 1;
                    w.subtype = *symbol;
                    w.value = *value;
                    w.zone_diameter = *diameter_zone;
                    w.material = *material;
                    w.datums = datums.clone();
                }
                PmiKind::Datum { letter } => {
                    w.kind = 2;
                    w.name = letter.clone();
                }
            }
            w
        })
        .collect();
    let tmp = TempFile::new("step");
    let p = tmp
        .path()
        .to_str()
        .ok_or_else(|| crate::OcctError::Io("temporary path is not UTF-8".into()))?
        .to_string();
    let warnings = ffi::pmi_step_write(&shape_list(&shapes), &names, &raw, &p)?;
    Ok((std::fs::read(tmp.path())?, warnings.into_iter().collect()))
}

/// The semantic PMI in STEP data.
pub fn read_step(data: &[u8]) -> Result<Vec<PmiRead>> {
    let tmp = TempFile::new("step");
    std::fs::write(tmp.path(), data)?;
    let p = tmp
        .path()
        .to_str()
        .ok_or_else(|| crate::OcctError::Io("temporary path is not UTF-8".into()))?
        .to_string();
    Ok(ffi::pmi_step_read(&p)?
        .into_iter()
        .map(|r| PmiRead {
            class: match r.kind {
                0 => "dimension",
                1 => "tolerance",
                _ => "datum",
            },
            kind: r.type_name.to_string(),
            value: r.value,
            tolerance: r.has_tol.then_some((r.upper, r.lower)),
            diameter_zone: r.zone_diameter,
            material: r.material,
            name: r.name.to_string(),
            datums: r.datums.iter().map(|d| d.to_string()).collect(),
            first: targets_of(&r.first, &r.first_kinds),
            second: targets_of(&r.second, &r.second_kinds),
        })
        .collect())
}
