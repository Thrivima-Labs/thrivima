mod common;

use common::*;
use gc_core::{apply, Document, Op};
use serde_json::{json, Value};
use std::time::Duration;

async fn two_editors(s: &TestServer) -> (Client, Client, String) {
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    let b = s.register("Bob", "bob@example.com").await;
    a.share(&doc, "bob@example.com", "editor").await;
    (a, b, doc)
}

/// Collect `n` op broadcasts.
async fn collect_ops(ws: &mut Ws, n: usize) -> Vec<Value> {
    let mut ops = Vec::new();
    while ops.len() < n {
        let m = ws.recv().await;
        match m["t"].as_str() {
            Some("op") => ops.push(m),
            Some("reject") => panic!("unexpected reject: {m}"),
            _ => {}
        }
    }
    ops
}

fn replay(snapshot: &Value, ops: &[Value]) -> Document {
    let mut doc: Document = serde_json::from_value(snapshot["doc"].clone()).unwrap();
    let mut last = snapshot["seq"].as_u64().unwrap();
    for m in ops {
        let seq = m["seq"].as_u64().unwrap();
        assert_eq!(seq, last + 1, "dense, ordered seqs");
        last = seq;
        let op: Op = serde_json::from_value(m["op"].clone()).unwrap();
        apply(&mut doc, &op).unwrap();
    }
    doc
}

#[tokio::test]
async fn concurrent_clients_converge_and_db_replay_matches() {
    // Small snapshot interval exercises snapshot + replay loading.
    let s = TestServer::start_with(|c| c.snapshot_every = 7).await;
    let (a, b, doc) = two_editors(&s).await;
    let mut wa = a.ws(&doc, "main").await;
    let mut wb = b.ws(&doc, "main").await;
    let tab = tab_of(&wa.snapshot["doc"], "part_studio");
    // Each client creates its own feature, then both hammer shared and own params.
    wa.send(json!({ "t": "op", "cseq": 0, "op": add_feature(&tab, "fa", "Extrude A") }))
        .await;
    wb.send(json!({ "t": "op", "cseq": 0, "op": add_feature(&tab, "fb", "Extrude B") }))
        .await;
    collect_ops(&mut wa, 2).await;
    collect_ops(&mut wb, 2).await;
    let base_a = a.head(&doc, "main").await;

    const N: u64 = 40;
    let send_a = async {
        for i in 1..=N {
            let op = if i % 2 == 0 {
                set_param(&tab, "fa", "depth", &format!("{i} mm"))
            } else {
                set_param(&tab, "fb", "shared", &format!("a{i}"))
            };
            wa.send(json!({ "t": "op", "cseq": i, "op": op })).await;
        }
        collect_ops(&mut wa, 2 * N as usize).await
    };
    let send_b = async {
        for i in 1..=N {
            let op = if i % 2 == 0 {
                set_param(&tab, "fb", "depth", &format!("{i} in"))
            } else {
                set_param(&tab, "fb", "shared", &format!("b{i}"))
            };
            wb.send(json!({ "t": "op", "cseq": i, "op": op })).await;
        }
        collect_ops(&mut wb, 2 * N as usize).await
    };
    let (ops_a, ops_b) = tokio::join!(send_a, send_b);
    // Both clients saw the same ops in the same order.
    assert_eq!(ops_a, ops_b);
    // Own ops carry the sender's cseq and client id.
    let mine = ops_a.iter().filter(|m| m["client"] == wa.client()).count();
    assert_eq!(mine, N as usize);
    let da = replay(&base_a, &ops_a);
    let db = replay(&base_a, &ops_b);
    assert_eq!(da, db);

    // Server in-memory head == DB replay (snapshot + ops) == client state.
    let head = a.head(&doc, "main").await;
    let seq = head["seq"].as_u64().unwrap();
    assert_eq!(seq, 2 + 2 * N);
    let replayed = a
        .ok_get(&format!("/api/documents/{doc}/branches/main/at/{seq}"))
        .await;
    assert_eq!(head["content_hash"], replayed["content_hash"]);
    assert_eq!(head["content_hash"].as_str().unwrap(), da.content_hash());
    // Every micro-version is reachable.
    let early = a
        .ok_get(&format!("/api/documents/{doc}/branches/main/at/1"))
        .await;
    assert_eq!(
        early["doc"]["tabs"][&tab]["kind"]["features"]
            .as_object()
            .unwrap()
            .len(),
        1
    );
    wa.close().await;
    wb.close().await;
}

#[tokio::test]
async fn per_user_undo_and_redo() {
    let s = TestServer::start().await;
    let (a, b, doc) = two_editors(&s).await;
    let mut wa = a.ws(&doc, "main").await;
    let mut wb = b.ws(&doc, "main").await;
    let tab = tab_of(&wa.snapshot["doc"], "part_studio");

    wa.send(json!({ "t": "op", "cseq": 1, "op": add_feature(&tab, "fa", "Fillet 1") }))
        .await;
    collect_ops(&mut wa, 1).await;
    wb.send(json!({ "t": "op", "cseq": 1, "op": { "op": "set_variable", "tab": tab, "name": "wall", "expr": "2 mm" } }))
        .await;
    collect_ops(&mut wa, 1).await;
    collect_ops(&mut wb, 2).await;

    // Ada's undo removes her feature only.
    wa.send(json!({ "t": "undo", "cseq": 2 })).await;
    let m = collect_ops(&mut wa, 1).await.remove(0);
    assert_eq!(m["cseq"], 2);
    assert_eq!(m["summary"], "Undo: Added feature Fillet 1");
    let head = a.head(&doc, "main").await;
    let ps = &head["doc"]["tabs"][&tab]["kind"];
    assert!(ps["features"].as_object().unwrap().is_empty());
    assert_eq!(ps["variables"]["wall"], "2 mm");

    // Nothing more for Ada to undo.
    wa.send(json!({ "t": "undo", "cseq": 3 })).await;
    let m = wa.recv_until(|m| m["t"] == "reject").await;
    assert_eq!(m["cseq"], 3);

    // Redo restores it.
    wa.send(json!({ "t": "redo", "cseq": 4 })).await;
    let m = collect_ops(&mut wa, 1).await.remove(0);
    assert_eq!(m["summary"], "Redo: Added feature Fillet 1");
    let head = a.head(&doc, "main").await;
    assert!(head["doc"]["tabs"][&tab]["kind"]["features"]["fa"].is_object());

    // Bob's undo removes his variable, not Ada's feature.
    wb.send(json!({ "t": "undo", "cseq": 2 })).await;
    wb.recv_until(|m| m["t"] == "op" && m["cseq"] == 2).await;
    let head = a.head(&doc, "main").await;
    let ps = &head["doc"]["tabs"][&tab]["kind"];
    assert!(ps["variables"].as_object().unwrap().is_empty());
    assert!(ps["features"]["fa"].is_object());

    // History is newest-first with users and summaries.
    let h = a
        .ok_get(&format!(
            "/api/documents/{doc}/branches/main/history?limit=2"
        ))
        .await;
    assert_eq!(h["ops"].as_array().unwrap().len(), 2);
    assert_eq!(h["ops"][0]["user"]["name"], "Bob");
    assert_eq!(h["ops"][0]["kind"], "undo");
    assert_eq!(h["next_before"], h["ops"][1]["seq"]);
    let older = a
        .ok_get(&format!(
            "/api/documents/{doc}/branches/main/history?before={}",
            h["next_before"]
        ))
        .await;
    assert_eq!(older["ops"].as_array().unwrap().len(), 3);
    assert_eq!(older["ops"][2]["summary"], "Added feature Fillet 1");
    wa.close().await;
    wb.close().await;
}

#[tokio::test]
async fn presence_join_leave_fanout() {
    let s = TestServer::start().await;
    let (a, b, doc) = two_editors(&s).await;
    let c = s.register("Cy", "cy@example.com").await;
    a.share(&doc, "cy@example.com", "viewer").await;
    let mut wa = a.ws(&doc, "main").await;
    let mut wb = b.ws(&doc, "main").await;
    let j = wa.recv_until(|m| m["t"] == "join").await;
    assert_eq!(j["user"]["name"], "Bob");
    assert_eq!(j["user"]["client"], wb.client());
    let mut wc = c.ws(&doc, "main").await;
    assert_eq!(wc.snapshot["users"].as_array().unwrap().len(), 3);
    wa.recv_until(|m| m["t"] == "join").await;
    wb.recv_until(|m| m["t"] == "join").await;

    let data = json!({ "cursor": [1.0, 2.0, 3.0], "tab": "x" });
    wa.send(json!({ "t": "presence", "data": data })).await;
    for w in [&mut wb, &mut wc] {
        let p = w.recv_until(|m| m["t"] == "presence").await;
        assert_eq!(p["data"], data);
        assert_eq!(p["user"], a.id.as_str());
        assert_eq!(p["client"], wa.snapshot["client"]);
    }
    // The sender does not get its own presence back.
    assert!(wa.try_recv(Duration::from_millis(300)).await.is_none());

    // Throttled to ~30/s per connection.
    for i in 0..100 {
        wa.send(json!({ "t": "presence", "data": { "i": i } }))
            .await;
    }
    let mut got = 0;
    while let Some(m) = wb.try_recv(Duration::from_millis(400)).await {
        if m["t"] == "presence" {
            got += 1;
        }
    }
    assert!((1..=60).contains(&got), "throttled presence count {got}");

    // Leave is broadcast.
    let cc = wc.client();
    wc.close().await;
    let l = wa.recv_until(|m| m["t"] == "leave").await;
    assert_eq!(l["client"], cc);
    // Ping/pong keepalive.
    wa.send(json!({ "t": "ping" })).await;
    wa.recv_until(|m| m["t"] == "pong").await;
    wa.close().await;
    wb.close().await;
}

#[tokio::test]
async fn many_clients_and_slow_consumer() {
    let s = TestServer::start().await;
    let a = s.register("Ada", "ada@example.com").await;
    let org = a.first_org().await;
    let (_, doc) = a.new_doc(&org, "default").await;
    let mut clients = Vec::new();
    for _ in 0..12 {
        clients.push(a.ws(&doc, "main").await);
    }
    // One client never reads (slow consumer); it must not block the others.
    let _slow = a.ws(&doc, "main").await;
    let tab = tab_of(&clients[0].snapshot["doc"], "part_studio");
    let mut w0 = clients.remove(0);
    w0.send(json!({ "t": "op", "cseq": 1, "op": add_feature(&tab, "f", "F") }))
        .await;
    for i in 0..1500u64 {
        w0.send(
            json!({ "t": "op", "cseq": i + 2, "op": set_param(&tab, "f", "d", &format!("{i}")) }),
        )
        .await;
    }
    let ops = collect_ops(&mut w0, 1501).await;
    assert_eq!(ops.last().unwrap()["seq"], 1501);
    // Every other client reaches seq 1501, either through the op stream or
    // through a resync snapshot if it fell behind.
    for w in &mut clients {
        let last = w
            .recv_until(|m| (m["t"] == "op" || m["t"] == "snapshot") && m["seq"] == 1501)
            .await;
        if last["t"] == "op" {
            assert_eq!(last["summary"], "Set F d to 1499");
        } else {
            assert_eq!(param(&last["doc"], &tab, "f", "d"), "1499");
        }
    }
}

/// A live client's solver rewrites instances whole (`{...instance, transform}`). If its solve started
/// before another editor deleted the instance, that rewrite must not bring the instance back.
#[tokio::test]
async fn a_stale_rewrite_does_not_resurrect_a_deleted_entry() {
    let s = TestServer::start().await;
    let (a, b, doc) = two_editors(&s).await;
    let mut wa = a.ws(&doc, "main").await;
    let mut wb = b.ws(&doc, "main").await;
    let tab = tab_of(&wa.snapshot["doc"], "part_studio");
    let entry = |id: &str, v: Value| json!({ "op": "set_entry", "tab": tab, "collection": "instances", "id": id, "value": v });

    wa.send(json!({ "t": "op", "cseq": 1, "op": entry("i1", json!({ "name": "Link 1" })) }))
        .await;
    let seen = collect_ops(&mut wa, 1).await[0]["seq"].as_u64().unwrap();
    collect_ops(&mut wb, 1).await;
    // Bob deletes it; Ada's solver, still working from `seen`, then rewrites it with a new pose.
    wb.send(json!({ "t": "op", "cseq": 1, "op": entry("i1", Value::Null) }))
        .await;
    collect_ops(&mut wa, 1).await;
    let stale = json!({ "op": "batch", "ops": [entry("i1", json!({ "name": "Link 1", "transform": [1] }))] });
    wa.send(json!({ "t": "op", "cseq": 2, "base": seen, "op": stale }))
        .await;
    let m = loop {
        let m = wa.recv().await;
        if m["t"] == "reject" || m["t"] == "op" {
            break m;
        }
    };
    assert_eq!(m["t"], "reject", "{m}");
    assert_eq!(m["cseq"], 2);
    assert!(m["error"].as_str().unwrap().contains("deleted"), "{m}");
    let head = a.head(&doc, "main").await;
    assert!(
        head["doc"]["tabs"][&tab]["kind"]["collections"]["instances"]
            .get("i1")
            .is_none()
    );

    // Made after seeing the delete, the same write is a deliberate re-creation and goes through.
    let now = head["seq"].as_u64().unwrap();
    wa.send(json!({ "t": "op", "cseq": 3, "base": now, "op": entry("i1", json!({ "name": "Link 1" })) })).await;
    collect_ops(&mut wa, 1).await;
    wa.close().await;
    wb.close().await;
}
