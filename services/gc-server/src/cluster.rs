//! Several gc-server nodes on one database.
//!
//! The database is the only thing nodes share, so it is also how they hear
//! about each other's work:
//!
//! - **Branch edits.** Every op is appended with a compare-and-set on the
//!   branch head (`store::vcs::append_op`), so two nodes can never both write
//!   seq N. A node's branch session reads the ops other nodes appended
//!   ([`ops_after`]) before it applies an edit, answers a read, or (while
//!   clients are connected) every `--peer-poll-ms`, and forwards them to its
//!   own WebSocket clients.
//! - **Document notices** (comments, reviews) go through the
//!   `cluster_events` table: the producing node writes a row, the others
//!   tail it ([`Relay`]) and send it to their clients of that document.
//!
//! Presence (cursors, selections) stays per node: it is high-frequency and
//! harmless to lose, so a load balancer with affinity by document is what
//! makes collaborators on different nodes see each other's cursors.

use crate::error::ApiResult;
use crate::store::vcs::OpKind;
use crate::store::Db;
use crate::util::now_ms;
use gc_core::Op;
use rusqlite::{params, OptionalExtension};
use std::time::Duration;

/// An op another node appended, as the branch session needs it.
pub struct PeerOp {
    pub seq: u64,
    pub user_id: String,
    pub op: Op,
    pub kind: OpKind,
    pub undo_of: Option<u64>,
    pub summary: String,
}

/// The branch row as it is now: head, name, protection, deletion.
pub struct BranchNow {
    pub head_seq: u64,
    pub name: String,
    pub protected: bool,
    pub deleted: bool,
}

pub fn branch_now(c: &rusqlite::Connection, branch_id: &str) -> ApiResult<Option<BranchNow>> {
    Ok(c.query_row(
        "SELECT head_seq, name, protected, deleted_at IS NOT NULL FROM branches WHERE id = ?1",
        [branch_id],
        |r| {
            Ok(BranchNow {
                head_seq: r.get::<_, i64>(0)? as u64,
                name: r.get(1)?,
                protected: r.get(2)?,
                deleted: r.get(3)?,
            })
        },
    )
    .optional()?)
}

/// Ops with `after < seq <= upto`, in order.
pub fn ops_after(
    c: &rusqlite::Connection,
    branch_id: &str,
    after: u64,
    upto: u64,
) -> ApiResult<Vec<PeerOp>> {
    let mut st = c.prepare(
        "SELECT seq, user_id, op, kind, undo_of, summary FROM ops
         WHERE branch_id = ?1 AND seq > ?2 AND seq <= ?3 ORDER BY seq",
    )?;
    let rows = st.query_map(params![branch_id, after as i64, upto as i64], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, Option<i64>>(4)?,
            r.get::<_, String>(5)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (seq, user_id, op, kind, undo_of, summary) = row?;
        out.push(PeerOp {
            seq: seq as u64,
            user_id,
            op: serde_json::from_str(&op)?,
            kind: OpKind::parse(&kind),
            undo_of: undo_of.map(|u| u as u64),
            summary,
        });
    }
    Ok(out)
}

/// How long notice rows are kept: long enough for a slow node to catch up.
const EVENT_RETENTION_MS: i64 = 5 * 60 * 1000;

/// The document notice relay between nodes.
#[derive(Clone)]
pub struct Relay {
    db: Db,
    /// This process; rows it wrote are not sent back to it.
    pub node: String,
}

impl Relay {
    pub fn new(db: Db) -> Self {
        Self {
            db,
            node: uuid::Uuid::new_v4().to_string(),
        }
    }

    /// Record a notice for the other nodes.
    pub async fn publish(&self, doc_id: &str, msg: &serde_json::Value) -> ApiResult<()> {
        let (node, doc, text) = (self.node.clone(), doc_id.to_string(), msg.to_string());
        self.db
            .call(move |c| {
                c.execute(
                    "INSERT INTO cluster_events (node, document_id, message, created_at) VALUES (?1, ?2, ?3, ?4)",
                    params![node, doc, text, now_ms()],
                )?;
                Ok(())
            })
            .await
    }

    /// The newest event id (a fresh node starts tailing from here).
    pub async fn latest(&self) -> ApiResult<i64> {
        self.db
            .call(|c| {
                Ok(
                    c.query_row("SELECT COALESCE(MAX(id), 0) FROM cluster_events", [], |r| {
                        r.get(0)
                    })?,
                )
            })
            .await
    }

    /// Notices from other nodes after `after`: `(id, document, message)`.
    pub async fn since(&self, after: i64) -> ApiResult<Vec<(i64, String, serde_json::Value)>> {
        let node = self.node.clone();
        self.db
            .call(move |c| {
                let now = now_ms();
                // Each node sweeps old rows now and then; the table stays tiny.
                if rand::random::<u8>() == 0 {
                    c.execute(
                        "DELETE FROM cluster_events WHERE created_at < ?1",
                        [now - EVENT_RETENTION_MS],
                    )?;
                }
                let mut st = c.prepare(
                    "SELECT id, node, document_id, message FROM cluster_events WHERE id > ?1 ORDER BY id LIMIT 500",
                )?;
                let rows = st.query_map([after], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                })?;
                let mut out = Vec::new();
                for row in rows {
                    let (id, from, doc, msg) = row?;
                    // Our own rows still advance the cursor.
                    let v = if from == node {
                        serde_json::Value::Null
                    } else {
                        serde_json::from_str(&msg).unwrap_or(serde_json::Value::Null)
                    };
                    out.push((id, doc, v));
                }
                Ok(out)
            })
            .await
    }
}

/// Tail other nodes' notices and hand each to `deliver(document, message)`.
pub fn spawn_tail(
    relay: Relay,
    poll: Duration,
    deliver: impl Fn(&str, &serde_json::Value) + Send + 'static,
) {
    tokio::spawn(async move {
        let mut last = relay.latest().await.unwrap_or(0);
        let mut tick = tokio::time::interval(poll);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            match relay.since(last).await {
                Ok(rows) => {
                    for (id, doc, msg) in rows {
                        last = last.max(id);
                        if !msg.is_null() {
                            deliver(&doc, &msg);
                        }
                    }
                }
                Err(e) => tracing::warn!(error = %e, "cannot read peer notices"),
            }
        }
    });
}
