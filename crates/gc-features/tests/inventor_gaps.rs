//! Track 1 tests for Autodesk Inventor Project Book gap fixes:
//! - G8: General curved-surface wrap (SurfaceOfRevolution, BSplineSurface, seam-crossing)
//! - G1: Explicit `representation: "modeled"` threads in 2D drawing views (without cosmetic overlay)
//! - G10: Assembly instance opacity (`appearance.opacity`) in shaded drawing views
//! - G7 & G15: Shaded section views (with bright flat cut caps) & high-poly shading budget

use base64::Engine;
use flate2::read::ZlibDecoder;
use gc_core::model::{DataTab, Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{regenerate, Regen};
use gc_features::views::sheet_geometry;
use serde_json::json;
use std::io::Read;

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
fn text(s: &str) -> ParamValue {
    ParamValue::Text(s.into())
}

fn doc_ps(features: Vec<Feature>, parts: Option<serde_json::Value>) -> Document {
    let mut ps = PartStudio::default();
    for f in features {
        ps.features.insert(f.id.clone(), f);
    }
    if let Some(serde_json::Value::Object(m)) = parts {
        ps.collections
            .insert("parts".into(), m.into_iter().collect());
    }
    let mut d = Document::new("d", "inventor_gaps");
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

fn regen(fs: Vec<Feature>) -> Regen {
    regenerate(&doc_ps(fs, None), "t", None).unwrap()
}

fn volume(rg: &Regen) -> f64 {
    rg.bodies.iter().map(|b| b.shape.volume().unwrap()).sum()
}

fn assert_all_ok(rg: &Regen) {
    for (k, s) in &rg.status {
        assert_eq!(s.status, "ok", "feature {k} failed: {s:?}");
    }
}

/// Decodes an 8-bit RGB non-interlaced filter-0 PNG produced by `gc_features::shade`.
fn decode_rgb_png(b64: &str) -> (usize, usize, Vec<[u8; 3]>) {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .expect("valid base64");
    assert_eq!(&bytes[0..8], b"\x89PNG\r\n\x1a\n");
    let mut pos = 8usize;
    let mut w = 0usize;
    let mut h = 0usize;
    let mut idat = Vec::new();
    while pos + 12 <= bytes.len() {
        let len = u32::from_be_bytes(bytes[pos..pos + 4].try_into().unwrap()) as usize;
        let kind = &bytes[pos + 4..pos + 8];
        let body = &bytes[pos + 8..pos + 8 + len];
        if kind == b"IHDR" {
            w = u32::from_be_bytes(body[0..4].try_into().unwrap()) as usize;
            h = u32::from_be_bytes(body[4..8].try_into().unwrap()) as usize;
        } else if kind == b"IDAT" {
            idat.extend_from_slice(body);
        }
        pos += 12 + len;
    }
    assert!(w > 0 && h > 0, "missing IHDR");
    let mut raw = Vec::new();
    ZlibDecoder::new(idat.as_slice())
        .read_to_end(&mut raw)
        .expect("valid zlib IDAT");
    let mut pixels = Vec::with_capacity(w * h);
    for y in 0..h {
        let row = &raw[y * (1 + w * 3)..(y + 1) * (1 + w * 3)];
        assert_eq!(row[0], 0, "expected PNG filter 0");
        for x in 0..w {
            pixels.push([row[1 + x * 3], row[1 + x * 3 + 1], row[1 + x * 3 + 2]]);
        }
    }
    (w, h, pixels)
}

/// Builds a 603 mm long spline revolved around the X axis and shelled 5 mm
/// (open at the front and back planar caps), returning `(features, outer_face_ref, base_volume)`.
fn nacelle_model(sketch_plane: &str) -> (Vec<Feature>, String, f64) {
    let profile = json!({
        "points": [
            {"id":"p0","x":0.0,"y":120.0},
            {"id":"p1","x":120.0,"y":175.0},
            {"id":"p2","x":300.0,"y":195.0},
            {"id":"p3","x":480.0,"y":170.0},
            {"id":"p4","x":603.0,"y":130.0},
            {"id":"a0","x":0.0,"y":0.0},
            {"id":"a1","x":603.0,"y":0.0}
        ],
        "entities": [
            {"type":"spline","id":"sp","points":["p0","p1","p2","p3","p4"],"interpolate":true},
            {"type":"line","id":"end1","p1":"p4","p2":"a1"},
            {"type":"line","id":"axis","p1":"a1","p2":"a0"},
            {"type":"line","id":"end0","p1":"a0","p2":"p0"}
        ],
        "constraints": []
    });
    let sk = feature(
        "nsk",
        "sketch",
        "A",
        vec![
            ("plane", refs(&[sketch_plane])),
            ("geometry", ParamValue::Json(profile)),
        ],
    );
    let rg0 = regen(vec![sk.clone()]);
    let region = format!("region:nsk:{}", rg0.sketches["nsk"].regions[0].id);
    let rev = feature(
        "nrev",
        "revolve",
        "B",
        vec![
            ("profiles", refs(&[&region])),
            ("axis", refs(&["axis:x"])),
            ("operation", choice("new")),
            ("angle", expr("360 deg")),
        ],
    );
    let rg_rev = regen(vec![sk.clone(), rev.clone()]);
    assert_all_ok(&rg_rev);
    let b = &rg_rev.bodies[0];
    let faces = b.shape.faces().unwrap();
    let planar_caps: Vec<String> = faces
        .iter()
        .enumerate()
        .filter(|(_, f)| f.surface == gc_occt::SurfaceType::Plane)
        .map(|(i, _)| format!("face:{}", b.faces[i]))
        .collect();
    assert_eq!(
        planar_caps.len(),
        2,
        "expected 2 end caps on revolved nacelle"
    );
    let cap_refs: Vec<&str> = planar_caps.iter().map(String::as_str).collect();
    let sh = feature(
        "nsh",
        "shell",
        "C",
        vec![("faces", refs(&cap_refs)), ("thickness", expr("5 mm"))],
    );
    let base_fs = vec![sk, rev, sh];
    let rg_sh = regen(base_fs.clone());
    assert_all_ok(&rg_sh);
    let b_sh = &rg_sh.bodies[0];
    let sh_faces = b_sh.shape.faces().unwrap();
    // Pick the outer revolved surface (largest bounding-box radius).
    let (outer_i, _) = sh_faces
        .iter()
        .enumerate()
        .filter(|(_, f)| f.surface == gc_occt::SurfaceType::SurfaceOfRevolution)
        .max_by(|(_, a), (_, b)| {
            let ra = (a.bbox.max[1] - a.bbox.min[1]).max(a.bbox.max[2] - a.bbox.min[2]);
            let rb = (b.bbox.max[1] - b.bbox.min[1]).max(b.bbox.max[2] - b.bbox.min[2]);
            ra.total_cmp(&rb)
        })
        .expect("revolved outer face on shelled nacelle");
    let face_ref = format!("face:{}", b_sh.faces[outer_i]);
    let base_vol = volume(&rg_sh);
    (base_fs, face_ref, base_vol)
}

// =========================================================================
// Gap G8: General curved-surface wrap (text + closed regions + seam crossing)
// =========================================================================

#[test]
fn wrap_text_and_region_onto_revolved_spline_nacelle() {
    let (base_fs, face_ref, base_vol) = nacelle_model("plane:front");

    // 1. Emboss text "IndiGo" on the revolved spline nacelle.
    let mut text_fs = base_fs.clone();
    text_fs.push(feature(
        "wr_text",
        "wrap",
        "D",
        vec![
            ("source", choice("text")),
            ("text", text("IndiGo")),
            ("plane", refs(&["plane:front"])),
            ("x", expr("280 mm")),
            ("y", expr("0 mm")),
            ("size", expr("45 mm")),
            ("face", refs(&[&face_ref])),
            ("mode", choice("emboss")),
            ("depth", expr("2 mm")),
        ],
    ));
    let rg_text = regen(text_fs);
    assert_all_ok(&rg_text);
    assert_eq!(rg_text.bodies.len(), 1);
    assert!(rg_text.bodies[0].shape.is_valid().unwrap());
    let delta_text = volume(&rg_text) - base_vol;
    assert!(
        delta_text > 1_000.0 && delta_text < 40_000.0,
        "IndiGo emboss should add positive raised volume, got delta {delta_text}"
    );
    // Raised on the -Y side that plane:front looks toward.
    let bb = rg_text.bodies[0].shape.bounding_box().unwrap().unwrap();
    assert!(
        bb.min[1] < -195.5,
        "text should protrude past ~-195 mm nacelle outer skin: {bb:?}"
    );

    // 2. Wrap a closed rectangular sketch region (emboss & deboss) onto the nacelle.
    let rect = json!({
        "points": [
            {"id":"p0","x":240.0,"y":-20.0},
            {"id":"p1","x":360.0,"y":-20.0},
            {"id":"p2","x":360.0,"y":20.0},
            {"id":"p3","x":240.0,"y":20.0}
        ],
        "entities": [
            {"type":"line","id":"l0","p1":"p0","p2":"p1"},
            {"type":"line","id":"l1","p1":"p1","p2":"p2"},
            {"type":"line","id":"l2","p1":"p2","p2":"p3"},
            {"type":"line","id":"l3","p1":"p3","p2":"p0"}
        ],
        "constraints": []
    });
    let mut reg_fs = base_fs.clone();
    reg_fs.push(feature(
        "rsk",
        "sketch",
        "D",
        vec![
            ("plane", refs(&["plane:front"])),
            ("geometry", ParamValue::Json(rect)),
        ],
    ));
    let rg_sk = regen(reg_fs.clone());
    let reg_ref = format!("region:rsk:{}", rg_sk.sketches["rsk"].regions[0].id);

    let mut emb_fs = reg_fs.clone();
    emb_fs.push(feature(
        "wr_rect",
        "wrap",
        "E",
        vec![
            ("profiles", refs(&[&reg_ref])),
            ("face", refs(&[&face_ref])),
            ("mode", choice("emboss")),
            ("depth", expr("2 mm")),
        ],
    ));
    let rg_emb = regen(emb_fs);
    assert_all_ok(&rg_emb);
    assert!(rg_emb.bodies[0].shape.is_valid().unwrap());
    let emb_delta = volume(&rg_emb) - base_vol;
    // 120 × 40 mm projected onto curved surface (~4800+ mm²) × 2 mm ≈ 9600+ mm³.
    assert!(
        emb_delta > 8_500.0 && emb_delta < 12_500.0,
        "rect emboss volume delta {emb_delta}"
    );

    let mut deb_fs = reg_fs;
    deb_fs.push(feature(
        "wr_rect",
        "wrap",
        "E",
        vec![
            ("profiles", refs(&[&reg_ref])),
            ("face", refs(&[&face_ref])),
            ("mode", choice("deboss")),
            ("depth", expr("1.5 mm")),
        ],
    ));
    let rg_deb = regen(deb_fs);
    assert_all_ok(&rg_deb);
    assert!(rg_deb.bodies[0].shape.is_valid().unwrap());
    let deb_delta = base_vol - volume(&rg_deb);
    assert!(
        deb_delta > 6_000.0 && deb_delta < 10_000.0,
        "rect deboss removed volume {deb_delta}"
    );

    // 3. Wrap a closed circular sketch region (single closed periodic edge!) onto the nacelle.
    let circ = json!({
        "points": [{"id":"c","x":300.0,"y":0.0}],
        "entities": [{"type":"circle","id":"k","center":"c","r":25.0}],
        "constraints": []
    });
    let mut circ_fs = base_fs;
    circ_fs.push(feature(
        "csk",
        "sketch",
        "D",
        vec![
            ("plane", refs(&["plane:front"])),
            ("geometry", ParamValue::Json(circ)),
        ],
    ));
    let rg_csk = regen(circ_fs.clone());
    let circ_ref = format!("region:csk:{}", rg_csk.sketches["csk"].regions[0].id);
    circ_fs.push(feature(
        "wr_circ",
        "wrap",
        "E",
        vec![
            ("profiles", refs(&[&circ_ref])),
            ("face", refs(&[&face_ref])),
            ("mode", choice("emboss")),
            ("depth", expr("2 mm")),
        ],
    ));
    let rg_circ = regen(circ_fs);
    assert_all_ok(&rg_circ);
    assert!(rg_circ.bodies[0].shape.is_valid().unwrap());
    assert!(
        volume(&rg_circ) > base_vol + 3_000.0,
        "circle emboss delta {}",
        volume(&rg_circ) - base_vol
    );
}

#[test]
fn wrap_text_straddling_periodic_revolution_seam() {
    // Sketch profile on plane:top (XY plane, +Y) revolved around X places the u = 0/2π
    // seam along y = +R and u = π along y = -R; also test sketching with negative y on
    // plane:top so the seam u = 0 sits directly at y = -R, z = 0 right through "IndiGo"!
    let profile = json!({
        "points": [
            {"id":"p0","x":0.0,"y":-120.0},
            {"id":"p1","x":150.0,"y":-180.0},
            {"id":"p2","x":300.0,"y":-195.0},
            {"id":"p3","x":450.0,"y":-175.0},
            {"id":"p4","x":600.0,"y":-130.0},
            {"id":"a0","x":0.0,"y":0.0},
            {"id":"a1","x":600.0,"y":0.0}
        ],
        "entities": [
            {"type":"spline","id":"sp","points":["p0","p1","p2","p3","p4"],"interpolate":true},
            {"type":"line","id":"end1","p1":"p4","p2":"a1"},
            {"type":"line","id":"axis","p1":"a1","p2":"a0"},
            {"type":"line","id":"end0","p1":"a0","p2":"p0"}
        ],
        "constraints": []
    });
    let sk = feature(
        "nsk",
        "sketch",
        "A",
        vec![
            ("plane", refs(&["plane:top"])),
            ("geometry", ParamValue::Json(profile)),
        ],
    );
    let rg0 = regen(vec![sk.clone()]);
    let region = format!("region:nsk:{}", rg0.sketches["nsk"].regions[0].id);
    let rev = feature(
        "nrev",
        "revolve",
        "B",
        vec![
            ("profiles", refs(&[&region])),
            ("axis", refs(&["axis:x"])),
            ("operation", choice("new")),
            ("angle", expr("360 deg")),
        ],
    );
    let rg_rev = regen(vec![sk.clone(), rev.clone()]);
    assert_all_ok(&rg_rev);
    let base_vol = volume(&rg_rev);
    let b = &rg_rev.bodies[0];
    let faces = b.shape.faces().unwrap();
    let fi = faces
        .iter()
        .position(|f| f.surface == gc_occt::SurfaceType::SurfaceOfRevolution)
        .unwrap();
    let face_ref = format!("face:{}", b.faces[fi]);

    let fs = vec![
        sk,
        rev,
        feature(
            "wr_seam",
            "wrap",
            "C",
            vec![
                ("source", choice("text")),
                ("text", text("IndiGo")),
                ("plane", refs(&["plane:front"])),
                ("x", expr("300 mm")),
                ("y", expr("0 mm")),
                ("size", expr("40 mm")),
                ("face", refs(&[&face_ref])),
                ("mode", choice("emboss")),
                ("depth", expr("2 mm")),
            ],
        ),
    ];
    let rg = regen(fs);
    assert_all_ok(&rg);
    assert!(rg.bodies[0].shape.is_valid().unwrap());
    let delta = volume(&rg) - base_vol;
    assert!(
        delta > 800.0 && delta < 35_000.0,
        "seam-straddling text emboss delta {delta}"
    );
}

#[test]
fn wrap_text_onto_bspline_loft_surface() {
    // Doubly-curved B-spline surface from a loft between two different spline-topped sections.
    let section = |id: &str, order: &str, plane: &str, y_mid: f64, y_end: f64| {
        feature(
            id,
            "sketch",
            order,
            vec![
                ("plane", refs(&[plane])),
                (
                    "geometry",
                    ParamValue::Json(json!({
                        "points": [
                            {"id":"p0","x":-60.0,"y":0.0},
                            {"id":"p1","x":60.0,"y":0.0},
                            {"id":"p2","x":60.0,"y":y_end},
                            {"id":"p3","x":0.0,"y":y_mid},
                            {"id":"p4","x":-60.0,"y":y_end}
                        ],
                        "entities": [
                            {"type":"line","id":"bot","p1":"p0","p2":"p1"},
                            {"type":"line","id":"r","p1":"p1","p2":"p2"},
                            {"type":"spline","id":"top","points":["p2","p3","p4"],"interpolate":true},
                            {"type":"line","id":"l","p1":"p4","p2":"p0"}
                        ],
                        "constraints": []
                    })),
                ),
            ],
        )
    };
    let s1 = section("s1", "A", "plane:front", 45.0, 30.0);
    let pl2 = feature(
        "pl2",
        "plane",
        "B",
        vec![
            ("method", choice("offset")),
            ("reference", refs(&["plane:front"])),
            ("offset", expr("80 mm")),
        ],
    );
    let s2 = section("s2", "C", "feature:pl2", 35.0, 22.0);
    let rg_sk = regen(vec![s1.clone(), pl2.clone(), s2.clone()]);
    let r1 = format!("region:s1:{}", rg_sk.sketches["s1"].regions[0].id);
    let r2 = format!("region:s2:{}", rg_sk.sketches["s2"].regions[0].id);
    let loft = feature(
        "lf",
        "loft",
        "D",
        vec![
            ("profiles", refs(&[&r1, &r2])),
            ("operation", choice("new")),
        ],
    );
    let rg_loft = regen(vec![s1.clone(), pl2.clone(), s2.clone(), loft.clone()]);
    assert_all_ok(&rg_loft);
    let base_vol = volume(&rg_loft);
    let b = &rg_loft.bodies[0];
    let faces = b.shape.faces().unwrap();
    let (fi, _) = faces
        .iter()
        .enumerate()
        .filter(|(_, f)| f.surface == gc_occt::SurfaceType::BSpline)
        .max_by(|(_, a), (_, b)| a.centroid[2].total_cmp(&b.centroid[2]))
        .expect("loft must have a B-spline curved top face");
    let face_ref = format!("face:{}", b.faces[fi]);

    let fs = vec![
        s1,
        pl2,
        s2,
        loft,
        feature(
            "wr_bs",
            "wrap",
            "E",
            vec![
                ("source", choice("text")),
                ("text", text("GC")),
                ("plane", refs(&["plane:top"])),
                ("x", expr("0 mm")),
                ("y", expr("-40 mm")),
                ("size", expr("18 mm")),
                ("face", refs(&[&face_ref])),
                ("mode", choice("emboss")),
                ("depth", expr("1.5 mm")),
            ],
        ),
    ];
    let rg = regen(fs);
    assert_all_ok(&rg);
    assert!(rg.bodies[0].shape.is_valid().unwrap());
    let delta = volume(&rg) - base_vol;
    assert!(
        delta > 100.0 && delta < 3_000.0,
        "B-spline surface text emboss delta {delta}"
    );
}

// =========================================================================
// Gap G1: Modeled threads honored in 2D drawing views
// =========================================================================

fn shaft_with_thread(rep: &str, body_override: Option<&str>) -> Document {
    let circle = json!({
        "points": [{"id":"o","x":0,"y":0}],
        "entities": [{"type":"circle","id":"c1","center":"o","r":5}],
        "constraints": [{"type":"fix","p":"o","x":0,"y":0}]
    });
    let fs = vec![
        feature(
            "sk",
            "sketch",
            "A",
            vec![
                ("plane", refs(&["plane:top"])),
                ("geometry", ParamValue::Json(circle)),
            ],
        ),
        feature(
            "ex",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk:c1"])),
                ("depth", expr("24 mm")),
            ],
        ),
        feature(
            "th",
            "thread",
            "C",
            vec![
                ("face", refs(&["face:ex.side.c1"])),
                ("designation", text("M10x1.5")),
                ("length", expr("14 mm")),
                ("representation", choice(rep)),
            ],
        ),
    ];
    let parts = body_override.map(|r| json!({ "ex": { "thread_representation": r } }));
    doc_ps(fs, parts)
}

#[test]
fn modeled_thread_projects_helical_geometry_in_drawing_views() {
    let src = json!({"document":"d","tab":"t"});
    let drawing: gc_drawing::Drawing = serde_json::from_value(json!({
        "sheets": [{
            "id": "s1", "name": "Sheet 1", "size": "a3",
            "views": [
                {"id":"front","position":[100,150],"scale":2,
                 "kind":{"type":"base","source":src,"orientation":"front"}}
            ]
        }]
    }))
    .unwrap();

    // Modeled thread: HLR projects the actual helical teeth and suppresses cosmetic dashed lines.
    let d_mod = shaft_with_thread("modeled", None);
    let g_mod = sheet_geometry(&d_mod, &drawing, "s1").unwrap();
    let v_mod = &g_mod["front"];
    assert!(
        v_mod.threads.is_empty(),
        "modeled thread should not spam cosmetic overlay lines on top of real helical edges: {:?}",
        v_mod.threads
    );
    let mod_curves = v_mod.visible.len() + v_mod.outlines.len();

    // Cosmetic thread: stays a fast smooth cylinder with 2 cosmetic thin lines.
    let d_cos = shaft_with_thread("cosmetic", None);
    let g_cos = sheet_geometry(&d_cos, &drawing, "s1").unwrap();
    let v_cos = &g_cos["front"];
    assert_eq!(
        v_cos.threads.len(),
        2,
        "cosmetic thread still draws 2 thin side lines"
    );
    let cos_curves = v_cos.visible.len() + v_cos.outlines.len();

    assert!(
        mod_curves > cos_curves + 20,
        "modeled thread drawing should contain many helical tooth curves ({mod_curves}) vs smooth cylinder ({cos_curves})"
    );

    // Check that projected silhouette points in the threaded region actually dip below the major radius (5.0 mm).
    let has_root_dip = v_mod
        .visible
        .iter()
        .chain(&v_mod.outlines)
        .flatten()
        .any(|p| p[0].abs() > 3.9 && p[0].abs() < 4.5 && p[1] < 0.0);
    assert!(
        has_root_dip,
        "expected projected helical thread root points between R=3.9 and R=4.5 mm"
    );

    // Per-part override `thread_representation: "modeled"` also produces modeled geometry in drawings.
    let d_ovr = shaft_with_thread("cosmetic", Some("modeled"));
    let g_ovr = sheet_geometry(&d_ovr, &drawing, "s1").unwrap();
    let v_ovr = &g_ovr["front"];
    assert!(v_ovr.threads.is_empty());
    assert!(
        v_ovr.visible.len() + v_ovr.outlines.len() > cos_curves + 20,
        "per-part modeled override should render real helical threads in drawing views"
    );
}

// =========================================================================
// Gap G10: Assembly instance opacity in shaded drawing views
// =========================================================================

fn rect_sketch(id: &str, order: &str, plane: &str, x0: f64, y0: f64, x1: f64, y1: f64) -> Feature {
    feature(
        id,
        "sketch",
        order,
        vec![
            ("plane", refs(&[plane])),
            (
                "geometry",
                ParamValue::Json(json!({
                    "points": [
                        {"id":"a","x":x0,"y":y0},{"id":"b","x":x1,"y":y0},
                        {"id":"c","x":x1,"y":y1},{"id":"d","x":x0,"y":y1}
                    ],
                    "entities": [
                        {"type":"line","id":"l1","p1":"a","p2":"b"},
                        {"type":"line","id":"l2","p1":"b","p2":"c"},
                        {"type":"line","id":"l3","p1":"c","p2":"d"},
                        {"type":"line","id":"l4","p1":"d","p2":"a"}
                    ],
                    "constraints": []
                })),
            ),
        ],
    )
}

fn assembly_with_outer_opacity(outer_opacity: Option<f64>) -> Document {
    // Two parts in Component `t`:
    // - `outer`: 60 × 40 × 40 mm box centred on origin (green), sits in front at y = -20..+20
    // - `inner`: 24 × 16 × 16 mm box centred on origin (blue), sits inside/behind outer's front wall
    let fs = vec![
        rect_sketch("sk_out", "A", "plane:front", -30.0, -20.0, 30.0, 20.0),
        feature(
            "outer",
            "extrude",
            "B",
            vec![
                ("profiles", refs(&["region:sk_out:l1+l2+l3+l4"])),
                ("operation", choice("new")),
                ("end", choice("symmetric")),
                ("depth", expr("40 mm")),
            ],
        ),
        rect_sketch("sk_in", "C", "plane:front", -12.0, -8.0, 12.0, 8.0),
        feature(
            "inner",
            "extrude",
            "D",
            vec![
                ("profiles", refs(&["region:sk_in:l1+l2+l3+l4"])),
                ("operation", choice("new")),
                ("end", choice("symmetric")),
                ("depth", expr("16 mm")),
            ],
        ),
    ];
    let parts = json!({
        "outer": { "color": [0.1, 0.85, 0.2] },
        "inner": { "color": [0.1, 0.2, 0.95] }
    });
    let mut d = doc_ps(fs, Some(parts));
    let id_mat = json!([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    let mut inst_out = json!({
        "id": "i_outer",
        "name": "Housing",
        "kind": "part",
        "source": {"document": "d", "tab": "t", "part": "outer"},
        "transform": id_mat,
        "fixed": true,
        "suppressed": false,
        "hidden": false
    });
    if let Some(op) = outer_opacity {
        inst_out["appearance"] = json!({ "opacity": op });
    }
    let inst_in = json!({
        "id": "i_inner",
        "name": "GearCore",
        "kind": "part",
        "source": {"document": "d", "tab": "t", "part": "inner"},
        "transform": id_mat,
        "fixed": true,
        "suppressed": false,
        "hidden": false
    });
    let mut asm = DataTab::default();
    asm.collections.insert(
        "instances".into(),
        [("i_outer".into(), inst_out), ("i_inner".into(), inst_in)]
            .into_iter()
            .collect(),
    );
    d.tabs.insert(
        "a".into(),
        Tab {
            id: "a".into(),
            name: "Asm".into(),
            order: "W".into(),
            kind: TabKind::Assembly(asm),
        },
    );
    d
}

#[test]
fn assembly_instance_opacity_blends_inner_part_through_translucent_housing() {
    let drawing: gc_drawing::Drawing = serde_json::from_value(json!({
        "sheets": [{
            "id": "s1", "name": "Sheet 1", "size": "a3",
            "views": [{
                "id": "v", "position": [200, 150], "scale": 2, "shaded": true,
                "kind": {"type": "base", "source": {"document": "d", "tab": "a"}, "orientation": "front"}
            }]
        }]
    }))
    .unwrap();

    // 1. Opaque green outer housing hides the blue inner core.
    let g_opaque = sheet_geometry(&assembly_with_outer_opacity(Some(1.0)), &drawing, "s1").unwrap();
    let img_opaque = g_opaque["v"].shade.as_ref().expect("opaque shaded image");
    let (wo, ho, px_opaque) = decode_rgb_png(&img_opaque.png);
    let c_opaque = px_opaque[(ho / 2) * wo + (wo / 2)];
    assert!(
        c_opaque[1] > c_opaque[2] + 50,
        "opaque green housing should hide blue core at center, got RGB {c_opaque:?}"
    );

    // 2. Translucent (25% opaque) green outer housing reveals the opaque blue inner core!
    let g_trans = sheet_geometry(&assembly_with_outer_opacity(Some(0.25)), &drawing, "s1").unwrap();
    let img_trans = g_trans["v"]
        .shade
        .as_ref()
        .expect("translucent shaded image");
    let (wt, ht, px_trans) = decode_rgb_png(&img_trans.png);
    let c_center = px_trans[(ht / 2) * wt + (wt / 2)];
    // Margin pixel (outside the inner core, inside the translucent green housing): x = 15% of width.
    let c_margin = px_trans[(ht / 2) * wt + (wt / 7)];
    assert!(
        c_center[2] > c_center[1] && c_center[2] > c_center[0] + 40,
        "center pixel should clearly show blue inner core through 25% green housing, got RGB {c_center:?}"
    );
    assert!(
        c_center[1] > 40,
        "center pixel should also carry blended green tint from 25% housing, got RGB {c_center:?}"
    );
    assert!(
        c_margin[1] > c_margin[2] + 15 && c_margin[1] > c_margin[0] + 15,
        "outer margin pixel should show translucent green over white background, got RGB {c_margin:?}"
    );

    // 3. Hidden outer housing (`opacity: 0.0`) is skipped in shading so only the blue core renders.
    let g_hidden = sheet_geometry(&assembly_with_outer_opacity(Some(0.0)), &drawing, "s1").unwrap();
    let img_hidden = g_hidden["v"]
        .shade
        .as_ref()
        .expect("shaded image with hidden outer housing");
    let (wh, hh, px_hidden) = decode_rgb_png(&img_hidden.png);
    let c_hidden = px_hidden[(hh / 2) * wh + (wh / 2)];
    assert!(
        c_hidden[2] > c_hidden[1] + 60,
        "with opacity 0 outer housing, center should be pure blue core, got RGB {c_hidden:?}"
    );
    assert!(
        c_center[1] > c_hidden[1] + 15,
        "translucent 25% housing ({c_center:?}) should add green compared to opacity-0 ({c_hidden:?})"
    );
}

// =========================================================================
// Gaps G7 & G15: Shaded section views + high-poly shading budget
// =========================================================================

#[test]
fn shaded_section_view_renders_cut_solid_with_bright_caps_and_hatch() {
    // 60 × 40 × 30 mm dark-blue block with a Ø16 through hole.
    let sk = feature(
        "sk",
        "sketch",
        "A",
        vec![
            ("plane", refs(&["plane:top"])),
            (
                "geometry",
                ParamValue::Json(json!({
                    "points": [
                        {"id":"a","x":-30,"y":-20},{"id":"b","x":30,"y":-20},
                        {"id":"c","x":30,"y":20},{"id":"d","x":-30,"y":20},
                        {"id":"o","x":0,"y":0}
                    ],
                    "entities": [
                        {"type":"line","id":"l1","p1":"a","p2":"b"},
                        {"type":"line","id":"l2","p1":"b","p2":"c"},
                        {"type":"line","id":"l3","p1":"c","p2":"d"},
                        {"type":"line","id":"l4","p1":"d","p2":"a"},
                        {"type":"circle","id":"c1","center":"o","r":8}
                    ],
                    "constraints": []
                })),
            ),
        ],
    );
    let ex = feature(
        "ex",
        "extrude",
        "B",
        vec![
            ("profiles", refs(&["region:sk:l1+l2+l3+l4-c1"])),
            ("depth", expr("30 mm")),
        ],
    );
    let d = doc_ps(
        vec![sk, ex],
        Some(json!({ "ex": { "color": [0.15, 0.25, 0.55] } })),
    );
    let src = json!({"document":"d","tab":"t"});
    let drawing: gc_drawing::Drawing = serde_json::from_value(json!({
        "sheets": [{
            "id": "s1", "name": "Sheet 1", "size": "a3",
            "views": [
                {"id":"top","position":[100,150],"scale":2,
                 "kind":{"type":"base","source":src,"orientation":"top"}},
                {"id":"sec","position":[260,150],"scale":2,"shaded":true,
                 "kind":{"type":"section","parent":"top","line":[[-35,0],[35,0]],"label":"A"}}
            ]
        }]
    }))
    .unwrap();
    let g = sheet_geometry(&d, &drawing, "s1").unwrap();
    let sec = &g["sec"];
    assert!(!sec.hatch.is_empty(), "section view must still be hatched");
    let img = sec
        .shade
        .as_ref()
        .expect("section view with shaded=true must carry a shaded image");
    assert!(img.png.len() > 500);
    // The shaded image bounds align with the section view's visible outline.
    let (mut vx0, mut vy0, mut vx1, mut vy1) = (
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    );
    for p in sec.visible.iter().chain(&sec.outlines).flatten() {
        vx0 = vx0.min(p[0]);
        vy0 = vy0.min(p[1]);
        vx1 = vx1.max(p[0]);
        vy1 = vy1.max(p[1]);
    }
    assert!(
        img.min[0] <= vx0 + 1e-3
            && img.max[0] >= vx1 - 1e-3
            && img.min[1] <= vy0 + 1e-3
            && img.max[1] >= vy1 - 1e-3,
        "shade bounds {img:?} must cover section extent ({vx0},{vy0})..({vx1},{vy1})"
    );
    // Cut cap pixels (left solid wall, x ≈ 20% of width) should be brightened (> 120 luminance)
    // so black hatch lines remain crisp on top, while the recessed hole bore at center is darker.
    let (w, h, px) = decode_rgb_png(&img.png);
    let cap_px = px[(h / 2) * w + (w / 5)];
    let bore_px = px[(h / 2) * w + (w / 2)];
    let lum = |c: [u8; 3]| 0.299 * c[0] as f64 + 0.587 * c[1] as f64 + 0.114 * c[2] as f64;
    assert!(
        lum(cap_px) > 130.0 && lum(cap_px) > lum(bore_px) + 15.0,
        "cut cap ({cap_px:?}) should be brighter than recessed bore ({bore_px:?}) for crisp hatch"
    );

    // Multi-body assembly shaded section view also works and respects colors/opacities.
    let d_asm = assembly_with_outer_opacity(Some(0.3));
    let asm_dw: gc_drawing::Drawing = serde_json::from_value(json!({
        "sheets": [{
            "id": "s1", "name": "Sheet 1", "size": "a3",
            "views": [
                {"id":"top","position":[100,150],"scale":2,
                 "kind":{"type":"base","source":{"document":"d","tab":"a"},"orientation":"top"}},
                {"id":"sec","position":[260,150],"scale":2,"shaded":true,
                 "kind":{"type":"section","parent":"top","line":[[-35,0],[35,0]],"label":"A"}}
            ]
        }]
    }))
    .unwrap();
    let g_asm = sheet_geometry(&d_asm, &asm_dw, "s1").unwrap();
    assert!(
        g_asm["sec"].shade.is_some(),
        "assembly shaded section must succeed"
    );
    assert!(!g_asm["sec"].hatch.is_empty());
}

#[test]
fn high_poly_24_blade_rotor_shades_within_budget() {
    // 570 mm diameter hub + 24 curved-profile blades around Z (complex multi-face rotor).
    let hub_sk = feature(
        "hsk",
        "sketch",
        "A",
        vec![
            ("plane", refs(&["plane:top"])),
            (
                "geometry",
                ParamValue::Json(json!({
                    "points": [{"id":"o","x":0,"y":0}],
                    "entities": [
                        {"type":"circle","id":"c_out","center":"o","r":120},
                        {"type":"circle","id":"c_in","center":"o","r":45}
                    ],
                    "constraints": []
                })),
            ),
        ],
    );
    let hub = feature(
        "hub",
        "extrude",
        "B",
        vec![
            ("profiles", refs(&["region:hsk:c_out-c_in"])),
            ("operation", choice("new")),
            ("depth", expr("80 mm")),
        ],
    );
    // A curved airfoil-like spline blade extending radially from R=110 to R=285 mm (570 mm OD).
    let blade_sk = feature(
        "bsk",
        "sketch",
        "C",
        vec![
            ("plane", refs(&["plane:top"])),
            (
                "geometry",
                ParamValue::Json(json!({
                    "points": [
                        {"id":"p0","x":110.0,"y":-6.0},
                        {"id":"p1","x":170.0,"y":4.0},
                        {"id":"p2","x":230.0,"y":8.0},
                        {"id":"p3","x":285.0,"y":1.0},
                        {"id":"p4","x":285.0,"y":-5.0},
                        {"id":"p5","x":230.0,"y":-2.0},
                        {"id":"p6","x":170.0,"y":-6.0},
                        {"id":"p7","x":110.0,"y":-12.0}
                    ],
                    "entities": [
                        {"type":"spline","id":"top_s","points":["p0","p1","p2","p3"],"interpolate":true},
                        {"type":"line","id":"tip","p1":"p3","p2":"p4"},
                        {"type":"spline","id":"bot_s","points":["p4","p5","p6","p7"],"interpolate":true},
                        {"type":"line","id":"root","p1":"p7","p2":"p0"}
                    ],
                    "constraints": []
                })),
            ),
        ],
    );
    let rg_b = regen(vec![hub_sk.clone(), hub.clone(), blade_sk.clone()]);
    let blade_reg = format!("region:bsk:{}", rg_b.sketches["bsk"].regions[0].id);
    let blade = feature(
        "blade",
        "extrude",
        "D",
        vec![
            ("profiles", refs(&[&blade_reg])),
            ("operation", choice("add")),
            ("depth", expr("65 mm")),
        ],
    );
    let pat = feature(
        "blades24",
        "circular_pattern",
        "E",
        vec![
            ("targets", refs(&["feature:blade"])),
            ("axis", refs(&["axis:z"])),
            ("count", expr("24")),
            ("angle", expr("360 deg")),
        ],
    );
    let d = doc_ps(
        vec![hub_sk, hub, blade_sk, blade, pat],
        Some(json!({ "hub": { "material": "Titanium Ti-6Al-4V" } })),
    );
    let rg = regenerate(&d, "t", None).unwrap();
    assert_all_ok(&rg);
    // Pre-populate a fine 0.2 mm triangulation on the shape to simulate a heavy kept mesh,
    // verifying shade::render_bodies still shades cleanly without rejecting as "too large to shade".
    let _ = rg.bodies[0].shape.mesh(0.2, 0.15);

    let frame = gc_drawing::ViewFrame::new([1.0, 1.0, -1.0], [0.0, 0.0, 1.0]);
    let bb = rg.bodies[0].shape.bounding_box().unwrap().unwrap();
    let centre = [
        0.5 * (bb.min[0] + bb.max[0]),
        0.5 * (bb.min[1] + bb.max[1]),
        0.5 * (bb.min[2] + bb.max[2]),
    ];
    let diag = ((bb.max[0] - bb.min[0]).powi(2)
        + (bb.max[1] - bb.min[1]).powi(2)
        + (bb.max[2] - bb.min[2]).powi(2))
    .sqrt();
    let shade = gc_features::shade::render_bodies(
        &[gc_features::shade::ShadeBody {
            shape: &rg.bodies[0].shape,
            color: [0xb8, 0xb1, 0xa8],
            opacity: 1.0,
        }],
        &frame,
        centre,
        diag,
        &gc_features::shade::ShadeOptions::default(),
    );
    assert!(
        shade.is_some(),
        "24-blade 570 mm rotor must shade cleanly within budget"
    );
    assert!(shade.unwrap().png.len() > 2000);
}
