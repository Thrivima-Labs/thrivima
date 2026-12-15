//! Differential check of incremental regeneration (gc_features::regen::cache):
//! for a document, apply sequences of edits (parameter changes, suppression,
//! deletion, reordering, insertion, the rollback bar, variables) and compare
//! every incremental result with a from-scratch regeneration of the same
//! document. Also checks that the kept states' shapes are never modified.
#![allow(dead_code)]

use gc_core::model::{Document, Feature, ParamValue, PartStudio, TabKind};
use gc_features::regen::{cache, output, regenerate_config, to_json_with};
use serde_json::Value;
use std::collections::BTreeMap;

/// What a document's check did.
#[derive(Debug, Default)]
pub struct Summary {
    pub requests: usize,
    pub reused: usize,
    pub rebuilt: usize,
}

/// The Component of `tab`.
fn studio<'a>(doc: &'a mut Document, tab: &str) -> &'a mut PartStudio {
    match &mut doc.tabs.get_mut(tab).expect("tab").kind {
        TabKind::PartStudio(ps) => ps,
        _ => panic!("not a Component"),
    }
}

fn ordered(doc: &Document, tab: &str) -> Vec<Feature> {
    match &doc.tabs[tab].kind {
        TabKind::PartStudio(ps) => ps.ordered_features().into_iter().cloned().collect(),
        _ => panic!("not a Component"),
    }
}

/// Drop what differs between two runs of the same model: timings, cache
/// counters and per-feature times.
fn normalized(mut v: Value) -> Value {
    if let Value::Object(m) = &mut v {
        m.remove("timings");
        m.remove("thread_cache");
        // Modeled threads report whether their own caches (regen/thread_model.rs) hit.
        if let Some(Value::Array(ts)) = m.get_mut("thread_models") {
            for t in ts.iter_mut().filter_map(Value::as_object_mut) {
                t.retain(|k, _| !k.ends_with("_cache") && !k.ends_with("_ms"));
            }
        }
        if let Some(Value::Object(fs)) = m.get_mut("features") {
            for f in fs.values_mut() {
                if let Value::Object(f) = f {
                    f.remove("ms");
                }
            }
        }
    }
    v
}

/// First path where two JSON values differ. Numbers may differ in the last
/// bits (OCCT's parallel booleans are not bit-reproducible run to run, with
/// or without the cache), so they compare within 1e-9 relative, and the
/// base64 float arrays (positions, normals, edge points) within 1e-5. Body
/// hashes are left out here and checked by [`hashes_consistent`].
fn diff(a: &Value, b: &Value, path: &str) -> Option<String> {
    match (a, b) {
        (Value::Object(x), Value::Object(y)) => {
            for k in x.keys().chain(y.keys()) {
                if k == "hash" {
                    continue;
                }
                match (x.get(k), y.get(k)) {
                    (Some(p), Some(q)) => {
                        let sub = format!("{path}.{k}");
                        if matches!(k.as_str(), "positions" | "normals" | "points") {
                            if let (Value::String(p), Value::String(q)) = (p, q) {
                                if let Some(d) = f32_diff(p, q, &sub) {
                                    return Some(d);
                                }
                                continue;
                            }
                        }
                        if let Some(d) = diff(p, q, &sub) {
                            return Some(d);
                        }
                    }
                    (p, q) => return Some(format!("{path}.{k}: {p:?} vs {q:?}")),
                }
            }
            None
        }
        (Value::Array(x), Value::Array(y)) => {
            if x.len() != y.len() {
                return Some(format!("{path}: length {} vs {}", x.len(), y.len()));
            }
            x.iter()
                .zip(y)
                .enumerate()
                .find_map(|(i, (p, q))| diff(p, q, &format!("{path}[{i}]")))
        }
        (Value::Number(p), Value::Number(q)) => {
            let (p, q) = (p.as_f64().unwrap_or(0.0), q.as_f64().unwrap_or(0.0));
            ((p - q).abs() > 1e-9 * p.abs().max(q.abs()).max(1.0))
                .then(|| format!("{path}: {p} vs {q}"))
        }
        _ if a == b => None,
        _ => {
            let s = |v: &Value| {
                let t = v.to_string();
                if t.len() > 160 {
                    format!("{}…", &t[..160])
                } else {
                    t
                }
            };
            Some(format!("{path}: {} vs {}", s(a), s(b)))
        }
    }
}

fn f32_diff(a: &str, b: &str, path: &str) -> Option<String> {
    use base64::Engine;
    let dec = |s: &str| -> Vec<f32> {
        base64::engine::general_purpose::STANDARD
            .decode(s)
            .unwrap_or_default()
            .as_chunks::<4>()
            .0
            .iter()
            .map(|c| f32::from_le_bytes(*c))
            .collect()
    };
    let (x, y) = (dec(a), dec(b));
    if x.len() != y.len() {
        return Some(format!("{path}: {} vs {} floats", x.len(), y.len()));
    }
    x.iter()
        .zip(&y)
        .position(|(p, q)| (p - q).abs() > 1e-5 * p.abs().max(1.0))
        .map(|i| format!("{path}[{i}]: {} vs {}", x[i], y[i]))
}

/// Bodies whose JSON is identical must have the same hash, and the hash is
/// 16 lowercase hex digits.
fn hashes_consistent(a: &Value, b: &Value, what: &str) {
    let bodies = |v: &Value| v["bodies"].as_array().cloned().unwrap_or_default();
    for (x, y) in bodies(a).iter().zip(bodies(b).iter()) {
        let h = |v: &Value| v["hash"].as_str().unwrap_or("").to_string();
        let (hx, hy) = (h(x), h(y));
        assert!(
            hx.len() == 16
                && hx
                    .chars()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()),
            "{what}: hash `{hx}`"
        );
        let strip = |v: &Value| {
            let mut v = v.clone();
            v.as_object_mut().map(|m| m.remove("hash"));
            v
        };
        if strip(x) == strip(y) {
            assert_eq!(hx, hy, "{what}: identical bodies with different hashes");
        } else {
            assert_ne!(hx, hy, "{what}: different bodies with the same hash");
        }
    }
}

/// Run one request both ways and compare. Returns the cache report.
pub fn compare(
    doc: &Document,
    tab: &str,
    rollback: Option<&str>,
    cfg: Option<&str>,
    what: &str,
) -> cache::Report {
    let slot = format!("{}|{tab}|{cfg:?}", doc.id);
    let (inc, report) = cache::regenerate(doc, tab, rollback, cfg, &slot).expect("incremental");
    let a = to_json_with(
        &inc,
        &output::Options {
            known: None,
            cache: true,
            ..Default::default()
        },
    )
    .0;
    drop(inc);
    let fresh = regenerate_config(doc, tab, rollback, cfg).expect("fresh");
    let b = to_json_with(
        &fresh,
        &output::Options {
            known: None,
            cache: false,
            ..Default::default()
        },
    )
    .0;
    drop(fresh);
    let (a, b) = (normalized(a), normalized(b));
    hashes_consistent(&a, &b, what);
    if let Some(d) = diff(&a, &b, "") {
        panic!(
            "{what}: the incremental result differs from a full rebuild at {d} (report {report:?})"
        );
    }
    report
}

/// A copy of an expression with its first number changed a little.
fn nudged(e: &str) -> Option<String> {
    let start = e.find(|c: char| c.is_ascii_digit())?;
    let end = start
        + e[start..]
            .find(|c: char| !(c.is_ascii_digit() || c == '.'))
            .unwrap_or(e.len() - start);
    let v: f64 = e[start..end].parse().ok()?;
    let n = if v == 0.0 { 0.5 } else { v * 1.07 };
    Some(format!(
        "{}{}{}",
        &e[..start],
        (n * 1000.0).round() / 1000.0,
        &e[end..]
    ))
}

fn with_feature(doc: &Document, tab: &str, id: &str, f: impl FnOnce(&mut Feature)) -> Document {
    let mut d = doc.clone();
    f(studio(&mut d, tab).features.get_mut(id).expect("feature"));
    d
}

/// Fingerprints of every shape the kept states hold, by state.
fn kept() -> BTreeMap<u64, Vec<u64>> {
    cache::kept_states_fingerprint().into_iter().collect()
}

/// States still kept must hold exactly the shapes they held before.
fn assert_untouched(before: &BTreeMap<u64, Vec<u64>>, what: &str) {
    let now = kept();
    for (id, fp) in before {
        if let Some(n) = now.get(id) {
            assert_eq!(
                n, fp,
                "{what}: a kept regeneration state was modified (state {id})"
            );
        }
    }
}

/// Two full rebuilds of `doc` give the same JSON (no hidden state).
pub fn deterministic(doc: &Document, tab: &str) {
    let a = to_json_with(
        &regenerate_config(doc, tab, None, None).unwrap(),
        &output::Options::default(),
    )
    .0;
    let b = to_json_with(
        &regenerate_config(doc, tab, None, None).unwrap(),
        &output::Options::default(),
    )
    .0;
    if let Some(d) = diff(&normalized(a), &normalized(b), "") {
        panic!("two full rebuilds differ at {d}");
    }
}

/// The full check. `configs`: configurations to check besides Default.
pub fn check(doc: &Document, tab: &str, configs: &[&str]) -> Summary {
    cache::set_enabled(true);
    let mut sum = Summary::default();
    for cfg in std::iter::once(None).chain(configs.iter().map(|c| Some(*c))) {
        check_config(doc, tab, cfg, &mut sum);
    }
    sum
}

fn check_config(doc: &Document, tab: &str, cfg: Option<&str>, sum: &mut Summary) {
    cache::clear();
    let mut run = |d: &Document, rb: Option<&str>, what: &str| {
        let before = kept();
        let r = compare(d, tab, rb, cfg, what);
        assert_untouched(&before, what);
        sum.requests += 1;
        sum.reused += r.features_reused;
        sum.rebuilt += r.features_rebuilt;
        r
    };
    let first = run(doc, None, "first build");
    assert_eq!(first.cache, "miss", "first build");
    let again = run(doc, None, "unchanged re-request");
    assert_eq!(again.cache, "hit", "unchanged re-request");
    assert_eq!(again.features_rebuilt, 0);
    let fs = ordered(doc, tab);
    for (k, f) in fs.iter().enumerate() {
        // The rollback bar after feature k, then back to the end.
        let r = run(doc, Some(&f.id), &format!("rollback to {}", f.id));
        assert_eq!(r.cache, "hit", "rollback to {}", f.id);
        run(doc, None, "rollback bar back to the end");
        // A parameter change (a preview, then the same change as the model).
        let exprs: Vec<String> = f
            .params
            .iter()
            .filter_map(|(k, v)| match v {
                ParamValue::Expr(e) => nudged(e).map(|_| k.clone()),
                _ => None,
            })
            .collect();
        if let Some(p) = exprs.first() {
            let d = with_feature(doc, tab, &f.id, |f| {
                if let Some(ParamValue::Expr(e)) = f.params.get_mut(p) {
                    *e = nudged(e).expect("number");
                }
            });
            // The pick model: the rollback bar just before the edited feature.
            if k > 0 {
                let r = run(
                    &d,
                    Some(&fs[k - 1].id),
                    &format!("pick model before {}", f.id),
                );
                assert_eq!(r.cache, "hit", "pick model before {}", f.id);
            }
            let r = run(&d, None, &format!("{}.{p} changed", f.id));
            // More when a configuration overrides that parameter.
            assert!(
                r.features_reused >= k,
                "{}.{p} changed: reused {}",
                f.id,
                r.features_reused
            );
            let r = run(&d, None, &format!("{}.{p} changed, again", f.id));
            assert_eq!(r.cache, "hit");
            run(doc, None, &format!("{}.{p} back", f.id));
        }
        // Suppress and unsuppress.
        let d = with_feature(doc, tab, &f.id, |f| f.suppressed = !f.suppressed);
        let r = run(&d, None, &format!("{} suppression toggled", f.id));
        assert!(
            r.features_reused >= k,
            "{} suppression toggled: reused {}",
            f.id,
            r.features_reused
        );
        let r = run(doc, None, &format!("{} suppression back", f.id));
        assert_eq!(r.cache, "hit", "{} suppression back", f.id);
        // Delete.
        let mut d = doc.clone();
        studio(&mut d, tab).features.remove(&f.id);
        run(&d, None, &format!("{} deleted", f.id));
        // Swap with the next feature.
        if let Some(g) = fs.get(k + 1) {
            let mut d = doc.clone();
            let ps = studio(&mut d, tab);
            let (a, b) = (f.order.clone(), g.order.clone());
            ps.features.get_mut(&f.id).expect("f").order = b;
            ps.features.get_mut(&g.id).expect("g").order = a;
            run(&d, None, &format!("{} and {} swapped", f.id, g.id));
        }
    }
    // Insert a construction plane after the first feature (same order key,
    // sorted after it by id), and rename the first feature.
    if let Some(f) = fs.first() {
        let mut d = doc.clone();
        studio(&mut d, tab).features.insert(
            "zzz_plane".into(),
            Feature {
                id: "zzz_plane".into(),
                name: "Inserted plane".into(),
                order: f.order.clone(),
                kind: "plane".into(),
                params: [("offset".to_string(), ParamValue::Expr("7 mm".into()))]
                    .into_iter()
                    .collect(),
                suppressed: false,
            },
        );
        run(&d, None, "plane inserted");
        let d = with_feature(doc, tab, &f.id, |f| f.name = format!("{} renamed", f.name));
        run(&d, None, "first feature renamed");
    }
    // Every Component variable changed (an input outside the feature list).
    let vars: Vec<(String, String)> = match &doc.tabs[tab].kind {
        TabKind::PartStudio(ps) => ps
            .variables
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect(),
        _ => Vec::new(),
    };
    for (name, e) in vars {
        if let Some(n) = nudged(&e) {
            let mut d = doc.clone();
            studio(&mut d, tab).variables.insert(name.clone(), n);
            let r = run(&d, None, &format!("variable {name} changed"));
            assert_eq!(r.features_reused, 0, "variable {name} changed");
        }
    }
    // The original's chain may have been pushed out by the last edits.
    run(doc, None, "the original again");
}
