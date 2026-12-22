//! The set-up side of an analysis, before anything is solved: what to hold
//! and where to push, read off the geometry with the reasons stated, and
//! faces an edit took away matched to the closest face there is now. Nothing
//! here changes the document or the entry; callers show or save the answer.

use super::analysis::{direction, face_ref, mesh_of};
use super::fea::{body_named, label, parts_list, strings, study_entry, FeaRequest};
use super::{Body, BodyKind, Regen, R};
use gc_fea::linalg::{add, cross, dot, norm, scale, sub, unit, V3};
use gc_fea::material;
use gc_occt::{FaceDescriptor, SurfaceType};
use serde_json::{json, Map, Value};

fn r(x: f64, d: i32) -> f64 {
    let k = 10f64.powi(d);
    (x * k).round() / k
}

fn surface_name(s: SurfaceType) -> &'static str {
    match s {
        SurfaceType::Plane => "plane",
        SurfaceType::Cylinder => "cylinder",
        SurfaceType::Cone => "cone",
        SurfaceType::Sphere => "sphere",
        SurfaceType::Torus => "torus",
        _ => "freeform",
    }
}

// ---------------------------------------------------------------- anchors

/// What each face looks like now, kept with the entry that names it, so a
/// rebuild that renames the face can be matched by shape and place.
pub(super) fn anchors(rg: &Regen, refs: &[String]) -> Value {
    let mut out = Map::new();
    let mut cache: Vec<(usize, Vec<FaceDescriptor>)> = Vec::new();
    for f in refs {
        let Some((bi, fi)) = rg.find_face(f) else {
            continue;
        };
        let at = cache.iter().position(|(b, _)| *b == bi).unwrap_or_else(|| {
            cache.push((bi, rg.bodies[bi].face_descriptors()));
            cache.len() - 1
        });
        let Some(d) = cache[at].1.iter().find(|d| d.index == fi) else {
            continue;
        };
        let mut a = json!({
            "surface": surface_name(d.surface),
            "at": d.centroid.map(|x| r(x, 3)),
            "area": r(d.area, 2),
        });
        if let (SurfaceType::Plane, Some(n)) = (d.surface, d.normal) {
            a["normal"] = json!(n.map(|x| r(x, 4)));
        }
        if let Some(x) = d.radius {
            a["radius"] = json!(r(x, 3));
        }
        out.insert(f.clone(), a);
    }
    Value::Object(out)
}

pub(super) struct Suggestion {
    pub face: String,
    pub why: String,
}

fn v3(v: &Value) -> Option<V3> {
    let a = v.as_array()?;
    (a.len() == 3).then_some(())?;
    Some([a[0].as_f64()?, a[1].as_f64()?, a[2].as_f64()?])
}

/// The face that most looks like the lost one: same kind of surface, facing
/// the same way, near where it was, and clearly nearer than any other. `None`
/// rather than a guess when two faces fit about as well.
pub(super) fn suggest(
    rg: &Regen,
    body: Option<usize>,
    lost: &str,
    anchors: &Value,
) -> Option<Suggestion> {
    let a = &anchors[lost];
    let (surface, at) = (a["surface"].as_str()?, v3(&a["at"])?);
    let (normal, radius, area) = (v3(&a["normal"]), a["radius"].as_f64(), a["area"].as_f64());
    let mut found: Vec<(f64, f64, usize, u32)> = Vec::new();
    for (bi, b) in rg.bodies.iter().enumerate() {
        if b.kind != BodyKind::Solid || body.is_some_and(|x| x != bi) {
            continue;
        }
        let ds = b.face_descriptors();
        let size = ds
            .iter()
            .fold(1e-3, |m: f64, d| m.max(norm(sub(d.bbox.max, d.bbox.min))));
        for d in &ds {
            if surface_name(d.surface) != surface {
                continue;
            }
            if let (Some(n), Some(m)) = (normal, d.normal) {
                if dot(n, m) < 0.94 {
                    continue; // turned by more than 20°: another face
                }
            }
            if let (Some(p), Some(q)) = (radius, d.radius) {
                if (p / q.max(1e-9)).ln().abs() > 0.7 {
                    continue;
                }
            }
            let dist = norm(sub(d.centroid, at));
            if dist > 0.35 * size {
                continue;
            }
            let resized = area.map_or(0.0, |x| (x / d.area.max(1e-9)).ln().abs());
            found.push((dist / size + 0.1 * resized, dist, bi, d.index));
        }
    }
    found.sort_by(|x, y| x.0.total_cmp(&y.0));
    let best = *found.first()?;
    if found.get(1).is_some_and(|n| n.0 < best.0 * 1.5 + 0.01) {
        return None;
    }
    Some(Suggestion {
        face: face_ref(&rg.bodies[best.2], best.3),
        why: format!("same kind of face, {:.1} mm from where it was", best.1),
    })
}

/// Every face the set-up names that the part no longer has.
pub(super) fn repair(rg: &Regen, setup: &Map<String, Value>) -> Value {
    let body = study_entry(setup)
        .and_then(|s| s["part"].as_str())
        .filter(|p| !p.is_empty())
        .and_then(|p| body_named(rg, p).ok());
    let mut missing = Vec::new();
    for (id, v) in setup {
        let kind = v["kind"].as_str().unwrap_or("");
        for f in strings(&v["faces"]) {
            if rg.find_face(&f).is_some() {
                continue;
            }
            let mut m = json!({ "id": id, "kind": kind, "name": label(id, v, if kind == "fixture" { "Fixture" } else { "Load" }), "face": f });
            if let Some(s) = suggest(rg, body, &f, &v["anchors"]) {
                m["suggestion"] = json!(s.face);
                m["why"] = json!(s.why);
            }
            missing.push(m);
        }
    }
    json!({ "ok": true, "missing": missing })
}

// ---------------------------------------------------------------- proposing

/// A round hole: one or more concave cylinder faces about one axis.
struct Hole {
    faces: Vec<u32>,
    axis: V3,
    radius: f64,
    centre: V3,
}

/// A place to hold or push: faces that belong together.
struct Spot {
    faces: Vec<u32>,
    centre: V3,
    area: f64,
    normal: Option<V3>,
    words: String,
}

fn axis_words(d: V3) -> String {
    for (k, name) in ["X", "Y", "Z"].iter().enumerate() {
        if d[k].abs() > 0.99 {
            return format!("{}{name}", if d[k] < 0.0 { "-" } else { "+" });
        }
    }
    format!("[{:.2}, {:.2}, {:.2}]", d[0], d[1], d[2])
}

fn holes(b: &Body, ds: &[FaceDescriptor]) -> R<Vec<Hole>> {
    if !ds.iter().any(|d| d.surface == SurfaceType::Cylinder) {
        return Ok(Vec::new());
    }
    let (m, _) = mesh_of(b)?;
    let mut groups: Vec<(Hole, f64, f64)> = Vec::new(); // with area and length
    for d in ds.iter().filter(|d| d.surface == SurfaceType::Cylinder) {
        let (Some(ax), Some(rad)) = (d.axis, d.radius) else {
            continue;
        };
        let Some(dir) = unit(ax.dir) else { continue };
        // The outward normal of a hole's wall points at its axis.
        let (mut inward, mut lo, mut hi) = (0.0, f64::INFINITY, f64::NEG_INFINITY);
        for &(f, s, c) in m.face_ranges.iter().filter(|x| x.0 == d.index) {
            debug_assert_eq!(f, d.index);
            for t in m.indices[s as usize..(s + c) as usize].as_chunks::<3>().0 {
                let p = t.map(|i| m.position(i as usize));
                let n = cross(sub(p[1], p[0]), sub(p[2], p[0]));
                let c = scale(add(add(p[0], p[1]), p[2]), 1.0 / 3.0);
                let out = sub(c, ax.origin);
                let radial = sub(out, scale(dir, dot(out, dir)));
                inward -= dot(n, radial);
                for q in p {
                    let z = dot(sub(q, ax.origin), dir);
                    lo = lo.min(z);
                    hi = hi.max(z);
                }
            }
        }
        if inward <= 0.0 || hi <= lo {
            continue;
        }
        let same = groups.iter_mut().find(|(h, _, _)| {
            let off = sub(d.centroid, h.centre);
            dot(h.axis, dir).abs() > 0.999
                && (h.radius - rad).abs() < 1e-3 * rad
                && norm(sub(off, scale(dir, dot(off, dir)))) < 2.0 * rad
        });
        match same {
            Some((h, a, _)) => {
                h.faces.push(d.index);
                *a += d.area;
            }
            None => groups.push((
                Hole {
                    faces: vec![d.index],
                    axis: dir,
                    radius: rad,
                    centre: add(ax.origin, scale(dir, 0.5 * (lo + hi))),
                },
                d.area,
                hi - lo,
            )),
        }
    }
    // An inside fillet is a concave cylinder too, but only a quarter of one.
    Ok(groups
        .into_iter()
        .filter(|(h, a, l)| *a > 0.8 * std::f64::consts::TAU * h.radius * l)
        .map(|x| x.0)
        .collect())
}

/// Holes of one size with parallel axes: a bolt pattern when there are two or more.
fn patterns(hs: Vec<Hole>) -> Vec<Vec<Hole>> {
    let mut out: Vec<Vec<Hole>> = Vec::new();
    for h in hs {
        match out.iter_mut().find(|g| {
            dot(g[0].axis, h.axis).abs() > 0.999 && (g[0].radius / h.radius - 1.0).abs() < 0.05
        }) {
            Some(g) => g.push(h),
            None => out.push(vec![h]),
        }
    }
    out
}

fn hole_spot(g: &[Hole], ds: &[FaceDescriptor]) -> Spot {
    let faces: Vec<u32> = g.iter().flat_map(|h| h.faces.clone()).collect();
    let centre = scale(
        g.iter().fold([0.0; 3], |a, h| add(a, h.centre)),
        1.0 / g.len() as f64,
    );
    Spot {
        area: ds
            .iter()
            .filter(|d| faces.contains(&d.index))
            .map(|d| d.area)
            .sum(),
        centre,
        normal: None,
        words: if g.len() == 1 {
            format!("the {:.1} mm hole", 2.0 * g[0].radius)
        } else {
            format!("the {} holes of {:.1} mm", g.len(), 2.0 * g[0].radius)
        },
        faces,
    }
}

/// Planar faces that lie in one plane, taken together.
fn flats(ds: &[FaceDescriptor], size: f64) -> Vec<Spot> {
    let mut out: Vec<Spot> = Vec::new();
    for d in ds.iter().filter(|d| d.surface == SurfaceType::Plane) {
        let Some(n) = d.normal else { continue };
        let level = dot(n, d.centroid);
        match out.iter_mut().find(|s| {
            s.normal.is_some_and(|m| {
                dot(m, n) > 0.9999 && (dot(m, s.centre) - level).abs() < 1e-4 * size
            })
        }) {
            Some(s) => {
                let a = s.area + d.area;
                s.centre = scale(
                    add(scale(s.centre, s.area), scale(d.centroid, d.area)),
                    1.0 / a,
                );
                s.area = a;
                s.faces.push(d.index);
            }
            None => out.push(Spot {
                faces: vec![d.index],
                centre: d.centroid,
                area: d.area,
                normal: Some(n),
                words: String::new(),
            }),
        }
    }
    for s in &mut out {
        let c = s.centre;
        s.words = format!(
            "the flat face looking {} at ({:.0}, {:.0}, {:.0}) mm",
            axis_words(s.normal.unwrap_or([0.0; 3])),
            c[0],
            c[1],
            c[2]
        );
    }
    out
}

/// What to hold and where to push, best first, each with its reason. The
/// answer is a starting point a person confirms: it says what it assumed.
pub(super) fn propose(rg: &Regen, req: &FeaRequest, setup: &Map<String, Value>) -> R<Value> {
    let solids: Vec<usize> = (0..rg.bodies.len())
        .filter(|&i| rg.bodies[i].kind == BodyKind::Solid)
        .collect();
    let mut assumptions: Vec<String> = Vec::new();
    let named = req
        .part
        .as_deref()
        .or_else(|| study_entry(setup).and_then(|s| s["part"].as_str()))
        .filter(|p| !p.is_empty());
    let bi = match (named, solids.as_slice()) {
        (Some(p), _) => body_named(rg, p)?,
        (None, [one]) => *one,
        (None, []) => return Err("there is no solid part to analyse".into()),
        (None, _) => {
            return Err(format!(
                "which part? This Component has several: {}. Give part",
                parts_list(rg)
            ))
        }
    };
    let b = &rg.bodies[bi];
    let ds = b.face_descriptors();
    let total: f64 = ds.iter().map(|d| d.area).sum();
    let bb = b
        .shape
        .bounding_box()
        .map_err(|e| e.to_string())?
        .ok_or("the part is empty")?;
    let size = norm(sub(bb.max, bb.min)).max(1e-6);
    let push = match &req.direction {
        None | Some(Value::Null) => {
            assumptions.push("The load pushes straight down (-Z).".into());
            [0.0, 0.0, -1.0]
        }
        Some(v) => match material::parse_up(v) {
            Ok(d) => d,
            Err(_) => direction(rg, Some(v), false)?.0,
        },
    };
    let push = unit(push).ok_or("the load direction is zero")?;

    let flat = flats(&ds, size);
    let mut pats = patterns(holes(b, &ds)?);
    pats.sort_by(|x, y| {
        y.len()
            .cmp(&x.len())
            .then(y[0].radius.total_cmp(&x[0].radius))
    });

    // Hold: a bolt pattern, else what the part stands on or hangs from.
    let mut hold: Vec<(Spot, String)> = Vec::new();
    let mut rest: Vec<Spot> = Vec::new();
    for g in &pats {
        let s = hole_spot(g, &ds);
        if g.len() >= 2 {
            let n = g.len();
            hold.push((
                s,
                format!("{n} equal parallel holes look like the bolt pattern"),
            ));
        } else {
            rest.push(s);
        }
    }
    let mut base: Vec<&Spot> = flat.iter().filter(|s| s.area > 0.02 * total).collect();
    // The face the load presses the part onto, lowest first.
    base.sort_by(|x, y| {
        let key = |s: &Spot| {
            let facing = s.normal.map_or(0.0, |n| dot(n, push));
            let depth = dot(sub(s.centre, bb.min), push).max(dot(sub(s.centre, bb.max), push));
            facing + depth / size + 0.3 * (s.area / total)
        };
        key(y).total_cmp(&key(x))
    });
    for s in base.iter().take(3) {
        hold.push((
            Spot {
                faces: s.faces.clone(),
                centre: s.centre,
                area: s.area,
                normal: s.normal,
                words: s.words.clone(),
            },
            if s.normal.is_some_and(|n| dot(n, push) > 0.94) {
                "it is the face the part rests on under this load".into()
            } else {
                "it is a large flat face that could be mounted".into()
            },
        ));
    }
    let Some((held, _)) = hold.first() else {
        return Err(
            "found no bolt holes and no flat face to hold: pick the held faces yourself".into(),
        );
    };

    // Push: as far from the support as the part goes, on a face the load can press on.
    let mut at: Vec<(f64, &Spot)> = flat
        .iter()
        .chain(&rest)
        .filter(|s| s.area > 0.005 * total && !s.faces.iter().any(|f| held.faces.contains(f)))
        .map(|s| {
            let facing = s.normal.map_or(0.6, |n| -dot(n, push));
            // The support's own plane, or a face looking away from the load: a last resort.
            let suits = if facing > 0.7 {
                1.0
            } else if facing > -0.7 {
                0.6
            } else {
                0.3
            };
            let far = norm(sub(s.centre, held.centre)) / size;
            (far * suits * (s.area / total).powf(0.1), s)
        })
        .collect();
    at.sort_by(|x, y| y.0.total_cmp(&x.0));
    let Some((_, loaded)) = at.first() else {
        return Err(
            "found no face to load besides the held one: pick the loaded face yourself".into(),
        );
    };

    let refs = |s: &Spot| s.faces.iter().map(|&f| face_ref(b, f)).collect::<Vec<_>>();
    assumptions.push(format!("Held rigidly at {}: {}.", held.words, hold[0].1));
    assumptions.push(format!(
        "Loaded on {}, spread evenly: the reachable face farthest from the support.",
        loaded.words
    ));
    let row = |s: &Spot, why: &str| json!({ "faces": refs(s), "what": s.words, "why": why, "area_mm2": r(s.area, 1) });
    Ok(json!({
        "ok": true,
        "part": { "id": b.id, "name": b.name },
        "fixture": row(held, &hold[0].1),
        "load": row(loaded, "farthest reachable face from the support"),
        "direction": push.map(|x| r(x, 4)),
        "other_fixtures": hold.iter().skip(1).take(3).map(|(s, w)| row(s, w)).collect::<Vec<_>>(),
        "other_loads": at.iter().skip(1).take(3).map(|(_, s)| row(s, "another face the load could act on")).collect::<Vec<_>>(),
        "assumptions": assumptions,
    }))
}
