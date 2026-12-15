//! Electronics end to end on the real kernel: import a board (outline DXF +
//! sidecar, and a STEP file), generate the enclosure, apertures, checks and
//! the panel DXF, and the pinned source that moves.

mod common;

use common::*;
use gc_electronics::dxf::DxfWriter;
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
    assert!(r.status().is_success(), "{}", r.status());
    r.json::<Value>().await.unwrap()["hash"]
        .as_str()
        .unwrap()
        .to_string()
}

fn outline_dxf(w: f64, h: f64) -> Vec<u8> {
    let mut d = DxfWriter::new();
    d.polygon("0", &[[0.0, 0.0], [w, 0.0], [w, h], [0.0, h]]);
    for (x, y) in [
        (3.5, 3.5),
        (w - 3.5, 3.5),
        (3.5, h - 3.5),
        (w - 3.5, h - 3.5),
    ] {
        d.circle("0", [x, y], 1.6);
    }
    d.finish(&[("0", 7)]).into_bytes()
}

fn sidecar() -> Value {
    serde_json::from_str(include_str!(
        "../../../crates/gc-electronics/tests/synthetic-board.json"
    ))
    .unwrap()
}

async fn el(c: &Client, doc: &str, body: Value) -> (StatusCode, Value) {
    c.post(
        &format!("/api/documents/{doc}/branches/main/electronics"),
        body,
    )
    .await
}

#[tokio::test]
async fn a_board_becomes_an_assembly_instance_and_an_enclosure_around_it() {
    let s = start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    let dxf = upload(&a, &doc, "synthetic.dxf", outline_dxf(60.0, 40.0)).await;

    // The sidecar without outline or holes: both come from the DXF.
    let mut sc = sidecar();
    sc.as_object_mut().unwrap().remove("outline");
    sc.as_object_mut().unwrap().remove("mounting_holes");

    // A dry run saves nothing.
    let (st, r) = el(&a, &doc, json!({ "action": "import_board", "outline": { "hash": dxf }, "sidecar": sc, "dry_run": true })).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    assert_eq!(r["applied"], false);
    assert_eq!(r["mounting_holes"], 4, "{r}");
    assert_eq!(
        a.head(&doc, "main").await["doc"]["tabs"]
            .as_object()
            .unwrap()
            .keys()
            .filter(|k| k.starts_with("brd_"))
            .count(),
        0
    );

    // Mounted on a face: standing on a wall at x = 100.
    let (st, r) = el(&a, &doc, json!({ "action": "import_board", "outline": { "hash": dxf }, "sidecar": sc, "mount": { "origin": [100, 10, 5], "normal": [1, 0, 0], "offset": 2 } })).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    assert_eq!(r["applied"], true);
    let board = r["board"].as_str().unwrap().to_string();
    assert_eq!(r["instances"].as_array().unwrap().len(), 1);
    let head = a.head(&doc, "main").await;
    let asm = tab_of(&head["doc"], "assembly");
    let inst = &head["doc"]["tabs"][&asm]["kind"]["collections"]["instances"]
        [&r["instances"][0].as_str().unwrap()];
    assert_eq!(inst["transform"][3], 102.0, "{inst}");
    assert_eq!(inst["transform"][2], 1.0, "{inst}");

    // The board lists as current.
    let (_, l) = el(&a, &doc, json!({ "action": "boards" })).await;
    assert_eq!(l["boards"][0]["source_moved"], false, "{l}");
    assert_eq!(l["boards"][0]["connectors"], 4);

    // Apertures, read-only.
    let (st, ap) = el(&a, &doc, json!({ "action": "list_apertures" })).await;
    assert_eq!(st, StatusCode::OK, "{ap}");
    assert_eq!(ap["cut"], 4);
    let walls: Vec<(&str, &str)> = ap["apertures"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| (x["id"].as_str().unwrap(), x["edge"].as_str().unwrap()))
        .collect();
    assert_eq!(
        walls,
        [
            ("usb", "west"),
            ("rj45", "east"),
            ("dc", "south"),
            ("led", "north")
        ]
    );

    // Dry run, then for real: two parts, every connector cut.
    let (st, g) = el(&a, &doc, json!({ "action": "generate_enclosure", "board": board, "dry_run": true, "params": { "wall": 2.5 } })).await;
    assert_eq!(st, StatusCode::OK, "{g}");
    assert_eq!(
        (
            g["applied"].as_bool(),
            g["parts"].as_u64(),
            g["apertures_cut"].as_u64()
        ),
        (Some(false), Some(2), Some(4))
    );
    let (st, g) = el(&a, &doc, json!({ "action": "generate_enclosure", "board": board, "params": { "wall": 2.5, "vents": { "count": 3 } } })).await;
    assert_eq!(st, StatusCode::OK, "{g}");
    assert_eq!(g["applied"], true);
    assert!(g["features"]
        .as_array()
        .unwrap()
        .iter()
        .all(|f| ["plane", "sketch", "extrude"].contains(&f["kind"].as_str().unwrap())));
    assert!(
        g["report"]["blocked"].as_array().unwrap().is_empty()
            && g["report"]["outside"].as_array().unwrap().is_empty()
    );
    let head = a.head(&doc, "main").await;
    let insts = &head["doc"]["tabs"][&asm]["kind"]["collections"]["instances"];
    assert_eq!(insts.as_object().unwrap().len(), 3);
    // The enclosure's parts sit where the board is.
    assert_eq!(
        insts[format!("{board}_enc_base")]["transform"],
        insts[format!("{board}_i")]["transform"]
    );
    let rg = a
        .ok_post(
            &format!("/api/documents/{doc}/branches/main/regenerate"),
            json!({ "tab_id": "enclosure" }),
        )
        .await;
    assert_eq!(
        rg["bodies"].as_array().unwrap().len(),
        2,
        "{}",
        rg["features"]
    );
    assert!(rg["features"]
        .as_object()
        .unwrap()
        .values()
        .all(|f| f["status"] == "ok"));

    // Generating again replaces the Component instead of piling up.
    let (st, g2) = el(
        &a,
        &doc,
        json!({ "action": "generate_enclosure", "board": board, "params": { "wall": 3.0 } }),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{g2}");
    let head = a.head(&doc, "main").await;
    assert_eq!(
        head["doc"]["tabs"]
            .as_object()
            .unwrap()
            .keys()
            .filter(|k| *k == "enclosure")
            .count(),
        1
    );
    assert_eq!(
        head["doc"]["tabs"][&asm]["kind"]["collections"]["instances"]
            .as_object()
            .unwrap()
            .len(),
        3
    );

    // Checks and panel export on the stored enclosure.
    let (_, c) = el(&a, &doc, json!({ "action": "check", "board": board })).await;
    assert!(
        c["clearance_violations"].as_array().unwrap().is_empty(),
        "{c}"
    );
    assert_eq!(c["interference"]["instances"].as_array().unwrap().len(), 3);
    let (st, p) = el(
        &a,
        &doc,
        json!({ "action": "export_panel", "panel": "lid" }),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{p}");
    assert!(p["panel"]["dxf"].as_str().unwrap().contains("CIRCLE"));
    assert_eq!(p["panel"]["thickness_mm"], 2.0);
    // The wall went to 3 mm on the second generation, and the panel is cut for the stored enclosure: 60 + 2 x (1 + 3).
    assert_eq!(p["panel"]["width_mm"], 68.0);
    assert_eq!(
        p["panel"]["cut_list"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|r| r["feature"] == "screw hole")
            .count(),
        4
    );
    let (st, e) = el(
        &a,
        &doc,
        json!({ "action": "export_panel", "panel": "sideways" }),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{e}");

    // The same file name stored again with other contents: the source moved.
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    upload(&a, &doc, "synthetic.dxf", outline_dxf(62.0, 40.0)).await;
    let (_, l) = el(&a, &doc, json!({ "action": "boards" })).await;
    assert_eq!(l["boards"][0]["source_moved"], true, "{l}");
    let moved = l["boards"][0]["source_status"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["role"] == "outline")
        .unwrap()
        .clone();
    assert_eq!(moved["state"], "newer");
}

#[tokio::test]
async fn bad_input_is_refused_with_the_reason_and_nothing_is_saved() {
    let s = start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    let seq0 = a.head(&doc, "main").await["seq"].clone();

    let (st, r) = el(&a, &doc, json!({ "action": "import_board", "sidecar": { "size": [50, 30], "connectors": [{ "id": "a", "edge": "up", "position": 5, "width": 3, "height": 3 }] } })).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(
        r["error"]["message"]
            .as_str()
            .unwrap()
            .contains("edge `up`"),
        "{r}"
    );
    let (st, r) = el(
        &a,
        &doc,
        json!({ "action": "import_board", "sidecar": { "size": [50, 30], "heigth": 1 } }),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(
        r["error"]["message"].as_str().unwrap().contains("heigth"),
        "{r}"
    );
    let (st, r) = el(&a, &doc, json!({ "action": "generate_enclosure" })).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(
        r["error"]["message"]
            .as_str()
            .unwrap()
            .contains("no boards"),
        "{r}"
    );
    let (st, _) = el(&a, &doc, json!({ "action": "nonsense" })).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // A board is fine; an enclosure with parameters out of range is not.
    let (st, r) = el(
        &a,
        &doc,
        json!({ "action": "import_board", "sidecar": sidecar() }),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{r}");
    let (st, r) = el(
        &a,
        &doc,
        json!({ "action": "generate_enclosure", "params": { "wall": 0.1, "pilot_diameter": 9 } }),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let m = r["error"]["message"].as_str().unwrap();
    assert!(m.contains("wall") && m.contains("pilot"), "{m}");
    let (st, r) = el(
        &a,
        &doc,
        json!({ "action": "generate_enclosure", "params": { "wal": 2 } }),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(
        r["error"]["message"].as_str().unwrap().contains("wal"),
        "{r}"
    );
    // Only the one import changed the document.
    assert_ne!(a.head(&doc, "main").await["seq"], seq0);
}

#[tokio::test]
async fn a_step_board_comes_in_pinned_with_its_outline_taken_from_the_file() {
    let s = start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;

    // Make a STEP of the synthetic board with this crate's own board model, then bring it back in.
    let sc: gc_electronics::Sidecar = serde_json::from_value(sidecar()).unwrap();
    let b = gc_electronics::Board::from_sidecar(&sc, None).unwrap();
    let tabs = gc_electronics::import::dxf_tab(
        &gc_electronics::import::Context {
            document_id: doc.clone(),
            ..Default::default()
        },
        &b,
    );
    for op in &tabs.ops {
        a.op(&doc, "main", serde_json::to_value(op).unwrap()).await;
    }
    let r = a
        .http
        .post(format!(
            "{}/api/documents/{doc}/branches/main/export",
            a.base
        ))
        .json(&json!({ "tab_id": tabs.tab, "format": "step" }))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    let step = r.bytes().await.unwrap().to_vec();
    let hash = upload(&a, &doc, "board.step", step).await;

    // No outline in the sidecar: the thin body's bounding rectangle is used.
    let mut sc = sidecar();
    sc.as_object_mut().unwrap().remove("outline");
    sc.as_object_mut().unwrap().remove("mounting_holes");
    let (st, r) = el(&a, &doc, json!({ "action": "import_board", "step": { "hash": hash }, "sidecar": sc, "name": "Step board" })).await;
    assert_eq!(st, StatusCode::OK, "{r}");
    assert_eq!(r["source"], "step");
    assert!(
        r["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w.as_str().unwrap().contains("bounding rectangle")),
        "{r}"
    );
    // The fused STEP's connectors overhang the board by 0.8 and 0.5 mm: its bounding rectangle is a little wider than the 60 mm board.
    assert!(
        (r["size_mm"]["width"].as_f64().unwrap() - 61.3).abs() < 1e-6,
        "{r}"
    );
    assert_eq!(r["size_mm"]["thickness"], 1.6, "{r}");
    let head = a.head(&doc, "main").await;
    let asm = tab_of(&head["doc"], "assembly");
    let col = &head["doc"]["tabs"][&asm]["kind"]["collections"];
    assert!(!col["instances"].as_object().unwrap().is_empty());
    assert_eq!(col["boards"].as_object().unwrap().len(), 1);
    let rec = col["boards"].as_object().unwrap().values().next().unwrap();
    assert_eq!(rec["pinned"][0]["role"], "step");
    assert_eq!(rec["pinned"][0]["hash"], hash.as_str());
}
