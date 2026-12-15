//! ASCII DXF (R12 to R2018) → 2D curves in millimetres.
//!
//! Only model-space entities of the ENTITIES section are read; the HEADER
//! gives the unit. Block references are refused outright: placing a block
//! means transforming its contents, and an import that silently left them
//! out would look complete while missing geometry.

use crate::geom::{Geom, Spline, P2};
use crate::units::Unit;
use crate::DxfError;
use std::collections::BTreeMap;
use std::f64::consts::{PI, TAU};

#[derive(Debug, Clone, Default)]
pub struct ReadOptions {
    /// Read the file in this unit, whatever its `$INSUNITS` says.
    pub unit: Option<Unit>,
}

/// Where the unit came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum UnitSource {
    /// `$INSUNITS` in the file's header.
    File,
    /// The file has no unit (or an unknown one): millimetres assumed.
    Assumed,
    /// The caller chose the unit.
    Override,
}

/// One curve and the DXF entity it came from.
#[derive(Debug, Clone, PartialEq)]
pub struct Item {
    /// The DXF entity type (`LINE`, `LWPOLYLINE`, …).
    pub dxf: &'static str,
    /// The entity's line in the file: tells apart the pieces of two polylines.
    pub entity: usize,
    pub layer: String,
    pub geom: Geom,
}

#[derive(Debug, Clone)]
pub struct Drawing {
    pub file_name: String,
    /// `$ACADVER` (e.g. `AC1009` for R12), when the header has it.
    pub version: Option<String>,
    pub unit: Unit,
    pub unit_source: UnitSource,
    /// Curves in mm.
    pub items: Vec<Item>,
    /// Entities read, by DXF type.
    pub counts: BTreeMap<String, usize>,
    /// Entities left out, by DXF type (or a reason in brackets).
    pub skipped: BTreeMap<String, usize>,
    /// Layers that hold curves, in the order they first appear.
    pub layers: Vec<String>,
    pub warnings: Vec<String>,
}

// ------------------------------------------------------------------ bytes → text

/// AutoCAD release names of DWG version codes.
fn dwg_release(code: &str) -> &'static str {
    match code {
        "AC1001" | "AC1002" => "AutoCAD 2.5",
        "AC1003" => "AutoCAD 2.6",
        "AC1004" => "AutoCAD R9",
        "AC1006" => "AutoCAD R10",
        "AC1009" => "AutoCAD R11/R12",
        "AC1012" => "AutoCAD R13",
        "AC1014" => "AutoCAD R14",
        "AC1015" => "AutoCAD 2000",
        "AC1018" => "AutoCAD 2004",
        "AC1021" => "AutoCAD 2007",
        "AC1024" => "AutoCAD 2010",
        "AC1027" => "AutoCAD 2013",
        "AC1032" => "AutoCAD 2018",
        _ => "an unknown AutoCAD release",
    }
}

/// The file as text, or why it is not an ASCII DXF. Detection is by content,
/// not by name: a DWG renamed .dxf is still a DWG.
pub fn sniff(bytes: &[u8], file: &str) -> Result<String, DxfError> {
    let file = file.to_string();
    if bytes.iter().all(|b| b.is_ascii_whitespace()) {
        return Err(DxfError::Empty { file });
    }
    if bytes.len() >= 6 && &bytes[..3] == b"AC1" && bytes[3..6].iter().all(u8::is_ascii_digit) {
        let version = String::from_utf8_lossy(&bytes[..6]).into_owned();
        return Err(DxfError::Dwg {
            release: dwg_release(&version),
            file,
            version,
        });
    }
    if bytes.starts_with(b"AutoCAD Binary DXF") {
        return Err(DxfError::BinaryDxf { file });
    }
    if bytes[..bytes.len().min(4096)].contains(&0) {
        return Err(DxfError::NotDxf {
            file,
            why: "it holds binary data, not DXF text".into(),
        });
    }
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    // R2007 and later write UTF-8; older files a Windows code page, of
    // which Latin-1 is the common part.
    Ok(match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => bytes.iter().map(|&b| b as char).collect(),
    })
}

// ------------------------------------------------------------------ group codes

#[derive(Debug, Clone, Copy)]
struct Pair<'a> {
    code: i32,
    value: &'a str,
    /// 1-based line of the group code.
    line: usize,
}

fn tokenize<'a>(text: &'a str, file: &str) -> Result<Vec<Pair<'a>>, DxfError> {
    // Classic Mac files end lines with a bare CR.
    let lines: Vec<&str> = if !text.contains('\n') && text.contains('\r') {
        text.split('\r').collect()
    } else {
        text.lines().collect()
    };
    let mut out = Vec::with_capacity(lines.len() / 2);
    let mut i = 0;
    while i < lines.len() {
        let raw = lines[i].trim();
        if raw.is_empty() && lines[i..].iter().all(|l| l.trim().is_empty()) {
            break;
        }
        let code: i32 = match raw.parse() {
            Ok(c) => c,
            Err(_) if out.is_empty() => {
                return Err(DxfError::NotDxf {
                    file: file.into(),
                    why: format!(
                        "line {} should be a group code, but reads {:?}",
                        i + 1,
                        clip(raw)
                    ),
                });
            }
            Err(_) => {
                return Err(DxfError::Malformed {
                    file: file.into(),
                    line: i + 1,
                    why: format!("expected a group code, found {:?}", clip(raw)),
                })
            }
        };
        let Some(value) = lines.get(i + 1) else {
            return Err(DxfError::Malformed {
                file: file.into(),
                line: i + 1,
                why: format!("group code {code} has no value"),
            });
        };
        let value = value.trim();
        if code == 0 && value.eq_ignore_ascii_case("EOF") {
            break;
        }
        if code != 999 {
            out.push(Pair {
                code,
                value,
                line: i + 1,
            });
        }
        i += 2;
    }
    Ok(out)
}

fn clip(s: &str) -> String {
    s.chars().take(40).collect()
}

/// One entity's groups.
struct Rec<'a, 'f> {
    kind: String,
    pairs: &'a [Pair<'a>],
    line: usize,
    file: &'f str,
}

impl Rec<'_, '_> {
    fn num_of(&self, p: &Pair) -> Result<f64, DxfError> {
        p.value
            .parse::<f64>()
            .ok()
            .filter(|v| v.is_finite())
            .ok_or_else(|| DxfError::Malformed {
                file: self.file.into(),
                line: p.line + 1,
                why: format!(
                    "{} group {} should be a number, found {:?}",
                    self.kind,
                    p.code,
                    clip(p.value)
                ),
            })
    }
    fn f(&self, code: i32) -> Result<Option<f64>, DxfError> {
        self.pairs
            .iter()
            .find(|p| p.code == code)
            .map(|p| self.num_of(p))
            .transpose()
    }
    fn f_or(&self, code: i32, d: f64) -> Result<f64, DxfError> {
        Ok(self.f(code)?.unwrap_or(d))
    }
    fn i(&self, code: i32) -> i64 {
        self.pairs
            .iter()
            .find(|p| p.code == code)
            .and_then(|p| p.value.parse::<f64>().ok())
            .map(|v| v as i64)
            .unwrap_or(0)
    }
    fn s(&self, code: i32) -> Option<&str> {
        self.pairs.iter().find(|p| p.code == code).map(|p| p.value)
    }
    fn all_f(&self, code: i32) -> Result<Vec<f64>, DxfError> {
        self.pairs
            .iter()
            .filter(|p| p.code == code)
            .map(|p| self.num_of(p))
            .collect()
    }
    /// Points given as runs of (x, y, z) codes `xc`, `xc + 10`, `xc + 20`.
    fn points(&self, xc: i32) -> Result<Vec<[f64; 3]>, DxfError> {
        let mut out: Vec<[f64; 3]> = Vec::new();
        for p in self.pairs {
            if p.code == xc {
                out.push([self.num_of(p)?, 0.0, 0.0]);
            } else if p.code == xc + 10 {
                if let Some(q) = out.last_mut() {
                    q[1] = self.num_of(p)?;
                }
            } else if p.code == xc + 20 {
                if let Some(q) = out.last_mut() {
                    q[2] = self.num_of(p)?;
                }
            }
        }
        Ok(out)
    }
    fn pt3(&self, xc: i32) -> Result<[f64; 3], DxfError> {
        Ok([
            self.f_or(xc, 0.0)?,
            self.f_or(xc + 10, 0.0)?,
            self.f_or(xc + 20, 0.0)?,
        ])
    }
    fn layer(&self) -> String {
        self.s(8)
            .filter(|s| !s.is_empty())
            .unwrap_or("0")
            .to_string()
    }
    fn ocs(&self) -> Result<Ocs, DxfError> {
        let n = [
            self.f_or(210, 0.0)?,
            self.f_or(220, 0.0)?,
            self.f_or(230, 1.0)?,
        ];
        let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
        if len < 1e-12 {
            return Ok(Ocs::Up);
        }
        let n = [n[0] / len, n[1] / len, n[2] / len];
        Ok(if n[0].hypot(n[1]) > 1e-9 {
            Ocs::Tilted
        } else if n[2] > 0.0 {
            Ocs::Up
        } else {
            Ocs::Down
        })
    }
}

/// The extrusion direction of an entity drawn in object coordinates.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Ocs {
    /// (0, 0, 1): object coordinates are world coordinates.
    Up,
    /// (0, 0, −1): object x runs along world −x (the arbitrary-axis rule).
    Down,
    /// Any other direction: the entity is not in a plane parallel to XY.
    Tilted,
}

// ------------------------------------------------------------------ reading

#[derive(Default)]
struct Tally {
    counts: BTreeMap<String, usize>,
    skipped: BTreeMap<String, usize>,
    elevated: usize,
    not_flat: usize,
    degenerate: usize,
    tilted: BTreeMap<String, usize>,
    paper: usize,
    inserts: usize,
    insert_names: Vec<String>,
    warnings: Vec<String>,
}

fn z_flat(t: &mut Tally, zs: &[f64]) {
    let Some(&z0) = zs.first() else { return };
    if zs.iter().any(|z| (z - z0).abs() > 1e-9 * z0.abs().max(1.0)) {
        t.not_flat += 1;
    } else if z0.abs() > 1e-9 {
        t.elevated += 1;
    }
}

/// `Item::dxf` is a static name: the types that are imported.
fn kind_name(k: &str) -> &'static str {
    [
        "LINE",
        "ARC",
        "CIRCLE",
        "LWPOLYLINE",
        "POLYLINE",
        "ELLIPSE",
        "SPLINE",
    ]
    .into_iter()
    .find(|n| *n == k)
    .unwrap_or("OTHER")
}

/// Reads an ASCII DXF. Refuses DWG, binary DXF and drawings that place
/// blocks; skips (and counts) every entity it does not import.
pub fn read(bytes: &[u8], file: &str, opts: &ReadOptions) -> Result<Drawing, DxfError> {
    let text = sniff(bytes, file)?;
    let pairs = tokenize(&text, file)?;

    let mut header: &[Pair] = &[];
    let mut entities: Option<&[Pair]> = None;
    let mut i = 0;
    while i < pairs.len() {
        let p = pairs[i];
        if p.code == 0 && p.value.eq_ignore_ascii_case("SECTION") {
            let name = pairs
                .get(i + 1)
                .filter(|q| q.code == 2)
                .map(|q| q.value.to_ascii_uppercase())
                .unwrap_or_default();
            let start = (i + 2).min(pairs.len());
            let mut j = start;
            while j < pairs.len()
                && !(pairs[j].code == 0 && pairs[j].value.eq_ignore_ascii_case("ENDSEC"))
            {
                j += 1;
            }
            match name.as_str() {
                "HEADER" => header = &pairs[start..j],
                "ENTITIES" => entities = Some(&pairs[start..j]),
                _ => {}
            }
            i = j + 1;
        } else {
            i += 1;
        }
    }
    let Some(entities) = entities else {
        return Err(DxfError::NoEntities { file: file.into() });
    };

    // Header variables: `9 $NAME` then its groups.
    let var = |name: &str, code: i32| -> Option<&str> {
        let at = header
            .iter()
            .position(|p| p.code == 9 && p.value.eq_ignore_ascii_case(name))?;
        header[at + 1..]
            .iter()
            .take_while(|p| p.code != 9)
            .find(|p| p.code == code)
            .map(|p| p.value)
    };
    let version = var("$ACADVER", 1).map(str::to_string);
    let insunits = var("$INSUNITS", 70)
        .and_then(|v| v.parse::<f64>().ok())
        .map(|v| v as i64);
    let metric = var("$MEASUREMENT", 70)
        .and_then(|v| v.parse::<f64>().ok())
        .map(|v| v as i64);

    let mut t = Tally::default();
    let (unit, unit_source) = match (opts.unit, insunits.and_then(Unit::from_code)) {
        (Some(u), _) => (u, UnitSource::Override),
        (None, Some(u)) => (u, UnitSource::File),
        (None, None) => {
            let why = match insunits {
                None | Some(0) => format!("{file} does not say which unit it is drawn in ($INSUNITS is unset or 0): millimetres assumed"),
                Some(c) => format!("{file} has an unknown unit code ($INSUNITS = {c}): millimetres assumed"),
            };
            let hint = if metric == Some(0) {
                "; its $MEASUREMENT says imperial, so if it was drawn in inches import it again with the unit set to inches"
            } else {
                ""
            };
            t.warnings.push(format!("{why}{hint}."));
            (Unit::MM, UnitSource::Assumed)
        }
    };

    // Entity records.
    let mut recs: Vec<Rec> = Vec::new();
    let mut k = 0;
    while k < entities.len() {
        if entities[k].code != 0 {
            k += 1;
            continue;
        }
        let start = k;
        k += 1;
        while k < entities.len() && entities[k].code != 0 {
            k += 1;
        }
        recs.push(Rec {
            kind: entities[start].value.to_ascii_uppercase(),
            pairs: &entities[start + 1..k],
            line: entities[start].line,
            file,
        });
    }

    let mut items: Vec<Item> = Vec::new();
    let mut r = 0;
    while r < recs.len() {
        let rec = &recs[r];
        r += 1;
        // A POLYLINE owns the VERTEX records up to its SEQEND.
        let mut verts: Vec<&Rec> = Vec::new();
        if rec.kind == "POLYLINE" {
            while r < recs.len() && recs[r].kind == "VERTEX" {
                verts.push(&recs[r]);
                r += 1;
            }
            if r < recs.len() && recs[r].kind == "SEQEND" {
                r += 1;
            }
        }
        if rec.i(67) == 1 {
            // Paper space: title blocks, viewports, sheet notes. Not the part.
            t.paper += 1;
            continue;
        }
        let before = items.len();
        let layer = rec.layer();
        let mut push = |g: Geom| {
            items.push(Item {
                dxf: kind_name(&rec.kind),
                entity: rec.line,
                layer: layer.clone(),
                geom: g,
            })
        };
        match rec.kind.as_str() {
            "INSERT" | "MINSERT" => {
                t.inserts += 1;
                if let Some(n) = rec.s(2) {
                    if !t.insert_names.iter().any(|x| x == n) {
                        t.insert_names.push(n.to_string());
                    }
                }
            }
            "LINE" => {
                let (a, b) = (rec.pt3(10)?, rec.pt3(11)?);
                z_flat(&mut t, &[a[2], b[2]]);
                let (a, b) = ([a[0], a[1]], [b[0], b[1]]);
                if crate::geom::dist(a, b) <= 1e-12 * a[0].abs().max(a[1].abs()).max(1.0) {
                    t.degenerate += 1;
                } else {
                    push(Geom::Line { a, b });
                }
            }
            "CIRCLE" | "ARC" => {
                let ocs = rec.ocs()?;
                if ocs == Ocs::Tilted {
                    *t.tilted.entry(rec.kind.clone()).or_default() += 1;
                    continue;
                }
                let c = rec.pt3(10)?;
                z_flat(&mut t, &[c[2]]);
                let rad = rec.f_or(40, 0.0)?;
                if rad <= 0.0 {
                    t.degenerate += 1;
                    continue;
                }
                let g = if rec.kind == "CIRCLE" {
                    Geom::Circle {
                        c: [c[0], c[1]],
                        r: rad,
                    }
                } else {
                    let (a0, a1) = crate::geom::norm_arc(
                        rec.f_or(50, 0.0)?.to_radians(),
                        rec.f_or(51, 360.0)?.to_radians(),
                    );
                    if a1 - a0 >= TAU - 1e-12 {
                        // Equal start and end angles: AutoCAD draws a full circle.
                        Geom::Circle {
                            c: [c[0], c[1]],
                            r: rad,
                        }
                    } else {
                        Geom::Arc {
                            c: [c[0], c[1]],
                            r: rad,
                            a0,
                            a1,
                        }
                    }
                };
                push(if ocs == Ocs::Down { g.mirror_x() } else { g });
            }
            "LWPOLYLINE" => {
                let ocs = rec.ocs()?;
                if ocs == Ocs::Tilted {
                    *t.tilted.entry(rec.kind.clone()).or_default() += 1;
                    continue;
                }
                z_flat(&mut t, &[rec.f_or(38, 0.0)?]);
                let mut v: Vec<(P2, f64)> = Vec::new();
                for p in rec.pairs {
                    match p.code {
                        10 => v.push(([rec.num_of(p)?, 0.0], 0.0)),
                        20 => {
                            if let Some(q) = v.last_mut() {
                                q.0[1] = rec.num_of(p)?;
                            }
                        }
                        42 => {
                            if let Some(q) = v.last_mut() {
                                q.1 = rec.num_of(p)?;
                            }
                        }
                        _ => {}
                    }
                }
                for g in polyline(&v, rec.i(70) & 1 == 1) {
                    push(if ocs == Ocs::Down { g.mirror_x() } else { g });
                }
            }
            "POLYLINE" => {
                let flags = rec.i(70);
                if flags & (16 | 64) != 0 {
                    *t.skipped.entry("POLYLINE (mesh)".into()).or_default() += 1;
                    continue;
                }
                let three_d = flags & 8 != 0;
                let ocs = if three_d { Ocs::Up } else { rec.ocs()? };
                if ocs == Ocs::Tilted {
                    *t.tilted.entry(rec.kind.clone()).or_default() += 1;
                    continue;
                }
                let mut v: Vec<(P2, f64)> = Vec::new();
                let mut zs: Vec<f64> = Vec::new();
                for vx in &verts {
                    // Spline frame control points are not on the curve; the fitted vertices are.
                    if vx.i(70) & 16 != 0 {
                        continue;
                    }
                    let p = vx.pt3(10)?;
                    zs.push(if three_d { p[2] } else { rec.f_or(30, 0.0)? });
                    v.push(([p[0], p[1]], if three_d { 0.0 } else { vx.f_or(42, 0.0)? }));
                }
                z_flat(&mut t, &zs);
                for g in polyline(&v, flags & 1 == 1) {
                    push(if ocs == Ocs::Down { g.mirror_x() } else { g });
                }
            }
            "ELLIPSE" => {
                let ocs = rec.ocs()?;
                if ocs == Ocs::Tilted {
                    *t.tilted.entry(rec.kind.clone()).or_default() += 1;
                    continue;
                }
                let (c, m) = (rec.pt3(10)?, rec.pt3(11)?);
                z_flat(&mut t, &[c[2], c[2] + m[2]]);
                let mut major = [m[0], m[1]];
                let mut ratio = rec.f_or(40, 1.0)?;
                if major[0].hypot(major[1]) <= 1e-12 || ratio <= 0.0 {
                    t.degenerate += 1;
                    continue;
                }
                let (s, e) = (rec.f_or(41, 0.0)?, rec.f_or(42, TAU)?);
                let sweep = (e - s).rem_euclid(TAU);
                let full = sweep < 1e-9 || (e - s - TAU).abs() < 1e-9;
                // DXF runs the parameter counter-clockwise about the extrusion
                // direction; seen from +Z a (0, 0, −1) ellipse runs the other way.
                let mut range = (!full).then(|| {
                    if ocs == Ocs::Down {
                        (-(s + sweep), -s)
                    } else {
                        (s, s + sweep)
                    }
                });
                if ratio > 1.0 {
                    // Keep the major axis the longer one.
                    major = [-major[1] * ratio, major[0] * ratio];
                    ratio = 1.0 / ratio;
                    range = range.map(|(a, b)| (a - PI / 2.0, b - PI / 2.0));
                }
                push(Geom::Ellipse {
                    c: [c[0], c[1]],
                    major,
                    ratio,
                    range,
                });
            }
            "SPLINE" => {
                let flags = rec.i(70);
                let ctrl = rec.points(10)?;
                let fit = rec.points(11)?;
                let zs: Vec<f64> = ctrl.iter().chain(fit.iter()).map(|p| p[2]).collect();
                let mut sp = Spline {
                    degree: usize::try_from(rec.i(71)).unwrap_or(3),
                    knots: rec.all_f(40)?,
                    ctrl: ctrl.iter().map(|p| [p[0], p[1]]).collect(),
                    weights: rec.all_f(41)?,
                    fit: fit.iter().map(|p| [p[0], p[1]]).collect(),
                    closed: flags & 1 != 0,
                };
                if !sp.ctrl.is_empty()
                    && !sp.weights.is_empty()
                    && sp.weights.len() != sp.ctrl.len()
                {
                    t.warnings.push(format!("The SPLINE at line {} has {} weights for {} control points; the weights were ignored.", rec.line, sp.weights.len(), sp.ctrl.len()));
                    sp.weights.clear();
                }
                if !sp.ctrl.is_empty() && !sp.is_valid() {
                    if sp.fit.len() >= 2 {
                        sp.ctrl.clear();
                        sp.knots.clear();
                        sp.weights.clear();
                    } else {
                        t.warnings.push(format!("The SPLINE at line {} has a knot vector that does not match its {} control points (degree {}); it was skipped.", rec.line, sp.ctrl.len(), sp.degree));
                        *t.skipped.entry("SPLINE (invalid)".into()).or_default() += 1;
                        continue;
                    }
                }
                if sp.ctrl.is_empty() && sp.fit.len() < 2 {
                    t.degenerate += 1;
                    continue;
                }
                z_flat(&mut t, &zs);
                push(Geom::Spline(sp));
            }
            // Pieces of a POLYLINE without one, and the end markers of attributes.
            "VERTEX" | "SEQEND" => {}
            other => *t.skipped.entry(other.to_string()).or_default() += 1,
        }
        if items.len() > before {
            *t.counts.entry(rec.kind.clone()).or_default() += 1;
        }
    }

    if t.inserts > 0 {
        return Err(DxfError::BlockReferences {
            file: file.into(),
            count: t.inserts,
            names: t.insert_names,
        });
    }

    let k = unit.mm;
    if k != 1.0 {
        for it in &mut items {
            it.geom = std::mem::replace(
                &mut it.geom,
                Geom::Circle {
                    c: [0.0, 0.0],
                    r: 0.0,
                },
            )
            .scaled(k);
        }
    }

    let mut warnings = t.warnings;
    for (kind, n) in &t.tilted {
        warnings.push(format!("{n} {kind} {} not in a plane parallel to XY (their extrusion direction is tilted) and {} skipped.", are(*n), were(*n)));
        *t.skipped
            .entry(format!("{kind} (not parallel to XY)"))
            .or_default() += n;
    }
    if t.elevated > 0 {
        warnings.push(format!(
            "{} {} at a Z other than 0 and {} placed on the sketch plane.",
            t.elevated,
            ent(t.elevated),
            were(t.elevated)
        ));
    }
    if t.not_flat > 0 {
        warnings.push(format!(
            "{} {} not flat (Z varies along {}) and {} projected onto XY.",
            t.not_flat,
            ent(t.not_flat),
            if t.not_flat == 1 { "it" } else { "them" },
            were(t.not_flat)
        ));
    }
    if t.degenerate > 0 {
        warnings.push(format!(
            "{} {} no length or radius and {} skipped.",
            t.degenerate,
            if t.degenerate == 1 {
                "entity has"
            } else {
                "entities have"
            },
            were(t.degenerate)
        ));
        *t.skipped.entry("(zero size)".into()).or_default() += t.degenerate;
    }
    if t.paper > 0 {
        *t.skipped.entry("(paper space)".into()).or_default() += t.paper;
    }
    let unsupported: Vec<String> = t
        .skipped
        .iter()
        .filter(|(k, _)| !k.starts_with('(') && !k.contains("not parallel"))
        .map(|(k, n)| format!("{n} {k}"))
        .collect();
    if !unsupported.is_empty() {
        warnings.push(format!(
            "Not imported (no sketch equivalent): {}.",
            unsupported.join(", ")
        ));
    }
    if t.paper > 0 {
        warnings.push(format!("{} paper-space {} (sheet layout, title block) {} left out; only model space is imported.", t.paper, if t.paper == 1 { "entity" } else { "entities" }, were(t.paper)));
    }

    if items.is_empty() {
        let skipped: Vec<String> = t.skipped.iter().map(|(k, n)| format!("{n} {k}")).collect();
        return Err(DxfError::NothingToImport {
            file: file.into(),
            skipped: skipped.join(", "),
        });
    }

    let mut layers: Vec<String> = Vec::new();
    for it in &items {
        if !layers.contains(&it.layer) {
            layers.push(it.layer.clone());
        }
    }
    Ok(Drawing {
        file_name: file.into(),
        version,
        unit,
        unit_source,
        items,
        counts: t.counts,
        skipped: t.skipped,
        layers,
        warnings,
    })
}

fn ent(n: usize) -> &'static str {
    if n == 1 {
        "entity is"
    } else {
        "entities are"
    }
}
fn are(n: usize) -> &'static str {
    if n == 1 {
        "is"
    } else {
        "are"
    }
}
fn were(n: usize) -> &'static str {
    if n == 1 {
        "was"
    } else {
        "were"
    }
}

/// The lines and arcs of a polyline's vertices (position, bulge to the next).
fn polyline(v: &[(P2, f64)], closed: bool) -> Vec<Geom> {
    let mut out: Vec<Geom> = v
        .windows(2)
        .filter_map(|w| Geom::segment(w[0].0, w[1].0, w[0].1))
        .collect();
    if closed && v.len() >= 2 {
        let (last, first) = (v[v.len() - 1], v[0]);
        out.extend(Geom::segment(last.0, first.0, last.1));
    }
    out
}
