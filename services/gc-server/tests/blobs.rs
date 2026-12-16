//! Uploaded files and CAD import end to end on the real kernel: upload,
//! idempotency, permissions, size limit, analysis, the import feature,
//! isolation between documents, duplicate, versions and branches, export and
//! purge.

mod common;

use common::*;
use gc_server::geometry::OcctGeometry;
use gc_server::Config;
use reqwest::StatusCode;
use serde_json::{json, Value};
use std::sync::Arc;

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../testdata/step")
            .join(name),
    )
    .unwrap()
}

async fn start(tweak: impl FnOnce(&mut Config)) -> TestServer {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut config = Config::for_tests(dir.path().join("test.db"));
    tweak(&mut config);
    let server = gc_server::start_with(config, Arc::new(OcctGeometry::new()))
        .await
        .expect("server starts");
    TestServer {
        url: server.url(),
        server,
        dir,
    }
}

async fn upload(c: &Client, doc: &str, name: &str, data: Vec<u8>) -> (StatusCode, Value) {
    let r = c
        .http
        .post(format!("{}/api/documents/{doc}/blobs", c.base))
        .header("x-filename", name)
        .body(data)
        .send()
        .await
        .unwrap();
    let s = r.status();
    (s, r.json().await.unwrap_or(Value::Null))
}

fn import_feature(tab: &str, id: &str, hash: &str, file: &str) -> Value {
    json!({ "op": "add_feature", "tab": tab, "feature": {
        "id": id, "name": "Import 1", "order": "V", "kind": "import", "suppressed": false,
        "params": {
            "blob": { "t": "text", "v": hash },
            "file_name": { "t": "text", "v": file },
        }
    }})
}

async fn regen(c: &Client, doc: &str, branch: &str, tab: &str) -> Value {
    c.ok_post(
        &format!("/api/documents/{doc}/branches/{branch}/regenerate"),
        json!({ "tab_id": tab }),
    )
    .await
}

#[tokio::test]
async fn upload_analyze_import_and_lifecycle() {
    let s = start(|_| {}).await;
    let a = s.register("Ada", "ada@example.com").await;
    let v = s.register("Vic", "vic@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    a.share(&doc, "vic@example.com", "viewer").await;
    let data = fixture("assembly_mm.step");

    // Upload, then the same bytes again: same hash, nothing new.
    let (st, up) = upload(&a, &doc, "Bracket%20assembly.step", data.clone()).await;
    assert_eq!(st, StatusCode::CREATED, "{up}");
    let hash = up["hash"].as_str().unwrap().to_string();
    assert_eq!(up["size"], data.len());
    assert_eq!(up["name"], "Bracket assembly.step");
    let (st, again) = upload(&a, &doc, "other.step", data.clone()).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(again["hash"], up["hash"]);
    assert_eq!(again["name"], "Bracket assembly.step");
    let list = a.ok_get(&format!("/api/documents/{doc}/blobs")).await;
    assert_eq!(list.as_array().unwrap().len(), 1);

    // Viewers without export permission cannot upload or download raw files.
    let (st, _) = upload(&v, &doc, "x.step", data.clone()).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    let r = v
        .http
        .get(format!("{}/api/documents/{doc}/blobs/{hash}", v.base))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
    // Granting export permission allows raw blob download (and audits it).
    a.ok_put(
        &format!("/api/documents/{doc}/permissions"),
        json!({ "email": "vic@example.com", "role": "viewer", "can_export": true }),
    )
    .await;
    let r = v
        .http
        .get(format!("{}/api/documents/{doc}/blobs/{hash}", v.base))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["content-type"], "model/step");
    assert_eq!(r.bytes().await.unwrap().as_ref(), data.as_slice());
    let (st, _) = a
        .get(&format!("/api/documents/{doc}/blobs/{}", "0".repeat(64)))
        .await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // Analysis for the dialog.
    let an = v
        .ok_post(
            &format!("/api/documents/{doc}/blobs/{hash}/analyze"),
            json!({}),
        )
        .await;
    assert_eq!(an["summary"]["parts"], 2, "{an}");
    assert_eq!(an["summary"]["instances"], 3);
    assert_eq!(an["unit"], "millimetre");
    assert_eq!(an["format"], "step");
    assert!(an["products"]
        .as_array()
        .unwrap()
        .iter()
        .any(|p| p["display_name"] == "Pin set"));

    // The import feature regenerates into named, coloured bodies.
    let head = a.head(&doc, "main").await;
    let tab = tab_of(&head["doc"], "part_studio");
    a.op(
        &doc,
        "main",
        import_feature(&tab, "F1", &hash, "Bracket assembly.step"),
    )
    .await;
    let rg = regen(&a, &doc, "main", &tab).await;
    let bodies = rg["bodies"].as_array().unwrap();
    let ids: Vec<&str> = bodies.iter().map(|b| b["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["F1.i0", "F1.i1", "F1.i2"], "{}", rg["features"]);
    assert_eq!(bodies[1]["name"], "Pin");
    assert!(bodies[0]["color"].is_array());
    assert_eq!(rg["features"]["F1"]["status"], "ok");

    // Export works on imported bodies.
    let r = a
        .http
        .post(format!(
            "{}/api/documents/{doc}/branches/main/export",
            a.base
        ))
        .json(&json!({ "tab_id": tab, "format": "step" }))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    assert!(String::from_utf8_lossy(&r.bytes().await.unwrap()).contains("ISO-10303-21"));

    // Versions and branches carry the hash; both regenerate.
    let ver = a
        .ok_post(
            &format!("/api/documents/{doc}/versions"),
            json!({ "name": "V1" }),
        )
        .await;
    a.ok_post(
        &format!("/api/documents/{doc}/branches"),
        json!({ "name": "tweak" }),
    )
    .await;
    a.op(
        &doc,
        "tweak",
        json!({ "op": "set_param", "tab": tab, "feature": "F1", "key": "placement",
                "value": { "t": "choice", "v": "parts" } }),
    )
    .await;
    let rg = regen(&a, &doc, "tweak", &tab).await;
    assert_eq!(rg["bodies"].as_array().unwrap().len(), 2);
    let at = a
        .ok_post(
            &format!("/api/documents/{doc}/branches/main/regenerate"),
            json!({ "tab_id": tab, "at": format!("version:{}", ver["id"].as_str().unwrap()) }),
        )
        .await;
    assert_eq!(at["bodies"].as_array().unwrap().len(), 3);
    let (st, m) = a
        .post(
            &format!("/api/documents/{doc}/merge"),
            json!({ "source": "tweak", "target": "main" }),
        )
        .await;
    assert!(st.is_success(), "{st} {m}");
    assert_eq!(
        regen(&a, &doc, "main", &tab).await["bodies"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    // Another document naming the hash does not get the file.
    let (_, other) = a.new_doc(&org, "default").await;
    let otab = tab_of(&a.head(&other, "main").await["doc"], "part_studio");
    a.op(
        &other,
        "main",
        import_feature(&otab, "F9", &hash, "stolen.step"),
    )
    .await;
    let rg = regen(&a, &other, "main", &otab).await;
    assert_eq!(rg["features"]["F9"]["status"], "error");
    assert!(rg["features"]["F9"]["message"]
        .as_str()
        .unwrap()
        .contains("not stored"));
    assert!(rg["bodies"].as_array().unwrap().is_empty());
    let (st, _) = a.get(&format!("/api/documents/{other}/blobs/{hash}")).await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // A duplicate has its own copy of the file list.
    let dup = a
        .ok_post(&format!("/api/documents/{doc}/duplicate"), json!({}))
        .await;
    let dup = dup["id"].as_str().unwrap().to_string();
    let (st, _) = a.get(&format!("/api/documents/{dup}/blobs/{hash}")).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        regen(&a, &dup, "main", &tab).await["bodies"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    // Uploads are audited.
    let audit = a.ok_get(&format!("/api/orgs/{org}/audit")).await;
    let n = audit
        .as_array()
        .or_else(|| audit["entries"].as_array())
        .unwrap()
        .iter()
        .filter(|e| e["action"] == "document.upload")
        .count();
    assert_eq!(n, 1, "the repeat upload is not a new file");

    // Purging both documents frees the bytes.
    for d in [&doc, &dup] {
        a.delete(&format!("/api/documents/{d}")).await;
    }
    let (st, _) = a
        .post(
            &format!("/api/admin/purge-trash?days=0&org_id={org}"),
            json!({}),
        )
        .await;
    assert!(st.is_success(), "{st}");
    let c = rusqlite::Connection::open(s.db_path()).unwrap();
    let rows: i64 = c
        .query_row("SELECT COUNT(*) FROM blob_data", [], |r| r.get(0))
        .unwrap();
    assert_eq!(rows, 0);
}

#[tokio::test]
async fn size_limit_and_bad_files() {
    let s = start(|c| c.max_upload_mb = 0).await;
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    let (st, body) = upload(&a, &doc, "big.step", vec![b'x'; 10]).await;
    assert_eq!(st, StatusCode::PAYLOAD_TOO_LARGE, "{body}");
    assert_eq!(body["error"]["code"], "too_large");

    let s = start(|_| {}).await;
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    let r = a
        .http
        .post(format!("{}/api/documents/{doc}/blobs", a.base))
        .body("hello")
        .send()
        .await
        .unwrap();
    assert_eq!(
        r.status(),
        StatusCode::BAD_REQUEST,
        "X-Filename is required"
    );
    let (st, up) = upload(&a, &doc, "notes.txt", b"hello".to_vec()).await;
    assert_eq!(st, StatusCode::CREATED);
    let (st, an) = a
        .post(
            &format!(
                "/api/documents/{doc}/blobs/{}/analyze",
                up["hash"].as_str().unwrap()
            ),
            json!({}),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert_eq!(
        an["error"]["message"],
        "notes.txt is not a STEP, IGES or STL file"
    );
}
