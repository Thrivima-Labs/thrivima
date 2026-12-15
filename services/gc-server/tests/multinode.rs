//! Two gc-server nodes on one database behave as one service: shared login
//! rate limits, collaborative edits from both nodes converging on one dense op
//! log, and comment notices crossing nodes.
//!
//! The same scenario runs twice: two servers in this process (each with its
//! own database connection), and two real `gc-server` processes.

mod common;

use common::*;
use gc_core::{apply, Document, Op};
use reqwest::StatusCode;
use serde_json::{json, Value};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

const PUBLIC: &str = "http://cad.cluster.test";
const MAX_ATTEMPTS: u32 = 4;

async fn ops_until(ws: &mut Ws, n: usize) -> Vec<Value> {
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
        assert_eq!(seq, last + 1, "dense, ordered seqs across nodes");
        last = seq;
        let op: Op = serde_json::from_value(m["op"].clone()).unwrap();
        apply(&mut doc, &op).unwrap();
    }
    doc
}

async fn login_status(base: &str, email: &str, password: &str) -> StatusCode {
    Client::anonymous(base)
        .post(format!("{base}/api/auth/login"))
        .json(&json!({ "email": email, "password": password }))
        .send()
        .await
        .unwrap()
        .status()
}

/// The whole scenario against two node URLs.
async fn scenario(a: &str, b: &str) {
    // People: Ada signs up on A, Bob on B; each is visible to the other node.
    let ada = Client::register(a, "Ada", "ada@acme.test").await;
    let bob = Client::register(b, "Bob", "bob@acme.test").await;
    let ada_on_b = Client::login(b, "ada@acme.test").await;
    assert_eq!(ada_on_b.id, ada.id);

    // Login rate limit: attempts on either node count against one bucket.
    // Carol has an account: an unknown email is a different answer (404, no_account).
    Client::register(a, "Carol", "carol@acme.test").await;
    for (i, node) in [a, b, a, b].iter().enumerate() {
        assert_eq!(
            login_status(node, "carol@acme.test", "wrong password").await,
            StatusCode::UNAUTHORIZED,
            "attempt {i}"
        );
    }
    assert_eq!(
        login_status(a, "carol@acme.test", "wrong password").await,
        StatusCode::TOO_MANY_REQUESTS,
        "the fifth attempt is refused although each node saw only two or three"
    );

    // Collaboration: Ada edits through A, Bob through B, at the same time.
    let org = ada.first_org().await;
    let (_, doc) = ada.new_doc(&org, "default").await;
    ada.share(&doc, "bob@acme.test", "editor").await;
    let mut wa = ada.ws(&doc, "main").await;
    let mut wb = bob.ws(&doc, "main").await;
    let tab = tab_of(&wa.snapshot["doc"], "part_studio");
    wa.send(json!({ "t": "op", "cseq": 0, "op": add_feature(&tab, "fa", "Extrude A") }))
        .await;
    wb.send(json!({ "t": "op", "cseq": 0, "op": add_feature(&tab, "fb", "Extrude B") }))
        .await;
    let first_a = ops_until(&mut wa, 2).await;
    let first_b = ops_until(&mut wb, 2).await;
    let snap_a = wa.snapshot.clone();
    let snap_b = wb.snapshot.clone();
    const N: u64 = 15;
    let send_a = async {
        for i in 1..=N {
            wa.send(json!({ "t": "op", "cseq": i, "op": set_param(&tab, "fa", "depth", &format!("{i} mm")) }))
                .await;
        }
        ops_until(&mut wa, 2 * N as usize).await
    };
    let send_b = async {
        for i in 1..=N {
            wb.send(json!({ "t": "op", "cseq": i, "op": set_param(&tab, "fb", "shared", &format!("b{i}")) }))
                .await;
        }
        ops_until(&mut wb, 2 * N as usize).await
    };
    let (rest_a, rest_b) = tokio::join!(send_a, send_b);
    let all_a: Vec<Value> = first_a.into_iter().chain(rest_a).collect();
    let all_b: Vec<Value> = first_b.into_iter().chain(rest_b).collect();
    let doc_a = replay(&snap_a, &all_a);
    let doc_b = replay(&snap_b, &all_b);
    assert_eq!(
        serde_json::to_value(&doc_a).unwrap(),
        serde_json::to_value(&doc_b).unwrap(),
        "clients on both nodes converge"
    );
    let head_a = ada.head(&doc, "main").await;
    let head_b = bob.head(&doc, "main").await;
    assert_eq!(head_a["seq"], head_b["seq"]);
    assert_eq!(
        head_a["seq"].as_u64().unwrap(),
        snap_a["seq"].as_u64().unwrap() + 2 + 2 * N
    );
    assert_eq!(
        head_a["doc"], head_b["doc"],
        "both nodes serve the same head"
    );
    assert_eq!(head_a["doc"], serde_json::to_value(&doc_a).unwrap());
    // A REST edit on B reaches a client of A with nobody editing on A.
    let seq = bob
        .op(&doc, "main", set_param(&tab, "fa", "depth", "99 mm"))
        .await;
    let m = wa
        .recv_until(|m| m["t"] == "op" && m["seq"].as_u64() == Some(seq))
        .await;
    assert_eq!(m["client"], 0, "a peer op is nobody's echo here");

    // Comment notices cross nodes.
    bob.ok_post(
        &format!("/api/documents/{doc}/comments"),
        json!({ "body": "Looks good" }),
    )
    .await;
    let c = wa.recv_until(|m| m["t"] == "comment").await;
    assert!(c.to_string().contains("Looks good"), "{c}");
    wa.close().await;
    wb.close().await;
    drop(bob);
}

fn tweak(c: &mut gc_server::Config) {
    c.public_url = Some(PUBLIC.into());
    c.login_max_attempts = MAX_ATTEMPTS;
    c.peer_poll_ms = 100;
}

#[tokio::test]
async fn two_nodes_in_one_process() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("shared.db");
    let a = start_server(&db, tweak).await;
    let b = start_server(&db, tweak).await;
    scenario(&a.url(), &b.url()).await;
}

struct Node(Child);

impl Drop for Node {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

async fn spawn_node(db: &std::path::Path, dir: &std::path::Path) -> (Node, String) {
    let port = free_port();
    let child = Command::new(env!("CARGO_BIN_EXE_gc-server"))
        .args(["--bind", &format!("127.0.0.1:{port}")])
        .arg("--db")
        .arg(db)
        .arg("--data-dir")
        .arg(dir)
        .args(["--secret-key", "shared cluster test key"])
        .args(["--public-url", PUBLIC])
        .args(["--login-max-attempts", &MAX_ATTEMPTS.to_string()])
        .args(["--peer-poll-ms", "100"])
        .env("RUST_LOG", "warn")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("start gc-server");
    let node = Node(child);
    let url = format!("http://127.0.0.1:{port}");
    for _ in 0..200 {
        if reqwest::get(format!("{url}/api/health"))
            .await
            .is_ok_and(|r| r.status().is_success())
        {
            return (node, url);
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("gc-server on {url} did not start");
}

#[tokio::test]
async fn two_server_processes() {
    gc_server::init_tls();
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("shared.db");
    // Start one first so the second opens an initialised database.
    let (_a, a) = spawn_node(&db, dir.path()).await;
    let (_b, b) = spawn_node(&db, dir.path()).await;
    scenario(&a, &b).await;
}
