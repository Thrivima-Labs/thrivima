//! Test harness: start a server on an ephemeral port with a temp database,
//! HTTP clients with cookie jars, and WebSocket clients.

#![allow(dead_code)]

use futures_util::{SinkExt, StreamExt};
use gc_server::{Config, Server};
use reqwest::StatusCode;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

pub struct TestServer {
    pub server: Server,
    pub url: String,
    pub dir: tempfile::TempDir,
}

impl TestServer {
    pub async fn start() -> Self {
        Self::start_with(|_| {}).await
    }

    pub async fn start_with(tweak: impl FnOnce(&mut Config)) -> Self {
        let dir = tempfile::tempdir().expect("tempdir");
        let server = start_server(&dir.path().join("test.db"), tweak).await;
        Self {
            url: server.url(),
            server,
            dir,
        }
    }

    pub fn db_path(&self) -> PathBuf {
        self.dir.path().join("test.db")
    }

    pub async fn register(&self, name: &str, email: &str) -> Client {
        Client::register(&self.url, name, email).await
    }

    pub async fn register_with_invite(
        &self,
        name: &str,
        email: &str,
        invite_token: &str,
    ) -> Client {
        Client::register_with_invite(&self.url, name, email, invite_token).await
    }
}

pub async fn start_server(db: &Path, tweak: impl FnOnce(&mut Config)) -> Server {
    let mut cfg = Config::for_tests(db);
    tweak(&mut cfg);
    gc_server::start(cfg).await.expect("server starts")
}

pub struct Client {
    pub http: reqwest::Client,
    pub base: String,
    pub token: String,
    pub user: Value,
    pub id: String,
}

pub const PASSWORD: &str = "correct horse battery";

impl Client {
    pub fn anonymous(base: &str) -> reqwest::Client {
        let _ = base;
        gc_server::init_tls();
        reqwest::Client::builder()
            .cookie_store(true)
            .build()
            .expect("client")
    }

    pub async fn register(base: &str, name: &str, email: &str) -> Client {
        Self::register_body(base, name, email, None).await
    }

    pub async fn register_with_invite(
        base: &str,
        name: &str,
        email: &str,
        invite_token: &str,
    ) -> Client {
        Self::register_body(base, name, email, Some(invite_token)).await
    }

    async fn register_body(
        base: &str,
        name: &str,
        email: &str,
        invite_token: Option<&str>,
    ) -> Client {
        let http = Self::anonymous(base);
        let mut body = json!({ "name": name, "email": email, "password": PASSWORD });
        if let Some(tok) = invite_token {
            body["invite_token"] = json!(tok);
        }
        let r = http
            .post(format!("{base}/api/auth/register"))
            .json(&body)
            .send()
            .await
            .expect("register request");
        assert_eq!(r.status(), StatusCode::CREATED, "register {email}");
        let v: Value = r.json().await.expect("json");
        Client {
            http,
            base: base.to_string(),
            token: v["token"].as_str().unwrap().to_string(),
            id: v["user"]["id"].as_str().unwrap().to_string(),
            user: v["user"].clone(),
        }
    }

    pub async fn login(base: &str, email: &str) -> Client {
        let http = Self::anonymous(base);
        let r = http
            .post(format!("{base}/api/auth/login"))
            .json(&json!({ "email": email, "password": PASSWORD }))
            .send()
            .await
            .expect("login request");
        assert_eq!(r.status(), StatusCode::OK, "login {email}");
        let v: Value = r.json().await.expect("json");
        Client {
            http,
            base: base.to_string(),
            token: v["token"].as_str().unwrap().to_string(),
            id: v["user"]["id"].as_str().unwrap().to_string(),
            user: v["user"].clone(),
        }
    }

    async fn send(&self, rb: reqwest::RequestBuilder) -> (StatusCode, Value) {
        let r = rb.send().await.expect("request");
        let status = r.status();
        let text = r.text().await.unwrap_or_default();
        let v = serde_json::from_str(&text).unwrap_or(Value::String(text));
        (status, v)
    }

    /// Requests use the session cookie set at register/login.
    pub async fn get(&self, path: &str) -> (StatusCode, Value) {
        self.send(self.http.get(format!("{}{path}", self.base)))
            .await
    }

    pub async fn post(&self, path: &str, body: Value) -> (StatusCode, Value) {
        self.send(self.http.post(format!("{}{path}", self.base)).json(&body))
            .await
    }

    pub async fn put(&self, path: &str, body: Value) -> (StatusCode, Value) {
        self.send(self.http.put(format!("{}{path}", self.base)).json(&body))
            .await
    }

    pub async fn patch(&self, path: &str, body: Value) -> (StatusCode, Value) {
        self.send(self.http.patch(format!("{}{path}", self.base)).json(&body))
            .await
    }

    pub async fn delete(&self, path: &str) -> (StatusCode, Value) {
        self.send(self.http.delete(format!("{}{path}", self.base)))
            .await
    }

    /// Expect 2xx and return the body.
    pub async fn ok_get(&self, path: &str) -> Value {
        let (s, v) = self.get(path).await;
        assert!(s.is_success(), "GET {path}: {s} {v}");
        v
    }

    pub async fn ok_post(&self, path: &str, body: Value) -> Value {
        let (s, v) = self.post(path, body).await;
        assert!(s.is_success(), "POST {path}: {s} {v}");
        v
    }

    pub async fn ok_put(&self, path: &str, body: Value) -> Value {
        let (s, v) = self.put(path, body).await;
        assert!(s.is_success(), "PUT {path}: {s} {v}");
        v
    }

    pub async fn ok_patch(&self, path: &str, body: Value) -> Value {
        let (s, v) = self.patch(path, body).await;
        assert!(s.is_success(), "PATCH {path}: {s} {v}");
        v
    }

    pub async fn first_org(&self) -> String {
        let me = self.ok_get("/api/auth/me").await;
        me["orgs"][0]["id"].as_str().unwrap().to_string()
    }

    /// Create a project in `org` and a document from `template` in it.
    pub async fn new_doc(&self, org: &str, template: &str) -> (String, String) {
        let p = self
            .ok_post("/api/projects", json!({ "org_id": org, "name": "Project" }))
            .await;
        let pid = p["id"].as_str().unwrap().to_string();
        let d = self
            .ok_post(
                "/api/documents",
                json!({ "project_id": pid, "name": "Bracket", "template": template }),
            )
            .await;
        (pid, d["id"].as_str().unwrap().to_string())
    }

    pub async fn share(&self, doc: &str, email: &str, role: &str) {
        self.ok_put(
            &format!("/api/documents/{doc}/permissions"),
            json!({ "email": email, "role": role }),
        )
        .await;
    }

    pub async fn ws(&self, doc: &str, branch: &str) -> Ws {
        Ws::connect(&self.base, doc, branch, &format!("token={}", self.token))
            .await
            .expect("ws connects")
    }

    /// Apply an op through REST; returns the new seq.
    pub async fn op(&self, doc: &str, branch: &str, op: Value) -> u64 {
        let v = self
            .ok_post(
                &format!("/api/documents/{doc}/branches/{branch}/ops"),
                json!({ "op": op }),
            )
            .await;
        v["seq"].as_u64().unwrap()
    }

    pub async fn head(&self, doc: &str, branch: &str) -> Value {
        self.ok_get(&format!("/api/documents/{doc}/branches/{branch}"))
            .await
    }
}

pub struct Ws {
    pub stream: WebSocketStream<MaybeTlsStream<TcpStream>>,
    /// The join snapshot.
    pub snapshot: Value,
}

impl Ws {
    pub async fn connect(base: &str, doc: &str, branch: &str, query: &str) -> Result<Ws, String> {
        let url = format!(
            "{}/api/ws/documents/{doc}/branches/{branch}?{query}",
            base.replacen("http://", "ws://", 1)
        );
        let (stream, _) = tokio_tungstenite::connect_async(url)
            .await
            .map_err(|e| e.to_string())?;
        let mut ws = Ws {
            stream,
            snapshot: Value::Null,
        };
        let snap = ws.recv().await;
        assert_eq!(snap["t"], "snapshot", "first message is a snapshot: {snap}");
        ws.snapshot = snap;
        Ok(ws)
    }

    pub fn client(&self) -> u64 {
        self.snapshot["client"].as_u64().unwrap()
    }

    pub async fn send(&mut self, v: Value) {
        self.stream
            .send(Message::Text(v.to_string().into()))
            .await
            .expect("ws send");
    }

    pub async fn try_recv(&mut self, wait: Duration) -> Option<Value> {
        loop {
            let m = tokio::time::timeout(wait, self.stream.next())
                .await
                .ok()??;
            match m.expect("ws message") {
                Message::Text(t) => return Some(serde_json::from_str(t.as_str()).expect("json")),
                Message::Close(_) => return None,
                _ => continue,
            }
        }
    }

    pub async fn recv(&mut self) -> Value {
        self.try_recv(Duration::from_secs(10))
            .await
            .expect("expected a websocket message")
    }

    /// Receive until a message satisfies `pred`; returns it (others are dropped).
    pub async fn recv_until(&mut self, pred: impl Fn(&Value) -> bool) -> Value {
        loop {
            let m = self.recv().await;
            if pred(&m) {
                return m;
            }
        }
    }

    pub async fn close(mut self) {
        let _ = self.stream.close(None).await;
    }
}

/// The id of the first tab of the given type in a document JSON.
pub fn tab_of(doc: &Value, kind: &str) -> String {
    doc["tabs"]
        .as_object()
        .unwrap()
        .iter()
        .find(|(_, t)| t["kind"]["type"] == kind)
        .map(|(id, _)| id.clone())
        .unwrap_or_else(|| panic!("no {kind} tab in {doc}"))
}

pub fn add_feature(tab: &str, id: &str, name: &str) -> Value {
    json!({
        "op": "add_feature",
        "tab": tab,
        "feature": { "id": id, "name": name, "order": format!("V{id}"), "kind": "extrude", "params": {}, "suppressed": false }
    })
}

pub fn set_param(tab: &str, feature: &str, key: &str, expr: &str) -> Value {
    json!({ "op": "set_param", "tab": tab, "feature": feature, "key": key, "value": { "t": "expr", "v": expr } })
}

pub fn param(doc: &Value, tab: &str, feature: &str, key: &str) -> Value {
    doc["tabs"][tab]["kind"]["features"][feature]["params"][key]["v"].clone()
}
