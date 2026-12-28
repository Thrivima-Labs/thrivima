//! Curves → sketch geometry (`gc_sketch::Sketch`), and the import report.
//!
//! Ends that meet share one point id, as they do when the sketcher draws a
//! chain by clicking an existing point (no coincident constraints): that is
//! what lets profiles close into regions. Centres, ellipse axis ends and
//! spline control points are never merged; they are not on the curve.

use crate::geom::{dist, ellipse_point, polar, Bbox, Geom, Spline, P2};
use crate::reader::{Drawing, Item, UnitSource};
use gc_sketch::curve::{spline_curve, BSpline};
use gc_sketch::{Entity, Point, Sketch};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

/// One sketch per layer, or one for the whole drawing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LayerMode {
    PerLayer,
    Single,
}

/// A layer's curves as a sketch.
#[derive(Debug, Clone, Serialize)]
pub struct LayerSketch {
    pub name: String,
    /// DXF entities on the layer that were imported.
    pub dxf_entities: usize,
    /// Sketch entities they made (a polyline makes one per segment).
    pub entities: usize,
    /// Curve ends no other curve meets: profiles through them stay open.
    pub open_ends: usize,
    pub geometry: Sketch,
}

#[derive(Debug, Clone, Copy, Default, Serialize)]
pub struct Approximated {
    /// Splines the sketch cannot hold exactly (rational, non-uniform knots,
    /// fit points only), replaced by a close sketch spline.
    pub splines: usize,
    /// Largest distance between such a spline and its stand-in, where
    /// measured (fit-point splines are not), mm.
    pub max_deviation_mm: f64,
}

/// What a DXF holds, as sketches, with everything a person needs to judge
/// the import: unit and scale, counts, what was left out and why.
#[derive(Debug, Clone, Serialize)]
pub struct Import {
    pub file_name: String,
    /// `$ACADVER`, e.g. AC1009 (R12) or AC1032 (2018).
    pub dxf_version: Option<String>,
    pub unit: &'static str,
    pub unit_source: UnitSource,
    pub scale_to_mm: f64,
    /// Of the imported geometry, mm.
    pub bbox: Option<Bbox>,
    /// Imported entities by DXF type.
    pub counts: BTreeMap<String, usize>,
    /// Entities left out, by DXF type or reason.
    pub skipped: BTreeMap<String, usize>,
    pub layers: Vec<LayerSketch>,
    /// Ends closer than this share one point.
    pub join_tolerance_mm: f64,
    pub approximated: Approximated,
    /// What `layers` defaults to: one sketch per layer when two or more
    /// layers have geometry.
    pub default_layers: LayerMode,
    pub warnings: Vec<String>,
}

/// One sketch to create: its geometry and the layers it holds.
#[derive(Debug, Clone)]
pub struct SketchPart {
    pub layers: Vec<String>,
    pub entities: usize,
    pub geometry: Sketch,
}

/// The join tolerance for a drawing of this size: tight enough for small
/// parts, loose enough for files written with few decimals.
pub fn join_tolerance(bbox: Option<&Bbox>) -> f64 {
    (bbox.map_or(0.0, Bbox::diagonal) * 1e-4).clamp(1e-6, 5e-3)
}

/// Converts a drawing: one sketch per layer, with the report.
pub fn convert(d: &Drawing) -> Import {
    let bbox = Bbox::of(d.items.iter().flat_map(|i| i.geom.extent_points()));
    let tol = join_tolerance(bbox.as_ref());
    let mut warnings = d.warnings.clone();
    let mut stats = Stats::default();
    let mut layers = Vec::new();
    for name in &d.layers {
        let items: Vec<&Item> = d.items.iter().filter(|i| &i.layer == name).collect();
        let c = build(&items, tol, &mut stats);
        if c.open_ends > 0 {
            warnings.push(format!(
                "Layer {name:?} has {} open {} (curve ends no other curve meets within {} mm): some of its profiles will not close into regions.",
                c.open_ends,
                if c.open_ends == 1 { "end" } else { "ends" },
                fmt_mm(tol)
            ));
        }
        layers.push(LayerSketch {
            name: name.clone(),
            dxf_entities: dxf_count(&items),
            entities: c.sketch.entities.len(),
            open_ends: c.open_ends,
            geometry: c.sketch,
        });
    }
    stats.warn(&mut warnings, tol);
    Import {
        file_name: d.file_name.clone(),
        dxf_version: d.version.clone(),
        unit: d.unit.name,
        unit_source: d.unit_source,
        scale_to_mm: d.unit.mm,
        bbox,
        counts: d.counts.clone(),
        skipped: d.skipped.clone(),
        default_layers: if layers.len() >= 2 {
            LayerMode::PerLayer
        } else {
            LayerMode::Single
        },
        layers,
        join_tolerance_mm: tol,
        approximated: Approximated {
            splines: stats.approximated + stats.fit_only,
            max_deviation_mm: stats.max_dev,
        },
        warnings,
    }
}

/// The sketches to create for `mode`: the layers' own, or all curves in
/// one sketch (ends on different layers then join too).
pub fn sketches(d: &Drawing, imp: &Import, mode: LayerMode) -> Vec<SketchPart> {
    sketches_of(d, imp, mode, None)
}

/// [`sketches`] of the layers named in `keep` only (all of them when `None`):
/// a drawing's dimension, text or title-block layers left out of the model.
pub fn sketches_of(
    d: &Drawing,
    imp: &Import,
    mode: LayerMode,
    keep: Option<&[String]>,
) -> Vec<SketchPart> {
    let kept = |layer: &str| keep.is_none_or(|k| k.iter().any(|n| n == layer));
    match mode {
        LayerMode::PerLayer => imp
            .layers
            .iter()
            .filter(|l| kept(&l.name))
            .map(|l| SketchPart {
                layers: vec![l.name.clone()],
                entities: l.entities,
                geometry: l.geometry.clone(),
            })
            .collect(),
        LayerMode::Single => {
            let items: Vec<&Item> = d.items.iter().filter(|i| kept(&i.layer)).collect();
            if items.is_empty() {
                return Vec::new();
            }
            let c = build(&items, imp.join_tolerance_mm, &mut Stats::default());
            vec![SketchPart {
                layers: d.layers.iter().filter(|l| kept(l)).cloned().collect(),
                entities: c.sketch.entities.len(),
                geometry: c.sketch,
            }]
        }
    }
}

/// DXF entities among `items` (a polyline makes several).
fn dxf_count(items: &[&Item]) -> usize {
    items.iter().map(|i| i.entity).collect::<HashSet<_>>().len()
}

fn fmt_mm(v: f64) -> String {
    let s = format!("{v:.6}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

#[derive(Default)]
struct Stats {
    approximated: usize,
    fit_only: usize,
    max_dev: f64,
    short: usize,
    duplicates: usize,
}

impl Stats {
    fn warn(&self, w: &mut Vec<String>, tol: f64) {
        if self.approximated > 0 {
            w.push(format!(
                "{} {} (rational or with uneven knots) cannot be held exactly by a sketch spline and {} replaced by one within {} mm of it.",
                self.approximated,
                if self.approximated == 1 { "spline" } else { "splines" },
                if self.approximated == 1 { "was" } else { "were" },
                fmt_mm(self.max_dev.max(1e-6))
            ));
        }
        if self.fit_only > 0 {
            w.push(format!(
                "{} {} given only by fit points {} drawn through those points; {} end tangents may differ slightly from the original.",
                self.fit_only,
                if self.fit_only == 1 { "spline" } else { "splines" },
                if self.fit_only == 1 { "is" } else { "are" },
                if self.fit_only == 1 { "its" } else { "their" }
            ));
        }
        if self.short > 0 {
            w.push(format!(
                "{} {} shorter than the join tolerance ({} mm) {} left out.",
                self.short,
                if self.short == 1 { "curve" } else { "curves" },
                fmt_mm(tol),
                if self.short == 1 { "was" } else { "were" }
            ));
        }
        if self.duplicates > 0 {
            w.push(format!(
                "{} duplicate {} (drawn twice in the same place) {} left out.",
                self.duplicates,
                if self.duplicates == 1 {
                    "curve"
                } else {
                    "curves"
                },
                if self.duplicates == 1 { "was" } else { "were" }
            ));
        }
    }
}

struct Converted {
    sketch: Sketch,
    open_ends: usize,
}

struct Builder {
    tol: f64,
    points: Vec<Point>,
    grid: HashMap<(i64, i64), Vec<usize>>,
    entities: Vec<Entity>,
    next_entity: usize,
    /// End point id → number of curve ends on it.
    ends: HashMap<String, usize>,
    seen: HashSet<String>,
}

impl Builder {
    fn cell(&self, p: P2) -> (i64, i64) {
        (
            (p[0] / self.tol).floor() as i64,
            (p[1] / self.tol).floor() as i64,
        )
    }

    fn free_point(&mut self, p: P2) -> String {
        let id = format!("p{}", self.points.len() + 1);
        self.points.push(Point {
            id: id.clone(),
            x: p[0],
            y: p[1],
            fixed: false,
        });
        id
    }

    /// A curve end: the point already within tolerance, or a new one.
    fn end_point(&mut self, p: P2) -> String {
        let (cx, cy) = self.cell(p);
        let mut best: Option<(f64, usize)> = None;
        for dx in -1..=1 {
            for dy in -1..=1 {
                for &i in self.grid.get(&(cx + dx, cy + dy)).into_iter().flatten() {
                    let q = &self.points[i];
                    let d = dist(p, [q.x, q.y]);
                    if d <= self.tol && best.is_none_or(|b| d < b.0) {
                        best = Some((d, i));
                    }
                }
            }
        }
        if let Some((_, i)) = best {
            return self.points[i].id.clone();
        }
        let id = self.free_point(p);
        self.grid
            .entry((cx, cy))
            .or_default()
            .push(self.points.len() - 1);
        id
    }

    fn entity_id(&mut self, prefix: &str) -> String {
        self.next_entity += 1;
        format!("{prefix}{}", self.next_entity)
    }

    fn uses(&mut self, ids: &[&String]) {
        for id in ids {
            *self.ends.entry((*id).clone()).or_default() += 1;
        }
    }

    /// False (and the curve is dropped) when `key` was already added.
    fn first(&mut self, key: String) -> bool {
        self.seen.insert(key)
    }

    fn q(&self, v: f64) -> i64 {
        (v / self.tol).round() as i64
    }
}

fn build(items: &[&Item], tol: f64, stats: &mut Stats) -> Converted {
    let mut b = Builder {
        tol,
        points: Vec::new(),
        grid: HashMap::new(),
        entities: Vec::new(),
        next_entity: 0,
        ends: HashMap::new(),
        seen: HashSet::new(),
    };
    for it in items {
        match &it.geom {
            Geom::Line { a, b: e } => {
                let (p1, p2) = (b.end_point(*a), b.end_point(*e));
                if p1 == p2 {
                    stats.short += 1;
                    continue;
                }
                let key = if p1 < p2 {
                    format!("l {p1} {p2}")
                } else {
                    format!("l {p2} {p1}")
                };
                if !b.first(key) {
                    stats.duplicates += 1;
                    continue;
                }
                b.uses(&[&p1, &p2]);
                let id = b.entity_id("l");
                b.entities.push(Entity::Line { id, p1, p2 });
            }
            Geom::Circle { c, r } => {
                if *r <= tol {
                    stats.short += 1;
                    continue;
                }
                let key = format!("c {} {} {}", b.q(c[0]), b.q(c[1]), b.q(*r));
                if !b.first(key) {
                    stats.duplicates += 1;
                    continue;
                }
                let center = b.free_point(*c);
                let id = b.entity_id("c");
                b.entities.push(Entity::Circle { id, center, r: *r });
            }
            Geom::Arc { c, r, a0, a1 } => {
                let (start, end) = (
                    b.end_point(polar(*c, *r, *a0)),
                    b.end_point(polar(*c, *r, *a1)),
                );
                if start == end || *r <= tol {
                    stats.short += 1;
                    continue;
                }
                let key = format!("a {start} {end} {} {}", b.q(c[0]), b.q(c[1]));
                if !b.first(key) {
                    stats.duplicates += 1;
                    continue;
                }
                b.uses(&[&start, &end]);
                let center = b.free_point(*c);
                let id = b.entity_id("a");
                b.entities.push(Entity::Arc {
                    id,
                    center,
                    start,
                    end,
                });
            }
            Geom::Ellipse {
                c,
                major,
                ratio,
                range,
            } => {
                let m = [c[0] + major[0], c[1] + major[1]];
                match range {
                    None => {
                        let center = b.free_point(*c);
                        let major = b.free_point(m);
                        let id = b.entity_id("e");
                        b.entities.push(Entity::Ellipse {
                            id,
                            center,
                            major,
                            ratio: *ratio,
                            minor: None,
                        });
                    }
                    Some((t0, t1)) => {
                        let (start, end) = (
                            b.end_point(ellipse_point(*c, *major, *ratio, *t0)),
                            b.end_point(ellipse_point(*c, *major, *ratio, *t1)),
                        );
                        if start == end {
                            stats.short += 1;
                            continue;
                        }
                        b.uses(&[&start, &end]);
                        let center = b.free_point(*c);
                        let major = b.free_point(m);
                        let id = b.entity_id("e");
                        b.entities.push(Entity::EllipticalArc {
                            id,
                            center,
                            major,
                            ratio: *ratio,
                            start,
                            end,
                        });
                    }
                }
            }
            Geom::Spline(sp) => {
                let r = spline_repr(sp, tol);
                match r.quality {
                    Quality::Exact => {}
                    Quality::Approximated(d) => {
                        stats.approximated += 1;
                        stats.max_dev = stats.max_dev.max(d);
                    }
                    Quality::FitPoints => stats.fit_only += 1,
                }
                let n = r.points.len();
                if n < 2 {
                    stats.short += 1;
                    continue;
                }
                let mut ids = Vec::with_capacity(n);
                for (k, p) in r.points.iter().enumerate() {
                    ids.push(if k == 0 || k == n - 1 {
                        b.end_point(*p)
                    } else {
                        b.free_point(*p)
                    });
                }
                if n == 2 && ids[0] == ids[1] {
                    stats.short += 1;
                    continue;
                }
                if ids[0] != ids[n - 1] {
                    let (f, l) = (ids[0].clone(), ids[n - 1].clone());
                    b.uses(&[&f, &l]);
                }
                let id = b.entity_id("s");
                b.entities.push(Entity::Spline {
                    id,
                    points: ids,
                    degree: r.degree,
                    interpolate: r.interpolate,
                });
            }
        }
    }
    let open_ends = b.ends.values().filter(|n| **n == 1).count();
    Converted {
        sketch: Sketch {
            points: b.points,
            entities: b.entities,
            constraints: Vec::new(),
        },
        open_ends,
    }
}

// ------------------------------------------------------------------ splines

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Quality {
    /// The sketch spline is the same curve.
    Exact,
    /// Within this distance (mm) of the original.
    Approximated(f64),
    /// Drawn through the file's fit points.
    FitPoints,
}

#[derive(Debug, Clone)]
pub(crate) struct SplineRepr {
    pub points: Vec<P2>,
    pub degree: usize,
    pub interpolate: bool,
    pub quality: Quality,
}

/// The largest distance from the original curve to `cand`, sampled.
fn deviation(sp: &Spline, cand: &BSpline) -> f64 {
    let per = (2000 / sp.spans().max(1)).clamp(4, 24);
    sp.samples(per)
        .into_iter()
        .map(|q| dist(q, cand.point(cand.closest(q))))
        .fold(0.0, f64::max)
}

/// The sketch spline for a DXF spline. Its control polygon when the sketch's
/// own knots (clamped, evenly spaced) give the same curve; otherwise a
/// spline through points sampled along it, refined until within `tol`.
pub(crate) fn spline_repr(sp: &Spline, tol: f64) -> SplineRepr {
    let close = |mut r: SplineRepr| {
        if sp.closed && r.points.len() >= 3 {
            if let (Some(&first), Some(&last)) = (r.points.first(), r.points.last()) {
                if dist(first, last) > tol {
                    r.points.push(first);
                }
            }
        }
        r
    };
    if sp.ctrl.is_empty() {
        let mut pts = sp.fit.clone();
        pts.dedup_by(|a, b| dist(*a, *b) <= 1e-12);
        return close(SplineRepr {
            points: pts,
            degree: sp.degree.clamp(2, 3),
            interpolate: true,
            quality: Quality::FitPoints,
        });
    }
    let p = sp.degree;
    if !sp.is_rational() && sp.has_uniform_clamped_knots() {
        return close(SplineRepr {
            points: sp.ctrl.clone(),
            degree: p,
            interpolate: false,
            quality: Quality::Exact,
        });
    }
    if !sp.is_rational() && sp.is_clamped() {
        if let Some(cand) = spline_curve(&sp.ctrl, p, false) {
            let d = deviation(sp, &cand);
            if d <= tol {
                return close(SplineRepr {
                    points: sp.ctrl.clone(),
                    degree: p,
                    interpolate: false,
                    quality: Quality::Approximated(d),
                });
            }
        }
    }
    const MAX_PER_SPAN: usize = 1024;
    let mut per_span = 4;
    let mut best: Option<(Vec<P2>, f64)> = None;
    loop {
        let mut pts = sp.samples(per_span);
        pts.dedup_by(|a, b| dist(*a, *b) <= tol * 1e-3);
        if pts.len() < 2 {
            return SplineRepr {
                points: pts,
                degree: p,
                interpolate: true,
                quality: Quality::Approximated(0.0),
            };
        }
        if let Some(cand) = spline_curve(&pts, 3, true) {
            let d = deviation(sp, &cand);
            let better = best.as_ref().is_none_or(|b| d < b.1);
            if better {
                best = Some((pts.clone(), d));
            }
            if d <= tol {
                break;
            }
        }
        if pts.len() > 600 || per_span >= MAX_PER_SPAN {
            break;
        }
        per_span *= 2;
    }
    close(match best {
        Some((points, d)) => SplineRepr {
            points,
            degree: 3,
            interpolate: true,
            quality: Quality::Approximated(d),
        },
        // Not reached for a valid spline; keep its control polygon rather than nothing.
        None => SplineRepr {
            points: sp.ctrl.clone(),
            degree: p,
            interpolate: false,
            quality: Quality::Approximated(f64::NAN),
        },
    })
}
