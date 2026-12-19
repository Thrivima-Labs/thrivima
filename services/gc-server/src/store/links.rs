//! The "where used" index: `document_links` rows say which tab of which
//! branch reads another document (vcs/links.rs extracts them).
//!
//! Rows are rewritten from a branch head the server already holds in memory:
//! when a branch is created (new, duplicated, copied or imported documents,
//! branches from a version), and by the branch session after an edit that
//! changed its links. Deleting a branch drops its rows; purging a document
//! drops them by cascade. Branches older than the index are filled in once,
//! in the background ([`spawn_backfill`]).

use crate::error::ApiResult;
use crate::store::{access, vcs, Db};
use crate::vcs::links::{extract, DocLink};
use gc_core::Document;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

/// Replace a branch's rows with `links`. Runs in a savepoint so it is atomic
/// whether or not the caller already holds a transaction.
pub fn replace_branch(
    c: &Connection,
    doc_id: &str,
    branch_id: &str,
    links: &[DocLink],
) -> ApiResult<()> {
    c.execute_batch("SAVEPOINT document_links")?;
    let r = (|| -> ApiResult<()> {
        c.execute(
            "DELETE FROM document_links WHERE consumer_branch = ?1",
            [branch_id],
        )?;
        let mut ins = c.prepare_cached(
            "INSERT OR IGNORE INTO document_links (consumer_document, consumer_branch, consumer_tab,
               consumer_tab_name, source_document, source_tab, kind, version)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        )?;
        for l in links {
            ins.execute(params![
                doc_id,
                branch_id,
                l.consumer_tab,
                l.consumer_tab_name,
                l.source_document,
                l.source_tab,
                l.kind.as_str(),
                l.version
            ])?;
        }
        Ok(())
    })();
    match r {
        Ok(()) => {
            c.execute_batch("RELEASE document_links")?;
            Ok(())
        }
        Err(e) => {
            let _ = c.execute_batch("ROLLBACK TO document_links; RELEASE document_links");
            Err(e)
        }
    }
}

/// Extract `doc`'s links and store them as `branch_id`'s.
pub fn refresh_branch(
    c: &Connection,
    doc_id: &str,
    branch_id: &str,
    doc: &Document,
) -> ApiResult<Vec<DocLink>> {
    let links = extract(doc_id, doc);
    replace_branch(c, doc_id, branch_id, &links)?;
    Ok(links)
}

/// Forget a (deleted) branch.
pub fn delete_branch(c: &Connection, branch_id: &str) -> ApiResult<()> {
    c.execute(
        "DELETE FROM document_links WHERE consumer_branch = ?1",
        [branch_id],
    )?;
    c.execute(
        "DELETE FROM document_links_backfill WHERE branch_id = ?1",
        [branch_id],
    )?;
    Ok(())
}

/// Forget a (purged) document's links and pending backfill.
pub fn delete_document(c: &Connection, doc_id: &str) -> ApiResult<()> {
    c.execute(
        "DELETE FROM document_links_backfill WHERE branch_id IN
           (SELECT id FROM branches WHERE document_id = ?1)",
        [doc_id],
    )?;
    c.execute(
        "DELETE FROM document_links WHERE consumer_document = ?1",
        [doc_id],
    )?;
    Ok(())
}

/// One document that reads `GET /documents/{id}/used-by`'s document.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UsedByRow {
    pub document: String,
    pub name: String,
    pub source_tab: String,
    pub consumer_tab: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub consumer_tab_name: String,
    pub kind: String,
    pub version: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UsedBy {
    pub used_by: Vec<UsedByRow>,
    /// Consuming documents the caller cannot read: counted, never named.
    pub hidden: usize,
}

/// Documents (any live branch, not in the trash) that read `doc_id`, as
/// `user_id` may see them. One row per (document, consumer tab, source tab,
/// kind, version); a tab name that differs between branches is taken from
/// the oldest branch (the default one).
pub fn used_by(c: &Connection, user_id: &str, doc_id: &str) -> ApiResult<UsedBy> {
    let mut st = c.prepare(
        "SELECT l.consumer_document, d.name, l.source_tab, l.consumer_tab, l.consumer_tab_name,
                l.kind, l.version
           FROM document_links l
           JOIN documents d ON d.id = l.consumer_document
           JOIN branches b ON b.id = l.consumer_branch
          WHERE l.source_document = ?1 AND l.consumer_document <> ?1
            AND d.trashed_at IS NULL AND b.deleted_at IS NULL
          ORDER BY b.created_at, b.id",
    )?;
    let rows = st.query_map([doc_id], |r| {
        Ok(UsedByRow {
            document: r.get(0)?,
            name: r.get(1)?,
            source_tab: r.get(2)?,
            consumer_tab: r.get(3)?,
            consumer_tab_name: r.get(4)?,
            kind: r.get(5)?,
            version: r.get(6)?,
        })
    })?;
    type Key = (String, String, String, String, String);
    let mut by_key: BTreeMap<Key, UsedByRow> = BTreeMap::new();
    let mut readable: BTreeMap<String, bool> = BTreeMap::new();
    for row in rows {
        let row = row?;
        let ok = match readable.get(&row.document) {
            Some(&ok) => ok,
            None => {
                let ok = access::document(c, user_id, &row.document)?.is_some();
                readable.insert(row.document.clone(), ok);
                ok
            }
        };
        if !ok {
            continue;
        }
        let key = (
            row.document.clone(),
            row.consumer_tab.clone(),
            row.source_tab.clone(),
            row.kind.clone(),
            row.version.clone(),
        );
        by_key.entry(key).or_insert(row);
    }
    let mut used_by: Vec<UsedByRow> = by_key.into_values().collect();
    used_by.sort_by(|a, b| {
        (&a.name, &a.document, &a.consumer_tab_name, &a.consumer_tab)
            .cmp(&(&b.name, &b.document, &b.consumer_tab_name, &b.consumer_tab))
            .then_with(|| {
                (&a.kind, &a.source_tab, &a.version).cmp(&(&b.kind, &b.source_tab, &b.version))
            })
    });
    let hidden = readable.values().filter(|ok| !**ok).count();
    Ok(UsedBy { used_by, hidden })
}

/// Branches still waiting for their first link extraction.
pub fn backfill_pending(c: &Connection, limit: usize) -> ApiResult<Vec<String>> {
    let mut st = c.prepare("SELECT branch_id FROM document_links_backfill LIMIT ?1")?;
    let rows = st.query_map([limit as i64], |r| r.get(0))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Extract one pending branch's links from its head. The read and the write
/// share a write transaction, so an edit committed meanwhile cannot be
/// overwritten with older links.
pub fn backfill_branch(c: &mut Connection, branch_id: &str) -> ApiResult<usize> {
    let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let live: Option<(String, i64)> = tx
        .query_row(
            "SELECT document_id, head_seq FROM branches WHERE id = ?1 AND deleted_at IS NULL",
            [branch_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let mut n = 0;
    if let Some((doc_id, head)) = live {
        let doc = vcs::doc_at(&tx, branch_id, head as u64)?;
        n = refresh_branch(&tx, &doc_id, branch_id, &doc)?.len();
    }
    tx.execute(
        "DELETE FROM document_links_backfill WHERE branch_id = ?1",
        [branch_id],
    )?;
    tx.commit()?;
    Ok(n)
}

/// Fill in the links of branches that existed before the index, a branch at
/// a time so edits are never held up for long. A branch that fails (a head
/// that no longer replays) is logged and skipped, never retried in a loop.
pub fn spawn_backfill(db: Db) {
    tokio::spawn(async move {
        let mut done = 0usize;
        let mut failed: BTreeSet<String> = BTreeSet::new();
        loop {
            let skip = failed.len();
            let batch = match db.call(move |c| backfill_pending(c, skip + 64)).await {
                Ok(b) => b,
                Err(e) => {
                    tracing::warn!(error = %e, "document links backfill stopped");
                    return;
                }
            };
            let todo: Vec<String> = batch.into_iter().filter(|b| !failed.contains(b)).collect();
            if todo.is_empty() {
                break;
            }
            for bid in todo {
                let b2 = bid.clone();
                match db.call(move |c| backfill_branch(c, &b2)).await {
                    Ok(_) => done += 1,
                    Err(e) => {
                        tracing::warn!(branch = %bid, error = %e, "cannot index this branch's document links");
                        failed.insert(bid);
                    }
                }
            }
        }
        if done > 0 || !failed.is_empty() {
            tracing::info!(
                branches = done,
                failed = failed.len(),
                "document links backfill finished"
            );
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vcs::links::LinkKind;

    fn link(tab: &str, src: &str, kind: LinkKind, version: &str) -> DocLink {
        DocLink {
            consumer_tab: tab.into(),
            consumer_tab_name: format!("Tab {tab}"),
            source_document: src.into(),
            source_tab: "t".into(),
            kind,
            version: version.into(),
        }
    }

    fn seed(c: &Connection) {
        c.execute_batch(
            "INSERT INTO users (id, name, email, password_hash, created_at) VALUES ('u', 'U', 'u@x.y', 'h', 0);
             INSERT INTO orgs (id, name, created_at) VALUES ('o', 'O', 0);
             INSERT INTO projects VALUES ('p', 'o', 'P', '', 'u', 0);
             INSERT INTO documents (id, project_id, name, created_by, created_at, updated_at) VALUES ('A', 'p', 'Alpha', 'u', 0, 0);
             INSERT INTO documents (id, project_id, name, created_by, created_at, updated_at) VALUES ('B', 'p', 'Beta', 'u', 0, 0);
             INSERT INTO acl VALUES ('document', 'A', 'user', 'u', 'owner', 1, NULL, 0);
             INSERT INTO acl VALUES ('document', 'B', 'user', 'u', 'owner', 1, NULL, 0);",
        )
        .unwrap();
    }

    #[test]
    fn rows_follow_branches_and_dedupe_across_them() {
        let db = Db::open_in_memory().unwrap();
        let c = db.conn.lock().unwrap();
        seed(&c);
        for (id, at) in [("b1", 1), ("b2", 2)] {
            c.execute(
                "INSERT INTO branches (id, document_id, name, created_by, created_at) VALUES (?1, 'B', ?1, 'u', ?2)",
                params![id, at],
            )
            .unwrap();
        }
        let l1 = link("asm", "A", LinkKind::Instance, "v1");
        let l2 = link("ps", "A", LinkKind::Derived, "");
        replace_branch(&c, "B", "b1", &[l1.clone(), l2.clone()]).unwrap();
        replace_branch(&c, "B", "b2", std::slice::from_ref(&l1)).unwrap();
        let u = used_by(&c, "u", "A").unwrap();
        assert_eq!(u.hidden, 0);
        assert_eq!(u.used_by.len(), 2, "{:?}", u.used_by);
        assert!(u.used_by.iter().all(|r| r.name == "Beta"));

        // Rewriting replaces; deleting a branch forgets it.
        replace_branch(&c, "B", "b1", &[]).unwrap();
        assert_eq!(used_by(&c, "u", "A").unwrap().used_by.len(), 1);
        delete_branch(&c, "b2").unwrap();
        assert!(used_by(&c, "u", "A").unwrap().used_by.is_empty());

        // A trashed consumer neither appears nor counts as hidden.
        replace_branch(&c, "B", "b1", &[l2]).unwrap();
        c.execute("UPDATE documents SET trashed_at = 1 WHERE id = 'B'", [])
            .unwrap();
        assert_eq!(
            used_by(&c, "u", "A").unwrap(),
            UsedBy {
                used_by: vec![],
                hidden: 0
            }
        );
        // Purging cascades.
        c.execute("UPDATE documents SET trashed_at = NULL WHERE id = 'B'", [])
            .unwrap();
        delete_document(&c, "B").unwrap();
        assert!(used_by(&c, "u", "A").unwrap().used_by.is_empty());
    }

    #[test]
    fn backfill_reads_the_branch_head() {
        let db = Db::open_in_memory().unwrap();
        let mut c = db.conn.lock().unwrap();
        seed(&c);
        let mut doc = Document::new("B", "Beta");
        let mut collections = BTreeMap::new();
        let mut inst = BTreeMap::new();
        inst.insert(
            "i1".to_string(),
            serde_json::json!({"id":"i1","kind":"part","source":{"document":"A","tab":"t","version":null}}),
        );
        collections.insert("instances".to_string(), inst);
        doc.tabs.insert(
            "asm".into(),
            gc_core::Tab {
                id: "asm".into(),
                name: "Main".into(),
                order: "a0".into(),
                kind: gc_core::TabKind::Assembly(gc_core::model::DataTab { collections }),
            },
        );
        let b = vcs::create_branch(&c, "B", "main", "u", None, &doc).unwrap();
        // As if the branch predated the index.
        c.execute("DELETE FROM document_links", []).unwrap();
        c.execute(
            "INSERT INTO document_links_backfill (branch_id) VALUES (?1), ('gone')",
            [&b.id],
        )
        .unwrap();
        assert!(used_by(&c, "u", "A").unwrap().used_by.is_empty());
        let mut pending = backfill_pending(&c, 10).unwrap();
        pending.sort();
        assert_eq!(pending.len(), 2);
        for p in pending {
            backfill_branch(&mut c, &p).unwrap();
        }
        assert!(backfill_pending(&c, 10).unwrap().is_empty());
        let u = used_by(&c, "u", "A").unwrap();
        assert_eq!(u.used_by.len(), 1);
        assert_eq!(u.used_by[0].kind, "instance");
        assert_eq!(u.used_by[0].version, "");
        assert_eq!(u.used_by[0].consumer_tab_name, "Main");
    }
}
