//! Shell, fillet and draft failures in words a user (or the assistant) can act on:
//! which faces, edges or vertices, the reason the kernel can determine, and
//! the largest size that works. Indices from `gc_occt::diagnose` become the
//! same `face:` / `edge:` / `vertex:` refs the feature dialogs take.

use super::vertices::vertex_names;
use super::{edge_names, Body, R};
use gc_occt::{FilletDiagnosis, OcctError, OpResult, Vec3};
use std::collections::{HashMap, VecDeque};
use std::sync::{LazyLock, Mutex};

// ---------------------------------------------------------------- refusals that teach
//
// Each refusal leads with what was measured and a value that works:
// "Fillet 3 mm refused: the largest fillet on those 2 edges is 2.34 mm (…).
// Nearest legal: 2.3 mm." The limit is the kernel's own (a bisection of real
// operations, verified at the printed value), never an estimate; the nearest
// legal value is the limit rounded down to a step a person types, tried too.

/// The limit rounded down to `step`, when that works; else the limit itself.
fn nearest_legal(max: f64, step: f64, ok: impl Fn(f64) -> bool) -> f64 {
    let r = max.signum() * (max.abs() / step + 1e-9).floor() * step;
    if r.abs() > 1e-9 && (r - max).abs() > 1e-9 && ok(r) {
        r
    } else {
        max
    }
}

fn mm_step(v: f64) -> f64 {
    if v.abs() >= 1.0 {
        0.1
    } else {
        0.01
    }
}

/// Degrees as people read them: 9.5°, 44.75°.
fn deg(v: f64) -> String {
    let s = format!("{:.2}", v.abs());
    format!("{}°", s.trim_end_matches('0').trim_end_matches('.'))
}

/// The face two of `edges` bound, and its width between them, for the
/// closest pair of parallel straight edges that share a face.
fn width_between(b: &Body, edges: &[u32]) -> Option<(u32, f64)> {
    let ds = b.shape.edges().ok()?;
    let ef = b.shape.edge_faces().ok()?;
    let mut best: Option<(u32, f64)> = None;
    for (i, &a) in edges.iter().enumerate() {
        for &c in &edges[i + 1..] {
            let (Some(ea), Some(ec)) = (ds.get(a as usize), ds.get(c as usize)) else {
                continue;
            };
            let (Some(da), Some(dc)) = (ea.direction, ec.direction) else {
                continue;
            };
            if (da[0] * dc[0] + da[1] * dc[1] + da[2] * dc[2]).abs() < 0.9999 {
                continue;
            }
            let (Some(fa), Some(fc)) = (ef.get(a as usize), ef.get(c as usize)) else {
                continue;
            };
            let Some(&face) = fa.iter().find(|f| fc.contains(f)) else {
                continue;
            };
            let w = [
                ec.mid[0] - ea.start[0],
                ec.mid[1] - ea.start[1],
                ec.mid[2] - ea.start[2],
            ];
            let along = w[0] * da[0] + w[1] * da[1] + w[2] * da[2];
            let d = (w[0] * w[0] + w[1] * w[1] + w[2] * w[2] - along * along)
                .max(0.0)
                .sqrt();
            if best.is_none_or(|x| d < x.1) {
                best = Some((face, d));
            }
        }
    }
    best
}

fn fillet_refusal(b: &Body, edges: &[u32], r: f64, max: f64) -> String {
    let n = edges.len();
    let which = if n == 1 {
        "this edge".to_string()
    } else {
        format!("those {n} edges")
    };
    let why = width_between(b, edges)
        .map(|(f, w)| format!(" ({} between them is {} wide)", face_ref(b, f), mm(w)))
        .unwrap_or_default();
    let legal = nearest_legal(max, mm_step(max), |x| b.shape.fillet(edges, x).is_ok());
    format!(
        "Fillet {} refused: the largest fillet on {which} is {}{why}. Nearest legal: {}. ",
        mm(r),
        mm(max),
        mm(legal)
    )
}

fn shell_refusal(b: &Body, faces: &[u32], t: f64, max: f64) -> String {
    let wall = super::analysis::min_wall(b)
        .map(|(w, p)| {
            format!(
                " (the part is {} thick at its thinnest, at {})",
                mm(w),
                at(p)
            )
        })
        .unwrap_or_default();
    let legal = nearest_legal(max.abs(), mm_step(max), |x| {
        b.shape.shell(faces, t.signum() * x).is_ok()
    });
    format!(
        "Shell {} refused: the thickest wall that works is {}{wall}. Nearest legal: {}. ",
        mm(t),
        mm(max),
        mm(legal)
    )
}

/// Why a draft of `angle_deg` on `faces` about the neutral plane failed, after `err`.
pub(super) fn draft_failure(
    b: &Body,
    faces: &[u32],
    angle_deg: f64,
    origin: Vec3,
    normal: Vec3,
    err: &OcctError,
) -> String {
    let n = faces.len();
    let which = if n == 1 {
        "this face".to_string()
    } else {
        format!("those {n} faces")
    };
    let text = sentence(&kernel_text(err));
    match b.shape.draft_max_deg(faces, origin, normal, angle_deg) {
        Some(max) => {
            let legal = nearest_legal(max, 0.5, |a| {
                b.shape.draft(faces, origin, normal, a.to_radians()).is_ok()
            });
            format!(
                "Draft {} refused: the largest draft {which} take is {}. Nearest legal: {}. {text}",
                deg(angle_deg),
                deg(max),
                deg(legal)
            )
        }
        None => {
            // No angle works on all of them: name the faces that fail on their own.
            let bad: Vec<String> = if n > 1 {
                faces
                    .iter()
                    .filter(|&&f| {
                        b.shape
                            .draft(
                                &[f],
                                origin,
                                normal,
                                angle_deg.signum() * 0.5f64.to_radians(),
                            )
                            .is_err()
                    })
                    .map(|&f| face_ref(b, f))
                    .collect()
            } else {
                faces.iter().map(|&f| face_ref(b, f)).collect()
            };
            format!(
                "Draft {} refused: no draft angle works on {which}{}. {text} A face must meet the neutral plane (or a face that does) to tilt about it.",
                deg(angle_deg),
                if bad.is_empty() { String::new() } else { format!(" ({} cannot be tilted even 0.5°)", list(&bad)) }
            )
        }
    }
}

/// Lengths as people read them: 2.4, 1.85, 0.312.
fn mm(v: f64) -> String {
    let v = v.abs();
    let digits = if v >= 10.0 {
        1
    } else if v >= 1.0 {
        2
    } else {
        3
    };
    let s = format!("{v:.digits$}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    format!("{s} mm")
}

/// A size found by bisection, rounded down so that it still works.
fn mm_down(v: f64) -> String {
    let v = v.abs();
    let step = if v >= 10.0 {
        0.1
    } else if v >= 1.0 {
        0.01
    } else {
        0.001
    };
    // The epsilon keeps a size that is already on the step (a verified 2.34) from printing as 2.33.
    mm((v / step + 1e-9).floor() * step)
}

fn at(p: Vec3) -> String {
    format!("({:.1}, {:.1}, {:.1})", p[0], p[1], p[2])
}

/// The kernel's text without the error-kind prefix the user does not need.
fn kernel_text(e: &OcctError) -> String {
    match e {
        OcctError::Failed(m) | OcctError::InvalidInput(m) => m.clone(),
        other => format!("OCCT reported {other} without a location"),
    }
}

fn sentence(s: &str) -> String {
    let s = s.trim().trim_end_matches('.');
    let mut c = s.chars();
    match c.next() {
        Some(f) => format!("{}{}.", f.to_uppercase(), c.as_str()),
        None => String::new(),
    }
}

fn list(items: &[String]) -> String {
    match items {
        [] => String::new(),
        [a] => a.clone(),
        [init @ .., last] => format!("{} and {last}", init.join(", ")),
    }
}

fn face_ref(b: &Body, i: u32) -> String {
    match b.faces.get(i as usize) {
        Some(n) => format!("`face:{n}`"),
        None => format!("face #{i}"),
    }
}

/// The named vertex at `p`, or the point itself.
fn vertex_ref(b: &Body, p: Vec3) -> String {
    let d = |q: [f64; 3]| {
        ((q[0] - p[0]).powi(2) + (q[1] - p[1]).powi(2) + (q[2] - p[2]).powi(2)).sqrt()
    };
    vertex_names(b)
        .into_iter()
        .filter(|v| d(v.point) < 1e-4)
        .map(|v| format!("`vertex:{}`", v.name))
        .next()
        .unwrap_or_else(|| format!("the point {}", at(p)))
}

/// Why a shell of `t` (signed as the kernel takes it) failed, after `err`.
pub(super) fn shell_failure(b: &Body, faces: &[u32], t: f64, err: &OcctError) -> String {
    let text = kernel_text(err);
    let text = text.strip_prefix("shell failed: ").unwrap_or(&text);
    let mut out = format!("Shell failed at {}: {}", mm(t), sentence(text));
    let d = match b.shape.shell_diagnosis(faces, t, true) {
        Ok(d) => d,
        Err(e) => {
            out.push_str(&format!(
                " The failure could not be analysed further ({e})."
            ));
            return out;
        }
    };
    if let Some(m) = d.max_thickness {
        out = format!("{}{out}", shell_refusal(b, faces, t, m.abs()));
    }
    let side = if t > 0.0 { "inward" } else { "outward" };
    let mut found = false;
    if let Some(s) = d.too_thick_at(t) {
        found = true;
        out.push_str(&format!(
            " The wall is thicker than {} curves: the thickness {} is larger than its smallest local radius of curvature {side} ({}) near {}, so the offset folds over itself there.",
            face_ref(b, s.face),
            mm(t),
            mm(s.radius),
            at(s.at)
        ));
    }
    if !d.singular.is_empty() {
        found = true;
        let pts: Vec<String> = d
            .singular
            .iter()
            .take(4)
            .map(|p| vertex_ref(b, *p))
            .collect();
        out.push_str(&format!(
            " Vertex singularity at {}: a face comes to a point there (an apex or pole), where its offset is undefined.",
            list(&pts)
        ));
    }
    if let Some((e, angle)) = d.crease {
        let edge = edge_names(b)
            .get(e as usize)
            .map(|n| format!("`edge:{n}`"))
            .unwrap_or_else(|| format!("edge #{e}"));
        out.push_str(&format!(
            " {} {edge} is a crease ({:.1}°) where two faces of the wall meet without being tangent: OCCT's offset has to intersect the two offset surfaces there, which it often cannot between freeform faces. A closed spline section that is not smooth where it closes makes such a crease; making the faces tangent there (a smooth section curve, or a round before the shell) avoids it.",
            if found { "Also," } else { "The likely cause:" },
            angle.to_degrees()
        ));
        found = true;
    }
    if let Some(why) = &d.input_error {
        found = true;
        let place = match (d.bad_face, d.bad_edge, d.bad_vertex) {
            (Some(f), _, _) => format!(" at {}", face_ref(b, f)),
            (_, Some(e), _) => format!(
                " at `edge:{}`",
                edge_names(b)
                    .get(e as usize)
                    .cloned()
                    .unwrap_or_else(|| e.to_string())
            ),
            (_, _, Some(p)) => format!(" at {}", vertex_ref(b, p)),
            _ => String::new(),
        };
        out.push_str(&format!(" OCCT's input check found {why}{place}."));
    }
    if !found {
        out.push_str(" OCCT gave no location, and no remaining face curves tighter than the wall");
        if let Some(s) = &d.tightest {
            out.push_str(&format!(
                " (the tightest is {} with radius {})",
                face_ref(b, s.face),
                mm(s.radius)
            ));
        }
        out.push_str(", so the cause could not be determined.");
    }
    match d.max_thickness {
        None if d.erratic_near.is_some() => out.push_str(&format!(
            " A thickness of about {} worked once but slightly thinner ones did not: OCCT is unstable here, so no thickness can be relied on; {}.",
            mm(d.erratic_near.unwrap_or(t)),
            if d.crease.is_some() {
                "making the faces tangent at the crease is the fix"
            } else {
                "a larger radius in that region is the fix"
            }
        )),
        Some(m) => out.push_str(&format!(
            " The largest thickness that works is about {}: use that or less{}.",
            mm_down(m),
            if d.too_thick_at(t).is_some() {
                ", or give that region a larger radius"
            } else {
                ""
            }
        )),
        None => out.push_str(&format!(
            " No thickness down to {} worked either{}.",
            mm(d.thinnest_tried.unwrap_or(t)),
            if d.too_thick_at(t).is_none() {
                ", so the thickness is not the problem"
            } else {
                ""
            }
        )),
    }
    out
}

fn fillet_reason(d: &FilletDiagnosis) -> String {
    if let Some(b) = d.blend {
        return b.describe().to_string();
    }
    if let Some(x) = &d.exception {
        return format!("OCCT raised {x} without saying where");
    }
    if d.invalid_result {
        return "the blended body is not a valid solid".into();
    }
    "OCCT gave no reason".into()
}

/// The largest radius each of `edges` takes on its own (none: no radius
/// below `r` worked, or the search ran out of time). At most `limit` edges
/// are searched, within `budget` overall: each probe is a whole fillet.
fn per_edge_max(
    b: &Body,
    edges: &[u32],
    r: f64,
    limit: usize,
    budget: std::time::Duration,
) -> Vec<(u32, Option<f64>)> {
    let deadline = std::time::Instant::now() + budget;
    edges
        .iter()
        .take(limit)
        .map(|&e| {
            let Some(rem) = deadline.checked_duration_since(std::time::Instant::now()) else {
                return (e, None);
            };
            if rem.is_zero() {
                return (e, None);
            }
            let m = b.shape.fillet_max_radius(&[e], r, rem);
            (e, m)
        })
        .collect()
}

/// "Max viable R = 2.9 mm on `edge:a`; 4.1 mm on `edge:b`." for the edges
/// whose largest radius was found.
fn viable_sentence(maxes: &[(u32, Option<f64>)], named: impl Fn(&u32) -> String) -> String {
    let found: Vec<String> = maxes
        .iter()
        .filter_map(|(e, m)| m.map(|m| format!("{} on {}", mm_down(m), named(e))))
        .collect();
    if found.is_empty() {
        String::new()
    } else {
        format!(" Max viable R = {}.", found.join("; "))
    }
}

/// Why a chamfer of `d` on `edges` failed, after `err`.
pub(super) fn chamfer_failure(b: &Body, edges: &[u32], d: f64, err: &OcctError) -> String {
    let n = edges.len();
    let which = if n == 1 {
        "this edge".to_string()
    } else {
        format!("those {n} edges")
    };
    let text = sentence(&kernel_text(err));
    if d.is_finite() && d > 1e-6 {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        let probe = (d * 0.01).max(1e-3).min(d * 0.5);
        if b.shape.chamfer(edges, probe).is_ok() {
            let mut lo = probe;
            let mut hi = d;
            for _ in 0..16 {
                if std::time::Instant::now() >= deadline {
                    break;
                }
                let mid = 0.5 * (lo + hi);
                if b.shape.chamfer(edges, mid).is_ok() {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            let why = width_between(b, edges)
                .map(|(f, w)| format!(" ({} between them is {} wide)", face_ref(b, f), mm(w)))
                .unwrap_or_default();
            let legal = nearest_legal(lo, mm_step(lo), |x| b.shape.chamfer(edges, x).is_ok());
            return format!(
                "Chamfer {} refused: the largest chamfer on {which} is {}{why}. Nearest legal: {}. {text}",
                mm(d),
                mm_down(lo),
                mm(legal)
            );
        }
    }
    let names = edge_names(b);
    let named = |e: u32| {
        format!(
            "`edge:{}`",
            names
                .get(e as usize)
                .cloned()
                .unwrap_or_else(|| e.to_string())
        )
    };
    let bad: Vec<String> = if n > 1 {
        edges
            .iter()
            .copied()
            .filter(|&e| b.shape.chamfer(&[e], d).is_err())
            .take(4)
            .map(named)
            .collect()
    } else {
        vec![]
    };
    let who = if bad.is_empty() {
        String::new()
    } else {
        format!(" (fails on {})", list(&bad))
    };
    format!("Chamfer {} refused on {which}{who}. {text}", mm(d))
}

/// Why a fillet of `r` on `edges` failed, after `err`.
pub(super) fn fillet_failure(b: &Body, edges: &[u32], r: f64, err: &OcctError) -> String {
    let n = edges.len();
    let d = match b.shape.fillet_diagnosis(edges, r, true) {
        Ok(d) => d,
        Err(e) => return format!("Fillet failed at {}: {} ({e}).", mm(r), kernel_text(err)),
    };
    let names = edge_names(b);
    let named = |e: &u32| {
        format!(
            "`edge:{}`",
            names
                .get(*e as usize)
                .cloned()
                .unwrap_or_else(|| e.to_string())
        )
    };
    let lead = d
        .max_radius
        .map(|m| fillet_refusal(b, edges, r, m))
        .unwrap_or_default();
    let mut out = if d.failing_edges.is_empty() {
        let mut s = format!(
            "Fillet failed at {}: each of the {n} edges takes it on its own, but not all together",
            mm(r)
        );
        if !d.vertices.is_empty() {
            let v: Vec<String> = d
                .vertices
                .iter()
                .take(4)
                .map(|p| vertex_ref(b, *p))
                .collect();
            s.push_str(&format!(" (the blends cannot be joined at {})", list(&v)));
        }
        s.push_str(&format!(": {}.", fillet_reason(&d)));
        s
    } else {
        let bad: Vec<String> = d.failing_edges.iter().map(named).collect();
        let how = if d.tried_singly {
            " (each fails on its own)"
        } else {
            ""
        };
        let which = if n == 1 {
            String::new()
        } else {
            format!("{} of {n} edges: ", d.failing_edges.len())
        };
        format!(
            "Fillet failed at {} on {which}{}{how}: {}.",
            mm(r),
            list(&bad),
            fillet_reason(&d)
        )
    };
    // Per failing edge, the radius it takes on its own (one edge: the search below already is that).
    if d.failing_edges.len() > 1 || (d.failing_edges.len() == 1 && n > 1) {
        let maxes = per_edge_max(b, &d.failing_edges, r, 3, std::time::Duration::from_secs(8));
        out.push_str(&viable_sentence(&maxes, named));
    } else if n == 1 {
        if let Some(m) = d.max_radius {
            out.push_str(&format!(
                " Max viable R = {} on {}.",
                mm_down(m),
                named(&edges[0])
            ));
        }
    }
    if !d.vertices.is_empty() && !d.failing_edges.is_empty() {
        let v: Vec<String> = d
            .vertices
            .iter()
            .take(4)
            .map(|p| vertex_ref(b, *p))
            .collect();
        out.push_str(&format!(
            " The blends also cannot be joined at {}.",
            list(&v)
        ));
    }
    match d.max_radius {
        None if d.erratic_near.is_some() => out.push_str(&format!(
            " A radius of about {} worked once but slightly smaller ones did not: OCCT is unstable on these edges, so no radius can be relied on.",
            mm(d.erratic_near.unwrap_or(0.0))
        )),
        Some(m) => out.push_str(&format!(
            " The largest radius that works on {} is about {}.",
            if n == 1 {
                "this edge".to_string()
            } else {
                format!("all {n} edges")
            },
            mm_down(m)
        )),
        None => out.push_str(" No smaller radius worked either."),
    }
    if n > 1 && d.failing_edges.len() < n {
        out.push_str(" Use a smaller radius, or turn on “Skip edges that fail” (skip_failing) to fillet the other edges.");
    }
    format!("{lead}{out}")
}

#[derive(Clone, Hash, PartialEq, Eq)]
struct SkipKey {
    shape_hash: u64,
    edges: Vec<u32>,
    radius_bits: u64,
}

#[derive(Clone)]
struct SkipEntry {
    kept: Vec<u32>,
    skipped: Vec<u32>,
    maxes: Vec<(u32, Option<f64>)>,
}

const SKIP_CACHE_MAX: usize = 256;

struct SkipLru {
    map: HashMap<SkipKey, SkipEntry>,
    order: VecDeque<SkipKey>,
}

impl SkipLru {
    fn get(&mut self, k: &SkipKey) -> Option<SkipEntry> {
        let v = self.map.get(k)?.clone();
        if let Some(pos) = self.order.iter().position(|x| x == k) {
            self.order.remove(pos);
        }
        self.order.push_back(k.clone());
        Some(v)
    }

    fn put(&mut self, k: SkipKey, v: SkipEntry) {
        if self.map.contains_key(&k) {
            if let Some(pos) = self.order.iter().position(|x| x == &k) {
                self.order.remove(pos);
            }
        }
        self.map.insert(k.clone(), v);
        self.order.push_back(k);
        while self.order.len() > SKIP_CACHE_MAX {
            if let Some(old) = self.order.pop_front() {
                self.map.remove(&old);
            }
        }
    }
}

static SKIP_CACHE: LazyLock<Mutex<SkipLru>> = LazyLock::new(|| {
    Mutex::new(SkipLru {
        map: HashMap::new(),
        order: VecDeque::new(),
    })
});

/// Grow `ok` from `candidates` using divide-and-conquer so conflicting edges
/// are isolated in O(k log N) kernel calls instead of O(N).
fn grow_working_set(
    ok: &mut Vec<u32>,
    candidates: &[u32],
    bad: &mut Vec<u32>,
    build: &dyn Fn(&[u32]) -> gc_occt::Result<OpResult>,
) {
    if candidates.is_empty() {
        return;
    }
    let mut trial = Vec::with_capacity(ok.len() + candidates.len());
    trial.extend_from_slice(ok);
    trial.extend_from_slice(candidates);
    if build(&trial).is_ok() {
        *ok = trial;
        return;
    }
    if candidates.len() == 1 {
        bad.push(candidates[0]);
        return;
    }
    let mid = candidates.len() / 2;
    grow_working_set(ok, &candidates[..mid], bad, build);
    grow_working_set(ok, &candidates[mid..], bad, build);
}

/// A fillet result, the edges it skipped, and each skipped edge's largest radius.
type SkippingFillet = (OpResult, Vec<u32>, Vec<(u32, Option<f64>)>);

/// Fast path for `skip_failing` fillets: checks the process-wide cache of
/// previously resolved `(shape_hash, edges, radius)` subsets so repeat rebuilds
/// jump straight to the working subset in a single OCCT call without re-running
/// failing trials or per-edge radius bisections.
pub(super) fn fillet_skip_cached(
    b: &Body,
    edges: &[u32],
    r: f64,
    cacheable: bool,
    build: &dyn Fn(&[u32]) -> gc_occt::Result<OpResult>,
) -> Option<SkippingFillet> {
    if !cacheable {
        return None;
    }
    let key = SkipKey {
        shape_hash: b.shape.geometry_hash().ok()?,
        edges: edges.to_vec(),
        radius_bits: r.to_bits(),
    };
    let entry = SKIP_CACHE.lock().ok()?.get(&key)?;
    let res = build(&entry.kept).ok()?;
    Some((res, entry.skipped, entry.maxes))
}

/// A fillet (`build`, judged at radius `r`) on as many of `edges` as take it,
/// after an initial attempt on all `edges` failed with `initial_err`. Returns
/// the result, the skipped edges, and per-skipped-edge max radii.
pub(super) fn fillet_skipping(
    b: &Body,
    edges: &[u32],
    r: f64,
    cacheable: bool,
    initial_err: OcctError,
    build: &dyn Fn(&[u32]) -> gc_occt::Result<OpResult>,
) -> R<SkippingFillet> {
    let mut keep = edges.to_vec();
    let mut skipped: Vec<u32> = Vec::new();
    let first = initial_err;
    let mut already_failed = true;
    loop {
        if already_failed {
            already_failed = false;
        } else if let Ok(res) = build(&keep) {
            let maxes = per_edge_max(b, &skipped, r, 4, std::time::Duration::from_millis(1200));
            if cacheable {
                if let Ok(shape_hash) = b.shape.geometry_hash() {
                    let key = SkipKey {
                        shape_hash,
                        edges: edges.to_vec(),
                        radius_bits: r.to_bits(),
                    };
                    if let Ok(mut c) = SKIP_CACHE.lock() {
                        c.put(
                            key,
                            SkipEntry {
                                kept: keep,
                                skipped: skipped.clone(),
                                maxes: maxes.clone(),
                            },
                        );
                    }
                }
            }
            return Ok((res, skipped, maxes));
        }
        let d = b
            .shape
            .fillet_diagnosis(&keep, r, false)
            .map_err(|e| e.to_string())?;
        let mut bad: Vec<u32> = d
            .failing_edges
            .iter()
            .copied()
            .filter(|e| keep.contains(e))
            .collect();
        if bad.is_empty() {
            // Every edge works alone; they fail together. Isolate conflicts with
            // divide-and-conquer instead of O(N) single-edge trials.
            let mut ok: Vec<u32> = Vec::new();
            grow_working_set(&mut ok, &keep, &mut bad, build);
        }
        if bad.len() >= keep.len() {
            return Err(format!(
                "{} Skipping edges that fail left none to fillet.",
                fillet_failure(b, edges, r, &first)
            ));
        }
        keep.retain(|e| !bad.contains(e));
        skipped.extend(bad);
    }
}

/// Format the warning for edges a fillet skipped using their precomputed
/// per-edge maximum viable radii.
pub(super) fn skipped_warning_text(
    b: &Body,
    skipped: &[u32],
    maxes: &[(u32, Option<f64>)],
    total: usize,
    r: f64,
) -> String {
    let names = edge_names(b);
    let named = |e: &u32| {
        format!(
            "`edge:{}`",
            names
                .get(*e as usize)
                .cloned()
                .unwrap_or_else(|| e.to_string())
        )
    };
    let list_of: Vec<String> = skipped
        .iter()
        .map(
            |e| match maxes.iter().find(|(x, _)| x == e).and_then(|(_, m)| *m) {
                Some(m) => format!("{} (max viable R = {})", named(e), mm_down(m)),
                None => named(e),
            },
        )
        .collect();
    format!(
        "skipped {} of {total} edges that cannot take {}: {}; fillet them separately with a smaller radius",
        skipped.len(),
        mm(r),
        list(&list_of)
    )
}
