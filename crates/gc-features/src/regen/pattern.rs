//! Linear, circular and curve patterns, and mirror.
//!
//! A feature target repeats what that feature did: its cutting tools are cut
//! again and its added material is added again at every instance, and a part
//! it made is copied. A part target is copied as a new part. Instances that
//! would cut or add nothing are skipped and named in a warning, rather than
//! failing the whole feature, because running a pattern off the edge of a
//! part is a normal thing to do while dialling in a count.
//!
//! Cuts and additions are applied in one boolean per part with every
//! instance as a separate tool, so a large count costs one boolean instead of
//! one per instance (OCCT's general fuse handles tools that overlap).

use super::{add, bbox_overlap, cross, dot, occ, perr, propagate, scale, sub, BodyKind, Regen, R};
use crate::params::{parse_ref, Params, Ref};
use gc_core::Feature;
use gc_occt::{BooleanOp, BooleanOptions, Shape, TopoKind};

/// More instances than this take minutes to rebuild and are almost always a
/// typo ("100" for "10").
const MAX_INSTANCES: usize = 1000;

/// One copy of a pattern or mirror: how it moves shapes, points and directions.
#[derive(Clone, Copy, Debug)]
pub(super) enum Xform {
    Move([f64; 3]),
    Turn {
        origin: [f64; 3],
        axis: [f64; 3],
        radians: f64,
    },
    Mirror {
        origin: [f64; 3],
        normal: [f64; 3],
    },
    /// A rotation (rows of `r`) then a move by `t`: a curve pattern's
    /// instance carried along the curve and turned with it.
    Place {
        r: [[f64; 3]; 3],
        t: [f64; 3],
    },
}

impl Xform {
    fn shape(&self, s: &Shape) -> R<Shape> {
        match *self {
            Xform::Move(v) => occ(s.translated(v)),
            Xform::Turn {
                origin,
                axis,
                radians,
            } => occ(s.rotated(origin, axis, radians)),
            Xform::Mirror { origin, normal } => occ(s.mirror(origin, normal)).map(|r| r.shape),
            Xform::Place { r, t } => {
                let m = [
                    r[0][0], r[0][1], r[0][2], t[0], r[1][0], r[1][1], r[1][2], t[1], r[2][0],
                    r[2][1], r[2][2], t[2], 0.0, 0.0, 0.0, 1.0,
                ];
                occ(s.transform(&m)).map(|r| r.shape)
            }
        }
    }
    fn point(&self, p: [f64; 3]) -> [f64; 3] {
        match *self {
            Xform::Move(v) => add(p, v),
            Xform::Turn {
                origin,
                axis,
                radians,
            } => add(origin, rotate(sub(p, origin), axis, radians)),
            Xform::Mirror { origin, normal } => {
                sub(p, scale(normal, 2.0 * dot(sub(p, origin), normal)))
            }
            Xform::Place { r, t } => add(mat_vec(&r, p), t),
        }
    }
    fn direction(&self, d: [f64; 3]) -> [f64; 3] {
        match *self {
            Xform::Move(_) => d,
            Xform::Turn { axis, radians, .. } => rotate(d, axis, radians),
            Xform::Mirror { normal, .. } => sub(d, scale(normal, 2.0 * dot(d, normal))),
            Xform::Place { r, .. } => mat_vec(&r, d),
        }
    }
}

type M3 = [[f64; 3]; 3];
const IDENTITY: M3 = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

fn mat_vec(r: &M3, v: [f64; 3]) -> [f64; 3] {
    [dot(r[0], v), dot(r[1], v), dot(r[2], v)]
}

fn mat_mul(a: &M3, b: &M3) -> M3 {
    let col = |j: usize| [b[0][j], b[1][j], b[2][j]];
    [0, 1, 2].map(|i| [0, 1, 2].map(|j| dot(a[i], col(j))))
}

/// The smallest rotation taking unit `a` to unit `b`, as a matrix. A turn
/// right round (a reversed tangent) goes about any axis square to `a`.
fn turn_between(a: [f64; 3], b: [f64; 3]) -> M3 {
    let c = cross(a, b);
    let (sn, cs) = (dot(c, c).sqrt(), dot(a, b));
    if sn < 1e-12 && cs > 0.0 {
        return IDENTITY;
    }
    let axis = if sn < 1e-12 {
        let seed = if a[0].abs() < 0.9 {
            [1.0, 0.0, 0.0]
        } else {
            [0.0, 1.0, 0.0]
        };
        let k = cross(a, seed);
        scale(k, 1.0 / dot(k, k).sqrt())
    } else {
        scale(c, 1.0 / sn)
    };
    let ang = sn.atan2(cs);
    // Columns are the turned basis vectors.
    let cols = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]].map(|e| rotate(e, axis, ang));
    [0, 1, 2].map(|i| [cols[0][i], cols[1][i], cols[2][i]])
}

/// Edge sample runs joined end to end into one polyline, whatever order and
/// direction the edges came in; runs that touch nothing are left out.
fn chain_runs(mut runs: Vec<Vec<[f64; 3]>>) -> Vec<[f64; 3]> {
    runs.retain(|r| r.len() >= 2);
    if runs.is_empty() {
        return Vec::new();
    }
    let near = |a: [f64; 3], b: [f64; 3]| {
        let d = sub(a, b);
        dot(d, d) < 1e-8
    };
    let mut out = runs.remove(0);
    loop {
        let (head, tail) = (out[0], out[out.len() - 1]);
        let Some(i) = runs.iter().position(|r| {
            let (a, b) = (r[0], r[r.len() - 1]);
            near(a, tail) || near(b, tail) || near(a, head) || near(b, head)
        }) else {
            break;
        };
        let mut r = runs.remove(i);
        let (a, b) = (r[0], r[r.len() - 1]);
        if near(a, tail) || near(b, tail) {
            if !near(a, tail) {
                r.reverse();
            }
            out.extend(r.into_iter().skip(1));
        } else {
            if !near(b, head) {
                r.reverse();
            }
            r.pop();
            r.extend(out);
            out = r;
        }
    }
    out
}

/// A polyline measured along its length: the point at a distance, and the
/// rotation that carries the start's tangent to the tangent there, turning
/// as little as possible on the way (so a flat curve turns its instances
/// about the curve's plane only, and a 3D one does not twist them). The
/// tangent at each sample is the mean of its two chords, and between samples
/// it is blended, so the frame turns smoothly rather than chord by chord.
struct Along {
    pts: Vec<[f64; 3]>,
    /// Distance from the start to each point.
    at: Vec<f64>,
    /// Unit tangent at each point.
    tan: Vec<[f64; 3]>,
    /// Rotation from the start's tangent to each point's.
    turn: Vec<M3>,
}

impl Along {
    fn new(mut pts: Vec<[f64; 3]>) -> Self {
        pts.dedup_by(|a, b| {
            let d = sub(*a, *b);
            dot(d, d) < 1e-24
        });
        let unit = |v: [f64; 3]| scale(v, 1.0 / dot(v, v).sqrt().max(1e-300));
        let chords: Vec<[f64; 3]> = pts.windows(2).map(|w| unit(sub(w[1], w[0]))).collect();
        let n = pts.len();
        let mut tan = vec![[0.0; 3]; n];
        for i in 1..n.saturating_sub(1) {
            tan[i] = unit(add(chords[i - 1], chords[i]));
        }
        let gap = sub(pts[0], pts[n - 1]);
        let span: f64 = pts
            .windows(2)
            .map(|w| dot(sub(w[1], w[0]), sub(w[1], w[0])).sqrt())
            .sum();
        if dot(gap, gap).sqrt() < 1e-6 * (1.0 + span) && n > 2 {
            let t = unit(add(chords[n - 2], chords[0]));
            (tan[0], tan[n - 1]) = (t, t);
        } else if n > 2 {
            // An open end: as far past its chord as the next sample's tangent is short of it.
            tan[0] = mat_vec(&turn_between(tan[1], chords[0]), chords[0]);
            tan[n - 1] = mat_vec(&turn_between(tan[n - 2], chords[n - 2]), chords[n - 2]);
        } else {
            (tan[0], tan[n - 1]) = (chords[0], chords[0]);
        }
        let mut turn = vec![IDENTITY];
        let mut at = vec![0.0];
        for i in 1..n {
            let r = mat_mul(&turn_between(tan[i - 1], tan[i]), &turn[i - 1]);
            turn.push(r);
            // An arc through both samples is longer than its chord by θ²/24.
            let d = sub(pts[i], pts[i - 1]);
            let c = cross(tan[i - 1], tan[i]);
            let th = dot(c, c).sqrt().atan2(dot(tan[i - 1], tan[i]));
            at.push(at[i - 1] + dot(d, d).sqrt() * (1.0 + th * th / 24.0));
        }
        Along { pts, at, tan, turn }
    }
    fn length(&self) -> f64 {
        self.at[self.at.len() - 1]
    }
    fn closed(&self) -> bool {
        let d = sub(self.pts[0], self.pts[self.pts.len() - 1]);
        dot(d, d).sqrt() < 1e-6 * (1.0 + self.length())
    }
    /// Point and rotation at distance `s` from the start.
    fn sample(&self, s: f64) -> ([f64; 3], M3) {
        let i = self
            .at
            .partition_point(|&a| a <= s)
            .clamp(1, self.at.len() - 1)
            - 1;
        let l = self.at[i + 1] - self.at[i];
        let k = if l > 0.0 {
            ((s - self.at[i]) / l).clamp(0.0, 1.0)
        } else {
            0.0
        };
        // Cubic Hermite between the samples: on a curved stretch the chord cuts inside the curve.
        let c = {
            let d = sub(self.pts[i + 1], self.pts[i]);
            dot(d, d).sqrt()
        };
        let (k2, k3) = (k * k, k * k * k);
        let p = add(
            add(
                scale(self.pts[i], 2.0 * k3 - 3.0 * k2 + 1.0),
                scale(self.pts[i + 1], -2.0 * k3 + 3.0 * k2),
            ),
            add(
                scale(self.tan[i], c * (k3 - 2.0 * k2 + k)),
                scale(self.tan[i + 1], c * (k3 - k2)),
            ),
        );
        let t = add(scale(self.tan[i], 1.0 - k), scale(self.tan[i + 1], k));
        let t = scale(t, 1.0 / dot(t, t).sqrt().max(1e-300));
        (p, mat_mul(&turn_between(self.tan[i], t), &self.turn[i]))
    }
}

/// The instance labels Skip instances names, as `copies` labels them: "3",
/// "4-6" (each of 4, 5 and 6), and on a grid "2×3" (column×row; x and *
/// read as ×). Commas, semicolons or spaces separate them.
fn skip_labels(text: &str, grid: bool) -> R<Vec<String>> {
    // "2 × 3" and "4 - 6" are one name each: spaces next to × or - go first.
    let chars: Vec<char> = text.replace(['x', 'X', '*'], "×").chars().collect();
    let joins = |c: Option<&char>| matches!(c, Some('×' | '-'));
    let mut norm = String::new();
    for (i, &c) in chars.iter().enumerate() {
        let next = chars[i + 1..].iter().find(|c| !c.is_whitespace());
        if c.is_whitespace() && (joins(norm.chars().last().as_ref()) || joins(next)) {
            continue;
        }
        norm.push(c);
    }
    let toks: Vec<&str> = norm
        .split(|c: char| c == ',' || c == ';' || c.is_whitespace())
        .collect();
    let num = |t: &str, whole: &str| -> R<usize> {
        match t.parse::<usize>() {
            Ok(n) if n >= 1 => Ok(n),
            _ => Err(format!(
                "Skip instances: `{whole}` is not an instance number (they start at 1, the original)"
            )),
        }
    };
    let original = || "Skip instances: 1 is the original, which stays".to_string();
    let mut out = Vec::new();
    for t in toks.iter().filter(|t| !t.is_empty()) {
        if let Some((a, b)) = t.split_once('×') {
            if !grid {
                return Err(format!(
                    "Skip instances: `{t}` names a grid instance; this pattern numbers them 2, 3, 4 …"
                ));
            }
            let (a, b) = (num(a, t)?, num(b, t)?);
            if (a, b) == (1, 1) {
                return Err(original());
            }
            out.push(format!("{a}×{b}"));
        } else if grid {
            return Err(format!(
                "Skip instances: on a grid name an instance as column×row, like 2×3 (not `{t}`)"
            ));
        } else if let Some((a, b)) = t.split_once('-') {
            let (a, b) = (num(a, t)?, num(b, t)?);
            if a > b || b - a > MAX_INSTANCES {
                return Err(format!("Skip instances: `{t}` is not a range like 4-6"));
            }
            if a == 1 {
                return Err(original());
            }
            out.extend((a..=b).map(|n| n.to_string()));
        } else {
            let n = num(t, t)?;
            if n == 1 {
                return Err(original());
            }
            out.push(n.to_string());
        }
    }
    Ok(out)
}

/// Rodrigues' rotation of `v` about the unit `k` (right-handed, as OCCT's gp_Trsf).
fn rotate(v: [f64; 3], k: [f64; 3], a: f64) -> [f64; 3] {
    let (s, c) = a.sin_cos();
    add(
        add(scale(v, c), scale(cross(k, v), s)),
        scale(k, dot(k, v) * (1.0 - c)),
    )
}

/// "5", "5 and 6", "5, 6 and 7", "5, 6, 7, 8 and 3 more".
fn list(labels: &[String]) -> String {
    const SHOWN: usize = 4;
    match labels.len() {
        0 => String::new(),
        1 => labels[0].clone(),
        n if n <= SHOWN + 1 => format!("{} and {}", labels[..n - 1].join(", "), labels[n - 1]),
        n => format!("{} and {} more", labels[..SHOWN].join(", "), n - SHOWN),
    }
}

/// A tool to apply again: what the target feature cut or added.
struct Tool {
    op: &'static str,
    shape: Shape,
    /// When the feature that made it rebuilt: copies are applied in feature order.
    seq: usize,
}

impl Regen {
    /// The copies a pattern or mirror makes, each with the label its
    /// messages use: "3" along one direction, "3×2" on a grid. Also the
    /// resolved directions, which the dialog draws as arrows so they always
    /// agree with the result (an edge's direction is not obvious from a pick).
    fn copies(&self, f: &Feature, p: &Params) -> R<(Vec<(Xform, String)>, serde_json::Value)> {
        let mut out = Vec::new();
        let mut guide;
        match f.kind.as_str() {
            "linear_pattern" => {
                let extent = p.choice("distance_type") == "extent";
                let direction = |key: &str, flip: &str| -> R<[f64; 3]> {
                    let (_, d) = self.axis(&p.required_refs(key).map_err(perr)?[0])?;
                    Ok(if p.bool(flip) { scale(d, -1.0) } else { d })
                };
                // Spacing is the step between neighbours; Extent the distance from the first to the last.
                let step = |n: usize, spacing: &str, length: &str, which: &str| -> R<f64> {
                    let s = if !extent {
                        p.length(spacing).map_err(perr)?
                    } else if n > 1 {
                        p.length(length).map_err(perr)? / (n - 1) as f64
                    } else {
                        0.0
                    };
                    if n > 1 && s.abs() < 1e-9 {
                        return Err(format!(
                            "The {which} is zero, so every instance would sit on the original"
                        ));
                    }
                    Ok(s)
                };
                let d1 = direction("direction", "opposite")?;
                let n1 = p.count("count").map_err(perr)?;
                let s1 = step(
                    n1,
                    "spacing",
                    "extent",
                    if extent { "extent" } else { "spacing" },
                )?;
                let grid = !p.refs("direction2").is_empty();
                let (d2, n2, s2) = if grid {
                    let n2 = p.count("count2").map_err(perr)?;
                    let which = if extent {
                        "second extent"
                    } else {
                        "second spacing"
                    };
                    (
                        direction("direction2", "opposite2")?,
                        n2,
                        step(n2, "spacing2", "extent2", which)?,
                    )
                } else {
                    ([0.0; 3], 1, 0.0)
                };
                let mut dirs = vec![serde_json::json!({ "dir": d1, "step": s1, "count": n1 })];
                if grid {
                    dirs.push(serde_json::json!({ "dir": d2, "step": s2, "count": n2 }));
                }
                guide = serde_json::json!({ "kind": "linear", "extent": extent, "dirs": dirs });
                if n1.saturating_mul(n2) > MAX_INSTANCES {
                    return Err(format!(
                        "{} instances is more than the limit of {MAX_INSTANCES}; lower a count",
                        n1.saturating_mul(n2)
                    ));
                }
                for j in 0..n2 {
                    for i in 0..n1 {
                        if i == 0 && j == 0 {
                            continue;
                        }
                        let v = add(scale(d1, s1 * i as f64), scale(d2, s2 * j as f64));
                        let label = if grid {
                            format!("{}×{}", i + 1, j + 1)
                        } else {
                            (i + 1).to_string()
                        };
                        out.push((Xform::Move(v), label));
                    }
                }
            }
            "circular_pattern" => {
                let (origin, d) = self.axis(&p.required_refs("axis").map_err(perr)?[0])?;
                let axis = if p.bool("opposite") {
                    scale(d, -1.0)
                } else {
                    d
                };
                let n = p.count("count").map_err(perr)?;
                if n > MAX_INSTANCES {
                    return Err(format!(
                        "{n} instances is more than the limit of {MAX_INSTANCES}; lower the count"
                    ));
                }
                let step = if p.bool("equal_spacing") {
                    let total = p.angle("angle").map_err(perr)?;
                    if n > 1 && total.abs() < 1e-9 {
                        return Err(
                            "The total angle is zero, so every instance would sit on the original"
                                .into(),
                        );
                    }
                    // A full turn spreads the instances evenly; a part turn puts the last one at its end.
                    if (total.abs() - 360.0).abs() < 1e-6 || n < 2 {
                        total / n as f64
                    } else {
                        total / (n - 1) as f64
                    }
                } else {
                    let a = p.angle("step").map_err(perr)?;
                    if n > 1 && a.abs() < 1e-9 {
                        return Err("The angle between instances is zero, so every instance would sit on the original".into());
                    }
                    a
                };
                guide = serde_json::json!({ "kind": "circular", "origin": origin, "axis": axis, "step": step, "count": n });
                for i in 1..n {
                    out.push((
                        Xform::Turn {
                            origin,
                            axis,
                            radians: (step * i as f64).to_radians(),
                        },
                        (i + 1).to_string(),
                    ));
                }
            }
            "curve_pattern" => {
                let path = self.exact_path(p.required_refs("path").map_err(perr)?)?;
                let mut pts = chain_runs(occ(path.edge_samples(1e-5))?);
                if pts.len() < 2 {
                    return Err("The curve has no length to pattern along".into());
                }
                if p.bool("reverse") {
                    pts.reverse();
                }
                let along = Along::new(pts);
                let (total, closed) = (along.length(), along.closed());
                let n = p.count("count").map_err(perr)?;
                if n > MAX_INSTANCES {
                    return Err(format!(
                        "{n} instances is more than the limit of {MAX_INSTANCES}; lower the count"
                    ));
                }
                let step = if p.choice("distance_type") == "spacing" {
                    p.length("spacing").map_err(perr)?
                } else if closed {
                    total / n as f64
                } else if n > 1 {
                    total / (n - 1) as f64
                } else {
                    0.0
                };
                if n > 1 && step <= 1e-9 {
                    return Err(
                        "The spacing is zero, so every instance would sit on the original".into(),
                    );
                }
                // Past the end of an open curve there is nowhere to put an instance.
                let need = step * (n.saturating_sub(1)) as f64;
                if !closed && need > total * (1.0 + 1e-9) + 1e-6 {
                    return Err(format!(
                        "{n} instances {step:.3} mm apart need {need:.3} mm of curve, and it is {total:.3} mm long. Lower the count or the spacing"
                    ));
                }
                let follow = p.choice("orientation") == "follow";
                let (p0, _) = along.sample(0.0);
                let mut at = vec![p0];
                for i in 1..n {
                    let mut s = step * i as f64;
                    if closed {
                        s = s.rem_euclid(total);
                    }
                    let (pi, turn) = along.sample(s);
                    at.push(pi);
                    let r = if follow { turn } else { IDENTITY };
                    // The original sits where it is relative to the curve's start; each
                    // instance sits the same way relative to its own point.
                    let t = sub(pi, mat_vec(&r, p0));
                    out.push((Xform::Place { r, t }, (i + 1).to_string()));
                }
                guide = serde_json::json!({ "kind": "curve", "points": at, "count": n, "length": total, "closed": closed });
            }
            _ => {
                let frame = self.plane_frame(&p.required_refs("plane").map_err(perr)?[0])?;
                guide = serde_json::json!({ "kind": "mirror", "origin": frame.origin, "normal": frame.n });
                out.push((
                    Xform::Mirror {
                        origin: frame.origin,
                        normal: frame.n,
                    },
                    "copy".into(),
                ));
            }
        }
        // Instances the user left out are not made at all, so they are not "skipped" warnings.
        let grid = f.kind == "linear_pattern" && !p.refs("direction2").is_empty();
        let skip = skip_labels(p.text("skip"), grid)?;
        if !skip.is_empty() {
            out.retain(|(_, label)| !skip.contains(label));
            guide["skip"] = serde_json::json!(skip);
        }
        Ok((out, guide))
    }

    /// Linear pattern, circular pattern and mirror. Returns a warning when
    /// some instances were skipped.
    pub(super) fn pattern(&mut self, f: &Feature, p: &Params) -> R<Option<String>> {
        let fid = f.id.as_str();
        let mirror = f.kind == "mirror";
        let (copies, mut guide) = self.copies(f, p)?;

        // What to repeat: parts to copy, and the tools of features to apply again.
        let mut parts: Vec<usize> = Vec::new();
        let mut tools: Vec<Tool> = Vec::new();
        let mut hole_sources: Vec<usize> = Vec::new();
        for r in p.required_refs("targets").map_err(perr)? {
            match parse_ref(r) {
                Ref::Body(b) => parts.push(
                    self.body_index(b)
                        .ok_or("A part it patterns no longer exists. Pick it again")?,
                ),
                Ref::Feature(t) => {
                    let name = self
                        .feature_names
                        .get(t)
                        .cloned()
                        .unwrap_or_else(|| "A feature".into());
                    let cuts = self.tools.get(t).cloned().unwrap_or_default();
                    let adds = self.adds.get(t).cloned().unwrap_or_default();
                    let made: Vec<usize> = (0..self.bodies.len())
                        .filter(|&i| {
                            let id = &self.bodies[i].id;
                            id == t || id.starts_with(&format!("{t}."))
                        })
                        .collect();
                    if cuts.is_empty() && adds.is_empty() && made.is_empty() {
                        return Err(if self.feature_names.contains_key(t) {
                            format!("{name} changes the part in place, so it can't be repeated. Pattern the part instead, or a feature that cuts, adds or makes a part")
                        } else {
                            "A feature it patterns no longer exists. Pick it again".into()
                        });
                    }
                    let seq = self.seq.get(t).copied().unwrap_or(usize::MAX);
                    tools.extend(cuts.into_iter().map(|shape| Tool {
                        op: "remove",
                        shape,
                        seq,
                    }));
                    tools.extend(adds.into_iter().map(|shape| Tool {
                        op: "add",
                        shape,
                        seq,
                    }));
                    parts.extend(made);
                    hole_sources.extend(self.holes_by_feature.get(t).cloned().unwrap_or_default());
                }
                _ => return Err("Pick features in the list, or parts".into()),
            }
        }
        parts.sort_unstable();
        parts.dedup();
        // Where the arrows start: the middle of the first thing repeated. Set
        // before anything can fail, so a pattern pointing the wrong way still shows it.
        if let Some(at) = self.anchor(parts.first().copied(), tools.first().map(|t| &t.shape)) {
            guide["anchor"] = serde_json::json!(at);
        }
        self.feature_data.insert(
            fid.to_string(),
            serde_json::json!({ "guide": guide.clone() }),
        );

        // Parts first, so cuts in the same pattern reach the copies too. The
        // sources are taken before any copy exists, so copies aren't copied.
        let sources: Vec<_> = parts
            .iter()
            .map(|&i| {
                let b = &self.bodies[i];
                (b.id.clone(), b.shape.clone(), b.faces.clone(), b.kind)
            })
            .collect();
        for (k, (x, _)) in copies.iter().enumerate() {
            for (id, shape, faces, kind) in &sources {
                let names = faces.iter().map(|n| format!("{fid}.{k}.{n}")).collect();
                self.push_new(
                    &format!("{fid}.{k}.{id}"),
                    "Part",
                    x.shape(shape)?,
                    names,
                    *kind,
                )?;
            }
        }

        // Copied parts are a change of their own: cuts that then find nothing left to take (the
        // copies already carry them) do not make the pattern one that "changed nothing".
        if !sources.is_empty() && !copies.is_empty() {
            self.note_made(fid);
        }

        // The copies of each feature's tools are applied in feature order, as the originals
        // were: a hole cut into an arm added earlier in the list reaches the arm's copies too.
        // Cutting first left every copy of an arm without its hole (book 3D-27). Neighbouring
        // features of one kind go together as one boolean.
        // Names keep the index in the list as picked, so faces keep their names.
        let mut order: Vec<usize> = (0..tools.len()).collect();
        order.sort_by_key(|&i| tools[i].seq);
        let mut skipped: Vec<String> = Vec::new();
        let mut holes = Vec::new();
        if !tools.is_empty() {
            let mut reached = vec![false; copies.len()];
            let mut start = 0;
            while start < order.len() {
                let op = tools[order[start]].op;
                let end = (start..order.len())
                    .find(|&i| tools[order[i]].op != op)
                    .unwrap_or(order.len());
                let mut batch: Vec<(Shape, Vec<String>)> = Vec::new();
                for (k, (x, _)) in copies.iter().enumerate() {
                    for &t in &order[start..end] {
                        let shape = x.shape(&tools[t].shape)?;
                        let hits = self
                            .bodies
                            .iter()
                            .any(|b| b.kind != BodyKind::Surface && bbox_overlap(&b.shape, &shape));
                        if !hits {
                            continue;
                        }
                        reached[k] = true;
                        let names = (0..shape.count(TopoKind::Face))
                            .map(|i| {
                                format!(
                                    "{fid}.{k}.{t}.{}{i}",
                                    if op == "add" { "add" } else { "cut" }
                                )
                            })
                            .collect();
                        batch.push((shape, names));
                    }
                }
                self.apply_many(fid, op, batch)?;
                start = end;
            }
            for (k, (x, label)) in copies.iter().enumerate() {
                if reached[k] {
                    for &h in &hole_sources {
                        let mut info = self.holes[h].clone();
                        info.point = x.point(info.point);
                        info.axis = x.direction(info.axis);
                        holes.push(info);
                    }
                } else {
                    skipped.push(label.clone());
                }
            }
        }
        if !copies.is_empty() && skipped.len() == copies.len() && sources.is_empty() {
            return Err(if mirror {
                "The mirrored copy doesn't touch any part. Pick a plane the part crosses, or mirror the part itself".into()
            } else {
                "No instance touches a part. Check the direction, the spacing and the count".into()
            });
        }
        let first = self.holes.len();
        self.holes.extend(holes);
        self.holes_by_feature
            .entry(fid.to_string())
            .or_default()
            .extend(first..self.holes.len());

        let instances = copies.len() + 1 - skipped.len();
        self.feature_data.insert(
            fid.to_string(),
            serde_json::json!({ "instances": instances, "skipped": skipped, "guide": guide }),
        );
        Ok(match skipped.len() {
            0 => None,
            1 if mirror => {
                Some("The mirrored copy doesn't touch the part, so it was skipped".into())
            }
            1 => Some(format!(
                "Instance {} doesn't touch the part, so it was skipped",
                skipped[0]
            )),
            _ => Some(format!(
                "Instances {} don't touch the part, so they were skipped",
                list(&skipped)
            )),
        })
    }

    /// The middle of a part, or of where a tool meets the parts: a
    /// through-all cut reaches far past the part, and its own middle is in the air.
    fn anchor(&self, part: Option<usize>, tool: Option<&Shape>) -> Option<[f64; 3]> {
        let bb = |s: &Shape| s.bounding_box_fast().ok().flatten();
        let mid = |lo: [f64; 3], hi: [f64; 3]| [0, 1, 2].map(|i| (lo[i] + hi[i]) / 2.0);
        if let Some(i) = part {
            return bb(&self.bodies[i].shape).map(|b| mid(b.min, b.max));
        }
        let t = bb(tool?)?;
        let (mut lo, mut hi) = (t.min, t.max);
        let parts: Vec<_> = self.bodies.iter().filter_map(|b| bb(&b.shape)).collect();
        if !parts.is_empty() {
            for i in 0..3 {
                let p_lo = parts.iter().map(|b| b.min[i]).fold(f64::INFINITY, f64::min);
                let p_hi = parts
                    .iter()
                    .map(|b| b.max[i])
                    .fold(f64::NEG_INFINITY, f64::max);
                let (a, b) = (lo[i].max(p_lo), hi[i].min(p_hi));
                if a <= b {
                    lo[i] = a;
                    hi[i] = b;
                }
            }
        }
        Some(mid(lo, hi))
    }

    /// Cuts (`remove`) or fuses (`add`) every tool into the solids it reaches,
    /// one boolean per solid. A tool that reaches two parts fuses with the
    /// first only, so a pattern never welds separate parts together.
    fn apply_many(&mut self, fid: &str, op: &str, tools: Vec<(Shape, Vec<String>)>) -> R<()> {
        if tools.is_empty() {
            return Ok(());
        }
        let mut used = vec![false; tools.len()];
        let opts = BooleanOptions::default();
        for i in 0..self.bodies.len() {
            if self.bodies[i].kind == BodyKind::Surface {
                continue;
            }
            let mine: Vec<usize> = (0..tools.len())
                .filter(|&t| {
                    (op == "remove" || !used[t]) && bbox_overlap(&self.bodies[i].shape, &tools[t].0)
                })
                .collect();
            if mine.is_empty() {
                continue;
            }
            let shapes: Vec<Shape> = mine.iter().map(|&t| tools[t].0.clone()).collect();
            let bop = if op == "remove" {
                BooleanOp::Cut
            } else {
                BooleanOp::Fuse
            };
            // Measured as an Extrude's boolean is, so copies that change nothing are reported
            // ("changed nothing") instead of "builds cleanly" (usability run, Ex91).
            let before = self.body_volume(i);
            let solids_before = self.bodies[i].shape.count(TopoKind::Solid);
            let res = occ(self.bodies[i].shape.boolean(bop, &shapes, &opts))?;
            let part = self.bodies[i].name.clone();
            self.note_split(
                fid,
                op,
                &part,
                solids_before,
                res.shape.count(TopoKind::Solid),
            );
            let mut inputs: Vec<&[String]> = vec![&self.bodies[i].faces];
            inputs.extend(mine.iter().map(|&t| tools[t].1.as_slice()));
            let names = propagate(&res, &inputs, &[], fid, "gen");
            // Seams the copies leave are merged, as after a single Add or cut.
            let (shape, names, aliases) = super::merge::unify_named(&res.shape, &names, fid)?;
            self.r6.aliases.extend(aliases);
            let id = self.bodies[i].id.clone();
            let after = res.shape.volume().ok();
            let after = self.result_volume(&id, &shape, after);
            // Judged by the part alone: a sliver test scaled by the tools (a thousandth of them) reads a
            // through-all hole's copy that takes a crescent of a 1.5 mm wall as taking nothing.
            self.note_effect(fid, op, before, after, None, String::new);
            self.bodies[i].shape = shape;
            self.bodies[i].faces = names;
            for t in mine {
                used[t] = true;
            }
        }
        self.bodies.retain(|b| b.shape.count(TopoKind::Face) > 0);
        // A later pattern of this pattern repeats the same tools.
        let store = if op == "remove" {
            &mut self.tools
        } else {
            &mut self.adds
        };
        store.entry(fid.to_string()).or_default().extend(
            tools
                .into_iter()
                .zip(used)
                .filter(|(_, u)| *u)
                .map(|((s, _), _)| s),
        );
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: [f64; 3], b: [f64; 3]) -> bool {
        (0..3).all(|i| (a[i] - b[i]).abs() < 1e-9)
    }

    #[test]
    fn transforms_move_points_and_directions() {
        let turn = Xform::Turn {
            origin: [1.0, 0.0, 0.0],
            axis: [0.0, 0.0, 1.0],
            radians: std::f64::consts::FRAC_PI_2,
        };
        assert!(close(turn.point([2.0, 0.0, 5.0]), [1.0, 1.0, 5.0]));
        assert!(close(turn.direction([1.0, 0.0, 0.0]), [0.0, 1.0, 0.0]));
        let m = Xform::Mirror {
            origin: [0.0, 0.0, 3.0],
            normal: [0.0, 0.0, 1.0],
        };
        assert!(close(m.point([1.0, 2.0, 5.0]), [1.0, 2.0, 1.0]));
        assert!(close(m.direction([0.0, 0.0, -1.0]), [0.0, 0.0, 1.0]));
        assert!(close(
            Xform::Move([1.0, 2.0, 3.0]).point([1.0, 1.0, 1.0]),
            [2.0, 3.0, 4.0]
        ));
    }

    #[test]
    fn lists_read_like_a_sentence() {
        let l = |n: usize| (1..=n).map(|i| i.to_string()).collect::<Vec<_>>();
        assert_eq!(list(&l(1)), "1");
        assert_eq!(list(&l(2)), "1 and 2");
        assert_eq!(list(&l(5)), "1, 2, 3, 4 and 5");
        assert_eq!(list(&l(9)), "1, 2, 3, 4 and 5 more");
    }
}
