//! REST undo/redo (the transactional agent API's server half) and whole-
//! document archives (export, import, round trip).

mod common;

use common::*;
use reqwest::StatusCode;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::io::Read;

const STEP: &[u8] = include_bytes!("../../../testdata/step/block_m.step");

fn features(doc: &Value, tab: &str) -> Value {
    doc["tabs"][tab]["kind"]["features"].clone()
}

fn feature_count(doc: &Value, tab: &str) -> usize {
    features(doc, tab).as_object().map_or(0, |m| m.len())
}

async fn at(c: &Client, doc: &str, seq: u64) -> Value {
    c.ok_get(&format!("/api/documents/{doc}/branches/main/at/{seq}"))
        .await["doc"]
        .clone()
}

/// Ada's document with a Component, after `n` of her own edits.
async fn doc_with_edits(s: &TestServer, n: usize) -> (Client, String, String) {
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "part_studio").await;
    let tab = tab_of(&a.head(&doc, "main").await["doc"], "part_studio");
    for i in 1..=n {
        let seq = if i % 2 == 1 {
            a.op(
                &doc,
                "main",
                add_feature(&tab, &format!("f{i}"), &format!("Extrude {i}")),
            )
            .await
        } else {
            a.op(
                &doc,
                "main",
                set_param(&tab, &format!("f{}", i - 1), "depth", &format!("{i} mm")),
            )
            .await
        };
        assert_eq!(seq, i as u64);
    }
    (a, doc, tab)
}

#[tokio::test]
async fn undo_redo_round_trip_over_rest() {
    let s = TestServer::start().await;
    let (a, doc, tab) = doc_with_edits(&s, 5).await;
    let at2 = at(&a, &doc, 2).await;
    let at5 = at(&a, &doc, 5).await;

    // Undo 3 → the document is as it was at seq 2.
    let u = a
        .ok_post(
            &format!("/api/documents/{doc}/branches/main/undo"),
            json!({ "count": 3 }),
        )
        .await;
    assert_eq!(u["undone"], 3);
    assert_eq!(u["head_seq"], 8);
    let ops = u["ops"].as_array().unwrap();
    assert_eq!(
        ops.iter()
            .map(|o| o["of"].as_u64().unwrap())
            .collect::<Vec<_>>(),
        vec![5, 4, 3],
        "newest first"
    );
    assert!(ops.iter().all(|o| o["kind"] == "undo"));
    assert_eq!(ops[0]["seq"], 6);
    assert!(ops[0]["summary"].as_str().unwrap().starts_with("Undo: "));
    let head = a.head(&doc, "main").await;
    assert_eq!(head["seq"], 8);
    assert_eq!(
        head["doc"]["tabs"], at2["tabs"],
        "tabs and feature tree match seq 2"
    );
    assert_eq!(feature_count(&head["doc"], &tab), feature_count(&at2, &tab));

    // Redo 3 → back to seq 5's state.
    let r = a
        .ok_post(
            &format!("/api/documents/{doc}/branches/main/redo"),
            json!({ "count": 3 }),
        )
        .await;
    assert_eq!(r["redone"], 3);
    assert_eq!(r["head_seq"], 11);
    assert!(r["ops"]
        .as_array()
        .unwrap()
        .iter()
        .all(|o| o["kind"] == "redo"));
    let head = a.head(&doc, "main").await;
    assert_eq!(head["doc"]["tabs"], at5["tabs"]);

    // An empty body is one step; to_seq undoes back to a seq.
    let one = a
        .ok_post(
            &format!("/api/documents/{doc}/branches/main/undo"),
            json!(null),
        )
        .await;
    assert_eq!(one["undone"], 1);
    let to = a
        .ok_post(
            &format!("/api/documents/{doc}/branches/main/undo"),
            json!({ "to_seq": 1 }),
        )
        .await;
    assert_eq!(
        to["undone"], 3,
        "the redos of 4 and 3 and the original seq 2"
    );
    let at1 = at(&a, &doc, 1).await;
    assert_eq!(a.head(&doc, "main").await["doc"]["tabs"], at1["tabs"]);
    // Nothing of hers left after seq 1 → to_seq at the head is a no-op.
    let head_seq = to["head_seq"].as_u64().unwrap();
    let none = a
        .ok_post(
            &format!("/api/documents/{doc}/branches/main/undo"),
            json!({ "to_seq": head_seq }),
        )
        .await;
    assert_eq!(none["undone"], 0);

    // Redo after a new edit: the redo stack is cleared.
    a.op(&doc, "main", add_feature(&tab, "g", "Extrude g"))
        .await;
    let (st, e) = a
        .post(
            &format!("/api/documents/{doc}/branches/main/redo"),
            json!({}),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{e}");
    assert!(e.to_string().contains("nothing to redo"), "{e}");
}

#[tokio::test]
async fn undo_refuses_stale_to_seq_bad_counts_and_viewers() {
    let s = TestServer::start().await;
    let (a, doc, tab) = doc_with_edits(&s, 2).await;
    let b = s.register("Bob", "bob@example.com").await;
    let v = s.register("Vic", "vic@example.com").await;
    a.share(&doc, "bob@example.com", "editor").await;
    a.share(&doc, "vic@example.com", "viewer").await;
    // Bob writes after Ada's seq 1 and 2.
    assert_eq!(
        b.op(&doc, "main", add_feature(&tab, "bob", "Bob's")).await,
        3
    );
    let before = a.head(&doc, "main").await;

    // Ada's batch began at seq 1; the head moved by someone else since.
    let (st, e) = a
        .post(
            &format!("/api/documents/{doc}/branches/main/undo"),
            json!({ "to_seq": 1 }),
        )
        .await;
    assert_eq!(st, StatusCode::CONFLICT, "{e}");
    let msg = e.to_string();
    assert!(
        msg.contains("seq 3") && msg.contains("another user"),
        "{msg}"
    );
    assert!(msg.contains("nothing was undone"), "{msg}");
    // A to_seq ahead of the head.
    let (st, e) = a
        .post(
            &format!("/api/documents/{doc}/branches/main/undo"),
            json!({ "to_seq": 99 }),
        )
        .await;
    assert_eq!(st, StatusCode::CONFLICT, "{e}");
    assert!(
        e.to_string().contains("ahead of the branch head (3)"),
        "{e}"
    );
    // More than she has, zero, both, and redo with to_seq.
    for (body, needle) in [
        (json!({ "count": 3 }), "only 2 of yours"),
        (json!({ "count": 0 }), "count must be"),
        (json!({ "count": 1, "to_seq": 1 }), "not both"),
        (json!({ "cnt": 1 }), "unknown field"),
    ] {
        let (st, e) = a
            .post(
                &format!("/api/documents/{doc}/branches/main/undo"),
                body.clone(),
            )
            .await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "{body} → {e}");
        assert!(e.to_string().contains(needle), "{body} → {e}");
    }
    let (st, e) = a
        .post(
            &format!("/api/documents/{doc}/branches/main/redo"),
            json!({ "to_seq": 1 }),
        )
        .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{e}");
    // Viewers are refused like every other write path.
    for path in ["undo", "redo"] {
        let (st, e) = v
            .post(
                &format!("/api/documents/{doc}/branches/main/{path}"),
                json!({}),
            )
            .await;
        assert_eq!(st, StatusCode::FORBIDDEN, "{path}: {e}");
        assert!(e.to_string().contains("viewer cannot edit"), "{e}");
    }
    // Nothing changed through any of that.
    let after = a.head(&doc, "main").await;
    assert_eq!(after["seq"], before["seq"]);
    assert_eq!(after["content_hash"], before["content_hash"]);
    // Bob's own undo only touches Bob's edit.
    let u = b
        .ok_post(
            &format!("/api/documents/{doc}/branches/main/undo"),
            json!({}),
        )
        .await;
    assert_eq!(u["ops"][0]["of"], 3);
}

/// What `batch` does on a failed `expect`: steps 1–3 applied, step 3's
/// expectation fails, so everything after the batch's starting seq is
/// undone with one `to_seq` call.
#[tokio::test]
async fn batch_rollback_leaves_head_and_feature_count_as_before() {
    let s = TestServer::start().await;
    let (a, doc, tab) = doc_with_edits(&s, 2).await;
    let before = a.head(&doc, "main").await;
    let start = before["seq"].as_u64().unwrap();
    let n_before = feature_count(&before["doc"], &tab);

    a.op(&doc, "main", add_feature(&tab, "s1", "Step 1")).await;
    a.op(&doc, "main", set_param(&tab, "s1", "depth", "7 mm"))
        .await;
    a.op(&doc, "main", add_feature(&tab, "s3", "Step 3")).await;
    // Step 3's expect: {"feature_count": 2}; there are 4 now.
    let mid = a.head(&doc, "main").await;
    assert_eq!(feature_count(&mid["doc"], &tab), n_before + 2);
    assert_ne!(feature_count(&mid["doc"], &tab), 2);

    let r = a
        .ok_post(
            &format!("/api/documents/{doc}/branches/main/undo"),
            json!({ "to_seq": start }),
        )
        .await;
    assert_eq!(r["undone"], 3);
    let after = a.head(&doc, "main").await;
    assert_eq!(
        after["doc"], before["doc"],
        "the document is exactly as before"
    );
    assert_eq!(after["content_hash"], before["content_hash"]);
    assert_eq!(feature_count(&after["doc"], &tab), n_before);
    // History keeps the attempt (append-only): 3 steps + 3 undos.
    assert_eq!(after["seq"].as_u64().unwrap(), start + 6);
}

// ------------------------------------------------------------------ archives

struct Unzipped {
    files: BTreeMap<String, Vec<u8>>,
}

impl Unzipped {
    fn new(bytes: &[u8]) -> Self {
        let mut z = zip::ZipArchive::new(std::io::Cursor::new(bytes)).expect("a ZIP");
        let mut files = BTreeMap::new();
        for i in 0..z.len() {
            let mut f = z.by_index(i).unwrap();
            let mut v = Vec::new();
            f.read_to_end(&mut v).unwrap();
            files.insert(f.name().unwrap().to_string(), v);
        }
        Self { files }
    }
    fn json(&self, name: &str) -> Value {
        serde_json::from_slice(&self.files[name]).unwrap()
    }
}

fn rezip(files: &BTreeMap<String, Vec<u8>>) -> Vec<u8> {
    use std::io::Write;
    let mut out = std::io::Cursor::new(Vec::new());
    let mut z = zip::ZipWriter::new(&mut out);
    for (name, data) in files {
        z.start_file(name.as_str(), zip::write::SimpleFileOptions::default())
            .unwrap();
        z.write_all(data).unwrap();
    }
    z.finish().unwrap();
    out.into_inner()
}

async fn get_bytes(c: &Client, path: &str) -> (StatusCode, Vec<u8>, String) {
    let r = c
        .http
        .get(format!("{}{path}", c.base))
        .send()
        .await
        .unwrap();
    let st = r.status();
    let ct = r
        .headers()
        .get("content-type")
        .map(|v| v.to_str().unwrap().to_string())
        .unwrap_or_default();
    (st, r.bytes().await.unwrap().to_vec(), ct)
}

async fn import(c: &Client, project: &str, bytes: Vec<u8>) -> (StatusCode, Value) {
    let r = c
        .http
        .post(format!(
            "{}/api/documents/import-archive?project_id={project}",
            c.base
        ))
        .header("content-type", "application/zip")
        .body(bytes)
        .send()
        .await
        .unwrap();
    let st = r.status();
    (st, r.json().await.unwrap_or(Value::Null))
}

/// Per tab: name, type, and each feature's kind + params (no hashes).
fn digest(doc: &Value) -> BTreeMap<String, Value> {
    doc["tabs"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(id, t)| {
            let feats: BTreeMap<String, Value> = t["kind"]["features"]
                .as_object()
                .map(|m| {
                    m.iter()
                        .map(|(fid, f)| {
                            (
                                fid.clone(),
                                json!([f["kind"], f["params"], f["suppressed"]]),
                            )
                        })
                        .collect()
                })
                .unwrap_or_default();
            (
                id.clone(),
                json!({ "name": t["name"], "type": t["kind"]["type"], "features": feats }),
            )
        })
        .collect()
}

fn transforms(doc: &Value, asm: &str) -> BTreeMap<String, Vec<f64>> {
    doc["tabs"][asm]["kind"]["collections"]["instances"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(id, i)| {
            let t = i["transform"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| x.as_f64().unwrap())
                .collect();
            (id.clone(), t)
        })
        .collect()
}

#[tokio::test]
async fn archive_round_trip_with_assembly_blob_and_version() {
    let s = TestServer::start().await;
    let (a, doc, tab) = doc_with_edits(&s, 4).await;
    let me = a.ok_get(&format!("/api/documents/{doc}")).await;
    let project = me["project_id"].as_str().unwrap().to_string();

    // An imported STEP the ops refer to, and one they do not.
    let up = |name: &'static str, bytes: &'static [u8]| {
        let a = &a;
        let doc = doc.clone();
        async move {
            let r = a
                .http
                .post(format!("{}/api/documents/{doc}/blobs", a.base))
                .header("x-filename", name)
                .body(bytes)
                .send()
                .await
                .unwrap();
            assert!(r.status().is_success());
            r.json::<Value>().await.unwrap()["hash"]
                .as_str()
                .unwrap()
                .to_string()
        }
    };
    let blob = up("block_m.step", STEP).await;
    let stray = up("notes.txt", b"not referenced by any op").await;
    a.op(
        &doc,
        "main",
        json!({ "op": "add_feature", "tab": tab, "feature": {
            "id": "imp", "name": "Import 1", "order": "Vz", "kind": "import",
            "params": { "blob": { "t": "text", "v": blob } }, "suppressed": false } }),
    )
    .await;
    // An assembly placing this document's own part twice (its source names
    // this document's id), one with a non-trivial transform.
    a.op(
        &doc,
        "main",
        json!({ "op": "create_tab", "tab": { "id": "asm1", "name": "Assembly 1", "order": "W",
            "kind": { "type": "assembly", "collections": {} } } }),
    )
    .await;
    let rot = [
        0.0, -1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 12.5, -3.25, 1e-13, 1.0,
    ];
    for (id, t) in [
        (
            "i1",
            json!([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
        ),
        ("i2", json!(rot)),
    ] {
        a.op(
            &doc,
            "main",
            json!({ "op": "set_entry", "tab": "asm1", "collection": "instances", "id": id, "value": {
                "id": id, "name": id, "kind": "part",
                "source": { "document": doc, "tab": tab, "part": "imp.b0" },
                "transform": t, "fixed": id == "i1", "suppressed": false, "hidden": false } }),
        )
        .await;
    }
    a.ok_post(
        &format!("/api/documents/{doc}/versions"),
        json!({ "name": "V1", "description": "with assembly" }),
    )
    .await;
    // One undo in the history too: kinds and undo_of must survive.
    a.ok_post(
        &format!("/api/documents/{doc}/branches/main/undo"),
        json!({ "count": 1 }),
    )
    .await;
    let src = a.head(&doc, "main").await;
    let src_seq = src["seq"].as_u64().unwrap();
    assert_eq!(src_seq, 9);

    // ---- export
    let (st, bytes, ct) = get_bytes(&a, &format!("/api/documents/{doc}/archive")).await;
    assert_eq!(st, StatusCode::OK, "{}", String::from_utf8_lossy(&bytes));
    assert_eq!(ct, "application/zip");
    let z = Unzipped::new(&bytes);
    let m = z.json("manifest.json");
    assert_eq!(m["format"], "thrivima-document-archive");
    assert_eq!(m["schema_version"], 1);
    assert_eq!(m["document_id"], doc);
    assert_eq!(m["head_seq"], src_seq);
    assert_eq!(m["counts"]["ops"], src_seq);
    assert_eq!(m["counts"]["blobs"], 1, "only the referenced blob");
    assert_eq!(m["counts"]["versions"], 1);
    assert!(m["created_at"].as_i64().unwrap() > 0);
    assert!(m["producer"]["commit"].is_string(), "{m}");
    for (name, e) in m["files"].as_object().unwrap() {
        let data = &z.files[name];
        assert_eq!(e["sha256"], hex(&Sha256::digest(data)), "{name}");
        assert_eq!(e["bytes"], data.len());
    }
    let step_sha = hex(&Sha256::digest(STEP));
    assert_eq!(z.files[&format!("blobs/{step_sha}")], STEP);
    assert_eq!(m["blobs"][0]["id"], blob);
    assert_eq!(m["blobs"][0]["name"], "block_m.step");
    assert!(!z.files.keys().any(|k| k.contains(&stray)));
    let d = z.json("document.json");
    assert_eq!(d["name"], "Bracket");
    assert_eq!(d["units"], "mm");
    assert_eq!(d["branch"]["name"], "main");
    assert_eq!(d["tabs"].as_array().unwrap().len(), 2);
    assert_eq!(d["tabs"][1]["type"], "assembly");
    let lines: Vec<Value> = std::str::from_utf8(&z.files["ops.ndjson"])
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(lines.len() as u64, src_seq);
    assert!(lines
        .iter()
        .enumerate()
        .all(|(i, l)| l["seq"] == i as u64 + 1));
    assert_eq!(lines[8]["kind"], "undo");
    assert_eq!(lines[8]["undo_of"], 8);
    assert_eq!(lines[0]["author"]["name"], "Ada");

    // ---- import into a new document
    let (st, r) = import(&a, &project, bytes.clone()).await;
    assert_eq!(st, StatusCode::CREATED, "{r}");
    assert_eq!(r["verified"], true);
    assert_eq!(r["ops"], src_seq);
    assert_eq!(r["blobs"], 1);
    assert_eq!(r["tabs"], 2);
    assert_eq!(r["versions"], 1);
    let new = r["document_id"].as_str().unwrap().to_string();
    assert_ne!(new, doc);
    let dst = a.head(&new, "main").await;
    assert_eq!(dst["seq"], src_seq, "op count");
    // Tab map: same keys and names.
    let names = |d: &Value| -> BTreeMap<String, Value> {
        d["tabs"]
            .as_object()
            .unwrap()
            .iter()
            .map(|(k, t)| (k.clone(), t["name"].clone()))
            .collect()
    };
    assert_eq!(names(&dst["doc"]), names(&src["doc"]));
    // Per-tab feature digest (kind + params).
    assert_eq!(digest(&dst["doc"]), digest(&src["doc"]));
    // Per-instance transforms, bit for bit.
    let (ts, td) = (
        transforms(&src["doc"], "asm1"),
        transforms(&dst["doc"], "asm1"),
    );
    assert_eq!(ts.len(), 1, "i2 was undone");
    assert_eq!(ts, td);
    // Instances of the document's own part now point at the copy.
    let inst = &dst["doc"]["tabs"]["asm1"]["kind"]["collections"]["instances"]["i1"];
    assert_eq!(inst["source"]["document"], new);
    assert_eq!(dst["doc"]["id"], new);
    // Blobs: the same hash, the same bytes.
    let bl = a.ok_get(&format!("/api/documents/{new}/blobs")).await;
    let hashes: Vec<&str> = bl
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["hash"].as_str().unwrap())
        .collect();
    assert_eq!(hashes, vec![blob.as_str()]);
    let (st, got, _) = get_bytes(&a, &format!("/api/documents/{new}/blobs/{blob}")).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(got, STEP);
    // History: kinds, summaries and the version come across; undo works on it.
    let h = a
        .ok_get(&format!(
            "/api/documents/{new}/branches/main/history?limit=500"
        ))
        .await;
    assert_eq!(h["ops"][0]["kind"], "undo");
    assert_eq!(h["ops"][0]["undo_of"], 8);
    let vs = a.ok_get(&format!("/api/documents/{new}/versions")).await;
    assert_eq!(vs[0]["name"], "V1");
    assert_eq!(vs[0]["seq"], 8);
    let v1 = a
        .ok_get(&format!(
            "/api/documents/{new}/versions/{}",
            vs[0]["id"].as_str().unwrap()
        ))
        .await;
    assert_eq!(
        transforms(&v1["doc"], "asm1").len(),
        2,
        "the version still has both"
    );
    let re = a
        .ok_post(
            &format!("/api/documents/{new}/branches/main/redo"),
            json!({}),
        )
        .await;
    assert_eq!(re["redone"], 1, "the imported undo can be redone");
    assert_eq!(
        transforms(&a.head(&new, "main").await["doc"], "asm1"),
        transforms(&v1["doc"], "asm1")
    );

    // ---- a second export of the copy carries the same content
    let (_, again, _) = get_bytes(&a, &format!("/api/documents/{new}/archive")).await;
    let z2 = Unzipped::new(&again);
    assert_eq!(z2.json("manifest.json")["counts"]["ops"], src_seq + 1);
    assert_eq!(z2.json("manifest.json")["blobs"][0]["sha256"], step_sha);
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

#[tokio::test]
async fn archive_import_refuses_foreign_versions_damage_and_no_permission() {
    let s = TestServer::start().await;
    let (a, doc, _) = doc_with_edits(&s, 2).await;
    let me = a.ok_get(&format!("/api/documents/{doc}")).await;
    let project = me["project_id"].as_str().unwrap().to_string();
    let (_, bytes, _) = get_bytes(&a, &format!("/api/documents/{doc}/archive")).await;
    let z = Unzipped::new(&bytes);

    // A newer schema.
    let mut files = z.files.clone();
    let mut m = z.json("manifest.json");
    m["schema_version"] = json!(2);
    files.insert("manifest.json".into(), serde_json::to_vec(&m).unwrap());
    let (st, e) = import(&a, &project, rezip(&files)).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let msg = e.to_string();
    assert!(
        msg.contains("schema_version 2") && msg.contains("schema_version 1"),
        "{msg}"
    );

    // A changed op without a matching hash.
    let mut files = z.files.clone();
    let ops = String::from_utf8(files["ops.ndjson"].clone())
        .unwrap()
        .replace("2 mm", "3 mm");
    files.insert("ops.ndjson".into(), ops.into_bytes());
    let (st, e) = import(&a, &project, rezip(&files)).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(e.to_string().contains("ops.ndjson is damaged"), "{e}");

    // A dropped op (hash fixed up so only the replay check catches it).
    let mut files = z.files.clone();
    let text = String::from_utf8(files["ops.ndjson"].clone()).unwrap();
    let kept: String = text.lines().skip(1).map(|l| format!("{l}\n")).collect();
    let mut m = z.json("manifest.json");
    m["files"]["ops.ndjson"]["sha256"] = json!(hex(&Sha256::digest(kept.as_bytes())));
    files.insert("ops.ndjson".into(), kept.into_bytes());
    files.insert("manifest.json".into(), serde_json::to_vec(&m).unwrap());
    let (st, e) = import(&a, &project, rezip(&files)).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(e.to_string().contains("expected 1"), "{e}");

    // A document id that is not one (it would be rewritten everywhere).
    let mut files = z.files.clone();
    let mut m = z.json("manifest.json");
    m["document_id"] = json!("a");
    files.insert("manifest.json".into(), serde_json::to_vec(&m).unwrap());
    let (st, e) = import(&a, &project, rezip(&files)).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(e.to_string().contains("is not a document id"), "{e}");

    // Not a ZIP; no project access; multipart is accepted.
    let (st, _) = import(&a, &project, b"hello".to_vec()).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    let b = s.register("Bob", "bob@example.com").await;
    let (st, _) = import(&b, &project, bytes.clone()).await;
    assert!(
        st == StatusCode::NOT_FOUND || st == StatusCode::FORBIDDEN,
        "{st}"
    );
    let boundary = "XyZzy";
    let mut body = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.zip\"\r\nContent-Type: application/zip\r\n\r\n"
    )
    .into_bytes();
    body.extend_from_slice(&bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    let r = a
        .http
        .post(format!(
            "{}/api/documents/import-archive?project_id={project}&name=Copy",
            a.base
        ))
        .header(
            "content-type",
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(body)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::CREATED);
    let v: Value = r.json().await.unwrap();
    assert_eq!(v["name"], "Copy");
    assert_eq!(v["ops"], 2);

    // Export needs export permission: a viewer without it is refused.
    a.share(&doc, "bob@example.com", "viewer").await;
    let (st, _, _) = get_bytes(&b, &format!("/api/documents/{doc}/archive")).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
}
