//! WebSocket endpoint `GET /api/ws/documents/{id}/branches/{branch}`.
//!
//! Each connection is two tasks: the reader (this task) forwards client
//! messages to the branch session; the writer drains the session's broadcast
//! channel plus a small per-connection queue (rejects, pongs) into the socket.
//! A writer that falls behind the broadcast buffer gets a fresh `snapshot`
//! instead of the missed ops; one that cannot write for `SEND_TIMEOUT` is dropped.

use crate::api::{load_doc, Q};
use crate::auth::{authenticate, bearer_token, cookie_token};
use crate::error::{ApiError, ApiResult};
use crate::perm::{Access, Role};
use crate::session::{Edit, Outbound, Participant, SessionError};
use crate::sim_hub::SimRoomKey;
use crate::store::{access, docs, vcs};
use crate::util::user_color;
use crate::vcs::summary::clean_label;
use crate::AppState;
use axum::extract::ws::{Message, Utf8Bytes, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State};
use axum::http::header::{HOST, ORIGIN};
use axum::http::HeaderMap;
use axum::response::Response;
use futures_util::{SinkExt, StreamExt};
use gc_core::Op;
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::{mpsc, oneshot};

const SEND_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_MESSAGE: usize = 16 * 1024 * 1024;
const PRESENCE_PER_SEC: u32 = 30;
const SIM_STATE_PER_SEC: u32 = 60;
const MAX_SIM_TAB_LEN: usize = 128;

#[derive(Deserialize)]
pub struct WsQ {
    /// Session or API token (for clients that cannot set headers).
    pub token: Option<String>,
    /// Share-link token: joins read-only as an anonymous viewer.
    pub share: Option<String>,
    /// Opt-in gzip framing for large JSON snapshots (`?compress=1`).
    pub compress: Option<u8>,
}

#[derive(Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
enum ClientMsg {
    Op {
        cseq: u64,
        // Boxed: an op is far larger than the other messages.
        op: Box<Op>,
        /// What history calls the edit, instead of the generated summary.
        #[serde(default)]
        label: Option<String>,
        /// The last seq this client had applied when it made the op.
        #[serde(default)]
        base: Option<u64>,
        /// Client-generated idempotency key to prevent duplicate commits on reconnect/lag resync.
        #[serde(default)]
        op_id: Option<String>,
    },
    Undo {
        cseq: u64,
    },
    Redo {
        cseq: u64,
    },
    Presence {
        data: Value,
    },
    Ping,
    SimJoin {
        tab: String,
        #[serde(default)]
        is_bridge: bool,
    },
    SimLeave {
        tab: String,
    },
    SimRequestControl {
        tab: String,
    },
    SimLeaveQueue {
        tab: String,
    },
    SimReleaseControl {
        tab: String,
    },
    SimStealControl {
        tab: String,
    },
    SimConfig {
        tab: String,
        max_spectators: u32,
    },
    SimState {
        tab: String,
        seq: u64,
        payload: Value,
    },
    SimStateAck {
        tab: String,
        seq: u64,
    },
    SimControl {
        tab: String,
        action: Value,
    },
}

/// Cookie-authenticated sockets must come from an allowed origin (or the
/// same host) to block cross-site WebSocket hijacking.
fn origin_allowed(st: &AppState, headers: &HeaderMap) -> bool {
    let Some(origin) = headers.get(ORIGIN).and_then(|v| v.to_str().ok()) else {
        return true; // non-browser client
    };
    if st.config.allowed_origins.iter().any(|o| o == origin) {
        return true;
    }
    let host = headers
        .get(HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    origin
        .split_once("://")
        .is_some_and(|(_, rest)| !host.is_empty() && rest == host)
}

pub async fn handler(
    ws: WebSocketUpgrade,
    State(st): State<AppState>,
    Path((doc_id, branch)): Path<(String, String)>,
    Q(q): Q<WsQ>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let token = bearer_token(&headers).or(q.token);
    let token = match token {
        Some(t) => Some(t),
        None => match cookie_token(&headers) {
            Some(t) => {
                if !origin_allowed(&st, &headers) {
                    return Err(ApiError::forbidden("origin not allowed"));
                }
                Some(t)
            }
            None => None,
        },
    };
    let (who, access, auth, visit_uid) = if let Some(t) = token {
        let user = authenticate(&st, t)
            .await?
            .ok_or(ApiError::Unauthorized)?
            .user;
        let (_, access) = load_doc(&st, &user.id, &doc_id, false).await?;
        let uid = user.id.clone();
        (
            Participant {
                color: user_color(&user.id),
                id: user.id,
                name: user.name,
            },
            access,
            WsAuth::User(uid.clone()),
            Some(uid),
        )
    } else if let Some(share) = q.share {
        let tok = share.clone();
        let (linked, can_export) = st
            .db
            .call(move |c| docs::resolve_share_token(c, &tok))
            .await?
            .ok_or(ApiError::Unauthorized)?;
        if linked != doc_id {
            return Err(ApiError::not_found("document"));
        }
        let anon = format!("anon:{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
        (
            Participant {
                color: user_color(&anon),
                id: anon,
                name: "Guest".into(),
            },
            Access {
                role: Role::Viewer,
                can_export,
                org_admin: false,
                plan_locked: false,
                tab_limits: None,
            },
            WsAuth::Share(share),
            None,
        )
    } else {
        return Err(ApiError::Unauthorized);
    };
    let compress = q.compress == Some(1);
    let (did, b) = (doc_id.clone(), branch.clone());
    let branch = st
        .db
        .call(move |c| {
            let resolved = vcs::resolve_branch(c, &did, &b)?;
            if let Some(uid) = visit_uid {
                docs::visit(c, &uid, &did)?;
            }
            Ok(resolved)
        })
        .await?;
    Ok(ws.max_message_size(MAX_MESSAGE).on_upgrade(move |socket| {
        connection(st, socket, doc_id, branch.id, who, access, auth, compress)
    }))
}

#[derive(Clone)]
enum WsAuth {
    User(String),
    Share(String),
}

/// Re-verify that a live WebSocket client still has access to `doc_id`
/// (account enabled, document not deleted/trashed, ACL or share link still valid).
async fn recheck_access(
    st: &AppState,
    doc_id: &str,
    auth: &WsAuth,
) -> Result<Access, &'static str> {
    let did = doc_id.to_string();
    let plugin = st.plugin.clone();
    match auth {
        WsAuth::User(uid) => {
            let uid = uid.clone();
            let res = st
                .db
                .call(move |c| {
                    match plugin.check_account_active(c, &uid) {
                        Ok(()) => {}
                        Err(ApiError::Forbidden(_)) => {
                            return Ok(Err("this account has been disabled"));
                        }
                        Err(e) => return Err(e),
                    }
                    let trashed: Option<Option<i64>> = c
                        .query_row(
                            "SELECT trashed_at FROM documents WHERE id = ?1",
                            [&did],
                            |r| r.get(0),
                        )
                        .optional()?;
                    match trashed {
                        None => return Ok(Err("this document was deleted")),
                        Some(Some(_)) => return Ok(Err("this document was moved to the trash")),
                        Some(None) => {}
                    }
                    match access::document(c, &uid, &did)? {
                        Some(mut a) => {
                            let mut doc = docs::get_document(c, &uid, &did)?;
                            // A plan can lock or unlock the document mid-session (the
                            // trial ends, a payment lands): every write re-reads it.
                            plugin.apply_doc_plan(c, &uid, &mut doc, &mut a)?;
                            Ok(Ok(a))
                        }
                        None => Ok(Err("you no longer have access to this document")),
                    }
                })
                .await;
            match res {
                Ok(inner) => inner,
                Err(_) => Err("access check failed"),
            }
        }
        WsAuth::Share(token) => {
            let tok = token.clone();
            let res = st
                .db
                .call(move |c| match docs::resolve_share_token(c, &tok)? {
                    Some((linked, can_export)) if linked == did => Ok(Ok(Access {
                        role: Role::Viewer,
                        can_export,
                        org_admin: false,
                        plan_locked: false,
                        tab_limits: None,
                    })),
                    _ => Ok(Err("this share link is no longer valid")),
                })
                .await;
            match res {
                Ok(inner) => inner,
                Err(_) => Err("access check failed"),
            }
        }
    }
}

/// How often an open socket re-checks that its account is not disabled.
const ACCOUNT_RECHECK: Duration = Duration::from_secs(30);

struct Limiter {
    window: Instant,
    count: u32,
    max_per_sec: u32,
}

impl Limiter {
    fn new(max_per_sec: u32) -> Self {
        Self {
            window: Instant::now(),
            count: 0,
            max_per_sec,
        }
    }

    fn allow(&mut self) -> bool {
        if self.window.elapsed() >= Duration::from_secs(1) {
            self.window = Instant::now();
            self.count = 0;
        }
        self.count += 1;
        self.count <= self.max_per_sec
    }
}

fn reject(cseq: u64, e: &SessionError) -> Arc<Utf8Bytes> {
    Arc::new(
        json!({ "t": "reject", "cseq": cseq, "error": e.to_string() })
            .to_string()
            .into(),
    )
}

fn sim_error(tab: &str, msg: &str) -> Arc<Utf8Bytes> {
    Arc::new(
        json!({ "t": "sim_error", "tab": tab, "error": msg })
            .to_string()
            .into(),
    )
}

fn valid_sim_tab(tab: &str) -> bool {
    !tab.is_empty() && tab.len() <= MAX_SIM_TAB_LEN
}

const WS_GZIP_THRESHOLD: usize = 16 * 1024;

fn encode_ws_message(text: Utf8Bytes, compress: bool) -> Message {
    if compress && text.len() >= WS_GZIP_THRESHOLD {
        use std::io::Write;
        let mut enc = flate2::write::GzEncoder::new(
            Vec::with_capacity((text.len() / 8).max(1024)),
            flate2::Compression::fast(),
        );
        if enc.write_all(text.as_bytes()).is_ok() {
            if let Ok(gz) = enc.finish() {
                if gz.len() < text.len() {
                    return Message::Binary(gz.into());
                }
            }
        }
    }
    Message::Text(text)
}

#[allow(clippy::too_many_arguments)]
async fn connection(
    st: AppState,
    socket: WebSocket,
    doc_id: String,
    branch_id: String,
    who: Participant,
    access: Access,
    auth: WsAuth,
    compress: bool,
) {
    let (mut sink, mut stream) = socket.split();
    let joined = match st
        .hub
        .join(&doc_id, &branch_id, who.clone(), access.role)
        .await
    {
        Ok(j) => j,
        Err(e) => {
            let msg = json!({ "t": "error", "error": e.to_string() }).to_string();
            let _ = sink.send(Message::Text(msg.into())).await;
            let _ = sink.close().await;
            return;
        }
    };
    let client = joined.client;
    let mut recheck_rx = joined.recheck;
    let (local_tx, mut local_rx) = mpsc::channel::<Arc<Utf8Bytes>>(64);
    let (writer_done_tx, mut writer_done_rx) = oneshot::channel::<()>();

    let hub = st.hub.clone();
    let (d2, b2) = (doc_id.clone(), branch_id.clone());
    let mut rx = joined.rx;
    let first = joined.snapshot;
    let writer = tokio::spawn(async move {
        let _done = writer_done_tx;
        if !matches!(
            tokio::time::timeout(SEND_TIMEOUT, sink.send(encode_ws_message(first, compress))).await,
            Ok(Ok(()))
        ) {
            return;
        }
        // Ops at or below this seq are already contained in the last snapshot.
        let mut min_seq = 0u64;
        loop {
            let (text, close_after) = tokio::select! {
                biased;
                m = local_rx.recv() => match m {
                    Some(t) => ((*t).clone(), false),
                    None => break,
                },
                r = rx.recv() => match r {
                    Ok(out) => {
                        let out: Arc<Outbound> = out;
                        if out.except == Some(client) || out.seq.is_some_and(|s| s <= min_seq) {
                            continue;
                        }
                        (out.text.clone(), out.close)
                    }
                    Err(RecvError::Lagged(n)) => {
                        tracing::debug!(client, skipped = n, "slow websocket consumer, resyncing");
                        rx = rx.resubscribe();
                        match hub.snapshot(&d2, &b2, client).await {
                            Ok((seq, snap)) => {
                                min_seq = seq;
                                (snap, false)
                            }
                            Err(_) => break,
                        }
                    }
                    Err(RecvError::Closed) => break,
                },
            };
            match tokio::time::timeout(SEND_TIMEOUT, sink.send(encode_ws_message(text, compress)))
                .await
            {
                Ok(Ok(())) => {
                    if close_after {
                        break;
                    }
                }
                _ => break,
            }
        }
        let _ = sink.close().await;
    });

    let mut limiter = Limiter::new(PRESENCE_PER_SEC);
    let mut sim_state_limiter = Limiter::new(SIM_STATE_PER_SEC);
    let mut current_can_edit = access.can_edit();
    // Re-check permissions periodically and on live ACL/share/account events:
    // idle watchers must stop receiving edits and revoked editors cannot write.
    let mut recheck = tokio::time::interval_at(
        tokio::time::Instant::now() + ACCOUNT_RECHECK,
        ACCOUNT_RECHECK,
    );
    recheck.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        let msg = tokio::select! {
            biased;
            _ = &mut writer_done_rx => break,
            r = recheck_rx.changed() => {
                if r.is_err() {
                    break;
                }
                match recheck_access(&st, &doc_id, &auth).await {
                    Ok(a) => {
                        if a.can_edit() != current_can_edit {
                            current_can_edit = a.can_edit();
                            st.sim_hub.update_can_edit(&doc_id, &branch_id, client, current_can_edit);
                        }
                    }
                    Err(reason) => {
                        let m = json!({ "t": "error", "error": reason });
                        let _ = local_tx.send(Arc::new(m.to_string().into())).await;
                        break;
                    }
                }
                continue;
            }
            _ = recheck.tick() => {
                match recheck_access(&st, &doc_id, &auth).await {
                    Ok(a) => {
                        if a.can_edit() != current_can_edit {
                            current_can_edit = a.can_edit();
                            st.sim_hub.update_can_edit(&doc_id, &branch_id, client, current_can_edit);
                        }
                    }
                    Err(reason) => {
                        let m = json!({ "t": "error", "error": reason });
                        let _ = local_tx.send(Arc::new(m.to_string().into())).await;
                        break;
                    }
                }
                continue;
            }
            m = stream.next() => match m {
                Some(m) => m,
                None => break,
            },
        };
        if writer.is_finished() {
            break;
        }
        let text = match msg {
            Ok(Message::Text(t)) => t,
            Ok(Message::Close(_)) | Err(_) => break,
            Ok(_) => continue,
        };
        let raw: Value = match serde_json::from_str(&text) {
            Ok(v) => v,
            Err(e) => {
                let m = json!({ "t": "error", "error": format!("invalid JSON: {e}") });
                let _ = local_tx.send(Arc::new(m.to_string().into())).await;
                continue;
            }
        };
        let cseq = raw.get("cseq").and_then(Value::as_u64);
        let parsed: ClientMsg = match serde_json::from_value(raw) {
            Ok(m) => m,
            Err(e) => {
                let m = match cseq {
                    Some(c) => {
                        json!({ "t": "reject", "cseq": c, "error": format!("invalid message: {e}") })
                    }
                    None => json!({ "t": "error", "error": format!("invalid message: {e}") }),
                };
                let _ = local_tx.send(Arc::new(m.to_string().into())).await;
                continue;
            }
        };
        let (cseq, op_id, edit) = match parsed {
            ClientMsg::Op {
                cseq,
                op,
                label,
                base,
                op_id,
            } => {
                let op_id = op_id.and_then(|s| {
                    let t = s.trim();
                    if t.is_empty() {
                        None
                    } else {
                        Some(t.to_string())
                    }
                });
                if op_id.as_deref().is_some_and(|s| s.len() > 128) {
                    let e = SessionError::Invalid("op_id exceeds maximum length".into());
                    let _ = local_tx.send(reject(cseq, &e)).await;
                    continue;
                }
                (
                    cseq,
                    op_id.clone(),
                    Edit::Op {
                        op: *op,
                        summary: clean_label(label.as_deref()),
                        bypass_protection: false,
                        expect_seq: None,
                        base,
                        op_id,
                    },
                )
            }
            ClientMsg::Undo { cseq } => (cseq, None, Edit::Undo),
            ClientMsg::Redo { cseq } => (cseq, None, Edit::Redo),
            ClientMsg::Presence { data } => {
                if limiter.allow() {
                    let data = sanitize_presence(data);
                    st.hub.send_presence(&branch_id, client, &who.id, data);
                }
                continue;
            }
            ClientMsg::Ping => {
                let _ = local_tx.send(Arc::new(r#"{"t":"pong"}"#.into())).await;
                continue;
            }
            ClientMsg::SimJoin { tab, is_bridge } => {
                if !valid_sim_tab(&tab) {
                    let _ = local_tx.send(sim_error(&tab, "invalid tab id")).await;
                    continue;
                }
                let key = SimRoomKey::new(&doc_id, &branch_id, tab);
                st.sim_hub.join(
                    key,
                    client,
                    who.clone(),
                    current_can_edit,
                    local_tx.clone(),
                    is_bridge,
                );
                continue;
            }
            ClientMsg::SimLeave { tab } => {
                if valid_sim_tab(&tab) {
                    let key = SimRoomKey::new(&doc_id, &branch_id, tab);
                    st.sim_hub.leave(&key, client);
                }
                continue;
            }
            ClientMsg::SimRequestControl { tab } => {
                if valid_sim_tab(&tab) {
                    let key = SimRoomKey::new(&doc_id, &branch_id, &tab);
                    if let Err(err) = st.sim_hub.request_control(&key, client) {
                        let _ = local_tx.send(sim_error(&tab, err)).await;
                    }
                }
                continue;
            }
            ClientMsg::SimLeaveQueue { tab } => {
                if valid_sim_tab(&tab) {
                    let key = SimRoomKey::new(&doc_id, &branch_id, tab);
                    st.sim_hub.leave_queue(&key, client);
                }
                continue;
            }
            ClientMsg::SimReleaseControl { tab } => {
                if valid_sim_tab(&tab) {
                    let key = SimRoomKey::new(&doc_id, &branch_id, tab);
                    st.sim_hub.release_control(&key, client);
                }
                continue;
            }
            ClientMsg::SimStealControl { tab } => {
                if valid_sim_tab(&tab) {
                    let key = SimRoomKey::new(&doc_id, &branch_id, &tab);
                    if let Err(err) = st.sim_hub.steal_control(&key, client) {
                        let _ = local_tx.send(sim_error(&tab, err)).await;
                    }
                }
                continue;
            }
            ClientMsg::SimConfig {
                tab,
                max_spectators,
            } => {
                if valid_sim_tab(&tab) {
                    let key = SimRoomKey::new(&doc_id, &branch_id, &tab);
                    if let Err(err) = st.sim_hub.set_max_spectators(&key, client, max_spectators) {
                        let _ = local_tx.send(sim_error(&tab, err)).await;
                    }
                }
                continue;
            }
            ClientMsg::SimState { tab, seq, payload } => {
                if valid_sim_tab(&tab) && sim_state_limiter.allow() {
                    let key = SimRoomKey::new(&doc_id, &branch_id, tab);
                    st.sim_hub.publish_state(&key, client, payload, seq);
                }
                continue;
            }
            ClientMsg::SimStateAck { tab, seq } => {
                if valid_sim_tab(&tab) {
                    let key = SimRoomKey::new(&doc_id, &branch_id, tab);
                    st.sim_hub.ack_state(&key, client, seq);
                }
                continue;
            }
            ClientMsg::SimControl { tab, action } => {
                if valid_sim_tab(&tab) {
                    let key = SimRoomKey::new(&doc_id, &branch_id, &tab);
                    if let Err(err) = st.sim_hub.send_control(&key, client, action) {
                        let _ = local_tx.send(sim_error(&tab, err)).await;
                    }
                }
                continue;
            }
        };
        // Re-check live permissions right before applying any write.
        let access = match recheck_access(&st, &doc_id, &auth).await {
            Ok(a) => {
                if a.can_edit() != current_can_edit {
                    current_can_edit = a.can_edit();
                    st.sim_hub
                        .update_can_edit(&doc_id, &branch_id, client, current_can_edit);
                }
                a
            }
            Err(reason) => {
                let m = json!({ "t": "error", "error": reason });
                let _ = local_tx.send(Arc::new(m.to_string().into())).await;
                break;
            }
        };
        if !access.can_edit() {
            let e = SessionError::Forbidden(format!("a {} cannot edit this document", access.role));
            let _ = local_tx.send(reject(cseq, &e)).await;
            continue;
        }
        match st
            .hub
            .edit(
                &doc_id,
                &branch_id,
                client,
                &who.id,
                access,
                Some(cseq),
                edit,
            )
            .await
        {
            Ok(applied) if applied.duplicate => {
                let ack = json!({
                    "t": "ack",
                    "cseq": cseq,
                    "seq": applied.seq,
                    "op_id": op_id,
                    "duplicate": true,
                });
                let _ = local_tx.send(Arc::new(ack.to_string().into())).await;
            }
            Ok(_) => {}
            Err(e) => {
                let _ = local_tx.send(reject(cseq, &e)).await;
            }
        }
    }
    // Leave simulation rooms BEFORE dropping local_tx so sim_hub releases its
    // cloned sender and the writer task sees local_rx close cleanly.
    st.sim_hub.leave_branch(&doc_id, &branch_id, client);
    // Closing the local queue ends the writer once it has flushed it.
    drop(local_tx);
    st.hub.leave(&branch_id, client).await;
    let abort = writer.abort_handle();
    let _ = tokio::time::timeout(Duration::from_millis(500), writer).await;
    abort.abort();
}

/// Drop feature-list and selection keys from ephemeral presence payloads so
/// collaboration only relays view/follow state without tracking edited items.
fn sanitize_presence(mut data: Value) -> Value {
    if let Some(obj) = data.as_object_mut() {
        obj.remove("feature");
        obj.remove("selection");
    }
    data
}

#[cfg(test)]
mod tests {
    use super::{sanitize_presence, ClientMsg};
    use serde_json::json;

    #[test]
    fn sanitize_presence_strips_feature_and_selection() {
        let out = sanitize_presence(json!({
            "tab": "t1",
            "camera": [0, 0, 0, 100, 0, 1],
            "feature": "f-extrude-1",
            "selection": ["face:1", "edge:2"]
        }));
        assert_eq!(out, json!({ "tab": "t1", "camera": [0, 0, 0, 100, 0, 1] }));
    }

    #[test]
    fn sim_client_messages_deserialize() {
        assert!(matches!(
            serde_json::from_value::<ClientMsg>(json!({"t": "sim_join", "tab": "s1"})).unwrap(),
            ClientMsg::SimJoin { ref tab, is_bridge: false } if tab == "s1"
        ));
        assert!(matches!(
            serde_json::from_value::<ClientMsg>(
                json!({"t": "sim_join", "tab": "s1", "is_bridge": true})
            )
            .unwrap(),
            ClientMsg::SimJoin { ref tab, is_bridge: true } if tab == "s1"
        ));
        assert!(matches!(
            serde_json::from_value::<ClientMsg>(json!({"t": "sim_leave", "tab": "s1"})).unwrap(),
            ClientMsg::SimLeave { ref tab } if tab == "s1"
        ));
        assert!(matches!(
            serde_json::from_value::<ClientMsg>(json!({"t": "sim_request_control", "tab": "s1"}))
                .unwrap(),
            ClientMsg::SimRequestControl { ref tab } if tab == "s1"
        ));
        assert!(matches!(
            serde_json::from_value::<ClientMsg>(json!({"t": "sim_leave_queue", "tab": "s1"}))
                .unwrap(),
            ClientMsg::SimLeaveQueue { ref tab } if tab == "s1"
        ));
        assert!(matches!(
            serde_json::from_value::<ClientMsg>(json!({"t": "sim_release_control", "tab": "s1"}))
                .unwrap(),
            ClientMsg::SimReleaseControl { ref tab } if tab == "s1"
        ));
        assert!(matches!(
            serde_json::from_value::<ClientMsg>(json!({"t": "sim_steal_control", "tab": "s1"}))
                .unwrap(),
            ClientMsg::SimStealControl { ref tab } if tab == "s1"
        ));
        assert!(matches!(
            serde_json::from_value::<ClientMsg>(
                json!({"t": "sim_config", "tab": "s1", "max_spectators": 12})
            )
            .unwrap(),
            ClientMsg::SimConfig { ref tab, max_spectators: 12 } if tab == "s1"
        ));
        assert!(matches!(
            serde_json::from_value::<ClientMsg>(
                json!({"t": "sim_state", "tab": "s1", "seq": 7, "payload": {"qpos": [0.1]}})
            )
            .unwrap(),
            ClientMsg::SimState { ref tab, seq: 7, .. } if tab == "s1"
        ));
        assert!(matches!(
            serde_json::from_value::<ClientMsg>(
                json!({"t": "sim_state_ack", "tab": "s1", "seq": 7})
            )
            .unwrap(),
            ClientMsg::SimStateAck { ref tab, seq: 7 } if tab == "s1"
        ));
        assert!(matches!(
            serde_json::from_value::<ClientMsg>(
                json!({"t": "sim_control", "tab": "s1", "action": {"cmd": "play"}})
            )
            .unwrap(),
            ClientMsg::SimControl { ref tab, .. } if tab == "s1"
        ));
    }
}
