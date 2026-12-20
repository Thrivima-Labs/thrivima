//! Entries removed from data tabs, by the seq that removed them, so a client
//! that has not seen a removal yet cannot bring the entry back by rewriting
//! it whole. Live clients rewrite instances wholesale when their solver
//! finishes (`{...instance, transform}`); a solve that started before an
//! instance was deleted would otherwise re-create it, unattached, under its
//! old name.

use gc_core::{Document, Op, TabKind};
use std::collections::HashMap;

/// Removals older than this many seqs are forgotten: a client that far
/// behind reloads from a snapshot anyway.
const KEEP_SEQS: u64 = 20_000;

type Key = (String, String, String);

#[derive(Debug, Default)]
pub struct Tombstones {
    removed: HashMap<Key, u64>,
}

/// A rejected re-creation, for the error message.
#[derive(Debug, Clone, PartialEq)]
pub struct Stale {
    pub collection: String,
    pub id: String,
    pub removed_at: u64,
}

fn entries(op: &Op, out: &mut Vec<(Key, bool)>) {
    match op {
        Op::SetEntry {
            tab,
            collection,
            id,
            value,
        } => out.push((
            (tab.clone(), collection.clone(), id.clone()),
            value.is_some(),
        )),
        Op::Batch { ops } => ops.iter().for_each(|o| entries(o, out)),
        _ => {}
    }
}

fn exists(doc: &Document, (tab, collection, id): &Key) -> bool {
    let colls = match doc.tabs.get(tab).map(|t| &t.kind) {
        Some(TabKind::PartStudio(ps)) => &ps.collections,
        Some(
            TabKind::Assembly(d)
            | TabKind::Drawing(d)
            | TabKind::Bom(d)
            | TabKind::Cam(d)
            | TabKind::Sim(d)
            | TabKind::Canvas(d),
        ) => &d.collections,
        _ => return false,
    };
    colls.get(collection).is_some_and(|c| c.contains_key(id))
}

impl Tombstones {
    /// Note what `op`, applied as `seq`, removed or brought back.
    pub fn record(&mut self, op: &Op, seq: u64) {
        let mut es = Vec::new();
        entries(op, &mut es);
        for (k, set) in es {
            if set {
                self.removed.remove(&k);
            } else {
                self.removed.insert(k, seq);
            }
        }
        if seq.is_multiple_of(1024) {
            self.removed.retain(|_, s| *s + KEEP_SEQS > seq);
        }
    }

    /// The first entry `op` would re-create that was removed after `base`, the
    /// last seq its author had seen. Entries that exist now are plain updates.
    pub fn stale_recreate(&self, head: &Document, op: &Op, base: u64) -> Option<Stale> {
        let mut es = Vec::new();
        entries(op, &mut es);
        es.into_iter().find_map(|(k, set)| {
            let &at = self.removed.get(&k)?;
            (set && at > base && !exists(head, &k)).then(|| Stale {
                collection: k.1.clone(),
                id: k.2.clone(),
                removed_at: at,
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gc_core::model::DataTab;
    use gc_core::{apply, Tab};
    use serde_json::json;

    fn doc() -> Document {
        let mut d = Document::new("d", "Doc");
        d.tabs.insert(
            "a".into(),
            Tab {
                id: "a".into(),
                name: "Assembly 1".into(),
                order: "V".into(),
                kind: TabKind::Assembly(DataTab::default()),
            },
        );
        d
    }

    fn set(id: &str, v: Option<serde_json::Value>) -> Op {
        Op::SetEntry {
            tab: "a".into(),
            collection: "instances".into(),
            id: id.into(),
            value: v,
        }
    }

    #[test]
    fn a_stale_rewrite_cannot_bring_back_a_deleted_entry() {
        let mut d = doc();
        let mut t = Tombstones::default();
        apply(&mut d, &set("i1", Some(json!({"name": "Link 1"})))).unwrap();
        t.record(&set("i1", Some(json!({}))), 1);
        let del = set("i1", None);
        apply(&mut d, &del).unwrap();
        t.record(&del, 2);

        // A client that saw seq 1 only rewrites the instance with a new pose.
        let pose = Op::Batch {
            ops: vec![set("i1", Some(json!({"name": "Link 1", "transform": [1]})))],
        };
        let s = t.stale_recreate(&d, &pose, 1).expect("stale");
        assert_eq!((s.id.as_str(), s.removed_at), ("i1", 2));
        // One that had seen the delete is creating it on purpose.
        assert_eq!(t.stale_recreate(&d, &pose, 2), None);
        // Without a tombstone (a new id) nothing is refused.
        assert_eq!(t.stale_recreate(&d, &set("i2", Some(json!({}))), 0), None);
    }

    #[test]
    fn bringing_an_entry_back_clears_its_tombstone() {
        let mut d = doc();
        let mut t = Tombstones::default();
        t.record(&set("i1", None), 5);
        // Undo of the delete (the server's own path) re-creates it at seq 6.
        let back = set("i1", Some(json!({})));
        apply(&mut d, &back).unwrap();
        t.record(&back, 6);
        assert_eq!(t.stale_recreate(&d, &back, 0), None);
    }
}
