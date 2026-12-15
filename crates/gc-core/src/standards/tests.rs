use super::hole::{self, Head, HoleRequest};
use super::thread::{self, parse};
use super::*;

#[test]
fn every_row_is_sane() {
    for t in thread::all() {
        let what = &t.designation;
        assert!(t.pitch > 0.0 && t.major > 0.0, "{what}");
        assert!(
            t.minor_internal < t.major && t.minor_external < t.major,
            "{what}"
        );
        if t.taper == 0.0 {
            // A tap drill sits within the internal minor diameter's
            // tolerance (common charts may drill a hair under basic).
            assert!(
                t.tap_drill >= t.minor_internal - 0.05 * t.pitch,
                "{what}: tap {} < D1 {}",
                t.tap_drill,
                t.minor_internal
            );
            let max = match t.family {
                "iso_metric" => t.minor_internal + metric::td1(t.pitch, 7),
                "bspp" | "bspt" | "ba" | "bsf" => t.minor_internal + 0.35 * t.pitch,
                _ => t.minor_internal + 0.25 * t.pitch,
            };
            assert!(
                t.tap_drill <= max + 1e-9,
                "{what}: tap {} > D1 max {max}",
                t.tap_drill
            );
        } else {
            // A taper tap finishes what the straight drill leaves.
            assert!(t.tap_drill < t.minor_internal + 0.3, "{what}");
            assert!(
                t.engagement.unwrap() > 0.0
                    && t.thread_length.unwrap() > t.engagement.unwrap() * 0.9,
                "{what}"
            );
        }
        if let Some(c) = t.clearance {
            assert!(
                c[0] > t.major * 0.99 && c[0] <= c[1] && c[1] <= c[2],
                "{what}: {c:?}"
            );
        }
    }
    for r in metric::METRIC {
        assert!(
            r.cbore_4762[0] == 0.0 || r.cbore_4762[0] > r.clearance[2],
            "{}",
            r.size
        );
        assert!(
            r.cbore_4762[1] == 0.0 || r.cbore_4762[1] >= r.d,
            "{}: cbore deeper than the head (k = d)",
            r.size
        );
        assert!(
            r.csink_10642 == 0.0 || r.csink_10642 >= 2.0 * r.d,
            "{}",
            r.size
        );
        assert!(
            r.cbore_7380[0] == 0.0 || r.cbore_7380[0] > r.clearance[2],
            "{}",
            r.size
        );
        assert!(
            r.nut_4032[0] == 0.0 || r.nut_4032[1] > r.nut_4032[0],
            "{}",
            r.size
        );
        assert!(r.fine.iter().all(|p| *p < r.coarse), "{}", r.size);
    }
    for r in unified::UNIFIED {
        assert!(
            r.cbore[0] == 0.0 || r.cbore[0] > r.clearance[2],
            "{}",
            r.size
        );
        assert!(r.csink > r.clearance[2], "{}", r.size);
    }
    assert_eq!(metric::METRIC.first().unwrap().size, "M1");
    assert_eq!(metric::METRIC.last().unwrap().size, "M64");
}

#[test]
fn pre_r8_rows_are_unchanged() {
    // The values GraphiCAD shipped before R8 (old documents rebuild to them).
    let m5 = hole("iso", "M5").unwrap();
    assert_eq!(
        (
            m5.tap_drill,
            m5.clearance_normal,
            m5.cbore_diameter,
            m5.cbore_depth,
            m5.csink_diameter
        ),
        (4.2, 5.5, 10.0, 5.4, 11.2)
    );
    let m24 = hole("iso", "m24").unwrap();
    assert_eq!(
        (
            m24.tap_drill,
            m24.clearance_loose,
            m24.cbore_diameter,
            m24.csink_diameter
        ),
        (21.0, 28.0, 40.0, 48.0)
    );
    let q = hole("ansi_inch", "1/4-20").unwrap();
    assert!((q.tap_drill - 0.201 * 25.4).abs() < 1e-12);
    assert!((q.clearance_loose - 0.281 * 25.4).abs() < 1e-12);
    assert!((q.cbore_diameter - 0.4375 * 25.4).abs() < 1e-12);
    let h = hole("ansi_inch", "1/2-13").unwrap();
    assert!(
        (h.tap_drill - 0.4219 * 25.4).abs() < 1e-12
            && (h.csink_diameter - 1.016 * 25.4).abs() < 1e-12
    );
    assert_eq!(sizes("iso").iter().filter(|s| !s.contains('x')).count(), 34);
}

#[test]
fn parses_every_spelling() {
    let cases: &[(&str, &str, &str, f64, f64)] = &[
        ("M8", "M8x1.25", "iso_metric", 8.0, 1.25),
        ("m6", "M6x1", "iso_metric", 6.0, 1.0),
        ("M6x1", "M6x1", "iso_metric", 6.0, 1.0),
        ("M6×0.75", "M6x0.75", "iso_metric", 6.0, 0.75),
        ("M8x1", "M8x1", "iso_metric", 8.0, 1.0),
        ("M8x1.25-6H", "M8x1.25", "iso_metric", 8.0, 1.25),
        ("M8x1-6g LH", "M8x1", "iso_metric", 8.0, 1.0),
        ("M9", "M9x1.25", "iso_metric", 9.0, 1.25),
        ("M9x1", "M9x1", "iso_metric", 9.0, 1.0),
        ("M9x0.75", "M9x0.75", "iso_metric", 9.0, 0.75),
        ("1/4-20", "1/4-20 UNC", "unified", 6.35, 25.4 / 20.0),
        ("1/4-20 UNC 2B", "1/4-20 UNC", "unified", 6.35, 25.4 / 20.0),
        ("1/4-28 UNF-2A", "1/4-28 UNF", "unified", 6.35, 25.4 / 28.0),
        ("#10-32", "#10-32 UNF", "unified", 4.826, 25.4 / 32.0),
        ("10-24", "#10-24 UNC", "unified", 4.826, 25.4 / 24.0),
        ("1-8", "1-8 UNC", "unified", 25.4, 25.4 / 8.0),
        ("1-1/4-7", "1-1/4-7 UNC", "unified", 31.75, 25.4 / 7.0),
        ("G1/4", "G1/4", "bspp", 13.157, 25.4 / 19.0),
        ("R1/4", "R1/4", "bspt", 13.157, 25.4 / 19.0),
        ("Rc1/4", "Rc1/4", "bspt", 13.157, 25.4 / 19.0),
        ("Rp1/2", "Rp1/2", "bspt", 20.955, 25.4 / 14.0),
        ("NPT 1/8", "1/8-27 NPT", "npt", 0.0, 25.4 / 27.0),
        ("1/8-27 NPT", "1/8-27 NPT", "npt", 0.0, 25.4 / 27.0),
        ("NPTF 1/4", "1/4-18 NPTF", "nptf", 0.0, 25.4 / 18.0),
        ("4BA", "4BA", "ba", 3.60, 0.66),
        ("BA-8", "8BA", "ba", 2.20, 0.43),
        ("BA8", "8BA", "ba", 2.20, 0.43),
        ("10BA", "10BA", "ba", 1.70, 0.35),
        ("1/4 BSF", "1/4-26 BSF", "bsf", 6.35, 25.4 / 26.0),
        ("Ø30-40 TPI", "Ø30-40 TPI", "me_tpi", 30.0, 25.4 / 40.0),
        ("24-40 TPI", "Ø24-40 TPI", "me_tpi", 24.0, 25.4 / 40.0),
    ];
    for &(raw, des, family, major, pitch) in cases {
        let t = parse(raw).unwrap_or_else(|e| panic!("{raw}: {e}"));
        assert_eq!(t.designation, des, "{raw}");
        assert_eq!(t.family, family, "{raw}");
        if major > 0.0 {
            assert!((t.major - major).abs() < 1e-9, "{raw}: {}", t.major);
        }
        assert!((t.pitch - pitch).abs() < 1e-9, "{raw}");
    }
    let lh = parse("M8x1-6g LH").unwrap();
    assert_eq!(
        (lh.hand, lh.class.as_str(), lh.internal),
        ("left", "6g", Some(false))
    );
    assert_eq!(lh.with_class("6g"), "M8x1-6g-LH");
    let un = parse("1/4-28 UNF-2A").unwrap();
    assert_eq!(
        (un.class.as_str(), un.with_class("2A")),
        ("2A", "1/4-28 UNF-2A".to_string())
    );
    let rc = parse("Rc1/4").unwrap();
    assert_eq!(
        (rc.taper, rc.internal, rc.flank_angle_deg),
        (1.0 / 16.0, Some(true), 55.0)
    );
    let npt = parse("1/8-27 NPT").unwrap();
    // Gauge-plane major: E1 + 0.8 P, E1 = E0 + L1/16 (ASME B1.20.1).
    assert!((npt.major - (0.36351 + 0.1615 / 16.0 + 0.8 / 27.0) * 25.4).abs() < 1e-9);
    assert!((npt.engagement.unwrap() - 0.1615 * 25.4).abs() < 1e-9);
    let nptf = parse("1/8-27 NPTF-1").unwrap();
    assert_eq!((nptf.family, nptf.class.as_str()), ("nptf", "1"));
    assert_eq!(parse("G1/4A").unwrap().with_class("A"), "G1/4A");
}

#[test]
fn rejects_with_the_nearest_sizes() {
    let e = parse("M7x0.3").unwrap_err();
    assert_eq!(
        e.message,
        "M7x0.3 is not an ISO 261 thread; nearest: M7x1, M7x0.75"
    );
    let e = parse("1/4-30").unwrap_err();
    assert_eq!(e.message, "1/4-30 is not UNC/UNF/UNEF; nearest: 1/4-28 UNF");
    let e = parse("M7.5").unwrap_err();
    assert_eq!(e.nearest, vec!["M7", "M8"]);
    assert!(parse("1/4-28 UNC")
        .unwrap_err()
        .message
        .contains("is UNF, not UNC"));
    assert!(parse("G3/16")
        .unwrap_err()
        .message
        .starts_with("G3/16 is not an ISO 228-1 size; nearest: G1/8, G1/4"));
    assert!(parse("1/8-28 NPT")
        .unwrap_err()
        .message
        .contains("27 threads per inch"));
    assert!(parse("M8x1.25-7J")
        .unwrap_err()
        .message
        .contains("not an ISO 965 tolerance class"));
    assert!(parse("M8-5g")
        .unwrap_err()
        .message
        .contains("major-diameter grades 4, 6 or 8"));
    assert!(parse("1/4-20 UNC-4B")
        .unwrap_err()
        .message
        .contains("not a unified thread class"));
    assert!(parse("").is_err() && parse("Q12").is_err());
    let m8 = parse("M8").unwrap();
    assert_eq!(m8.resolve_class("", true).unwrap(), "6H");
    assert_eq!(m8.resolve_class("5H6H", true).unwrap(), "5H6H");
    assert!(m8
        .resolve_class("6g", true)
        .unwrap_err()
        .message
        .contains("is an external (bolt) class"));
    assert_eq!(m8.resolve_class("4h6h", false).unwrap(), "4h6h");
}

#[test]
fn old_designations_parse_to_the_same_values() {
    // The pre-R8 parser took these; nominal and pitch must not move.
    for (raw, d, p) in [
        ("M6", 6.0, 1.0),
        ("M6x1", 6.0, 1.0),
        ("M6x0.75", 6.0, 0.75),
        ("M10x1.25", 10.0, 1.25),
        ("1/4-20", 6.35, 1.27),
        ("#10-24", 4.826, 25.4 / 24.0),
        ("M24", 24.0, 3.0),
    ] {
        let t = parse(raw).unwrap();
        assert!(
            (t.major - d).abs() < 1e-9 && (t.pitch - p).abs() < 1e-9,
            "{raw}"
        );
    }
}

fn req(kind: &str, size: &str) -> HoleRequest {
    HoleRequest {
        kind: kind.into(),
        size: size.into(),
        ..HoleRequest::default()
    }
}

#[test]
fn callouts_per_hole_type() {
    let mut r = req("tapped", "M8");
    r.end = "blind".into();
    r.thread_depth = Some(16.0);
    let h = hole::resolve(&r, Some(15.0), false).unwrap_err();
    assert_eq!(h.field, "thread_depth");
    r.thread_depth = Some(12.0);
    let h = hole::resolve(&r, Some(15.0), false).unwrap();
    assert_eq!(h.lines, vec!["M8x1.25-6H ↧ 12", "⌀6.8 ↧ 15"]);
    assert_eq!(
        callout_lines(&h.spec, 4, CalloutStyle::Asme),
        vec!["4X ⌀6.8 ↧ 15", "M8x1.25-6H ↧ 12"]
    );
    let mut t = req("tapped", "M5");
    t.thread_class = "6G".into();
    let h = hole::resolve(&t, None, true).unwrap();
    assert_eq!(h.callout, "M5x0.8-6G THRU");
    let mut c = req("clearance", "M6");
    c.style = "counterbore".into();
    let h = hole::resolve(&c, None, true).unwrap();
    assert_eq!(h.lines, vec!["⌀6.6 THRU", "⌴ ⌀11 ↧ 6.5"]);
    assert_eq!(h.fastener, Some("iso4762"));
    c.style = "countersink".into();
    assert_eq!(
        hole::resolve(&c, None, true).unwrap().lines,
        vec!["⌀6.6 THRU", "⌵ ⌀13.44 × 90°"]
    );
    c.style = "spotface".into();
    c.size = "M8".into();
    let h = hole::resolve(&c, None, true).unwrap();
    assert_eq!(h.lines, vec!["⌀9 THRU", "SF ⌀17 ↧ 1"]);
    c.style = "counterbore".into();
    c.fastener = "iso7380".into();
    assert_eq!(
        hole::resolve(&c, None, true).unwrap().head,
        Some(Head::Counterbore {
            diameter: 15.0,
            depth: 4.8
        })
    );
    c.fastener = "iso10642".into();
    assert!(hole::resolve(&c, None, true)
        .unwrap_err()
        .message
        .contains("sits in a countersink"));
    let mut u = req("clearance", "1/4-20");
    u.standard = "ansi_inch".into();
    u.style = "countersink".into();
    let h = hole::resolve(&u, None, true).unwrap();
    assert_eq!(
        h.head,
        Some(Head::Countersink {
            diameter: 0.507 * 25.4,
            angle: 82.0
        })
    );
    let mut n = req("tapered_tapped", "1/8");
    n.standard = "npt".into();
    n.end = "blind".into();
    n.thread_depth = None;
    let h = hole::resolve(&n, Some(12.0), false).unwrap();
    assert_eq!(h.lines, vec!["1/8-27 NPT ↧ 6.703", "⌀8.611 ↧ 12"]);
    n.taper_bore = "reamed".into();
    let h = hole::resolve(&n, Some(12.0), false).unwrap();
    let [top, bottom, len] = h.taper.unwrap();
    assert!((top - bottom - len / 16.0).abs() < 1e-12 && h.drill == bottom);
    let mut d = req("drilled", "M5");
    d.diameter = Some(5.0);
    d.end = "blind".into();
    assert_eq!(
        hole::resolve(&d, Some(10.0), false).unwrap().callout,
        "⌀5 ↧ 10"
    );
    // Wrong families and sides name the fix.
    let mut w = req("tapped", "G1/4");
    assert!(hole::resolve(&w, None, true)
        .unwrap_err()
        .message
        .contains("choose that standard"));
    w.standard = "bsp".into();
    assert_eq!(hole::resolve(&w, None, true).unwrap().callout, "G1/4 THRU");
    w.size = "R1/4".into();
    w.kind = "tapered_tapped".into();
    assert!(hole::resolve(&w, None, true)
        .unwrap_err()
        .message
        .contains("external (bolt) thread"));
}

#[test]
fn thread_depth_is_checked_against_the_drill() {
    let mut r = req("tapped", "M6");
    r.end = "blind".into();
    r.thread_depth = Some(10.0);
    r.thread_relief = true;
    let e = hole::resolve(&r, Some(12.0), false).unwrap_err();
    assert_eq!(e.message, "thread depth 10 mm is deeper than the drill depth 12 mm minus the 3 mm thread relief: set thread depth to 9 mm or less, or drill deeper (at least 13 mm)");
    let ok = hole::resolve(&r, Some(13.0), false).unwrap();
    assert_eq!(ok.relief, Some([6.3, 3.0]));
    r.thread_relief = false;
    assert!(hole::resolve(&r, Some(11.0), false)
        .unwrap()
        .warnings
        .is_empty());
    // Up-to-next / up-to-face holes with thread_through: true ignore the blind
    // default thread_depth even when solid material lies beyond the cavity.
    let mut up = req("tapped", "M4");
    up.end = "up_to_next".into();
    up.thread_through = true;
    up.thread_depth = Some(8.0);
    let resolved = hole::resolve(&up, Some(6.0), false).unwrap();
    assert_eq!(resolved.thread_length, None);
    assert_eq!(resolved.spec.depth, Some(6.0));
}

#[test]
fn api_rows_and_errors() {
    let v = api::lookup("M8x1.25-6H", "");
    assert_eq!(v["ok"], true);
    assert_eq!(v["thread"]["tap_drill"], 6.8);
    assert_eq!(v["thread"]["heads"]["iso4762"]["cbore_diameter"], 14.0);
    assert_eq!(v["callout_internal"], "M8x1.25-6H");
    let m9 = api::lookup("M9x1.25", "");
    assert_eq!(m9["ok"], true);
    assert_eq!(m9["thread"]["tap_drill"], 7.8);
    assert_eq!(m9["callout_internal"], "M9x1.25-6H");
    let e = api::lookup("1/4-30", "");
    assert_eq!(
        e["error"],
        "1/4-30 is not UNC/UNF/UNEF; nearest: 1/4-28 UNF"
    );
    assert_eq!(
        api::lookup("1/8", "npt")["thread"]["designation"],
        "1/8-27 NPT"
    );
    let iso = api::list(&serde_json::json!({ "standard": "iso", "series": "coarse" }));
    assert_eq!(iso["count"], 34);
    let shcs = api::list(&serde_json::json!({ "fastener": "iso4762" }));
    assert!(shcs["rows"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["family"] == "iso_metric"));
    let unef = api::list(&serde_json::json!({ "family": "unified", "series": "UNEF" }));
    assert_eq!(unef["count"], 15);
    let r = api::resolve(
        &serde_json::json!({ "type": "tapped", "size": "M6", "end": "blind", "thread_depth": 12.0 }),
        Some(10.0),
        false,
    );
    assert_eq!(
        (r["ok"].as_bool(), r["field"].as_str()),
        (Some(false), Some("thread_depth"))
    );
    assert!(
        api::catalog()["standards"][0]["sizes"]
            .as_array()
            .unwrap()
            .len()
            > 100
    );
}
