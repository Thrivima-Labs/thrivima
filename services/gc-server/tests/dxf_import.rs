//! DXF import as sketches end to end: upload, the report, the planned op,
//! applying it (one undo step), the rebuild, and the refusals (DWG, block
//! references, binary DXF) as 400s with their messages.

mod common;

use common::*;
use gc_server::geometry::OcctGeometry;
use gc_server::Config;
use reqwest::StatusCode;
use serde_json::{json, Value};
use std::sync::Arc;

async fn start() -> TestServer {
    let dir = tempfile::tempdir().expect("tempdir");
    let config = Config::for_tests(dir.path().join("test.db"));
    let server = gc_server::start_with(config, Arc::new(OcctGeometry::new()))
        .await
        .expect("server starts");
    TestServer {
        url: server.url(),
        server,
        dir,
    }
}

async fn upload(c: &Client, doc: &str, name: &str, data: Vec<u8>) -> String {
    let r = c
        .http
        .post(format!("{}/api/documents/{doc}/blobs", c.base))
        .header("x-filename", name)
        .body(data)
        .send()
        .await
        .unwrap();
    assert!(r.status().is_success());
    let v: Value = r.json().await.unwrap();
    v["hash"].as_str().unwrap().to_string()
}

fn groups(pairs: &[(i32, &str)]) -> String {
    pairs
        .iter()
        .map(|(c, v)| format!("{c:>3}\r\n{v}\r\n"))
        .collect()
}

/// An inch drawing on two layers: a closed 4 × 2 in outline with one
/// rounded end (LWPOLYLINE with a bulge), and a 0.5 in hole; plus a note.
fn panel_dxf() -> Vec<u8> {
    let mut s = groups(&[
        (0, "SECTION"),
        (2, "HEADER"),
        (9, "$ACADVER"),
        (1, "AC1027"),
        (9, "$INSUNITS"),
        (70, "1"),
        (0, "ENDSEC"),
        (0, "SECTION"),
        (2, "ENTITIES"),
    ]);
    s += &groups(&[
        (0, "LWPOLYLINE"),
        (8, "OUTLINE"),
        (90, "4"),
        (70, "1"),
        (10, "0"),
        (20, "0"),
        (10, "3"),
        (20, "0"),
        (42, "1"),
        (10, "3"),
        (20, "2"),
        (10, "0"),
        (20, "2"),
    ]);
    s += &groups(&[
        (0, "CIRCLE"),
        (8, "HOLES"),
        (10, "1"),
        (20, "1"),
        (40, "0.25"),
    ]);
    s += &groups(&[
        (0, "TEXT"),
        (8, "NOTES"),
        (10, "0"),
        (20, "3"),
        (40, "0.2"),
        (1, "PANEL A"),
    ]);
    s += &groups(&[(0, "ENDSEC"), (0, "EOF")]);
    s.into_bytes()
}

#[tokio::test]
async fn dxf_import_report_plan_apply_and_refusals() {
    let s = start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let v = s.register("Vic", "vic@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    a.share(&doc, "vic@example.com", "viewer").await;
    let tab = tab_of(&a.head(&doc, "main").await["doc"], "part_studio");

    let hash = upload(&a, &doc, "Panel%20A.dxf", panel_dxf()).await;
    let url = format!("/api/documents/{doc}/blobs/{hash}/dxf");

    // The report alone.
    let r = a.ok_post(&url, json!({})).await;
    assert_eq!(r["file_name"], "Panel A.dxf");
    assert_eq!(r["unit"], "in");
    assert_eq!(r["unit_source"], "file");
    assert_eq!(r["scale_to_mm"], 25.4);
    assert_eq!(r["counts"], json!({ "CIRCLE": 1, "LWPOLYLINE": 1 }));
    assert_eq!(r["skipped"], json!({ "TEXT": 1 }));
    assert_eq!(r["mode"], "per_layer");
    assert_eq!(r["plane"], "plane:top");
    // 0..4 in by −0.25..2 in, the rounded end reaching x = 3 + 1 in.
    let bb = &r["bbox"];
    assert!(
        (bb["max"][0].as_f64().unwrap() - 101.6).abs() < 1e-9
            && (bb["max"][1].as_f64().unwrap() - 50.8).abs() < 1e-9,
        "{bb}"
    );
    assert!(bb["min"][0].as_f64().unwrap().abs() < 1e-9);
    let layers = r["layers"].as_array().unwrap();
    assert_eq!(
        layers
            .iter()
            .map(|l| l["name"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["OUTLINE", "HOLES"]
    );
    assert_eq!(layers[0]["entities"], 4);
    assert_eq!(layers[0]["open_ends"], 0);
    assert_eq!(layers[1]["geometry"]["entities"][0]["type"], "circle");
    assert!((layers[1]["geometry"]["entities"][0]["r"].as_f64().unwrap() - 6.35).abs() < 1e-12);
    assert!(r.get("plan").is_none());

    // Without geometry; and a viewer may read the report but not plan.
    let r = v.ok_post(&url, json!({ "geometry": false })).await;
    assert!(r["layers"][0].get("geometry").is_none());
    let (st, _) = v.post(&url, json!({ "tab": tab })).await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // Bad arguments.
    let (st, e) = a.post(&url, json!({ "plane": "sideways" })).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{e}");
    let (st, _) = a.post(&url, json!({ "units": "furlong" })).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let (st, _) = a.post(&url, json!({ "tab": "nope" })).await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // Chosen layers only: the report still lists every layer, the plan carries the chosen ones.
    let r = a
        .ok_post(&url, json!({ "tab": tab, "only_layers": ["HOLES"] }))
        .await;
    assert_eq!(r["layers"].as_array().unwrap().len(), 2);
    assert_eq!(r["only_layers"], json!(["HOLES"]));
    let names: Vec<&str> = r["plan"]["sketches"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["Panel A · HOLES"]);
    let r = a
        .ok_post(
            &url,
            json!({ "tab": tab, "layers": "single", "only_layers": ["OUTLINE"] }),
        )
        .await;
    assert_eq!(r["plan"]["sketches"].as_array().unwrap().len(), 1);
    let (st, e) = a.post(&url, json!({ "only_layers": ["NOTES"] })).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(e.to_string().contains("OUTLINE, HOLES"), "{e}");
    let (st, _) = a.post(&url, json!({ "only_layers": [] })).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // The plan, applied: two sketches in a folder named after the file, one change.
    let r = a
        .ok_post(&url, json!({ "tab": tab, "plane": "front" }))
        .await;
    let plan = &r["plan"];
    assert_eq!(plan["plane"], "plane:front");
    assert_eq!(plan["folder"]["name"], "Panel A");
    let names: Vec<&str> = plan["sketches"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["Panel A · OUTLINE", "Panel A · HOLES"]);
    let seq0 = plan["base_seq"].as_u64().unwrap();
    let seq = a.op(&doc, "main", plan["op"].clone()).await;
    assert_eq!(seq, seq0 + 1);
    let head = a.head(&doc, "main").await;
    let feats = &head["doc"]["tabs"][&tab]["kind"]["features"];
    let ids: Vec<String> = plan["sketches"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["id"].as_str().unwrap().to_string())
        .collect();
    for id in &ids {
        assert_eq!(feats[id]["kind"], "sketch");
        assert_eq!(feats[id]["params"]["plane"]["v"], json!(["plane:front"]));
    }
    let folders = &head["doc"]["tabs"][&tab]["kind"]["collections"]["feature_folders"];
    assert_eq!(
        folders.as_object().unwrap().values().next().unwrap()["members"],
        json!(ids)
    );

    // The sketches rebuild.
    let rg = a
        .ok_post(
            &format!("/api/documents/{doc}/branches/main/regenerate"),
            json!({ "tab_id": tab }),
        )
        .await;
    for id in &ids {
        assert_eq!(rg["features"][id]["status"], "ok", "{}", rg["features"]);
    }

    // Single mode: one sketch named after the file, no folder.
    let r = a
        .ok_post(&url, json!({ "tab": tab, "layers": "single" }))
        .await;
    assert_eq!(r["plan"]["sketches"].as_array().unwrap().len(), 1);
    assert_eq!(r["plan"]["sketches"][0]["name"], "Panel A");
    assert!(r["plan"]["folder"].is_null());

    // Refusals.
    let mut dwg = b"AC1032".to_vec();
    dwg.extend([0u8, 0, 0, 0, 0, 3, 0x1f, 0x8b, 0, 0]);
    let h = upload(&a, &doc, "bracket.dwg", dwg).await;
    let (st, e) = a
        .post(&format!("/api/documents/{doc}/blobs/{h}/dxf"), json!({}))
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(
        e.to_string()
            .contains("bracket.dwg is a DWG drawing (AC1032, AutoCAD 2018 format)"),
        "{e}"
    );

    let mut blocks = groups(&[
        (0, "SECTION"),
        (2, "ENTITIES"),
        (0, "LINE"),
        (10, "0"),
        (20, "0"),
        (11, "1"),
        (21, "0"),
    ]);
    for _ in 0..12 {
        blocks += &groups(&[(0, "INSERT"), (2, "BOLT"), (10, "0"), (20, "0")]);
    }
    blocks += &groups(&[(0, "ENDSEC"), (0, "EOF")]);
    let h = upload(&a, &doc, "drawing.dxf", blocks.into_bytes()).await;
    let (st, e) = a
        .post(&format!("/api/documents/{doc}/blobs/{h}/dxf"), json!({}))
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(e.to_string().contains("drawing.dxf places 12 block references (INSERT of BOLT); explode the blocks in your CAD tool and export again"), "{e}");

    let h = upload(
        &a,
        &doc,
        "bin.dxf",
        b"AutoCAD Binary DXF\r\n\x1a\x00\x00\x01".to_vec(),
    )
    .await;
    let (st, e) = a
        .post(&format!("/api/documents/{doc}/blobs/{h}/dxf"), json!({}))
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(e.to_string().contains("bin.dxf is a binary DXF"), "{e}");

    let (st, _) = a
        .post(
            &format!("/api/documents/{doc}/blobs/{}/dxf", "0".repeat(64)),
            json!({}),
        )
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND);
}
