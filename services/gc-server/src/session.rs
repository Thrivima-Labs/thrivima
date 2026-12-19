//! Branch sessions: one actor (tokio task) per open branch owns the head
//! document, sequences every edit, persists it, then fans it out.
//!
//! All writes to a branch go through its actor (WebSocket ops, REST ops,
//! merges), so the server is the single authority on op order. Actors are
//! spawned on demand and exit after `idle` without connected clients; a
//! request that races with an exiting actor gets `Retry` and is re-sent to a
//! fresh one (the old actor has finished all writes before it starts
//! refusing work, so the new one loads a consistent state from the database).

use crate::cluster;
use crate::error::ApiError;
use crate::perm::{Access, Role, TabLimits};
use crate::store::vcs::{self, NewOp, OpKind};
use crate::store::Db;
use crate::util::now_ms;
use crate::vcs::links::{self, DocLink};
use crate::vcs::summary::summarize;
use crate::vcs::tombstones::Tombstones;
use crate::vcs::undo::UndoStacks;
use axum::extract::ws::Utf8Bytes;
use gc_core::{apply, Document, Op};
use rusqlite::OptionalExtension;
use serde::Serialize;
use serde_json::json;
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::{broadcast, mpsc, oneshot, watch};

/// Undo history depth reconstructed when a session loads.
const UNDO_WINDOW: u64 = 2000;
/// Attempts to append an edit when other nodes keep winning the branch head.
const PEER_RETRIES: usize = 16;
/// Per-session fan-out buffer; receivers further behind get a resync snapshot.
const BROADCAST_CAPACITY: usize = 1024;
/// Bounded per-session history of recently committed `op_id`s for reconnect/lag deduplication.
const RECENT_OP_IDS: usize = 512;

/// A pre-serialised server→client message shared by all receivers.
#[derive(Debug)]
pub struct Outbound {
    /// Op sequence number, used to skip ops already contained in a resync snapshot.
    pub seq: Option<u64>,
    /// Do not deliver to this client (presence and join echo suppression).
    pub except: Option<u32>,
    pub text: Utf8Bytes,
    /// When true, the socket writer closes the WebSocket immediately after sending `text`.
    pub close: bool,
}

pub type Bcast = broadcast::Sender<Arc<Outbound>>;

#[derive(Debug, Clone, Serialize)]
pub struct Participant {
    pub id: String,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone)]
pub enum SessionError {
    /// The session is shutting down; resend to a fresh one.
    Retry,
    /// `expect_seq` did not match the branch head.
    Stale,
    Forbidden(String),
    Invalid(String),
    /// The branch is not in the state the request assumed (a stale `to_seq`).
    Conflict(String),
    Internal(String),
    /// Over a free-plan limit (a Component or an Assembly too many): 402.
    PaymentRequired(String),
}

impl std::fmt::Display for SessionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SessionError::Retry => f.write_str("session restarting, retry"),
            SessionError::Stale => f.write_str("branch head moved"),
            SessionError::Forbidden(m)
            | SessionError::Invalid(m)
            | SessionError::Conflict(m)
            | SessionError::Internal(m)
            | SessionError::PaymentRequired(m) => f.write_str(m),
        }
    }
}

impl From<SessionError> for ApiError {
    fn from(e: SessionError) -> Self {
        match e {
            SessionError::Forbidden(m) => ApiError::Forbidden(m),
            SessionError::Invalid(m) => ApiError::BadRequest(m),
            SessionError::Retry => ApiError::Internal("session unavailable".into()),
            SessionError::Stale => ApiError::Conflict("branch head moved; retry".into()),
            SessionError::Conflict(m) => ApiError::Conflict(m),
            SessionError::Internal(m) => ApiError::Internal(m),
            SessionError::PaymentRequired(message) => ApiError::PaymentRequired {
                message,
                details: json!({ "reason": "free_plan_tab_limit" }),
            },
        }
    }
}

/// The Components (Part Studios) and Assemblies in a document.
pub fn tab_counts(doc: &Document) -> (i64, i64) {
    let mut n = (0, 0);
    for t in doc.tabs.values() {
        match t.kind {
            gc_core::TabKind::PartStudio(_) => n.0 += 1,
            gc_core::TabKind::Assembly(_) => n.1 += 1,
            _ => {}
        }
    }
    n
}

/// The free plan's tab limits for one edit: what `head` would hold after `op`.
/// Only a kind the edit adds is checked, so an over-limit document (one made
/// during the trial) stays editable but cannot grow.
fn check_tab_limits(head: &Document, op: &Op, limits: TabLimits) -> Result<(), SessionError> {
    fn walk(op: &Op, add: &mut (i64, i64), deleted: &mut Vec<String>) {
        match op {
            Op::CreateTab { tab } => match tab.kind {
                gc_core::TabKind::PartStudio(_) => add.0 += 1,
                gc_core::TabKind::Assembly(_) => add.1 += 1,
                _ => {}
            },
            Op::DeleteTab { tab } => deleted.push(tab.to_string()),
            Op::Batch { ops } => ops.iter().for_each(|o| walk(o, add, deleted)),
            _ => {}
        }
    }
    let mut add = (0, 0);
    let mut deleted = Vec::new();
    walk(op, &mut add, &mut deleted);
    if add == (0, 0) {
        return Ok(());
    }
    let (mut components, mut assemblies) = tab_counts(head);
    for id in &deleted {
        match head.tabs.get(id.as_str()).map(|t| &t.kind) {
            Some(gc_core::TabKind::PartStudio(_)) => components -= 1,
            Some(gc_core::TabKind::Assembly(_)) => assemblies -= 1,
            _ => {}
        }
    }
    match limits.over(components + add.0, assemblies + add.1, add.0 > 0, add.1 > 0) {
        Some(m) => Err(SessionError::PaymentRequired(m)),
        None => Ok(()),
    }
}

fn internal(e: impl std::fmt::Display) -> SessionError {
    SessionError::Internal(e.to_string())
}

#[derive(Clone)]
// Short-lived channel message; boxing the op would only add an allocation.
#[allow(clippy::large_enum_variant)]
pub enum Edit {
    Op {
        op: Op,
        /// Overrides the generated summary (e.g. "Merged branch x into main").
        summary: Option<String>,
        /// Merges may write to protected branches (authorised by the caller).
        bypass_protection: bool,
        /// Apply only if the branch head is still at this seq.
        expect_seq: Option<u64>,
        /// The last seq the author had applied when it made the op (live
        /// clients). An op that would re-create an entry removed after it is
        /// refused: the author wrote it from a view that still had the entry.
        base: Option<u64>,
        /// Client-generated idempotency key so reconnect/lag resync cannot commit an op twice.
        op_id: Option<String>,
    },
    Undo,
    Redo,
}

#[derive(Debug, Clone, Serialize)]
pub struct Applied {
    pub seq: u64,
    pub summary: String,
    /// True when the incoming `op_id` had already been committed earlier in this session.
    #[serde(skip)]
    pub duplicate: bool,
}

/// How far a multi-step undo or redo goes.
#[derive(Debug, Clone, Copy)]
pub enum StepTo {
    /// This many of the caller's own records.
    Count(usize),
    /// Undo only: back to the state the branch had at this seq.
    Seq(u64),
}

/// One record a multi-step undo/redo appended.
#[derive(Debug, Clone, Serialize)]
pub struct SteppedOp {
    pub seq: u64,
    pub kind: OpKind,
    /// The record this one reverts.
    pub of: u64,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Stepped {
    pub head_seq: u64,
    pub ops: Vec<SteppedOp>,
}

pub struct Joined {
    pub client: u32,
    pub snapshot: Utf8Bytes,
    pub rx: broadcast::Receiver<Arc<Outbound>>,
    pub recheck: watch::Receiver<u64>,
}

type Reply<T> = oneshot::Sender<Result<T, SessionError>>;

enum Cmd {
    Join {
        who: Participant,
        role: Role,
        reply: Reply<Joined>,
    },
    Leave {
        client: u32,
    },
    Edit {
        client: u32,
        user: String,
        access: Access,
        cseq: Option<u64>,
        // Boxed: an op is far larger than the other commands.
        edit: Box<Edit>,
        reply: Reply<Applied>,
    },
    /// Several undos (or redos) as one command, so no other edit can land
    /// between them.
    Step {
        user: String,
        access: Access,
        redo: bool,
        to: StepTo,
        reply: Reply<Stepped>,
    },
    Snapshot {
        client: u32,
        reply: Reply<(u64, Utf8Bytes)>,
    },
    Head {
        reply: Reply<(u64, Document)>,
    },
    HeadShared {
        reply: Reply<(u64, Arc<Document>, String)>,
    },
    SetProtected(bool),
    Rename(String),
    /// The branch was deleted: tell clients and exit.
    Close(String),
}

impl Cmd {
    fn fail(self, e: SessionError) {
        match self {
            Cmd::Join { reply, .. } => drop(reply.send(Err(e))),
            Cmd::Edit { reply, .. } => drop(reply.send(Err(e))),
            Cmd::Step { reply, .. } => drop(reply.send(Err(e))),
            Cmd::Snapshot { reply, .. } => drop(reply.send(Err(e))),
            Cmd::Head { reply } => drop(reply.send(Err(e))),
            Cmd::HeadShared { reply } => drop(reply.send(Err(e))),
            Cmd::Leave { .. } | Cmd::SetProtected(_) | Cmd::Rename(_) | Cmd::Close(_) => {}
        }
    }
}

struct Entry {
    gen: u64,
    doc_id: String,
    tx: mpsc::Sender<Cmd>,
    bcast: Bcast,
    recheck: watch::Sender<u64>,
}

struct HubInner {
    db: Db,
    sessions: Mutex<HashMap<String, Entry>>,
    next_gen: AtomicU64,
    idle: Duration,
    snapshot_every: u64,
    /// Other nodes on the same database: how often open sessions look for
    /// their ops, and the relay for document notices. `None`: single node.
    peers: Option<(Duration, cluster::Relay)>,
}

/// Registry of live branch sessions.
#[derive(Clone)]
pub struct Hub {
    inner: Arc<HubInner>,
}

impl Hub {
    pub fn new(db: Db, idle: Duration, snapshot_every: u64) -> Self {
        Self {
            inner: Arc::new(HubInner {
                db,
                sessions: Mutex::new(HashMap::new()),
                next_gen: AtomicU64::new(1),
                idle,
                snapshot_every: snapshot_every.max(1),
                peers: None,
            }),
        }
    }

    /// A hub that shares its database with other nodes: open sessions poll
    /// for their ops every `poll`, and document notices are relayed.
    pub fn with_peers(db: Db, idle: Duration, snapshot_every: u64, poll: Duration) -> Self {
        let relay = cluster::Relay::new(db.clone());
        let hub = Self {
            inner: Arc::new(HubInner {
                db,
                sessions: Mutex::new(HashMap::new()),
                next_gen: AtomicU64::new(1),
                idle,
                snapshot_every: snapshot_every.max(1),
                peers: Some((poll, relay.clone())),
            }),
        };
        // The tail holds a weak handle so a dropped hub (tests) stops it.
        let weak = Arc::downgrade(&hub.inner);
        cluster::spawn_tail(relay, poll, move |doc, msg| {
            if let Some(inner) = weak.upgrade() {
                Hub { inner }.broadcast_local(doc, msg);
            }
        });
        hub
    }

    fn sessions(&self) -> std::sync::MutexGuard<'_, HashMap<String, Entry>> {
        self.inner
            .sessions
            .lock()
            .unwrap_or_else(|p| p.into_inner())
    }

    fn sender(&self, doc_id: &str, branch_id: &str) -> mpsc::Sender<Cmd> {
        let mut map = self.sessions();
        if let Some(e) = map.get(branch_id) {
            if !e.tx.is_closed() {
                return e.tx.clone();
            }
        }
        let (tx, rx) = mpsc::channel(256);
        let (bcast, _) = broadcast::channel(BROADCAST_CAPACITY);
        let (recheck_tx, _) = watch::channel(0u64);
        let gen = self.inner.next_gen.fetch_add(1, Ordering::Relaxed);
        map.insert(
            branch_id.to_string(),
            Entry {
                gen,
                doc_id: doc_id.to_string(),
                tx: tx.clone(),
                bcast: bcast.clone(),
                recheck: recheck_tx.clone(),
            },
        );
        tokio::spawn(run_session(
            self.clone(),
            gen,
            doc_id.to_string(),
            branch_id.to_string(),
            rx,
            bcast,
            recheck_tx,
        ));
        tx
    }

    fn remove(&self, branch_id: &str, gen: u64) {
        let mut map = self.sessions();
        if map.get(branch_id).is_some_and(|e| e.gen == gen) {
            map.remove(branch_id);
        }
    }

    async fn request<T>(
        &self,
        doc_id: &str,
        branch_id: &str,
        make: impl Fn(Reply<T>) -> Cmd,
    ) -> Result<T, SessionError> {
        for _ in 0..8 {
            let tx = self.sender(doc_id, branch_id);
            let (rtx, rrx) = oneshot::channel();
            if tx.send(make(rtx)).await.is_err() {
                continue;
            }
            match rrx.await {
                Ok(Err(SessionError::Retry)) => continue,
                Ok(r) => return r,
                Err(_) => return Err(internal("branch session failed")),
            }
        }
        Err(internal("branch session unavailable"))
    }

    pub async fn join(
        &self,
        doc_id: &str,
        branch_id: &str,
        who: Participant,
        role: Role,
    ) -> Result<Joined, SessionError> {
        self.request(doc_id, branch_id, |reply| Cmd::Join {
            who: who.clone(),
            role,
            reply,
        })
        .await
    }

    pub async fn leave(&self, branch_id: &str, client: u32) {
        let tx = self.sessions().get(branch_id).map(|e| e.tx.clone());
        if let Some(tx) = tx {
            let _ = tx.send(Cmd::Leave { client }).await;
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn edit(
        &self,
        doc_id: &str,
        branch_id: &str,
        client: u32,
        user: &str,
        access: Access,
        cseq: Option<u64>,
        edit: Edit,
    ) -> Result<Applied, SessionError> {
        self.request(doc_id, branch_id, |reply| Cmd::Edit {
            client,
            user: user.to_string(),
            access,
            cseq,
            edit: Box::new(edit.clone()),
            reply,
        })
        .await
    }

    /// Undo (or redo) several of `user`'s records at once (REST undo/redo).
    pub async fn step(
        &self,
        doc_id: &str,
        branch_id: &str,
        user: &str,
        access: Access,
        redo: bool,
        to: StepTo,
    ) -> Result<Stepped, SessionError> {
        self.request(doc_id, branch_id, |reply| Cmd::Step {
            user: user.to_string(),
            access,
            redo,
            to,
            reply,
        })
        .await
    }

    /// A fresh `snapshot` message for a connected client (lag resync).
    pub async fn snapshot(
        &self,
        doc_id: &str,
        branch_id: &str,
        client: u32,
    ) -> Result<(u64, Utf8Bytes), SessionError> {
        self.request(doc_id, branch_id, |reply| Cmd::Snapshot { client, reply })
            .await
    }

    /// Current head `(seq, document)` of a branch.
    pub async fn head(
        &self,
        doc_id: &str,
        branch_id: &str,
    ) -> Result<(u64, Document), SessionError> {
        self.request(doc_id, branch_id, |reply| Cmd::Head { reply })
            .await
    }

    /// Current head `(seq, Arc<Document>, content_hash)` without cloning the document tree.
    pub async fn head_shared(
        &self,
        doc_id: &str,
        branch_id: &str,
    ) -> Result<(u64, Arc<Document>, String), SessionError> {
        self.request(doc_id, branch_id, |reply| Cmd::HeadShared { reply })
            .await
    }

    /// Tell a live session (if any) about a protection change.
    pub async fn set_protected(&self, branch_id: &str, protected: bool) {
        let tx = self.sessions().get(branch_id).map(|e| e.tx.clone());
        if let Some(tx) = tx {
            let _ = tx.send(Cmd::SetProtected(protected)).await;
        }
    }

    pub async fn renamed(&self, branch_id: &str, name: &str) {
        let tx = self.sessions().get(branch_id).map(|e| e.tx.clone());
        if let Some(tx) = tx {
            let _ = tx.send(Cmd::Rename(name.to_string())).await;
        }
    }

    /// Shut down a branch's live session (the branch was deleted). Queued
    /// work after this gets `Retry`, and the reload then fails with 404.
    pub async fn close_branch(&self, branch_id: &str, reason: &str) {
        let tx = self.sessions().get(branch_id).map(|e| e.tx.clone());
        if let Some(tx) = tx {
            let _ = tx.send(Cmd::Close(reason.to_string())).await;
        }
    }

    /// Shut down every live branch session of `doc_id` (e.g. document trashed).
    pub async fn close_document(&self, doc_id: &str, reason: &str) {
        let txs: Vec<mpsc::Sender<Cmd>> = self
            .sessions()
            .values()
            .filter(|e| e.doc_id == doc_id)
            .map(|e| e.tx.clone())
            .collect();
        for tx in txs {
            let _ = tx.send(Cmd::Close(reason.to_string())).await;
        }
    }

    /// Signal open WebSocket clients on `doc_id` to re-check their permissions immediately.
    pub fn recheck_document(&self, doc_id: &str) {
        for e in self.sessions().values().filter(|e| e.doc_id == doc_id) {
            e.recheck.send_modify(|n| *n = n.wrapping_add(1));
        }
    }

    /// Signal all open WebSocket clients to re-check their permissions immediately
    /// (for org/project/team membership or account disable changes).
    pub fn recheck_all(&self) {
        for e in self.sessions().values() {
            e.recheck.send_modify(|n| *n = n.wrapping_add(1));
        }
    }

    /// Relay ephemeral presence without handing out a long-lived `broadcast::Sender`
    /// clone to WebSocket tasks (which would keep the channel open after `Cmd::Close`).
    pub fn send_presence(&self, branch_id: &str, client: u32, user: &str, data: serde_json::Value) {
        if let Some(e) = self.sessions().get(branch_id) {
            let m = json!({ "t": "presence", "client": client, "user": user, "data": data });
            let _ = e.bcast.send(Arc::new(Outbound {
                seq: None,
                except: Some(client),
                text: m.to_string().into(),
                close: false,
            }));
        }
    }

    /// Send a message to every client of every open branch of a document,
    /// on this node and (through the relay) on the others.
    pub fn broadcast_doc(&self, doc_id: &str, msg: &serde_json::Value) {
        self.broadcast_local(doc_id, msg);
        if let Some((_, relay)) = &self.inner.peers {
            let (relay, doc, msg) = (relay.clone(), doc_id.to_string(), msg.clone());
            tokio::spawn(async move {
                if let Err(e) = relay.publish(&doc, &msg).await {
                    tracing::warn!(error = %e, "cannot relay a document notice to other nodes");
                }
            });
        }
    }

    fn broadcast_local(&self, doc_id: &str, msg: &serde_json::Value) {
        let text: Utf8Bytes = msg.to_string().into();
        for e in self.sessions().values().filter(|e| e.doc_id == doc_id) {
            let _ = e.bcast.send(Arc::new(Outbound {
                seq: None,
                except: None,
                text: text.clone(),
                close: false,
            }));
        }
    }

    /// Forget all sessions; each actor exits once it has finished its queued
    /// work (its command channel closes when the last sender is dropped).
    pub fn close_all(&self) {
        self.sessions().clear();
    }

    pub fn open_sessions(&self) -> usize {
        self.sessions().len()
    }
}

struct Client {
    who: Participant,
    role: Role,
}

struct Session {
    hub: Hub,
    doc_id: String,
    branch_id: String,
    branch_name: String,
    protected: bool,
    head: Arc<Document>,
    /// Cached `(seq, content_hash)` of `head`, cleared whenever `head` mutates.
    head_hash: Option<(u64, String)>,
    seq: u64,
    clients: BTreeMap<u32, Client>,
    next_client: u32,
    undo: UndoStacks,
    bcast: Bcast,
    recheck: watch::Sender<u64>,
    /// Set by `Cmd::Close`: leave the command loop.
    closing: bool,
    /// Entries removed while this session was open (see `Edit::Op::base`).
    tombstones: Tombstones,
    /// Bounded ring of recently committed `(op_id -> (seq, summary))` for idempotent retries.
    recent_op_order: VecDeque<String>,
    recent_ops: HashMap<String, (u64, String)>,
    /// When `head` was last synced from SQLite (skips an immediate duplicate `catch_up` on first Join).
    last_synced: Instant,
    /// The links to other documents last written to `document_links` for
    /// this branch; `None` until this session writes them (the first edit
    /// that can change links rewrites the rows, which also repairs them).
    links: Option<Vec<DocLink>>,
}

async fn run_session(
    hub: Hub,
    gen: u64,
    doc_id: String,
    branch_id: String,
    mut rx: mpsc::Receiver<Cmd>,
    bcast: Bcast,
    recheck: watch::Sender<u64>,
) {
    let bid = branch_id.clone();
    let loaded = hub
        .inner
        .db
        .call(move |c| vcs::load_branch(c, &bid, UNDO_WINDOW))
        .await;
    let loaded = match loaded {
        Ok(l) => l,
        Err(e) => {
            tracing::warn!(branch = %branch_id, error = %e, "failed to open branch session");
            hub.remove(&branch_id, gen);
            rx.close();
            while let Some(cmd) = rx.recv().await {
                cmd.fail(SessionError::Internal(format!("cannot open branch: {e}")));
            }
            return;
        }
    };
    tracing::debug!(branch = %branch_id, seq = loaded.branch.head_seq, "branch session opened");
    let mut s = Session {
        hub: hub.clone(),
        doc_id,
        branch_id: branch_id.clone(),
        branch_name: loaded.branch.name.clone(),
        protected: loaded.branch.protected,
        seq: loaded.branch.head_seq,
        head: Arc::new(loaded.head),
        head_hash: None,
        clients: BTreeMap::new(),
        next_client: 1,
        undo: UndoStacks::rebuild(&loaded.undo_meta),
        bcast,
        recheck,
        closing: false,
        tombstones: Tombstones::default(),
        recent_op_order: VecDeque::new(),
        recent_ops: HashMap::new(),
        last_synced: Instant::now(),
        links: None,
    };
    let idle = hub.inner.idle;
    let poll = hub.inner.peers.as_ref().map(|(p, _)| *p);
    loop {
        let cmd = if s.clients.is_empty() {
            match tokio::time::timeout(idle, rx.recv()).await {
                Ok(c) => c,
                Err(_) => break,
            }
        } else if let Some(poll) = poll {
            // Connected clients should see other nodes' edits without
            // having to make one themselves.
            tokio::select! {
                c = rx.recv() => c,
                _ = tokio::time::sleep(poll) => {
                    s.catch_up().await;
                    if s.closing {
                        break;
                    }
                    continue;
                }
            }
        } else {
            rx.recv().await
        };
        match cmd {
            Some(c) => {
                s.handle(c).await;
                if s.closing {
                    break;
                }
            }
            None => break,
        }
    }
    // Stop accepting work: unregister, then bounce anything already queued.
    hub.remove(&branch_id, gen);
    rx.close();
    while let Some(cmd) = rx.recv().await {
        cmd.fail(SessionError::Retry);
    }
    tracing::debug!(branch = %branch_id, "branch session closed");
}

impl Session {
    fn send(&self, seq: Option<u64>, except: Option<u32>, msg: serde_json::Value) {
        let _ = self.bcast.send(Arc::new(Outbound {
            seq,
            except,
            text: msg.to_string().into(),
            close: false,
        }));
    }

    fn send_close(&mut self, reason: &str) {
        let _ = self.bcast.send(Arc::new(Outbound {
            seq: None,
            except: None,
            text: json!({ "t": "error", "error": reason }).to_string().into(),
            close: true,
        }));
        self.clients.clear();
        self.closing = true;
    }

    fn users_json(&self) -> Vec<serde_json::Value> {
        self.clients
            .iter()
            .map(|(id, c)| {
                json!({ "id": c.who.id, "name": c.who.name, "color": c.who.color, "client": id })
            })
            .collect()
    }

    fn send_branch(&self) {
        self.send(
            None,
            None,
            json!({
                "t": "branch",
                "id": self.branch_id,
                "name": self.branch_name,
                "protected": self.protected,
            }),
        );
    }

    fn record_op_id(&mut self, op_id: Option<String>, seq: u64, summary: &str) {
        let Some(id) = op_id else {
            return;
        };
        if self.recent_ops.contains_key(&id) {
            return;
        }
        while self.recent_op_order.len() >= RECENT_OP_IDS {
            if let Some(old) = self.recent_op_order.pop_front() {
                self.recent_ops.remove(&old);
            }
        }
        self.recent_op_order.push_back(id.clone());
        self.recent_ops.insert(id, (seq, summary.to_string()));
    }

    fn snapshot_msg(&self, client: u32) -> Option<Utf8Bytes> {
        let c = self.clients.get(&client)?;
        let recent_op_ids: Vec<&str> = self.recent_op_order.iter().map(String::as_str).collect();
        let msg = json!({
            "t": "snapshot",
            "seq": self.seq,
            "client": client,
            "doc": self.head.as_ref(),
            "you": c.who,
            "users": self.users_json(),
            "role": c.role,
            "branch": { "id": self.branch_id, "name": self.branch_name, "protected": self.protected },
            "recent_op_ids": recent_op_ids,
        });
        Some(msg.to_string().into())
    }

    async fn handle(&mut self, cmd: Cmd) {
        let needs_sync = match &cmd {
            Cmd::Join { .. } => self.last_synced.elapsed() >= Duration::from_millis(150),
            Cmd::Edit { .. }
            | Cmd::Step { .. }
            | Cmd::Snapshot { .. }
            | Cmd::Head { .. }
            | Cmd::HeadShared { .. } => true,
            _ => false,
        };
        if self.hub.inner.peers.is_some() && needs_sync {
            self.catch_up().await;
            if self.closing {
                cmd.fail(SessionError::Retry);
                return;
            }
        }
        match cmd {
            Cmd::Join { who, role, reply } => {
                let client = self.next_client;
                self.next_client = self.next_client.wrapping_add(1).max(1);
                self.clients.insert(
                    client,
                    Client {
                        who: who.clone(),
                        role,
                    },
                );
                // Subscribe before anything else is broadcast so the client
                // misses nothing after its snapshot.
                let rx = self.bcast.subscribe();
                let recheck = self.recheck.subscribe();
                let snapshot = self.snapshot_msg(client).expect("client just inserted");
                let ok = reply
                    .send(Ok(Joined {
                        client,
                        snapshot,
                        rx,
                        recheck,
                    }))
                    .is_ok();
                if ok {
                    self.send(
                        None,
                        Some(client),
                        json!({ "t": "join", "user": { "id": who.id, "name": who.name, "color": who.color, "client": client } }),
                    );
                } else {
                    self.clients.remove(&client);
                }
            }
            Cmd::Leave { client } => {
                if self.clients.remove(&client).is_some() {
                    self.send(None, None, json!({ "t": "leave", "client": client }));
                }
            }
            Cmd::Edit {
                client,
                user,
                access,
                cseq,
                edit,
                reply,
            } => {
                let mut r = self
                    .edit(client, &user, access, cseq, (*edit).clone())
                    .await;
                // Another node appended first (the head compare-and-set
                // failed): take its ops, then apply ours after them. Under
                // contention that can happen a few times in a row.
                for _ in 0..PEER_RETRIES {
                    if !matches!(r, Err(SessionError::Internal(_)))
                        || self.hub.inner.peers.is_none()
                    {
                        break;
                    }
                    let before = self.seq;
                    self.catch_up().await;
                    if self.seq == before || self.closing {
                        break;
                    }
                    r = self
                        .edit(client, &user, access, cseq, (*edit).clone())
                        .await;
                }
                let _ = reply.send(r);
            }
            Cmd::Step {
                user,
                access,
                redo,
                to,
                reply,
            } => {
                let r = self.step(&user, access, redo, to).await;
                let _ = reply.send(r);
            }
            Cmd::Snapshot { client, reply } => {
                let r = self
                    .snapshot_msg(client)
                    .map(|m| (self.seq, m))
                    .ok_or_else(|| SessionError::Invalid("not connected".into()));
                let _ = reply.send(r);
            }
            Cmd::Head { reply } => {
                let _ = reply.send(Ok((self.seq, (*self.head).clone())));
            }
            Cmd::HeadShared { reply } => {
                let hash = match &self.head_hash {
                    Some((s, h)) if *s == self.seq => h.clone(),
                    _ => {
                        let h = self.head.content_hash();
                        self.head_hash = Some((self.seq, h.clone()));
                        h
                    }
                };
                let _ = reply.send(Ok((self.seq, self.head.clone(), hash)));
            }
            Cmd::SetProtected(p) => {
                self.protected = p;
                self.send_branch();
            }
            Cmd::Rename(n) => {
                self.branch_name = n;
                self.send_branch();
            }
            Cmd::Close(reason) => {
                self.send_close(&reason);
            }
        }
    }

    async fn load_record(&self, seq: u64) -> Result<(Op, String), SessionError> {
        let bid = self.branch_id.clone();
        self.hub
            .inner
            .db
            .call(move |c| {
                let r: Option<(String, String)> = c
                    .query_row(
                        "SELECT inverse, summary FROM ops WHERE branch_id = ?1 AND seq = ?2",
                        rusqlite::params![bid, seq as i64],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let (inv, summary) = r.ok_or_else(|| ApiError::internal("op record missing"))?;
                Ok((serde_json::from_str::<Op>(&inv)?, summary))
            })
            .await
            .map_err(internal)
    }

    /// Undo or redo several of `user`'s records, all or nothing: the
    /// inverses are first applied to a copy of the head, so a step that would
    /// fail leaves the branch untouched. Runs inside the actor, so no other
    /// edit lands between the steps.
    async fn step(
        &mut self,
        user: &str,
        access: Access,
        redo: bool,
        to: StepTo,
    ) -> Result<Stepped, SessionError> {
        if !access.can_edit() {
            return Err(SessionError::Forbidden(format!(
                "a {} cannot edit this document",
                access.role
            )));
        }
        let (word, done) = if redo {
            ("redo", "redone")
        } else {
            ("undo", "undone")
        };
        let stack: Vec<u64> = if redo {
            self.undo.redo_stack(user).to_vec()
        } else {
            self.undo.undo_stack(user).to_vec()
        };
        // Newest first: the order the inverses must be applied in.
        let targets: Vec<u64> = match to {
            StepTo::Count(0) => {
                return Err(SessionError::Invalid("count must be at least 1".into()))
            }
            StepTo::Count(n) => {
                if stack.is_empty() {
                    return Err(SessionError::Invalid(format!("nothing to {word}")));
                }
                if n > stack.len() {
                    return Err(SessionError::Invalid(format!(
                        "asked to {word} {n} edits but only {} of yours can be {done} on this branch; nothing was {done}",
                        stack.len()
                    )));
                }
                stack.iter().rev().take(n).copied().collect()
            }
            StepTo::Seq(_) if redo => {
                return Err(SessionError::Invalid(
                    "to_seq applies to undo only; pass count to redo".into(),
                ))
            }
            StepTo::Seq(s) => {
                if s > self.seq {
                    return Err(SessionError::Conflict(format!(
                        "to_seq {s} is ahead of the branch head ({}); nothing was undone",
                        self.seq
                    )));
                }
                if self.seq - s > UNDO_WINDOW {
                    return Err(SessionError::Invalid(format!(
                        "to_seq {s} is more than {UNDO_WINDOW} records behind the head ({}); nothing was undone",
                        self.seq
                    )));
                }
                let (bid, head) = (self.branch_id.clone(), self.seq);
                let meta = self
                    .hub
                    .inner
                    .db
                    .call(move |c| vcs::undo_meta_between(c, &bid, s, head))
                    .await
                    .map_err(internal)?;
                // Undoing the caller's records gives back the state at
                // to_seq only if nobody else wrote after it and nothing after
                // it reverts a record from before it.
                for m in &meta {
                    if m.user_id != user {
                        return Err(SessionError::Conflict(format!(
                            "the branch moved: seq {} after to_seq {s} is another user's edit (head is {}); nothing was undone",
                            m.seq, self.seq
                        )));
                    }
                    if let Some(t) = m.undo_of.filter(|&t| t <= s) {
                        return Err(SessionError::Conflict(format!(
                            "seq {} reverts seq {t}, which is at or before to_seq {s}, so undoing back to {s} cannot restore it; nothing was undone",
                            m.seq
                        )));
                    }
                }
                let targets: Vec<u64> = stack
                    .iter()
                    .rev()
                    .take_while(|&&x| x > s)
                    .copied()
                    .collect();
                let mut sim = UndoStacks::default();
                for m in &meta {
                    sim.record(&m.user_id, m.seq, m.kind, m.undo_of);
                }
                if sim.undo_stack(user).len() != targets.len() {
                    return Err(SessionError::Invalid(format!(
                        "to_seq {s} is deeper than your undo history on this branch; nothing was undone"
                    )));
                }
                targets
            }
        };
        let mut probe = (*self.head).clone();
        for &t in &targets {
            let (inverse, _) = self.load_record(t).await?;
            apply(&mut probe, &inverse).map_err(|e| {
                SessionError::Invalid(format!("cannot {word} seq {t}: {e}; nothing was {done}"))
            })?;
        }
        let kind = if redo { OpKind::Redo } else { OpKind::Undo };
        let mut ops = Vec::with_capacity(targets.len());
        for &t in &targets {
            let edit = if redo { Edit::Redo } else { Edit::Undo };
            match self.edit(0, user, access, None, edit).await {
                Ok(a) => ops.push(SteppedOp {
                    seq: a.seq,
                    kind,
                    of: t,
                    summary: a.summary,
                }),
                Err(e) if ops.is_empty() => return Err(e),
                // Only a failed write (or, with several nodes, a peer
                // winning the head) gets here, after the dry run passed.
                Err(e) => {
                    return Err(SessionError::Internal(format!(
                        "{word} stopped after {} of {} records (head {}): {e}",
                        ops.len(),
                        targets.len(),
                        self.seq
                    )))
                }
            }
        }
        Ok(Stepped {
            head_seq: self.seq,
            ops,
        })
    }

    async fn edit(
        &mut self,
        client: u32,
        user: &str,
        access: Access,
        cseq: Option<u64>,
        edit: Edit,
    ) -> Result<Applied, SessionError> {
        if !access.can_edit() {
            return Err(SessionError::Forbidden(format!(
                "a {} cannot edit this document",
                access.role
            )));
        }
        let protected_err = || {
            SessionError::Forbidden(format!(
                "branch `{}` is protected: changes must be merged (e.g. through a design review)",
                self.branch_name
            ))
        };
        let (op, kind, undo_of, summary, op_id) = match edit {
            Edit::Op {
                op,
                summary,
                bypass_protection,
                expect_seq,
                base,
                op_id,
            } => {
                if let Some(ref id) = op_id {
                    if let Some((seq, summary)) = self.recent_ops.get(id) {
                        return Ok(Applied {
                            seq: *seq,
                            summary: summary.clone(),
                            duplicate: true,
                        });
                    }
                }
                if expect_seq.is_some_and(|s| s != self.seq) {
                    return Err(SessionError::Stale);
                }
                if let Some(st) =
                    base.and_then(|b| self.tombstones.stale_recreate(&self.head, &op, b))
                {
                    return Err(SessionError::Conflict(format!(
                        "`{}` in {} was deleted at seq {} after this edit was made; reload and try again",
                        st.id, st.collection, st.removed_at
                    )));
                }
                if self.protected && !bypass_protection && !access.can_manage() {
                    return Err(protected_err());
                }
                if let Some(limits) = access.tab_limits {
                    check_tab_limits(&self.head, &op, limits)?;
                }
                let summary = summary.unwrap_or_else(|| summarize(&op, &self.head));
                (op, OpKind::Do, None, summary, op_id)
            }
            Edit::Undo => {
                if self.protected && !access.can_manage() {
                    return Err(protected_err());
                }
                let target = self
                    .undo
                    .next_undo(user)
                    .ok_or_else(|| SessionError::Invalid("nothing to undo".into()))?;
                let (inverse, s) = self.load_record(target).await?;
                let s = s.strip_prefix("Redo: ").unwrap_or(&s).to_string();
                (
                    inverse,
                    OpKind::Undo,
                    Some(target),
                    format!("Undo: {s}"),
                    None,
                )
            }
            Edit::Redo => {
                if self.protected && !access.can_manage() {
                    return Err(protected_err());
                }
                let target = self
                    .undo
                    .next_redo(user)
                    .ok_or_else(|| SessionError::Invalid("nothing to redo".into()))?;
                let (inverse, s) = self.load_record(target).await?;
                let s = s.strip_prefix("Undo: ").unwrap_or(&s).to_string();
                (
                    inverse,
                    OpKind::Redo,
                    Some(target),
                    format!("Redo: {s}"),
                    None,
                )
            }
        };

        self.head_hash = None;
        let inverse = match apply(Arc::make_mut(&mut self.head), &op) {
            Ok(inv) => inv,
            Err(e) => {
                if let Some(t) = undo_of {
                    // Someone else's later edit made this unrevertible.
                    self.undo.discard(user, t);
                    return Err(SessionError::Invalid(format!(
                        "cannot {}: {e}",
                        if kind == OpKind::Undo { "undo" } else { "redo" }
                    )));
                }
                return Err(SessionError::Invalid(e.to_string()));
            }
        };
        let seq = self.seq + 1;
        let snapshot = seq
            .is_multiple_of(self.hub.inner.snapshot_every)
            .then(|| self.head.clone());
        // Extraction walks the head in memory (no geometry), and only after
        // edits that can touch links; rows are written only when they differ.
        let new_links = if links::may_change(&op) {
            let l = links::extract(&self.doc_id, &self.head);
            (self.links.as_ref() != Some(&l)).then_some(l)
        } else {
            None
        };
        let mut msg = json!({
            "t": "op",
            "seq": seq,
            "user": user,
            "client": client,
            "cseq": cseq,
            "op": op,
            "summary": summary,
        });
        if let Some(ref id) = op_id {
            msg["op_id"] = json!(id);
        }
        let rec_op = op.clone();
        let rec = NewOp {
            seq,
            client,
            user_id: user.to_string(),
            time_ms: now_ms(),
            op,
            inverse: inverse.clone(),
            undo_of,
            kind,
            summary: summary.clone(),
        };
        let (bid, did) = (self.branch_id.clone(), self.doc_id.clone());
        let persisted = self
            .hub
            .inner
            .db
            .call(move |c| {
                vcs::append_op(c, &bid, &did, &rec, snapshot.as_deref())?;
                // The edit is committed: a failure here only leaves the
                // "where used" index behind, so it is logged, not returned.
                let wrote = match new_links {
                    Some(l) => match crate::store::links::replace_branch(c, &did, &bid, &l) {
                        Ok(()) => Some(l),
                        Err(e) => {
                            tracing::warn!(branch = %bid, error = %e, "cannot update document links");
                            None
                        }
                    },
                    None => None,
                };
                Ok(wrote)
            })
            .await;
        let wrote = match persisted {
            Ok(w) => w,
            Err(e) => {
                // Keep memory identical to the database.
                self.head_hash = None;
                let _ = apply(Arc::make_mut(&mut self.head), &inverse);
                return Err(internal(e));
            }
        };
        if wrote.is_some() {
            self.links = wrote;
        }
        self.seq = seq;
        self.tombstones.record(&rec_op, seq);
        self.undo.record(user, seq, kind, undo_of);
        self.record_op_id(op_id, seq, &summary);
        self.send(Some(seq), None, msg);
        Ok(Applied {
            seq,
            summary,
            duplicate: false,
        })
    }
}

impl Session {
    /// Take the ops other nodes appended to this branch since `self.seq`,
    /// apply them in order and forward them to this node's clients (as
    /// client 0, so no client mistakes one for its own echo). Also picks up
    /// renames, protection changes and deletion made elsewhere.
    async fn catch_up(&mut self) {
        let (bid, after) = (self.branch_id.clone(), self.seq);
        let found = self
            .hub
            .inner
            .db
            .call(move |c| {
                let Some(now) = cluster::branch_now(c, &bid)? else {
                    return Ok(None);
                };
                let ops = if now.head_seq > after {
                    cluster::ops_after(c, &bid, after, now.head_seq)?
                } else {
                    Vec::new()
                };
                Ok(Some((now, ops)))
            })
            .await;
        let (now, ops) = match found {
            Ok(Some(x)) => x,
            Ok(None) => return,
            Err(e) => {
                tracing::warn!(branch = %self.branch_id, error = %e, "cannot read other nodes' ops");
                return;
            }
        };
        self.last_synced = Instant::now();
        let branch_changed = self.branch_name != now.name || self.protected != now.protected;
        self.branch_name = now.name;
        self.protected = now.protected;
        if now.deleted {
            self.send_close("this branch was deleted");
            return;
        }
        if branch_changed {
            self.send_branch();
        }
        for p in ops {
            if p.seq != self.seq + 1 {
                break;
            }
            self.head_hash = None;
            if let Err(e) = apply(Arc::make_mut(&mut self.head), &p.op) {
                // Cannot happen while every node applies the same ops in the
                // same order; if it does, stop serving a diverged head.
                tracing::error!(branch = %self.branch_id, seq = p.seq, error = %e, "peer op does not apply; closing the session");
                self.send_close("the branch changed on another server; reconnecting");
                return;
            }
            self.seq = p.seq;
            if links::may_change(&p.op) {
                // The node that wrote it updated the rows.
                self.links = None;
            }
            self.tombstones.record(&p.op, p.seq);
            self.undo.record(&p.user_id, p.seq, p.kind, p.undo_of);
            self.send(
                Some(p.seq),
                None,
                json!({
                    "t": "op",
                    "seq": p.seq,
                    "user": p.user_id,
                    "client": 0,
                    "cseq": null,
                    "op": p.op,
                    "summary": p.summary,
                }),
            );
        }
    }
}
