//! The geometry digest (regen/digest.rs) on an OCCT L-bracket with two
//! through holes, then two ribs: the caps hold at every detail level, the
//! numbers are the measuring modules' own (mass properties, the hole
//! recogniser, the thickness analysis DFM reads), a one-feature delta names
//! exactly what changed within 60 tokens, labels follow the physical face
//! through a rebuild, and a face that disappears is reported gone.
use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::analysis::{analyze, AnalysisRequest};
use gc_features::regen::digest::{self, Detail, DigestCtx};
use gc_features::regen::{regenerate, Regen};
use serde_json::{json, Map, Value};
use std::collections::{BTreeSet, HashMap};

fn feature(id: &str, kind: &str, order: &str, params: Vec<(&str, ParamValue)>) -> Feature {
    Feature {
        id: id.into(),
        name: id.into(),
        order: order.into(),
        kind: kind.into(),
        params: params
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
        suppressed: false,
    }
}
fn expr(s: &str) -> ParamValue {
    ParamValue::Expr(s.into())
}
fn refs(v: &[&str]) -> ParamValue {
    ParamValue::Refs(v.iter().map(|s| s.to_string()).collect())
}
fn choice(s: &str) -> ParamValue {
    ParamValue::Choice(s.into())
}

fn doc(fs: &[Feature]) -> Document {
    let mut ps = PartStudio::default();
    for f in fs {
        ps.features.insert(f.id.clone(), f.clone());
    }
    let mut d = Document::new("d", "test");
    d.tabs.insert(
        "t".into(),
        Tab {
            id: "t".into(),
            name: "PS".into(),
            order: "V".into(),
            kind: TabKind::PartStudio(ps),
        },
    );
    d
}

fn regen(fs: &[Feature]) -> Regen {
    let rg = regenerate(&doc(fs), "t", None).unwrap();
    for (k, s) in &rg.status {
        assert_eq!(s.status, "ok", "{k}: {s:?}");
    }
    rg
}

/// Closed polygons and open polylines on `plane`.
fn sketch(
    id: &str,
    order: &str,
    plane: &str,
    loops: &[&[[f64; 2]]],
    lines: &[&[[f64; 2]]],
) -> Feature {
    let mut points = vec![];
    let mut entities = vec![];
    let mut n = 0;
    for (closed, set) in [(true, loops), (false, lines)] {
        for poly in set {
            let first = n;
            for (i, p) in poly.iter().enumerate() {
                points.push(json!({"id": format!("p{}", n + i), "x": p[0], "y": p[1]}));
            }
            let k = poly.len();
            let segs = if closed { k } else { k - 1 };
            for i in 0..segs {
                entities.push(json!({"type": "line", "id": format!("l{}", first + i), "p1": format!("p{}", first + i), "p2": format!("p{}", first + (i + 1) % k)}));
            }
            n += k;
        }
    }
    feature(
        id,
        "sketch",
        order,
        vec![
            ("plane", refs(&[plane])),
            (
                "geometry",
                ParamValue::Json(
                    json!({"points": points, "entities": entities, "constraints": []}),
                ),
            ),
        ],
    )
}

fn region_of(fs: &[Feature], sk: &str) -> String {
    let rg = regenerate(&doc(fs), "t", None).unwrap();
    format!("region:{sk}:{}", rg.sketches[sk].regions[0].id)
}

/// An L-bracket on the Front plane, 40 deep (y −20…20): base 60 × 6, upright
/// 6 thick and 50 tall; two Ø6 through holes in the base at x = 50, y = ±10.
fn bracket() -> Vec<Feature> {
    let l: &[[f64; 2]] = &[
        [0.0, 0.0],
        [60.0, 0.0],
        [60.0, 6.0],
        [6.0, 6.0],
        [6.0, 50.0],
        [0.0, 50.0],
    ];
    let s = sketch("lsk", "A", "plane:front", &[l], &[]);
    let region = region_of(std::slice::from_ref(&s), "lsk");
    let holes = feature(
        "hsk",
        "sketch",
        "C",
        vec![
            ("plane", refs(&["plane:top"])),
            (
                "geometry",
                ParamValue::Json(json!({
                    "points": [{"id":"k1","x":50,"y":-10},{"id":"k2","x":50,"y":10}],
                    "entities": [{"type":"circle","id":"c1","center":"k1","r":3},{"type":"circle","id":"c2","center":"k2","r":3}],
                    "constraints": []
                })),
            ),
        ],
    );
    vec![
        s,
        feature(
            "Base",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&[&region])),
                ("operation", choice("new")),
                ("end", choice("symmetric")),
                ("depth", expr("40 mm")),
            ],
        ),
        holes,
        feature(
            "Holes",
            "extrude",
            "D",
            vec![
                ("profiles", refs(&["region:hsk:c1", "region:hsk:c2"])),
                ("operation", choice("remove")),
                ("end", choice("through_all")),
                ("depth", expr("6 mm")),
            ],
        ),
    ]
}

/// A rib 4.7 thick on a plane `off` mm in front of the Front plane: a diagonal from base to upright.
fn rib(n: usize, off: &str, order: &str) -> Vec<Feature> {
    let pl = format!("pl{n}");
    let sk = format!("rsk{n}");
    vec![
        feature(
            &pl,
            "plane",
            &format!("{order}1"),
            vec![("reference", refs(&["plane:front"])), ("offset", expr(off))],
        ),
        sketch(
            &sk,
            &format!("{order}2"),
            &format!("feature:{pl}"),
            &[],
            &[&[[40.0, 6.0], [6.0, 40.0]]],
        ),
        feature(
            &format!("Rib{n}"),
            "rib",
            &format!("{order}3"),
            vec![
                ("profiles", refs(&[&format!("sline:{sk}:l0")])),
                ("thickness", expr("4.7 mm")),
            ],
        ),
    ]
}

fn ribbed() -> Vec<Feature> {
    let mut fs = bracket();
    fs.extend(rib(1, "12 mm", "E"));
    fs.extend(rib(2, "-12 mm", "F"));
    fs
}

fn ctx(key: &str, seq: u64, fs: &[Feature]) -> DigestCtx {
    DigestCtx {
        key: key.into(),
        head_seq: Some(seq),
        tree: digest::tree_of(&doc(fs), "t"),
    }
}

fn dig(rg: &Regen, detail: Detail, since: Option<u64>, c: &DigestCtx) -> Map<String, Value> {
    match digest::digest(rg, None, detail, since, &HashMap::new(), c, None).unwrap() {
        Value::Object(m) => m,
        _ => unreachable!(),
    }
}

fn tokens(m: &Map<String, Value>) -> usize {
    digest::estimate_tokens(&Value::Object(m.clone()).to_string())
}

/// The key whose label starts with `prefix`, from a digest's `L`.
fn key_of(m: &Map<String, Value>, prefix: &str) -> String {
    m["L"]
        .as_object()
        .unwrap()
        .iter()
        .find(|(_, l)| l.as_str().unwrap().starts_with(prefix))
        .map(|(k, _)| k.clone())
        .unwrap_or_else(|| panic!("no label {prefix:?} in {}", m["L"]))
}

#[test]
fn caps_hold_and_state_their_cost() {
    let fs = ribbed();
    let rg = regen(&fs);
    for (detail, cap) in [
        (Detail::Brief, digest::CAP_BRIEF),
        (Detail::Normal, digest::CAP_NORMAL),
        (Detail::Full, digest::CAP_FULL),
    ] {
        digest::forget("caps");
        let m = dig(&rg, detail, None, &ctx("caps", 1, &fs));
        let t = tokens(&m);
        eprintln!("{detail:?}: {t} tokens: {}", Value::Object(m.clone()));
        assert!(t <= cap, "{detail:?}: {t} > {cap}");
        assert_eq!(
            m["tokens_est"].as_u64().unwrap() as usize,
            t,
            "tokens_est is the reply's own cost"
        );
        for k in ["u", "bbox", "vol", "mass", "faces", "valid", "thin", "minR"] {
            assert!(m.contains_key(k), "{detail:?} lacks {k}");
        }
        assert!(!m.contains_key("image"));
    }
    // A part with many faces: the full digest is cut to its cap, census first.
    let mut fs = ribbed();
    let pts: Vec<Value> = (0..24)
        .map(|i| json!({"id": format!("q{i}"), "x": 14 + (i % 6) * 8, "y": -15 + (i / 6) * 10}))
        .collect();
    let cs: Vec<Value> = (0..24).map(|i| json!({"type":"circle","id": format!("e{i}"),"center": format!("q{i}"),"r": 1.0 + 0.05 * i as f64})).collect();
    fs.push(feature(
        "gsk",
        "sketch",
        "G1",
        vec![
            ("plane", refs(&["plane:top"])),
            (
                "geometry",
                ParamValue::Json(json!({"points": pts, "entities": cs, "constraints": []})),
            ),
        ],
    ));
    let profs: Vec<String> = (0..24).map(|i| format!("region:gsk:e{i}")).collect();
    let pr: Vec<&str> = profs.iter().map(String::as_str).collect();
    fs.push(feature(
        "Grid",
        "extrude",
        "G2",
        vec![
            ("profiles", refs(&pr)),
            ("operation", choice("remove")),
            ("end", choice("through_all")),
            ("depth", expr("6 mm")),
        ],
    ));
    let rg = regen(&fs);
    for (detail, cap) in [
        (Detail::Brief, digest::CAP_BRIEF),
        (Detail::Normal, digest::CAP_NORMAL),
        (Detail::Full, digest::CAP_FULL),
    ] {
        digest::forget("many");
        let m = dig(&rg, detail, None, &ctx("many", 1, &fs));
        let t = tokens(&m);
        eprintln!("many holes {detail:?}: {t} tokens, faces {}", m["faces"]);
        assert!(
            t <= cap,
            "{detail:?}: {t} > {cap}: {}",
            Value::Object(m.clone())
        );
        for k in ["thin", "minR", "valid", "vol"] {
            assert!(
                m.contains_key(k),
                "{detail:?} dropped {k}, which is never dropped"
            );
        }
    }
}

#[test]
fn numbers_are_the_measuring_modules_own() {
    let fs = bracket();
    let rg = regen(&fs);
    digest::forget("acc");
    let m = dig(&rg, Detail::Normal, None, &ctx("acc", 1, &fs));
    // Volume and mass: the kernel's mass properties (what mass_properties reports), at 1 g/cm³ assumed.
    let want: f64 = rg.bodies.iter().map(|b| b.mass().unwrap().volume).sum();
    let vol = m["vol"].as_f64().unwrap();
    assert!((vol - want).abs() / want < 1e-5, "vol {vol} vs {want}");
    let exact = (60.0 * 6.0 + 6.0 * 44.0) * 40.0 - 2.0 * std::f64::consts::PI * 9.0 * 6.0;
    assert!(
        (want - exact).abs() < 1e-3,
        "kernel volume {want} vs {exact}"
    );
    assert!((m["mass"].as_f64().unwrap() - want / 1000.0).abs() / (want / 1000.0) < 1e-5);
    assert_eq!(m["u"], "mm,g@1g/cc");
    // With a density: mass follows it.
    let dens: HashMap<String, f64> = rg.bodies.iter().map(|b| (b.id.clone(), 2.7)).collect();
    let al = digest::digest(
        &rg,
        None,
        Detail::Brief,
        None,
        &dens,
        &DigestCtx::default(),
        None,
    )
    .unwrap();
    assert!((al["mass"].as_f64().unwrap() - want / 1000.0 * 2.7).abs() < 1e-3 * want / 1000.0);
    assert_eq!(al["u"], "mm,g");
    // Holes: the recogniser's, exactly (two Ø6 through).
    let holes = m["holes"].as_array().unwrap();
    assert_eq!(holes.len(), 1, "{holes:?}");
    assert_eq!(holes[0]["d"], json!(6));
    assert_eq!(holes[0]["n"], json!(2));
    assert_eq!(holes[0]["thru"], json!(1));
    let rows: Vec<f64> = rg.bodies[0]
        .face_descriptors()
        .iter()
        .filter(|d| d.radius == Some(3.0))
        .map(|d| d.radius.unwrap())
        .collect();
    assert!(!rows.is_empty());
    // Thinnest wall: the thickness analysis DFM's wall check reads, same value and place. On a body
    // fresh from the rebuild, as the digest's own: an analysis mesh's deflection follows the
    // bounding box, which an earlier mesh tightens, and on a plateau any point is the thinnest.
    let req: AnalysisRequest = serde_json::from_value(json!({"kind": "thickness"})).unwrap();
    let t = analyze(&regen(&fs), &req).unwrap();
    let b = &t["bodies"][0];
    let thin = m["thin"].as_array().unwrap();
    assert!(
        (thin[0].as_f64().unwrap() - b["min_mm"].as_f64().unwrap()).abs() < 1e-9,
        "{thin:?} vs {b}"
    );
    for k in 0..3 {
        assert!(
            (thin[1][k].as_f64().unwrap() - b["at"][k].as_f64().unwrap()).abs() <= 0.05 + 1e-9,
            "{thin:?} vs {}",
            b["at"]
        );
    }
    // Validity, symmetry about y = 0 (the holes are mirrored too), no image.
    assert_eq!(m["valid"], json!({"bad": 0, "open": 0, "nm": 0}));
    assert_eq!(m["sym"], json!(["y=0"]));
    assert_eq!(m["tree"], json!(["lsk", "Base", "hsk", "Holes"]));
}

#[test]
fn one_feature_delta_names_exactly_what_changed() {
    let mut fs = bracket();
    fs.extend(rib(1, "12 mm", "E"));
    let before = regen(&fs);
    digest::forget("delta");
    let first = dig(&before, Detail::Normal, None, &ctx("delta", 10, &fs));
    assert_eq!(first["upto"], json!(10));

    fs.extend(rib(2, "-12 mm", "F"));
    let after = regen(&fs);
    let d = dig(&after, Detail::Brief, Some(10), &ctx("delta", 11, &fs));
    let t = tokens(&d);
    eprintln!("brief delta: {t} tokens: {}", Value::Object(d.clone()));
    assert_eq!(d["d"], json!(1));
    assert_eq!(d["upto"], json!(11));
    assert!(
        t <= digest::CAP_ONE_FEATURE_DELTA,
        "one-feature delta costs {t} > 60"
    );
    assert_eq!(d["tokens_est"].as_u64().unwrap() as usize, t);
    assert_eq!(
        d["new"].as_object().map(|o| o.len()),
        Some(3),
        "the rib's three faces, labelled: {}",
        d["new"]
    );

    // What changed, found independently: two fresh digests with no memory, compared key by key.
    digest::forget("a");
    digest::forget("b");
    let a = dig(
        &before,
        Detail::Normal,
        None,
        &ctx("a", 1, &fs[..fs.len() - 3]),
    );
    let b = dig(&after, Detail::Normal, None, &ctx("b", 1, &fs));
    // Hole rows name a face key, which two memories give differently; a brief row has no places either.
    let strip = |v: &Value, brief: bool| {
        let mut v = v.clone();
        if let Some(a) = v.as_array_mut() {
            for h in a.iter_mut().filter_map(Value::as_object_mut) {
                h.remove("f");
                if brief {
                    h.remove("at");
                }
            }
        }
        v
    };
    for brief in [true, false] {
        let mut changed: BTreeSet<String> = BTreeSet::new();
        let keys: &[&str] = if brief {
            &["bbox", "faces", "holes", "sym", "valid", "bodies"]
        } else {
            &[
                "bbox", "min", "faces", "edges", "holes", "sym", "valid", "overhang", "cyl",
                "bodies",
            ]
        };
        for k in keys {
            let (x, y) = if *k == "holes" {
                (
                    a.get(*k).map(|v| strip(v, brief)),
                    b.get(*k).map(|v| strip(v, brief)),
                )
            } else {
                (a.get(*k).cloned(), b.get(*k).cloned())
            };
            if x != y {
                changed.insert(k.to_string());
            }
        }
        // thin/minR carry face keys, which differ between two memories: compare their numbers.
        for k in ["thin", "minR"] {
            let v = |m: &Map<String, Value>| (m[k][0].as_f64().unwrap() * 100.0).round();
            if (brief && v(&a) != v(&b)) || (!brief && (a[k][0] != b[k][0] || a[k][1] != b[k][1])) {
                changed.insert(k.into());
            }
        }
        for k in ["vol", "mass"] {
            if a[k] != b[k] {
                changed.insert(k.into());
            }
        }
        changed.insert("tree+".into());
        let dd = if brief {
            d.clone()
        } else {
            dig(&after, Detail::Normal, Some(10), &ctx("delta", 11, &fs))
        };
        let got: BTreeSet<String> = dd["chg"].as_object().unwrap().keys().cloned().collect();
        eprintln!(
            "{} delta keys {got:?}",
            if brief { "brief" } else { "normal" }
        );
        assert_eq!(
            got, changed,
            "delta {} vs independent {changed:?}",
            dd["chg"]
        );
        assert!(got.contains("vol") && got.contains("faces") && !got.contains("bbox"));
    }
    // Under the cap the tree goes to a count before any label is dropped.
    assert!(
        d["chg"]["tree+"] == json!(["pl2", "rsk2", "Rib2"]) || d["chg"]["tree+"] == json!(3),
        "{}",
        d["chg"]
    );
    let dv = d["chg"]["vol"].as_f64().unwrap();
    let want = after.bodies[0].mass().unwrap().volume - before.bodies[0].mass().unwrap().volume;
    assert!((dv - want).abs() / want.abs() < 1e-3, "{dv} vs {want}");

    // Nothing changed: an empty delta.
    let same = dig(&after, Detail::Normal, Some(11), &ctx("delta", 11, &fs));
    assert_eq!(same["chg"], json!({}));
    assert!(tokens(&same) <= 20);
}

#[test]
fn labels_follow_the_face_and_report_it_gone() {
    let fs = bracket();
    let rg = regen(&fs);
    digest::forget("lab");
    let a = dig(&rg, Detail::Full, None, &ctx("lab", 1, &fs));
    let top = key_of(&a, "top z50");
    let bottom = key_of(&a, "bottom z0");
    let front = key_of(&a, "front y-20");
    assert_eq!(bottom, "f1", "f1 is the largest flat face");

    // An unrelated feature (a rib): the same physical faces keep their keys.
    let mut more = fs.clone();
    more.extend(rib(1, "12 mm", "E"));
    let rg2 = regen(&more);
    let b = dig(&rg2, Detail::Full, None, &ctx("lab", 2, &more));
    assert_eq!(key_of(&b, "top z50"), top);
    assert_eq!(key_of(&b, "bottom z0"), bottom);
    assert_eq!(key_of(&b, "front y-20"), front);

    // Cut the top 5 mm off the upright: its top face is gone, a new one at z = 45 appears.
    let mut cut = more.clone();
    cut.push(sketch(
        "csk",
        "G1",
        "plane:front",
        &[&[[-1.0, 45.0], [7.0, 45.0], [7.0, 51.0], [-1.0, 51.0]]],
        &[],
    ));
    let region = region_of(&cut, "csk");
    cut.push(feature(
        "Trim",
        "extrude",
        "G2",
        vec![
            ("profiles", refs(&[&region])),
            ("operation", choice("remove")),
            ("end", choice("symmetric")),
            ("depth", expr("50 mm")),
        ],
    ));
    let rg3 = regen(&cut);
    let d = dig(&rg3, Detail::Normal, Some(2), &ctx("lab", 3, &cut));
    eprintln!("trim delta: {}", Value::Object(d.clone()));
    let gone: Vec<String> = d["gone"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    assert!(
        gone.contains(&top),
        "{top} (top z50) is gone: {}",
        Value::Object(d.clone())
    );
    assert!(!gone.contains(&bottom) && !gone.contains(&front));
    assert!(
        d["new"]
            .as_object()
            .unwrap()
            .values()
            .any(|l| l.as_str().unwrap().starts_with("top z45")),
        "{}",
        d["new"]
    );
    assert!(
        d["mv"].as_object().unwrap().contains_key(&front),
        "the front face got shorter: relabelled under its key"
    );
    assert_eq!(d["chg"]["bbox"], json!([60, 40, 45]));

    // A key turns back into the ref other tools take; a gone face says so.
    let r = digest::digest(
        &rg3,
        None,
        Detail::Brief,
        None,
        &HashMap::new(),
        &ctx("lab", 3, &cut),
        Some(&[bottom.clone(), top.clone()]),
    )
    .unwrap();
    assert!(
        r["refs"][&bottom].as_str().unwrap().starts_with("face:"),
        "{r}"
    );
    assert_eq!(r["refs"][&top], json!("none"));
    // An edge, by the two faces it joins.
    let pair = format!("{bottom}|{front}");
    let e = digest::digest(
        &rg3,
        None,
        Detail::Brief,
        None,
        &HashMap::new(),
        &ctx("lab", 3, &cut),
        Some(std::slice::from_ref(&pair)),
    )
    .unwrap();
    assert!(
        e["refs"][&pair].as_str().unwrap().starts_with("edge:"),
        "{e}"
    );
}
