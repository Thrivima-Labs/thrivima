//! Other documents a Component's Derived features read (R6).
//!
//! Before regenerating, the server loads every document a Derived feature
//! names, at its pinned version (or its main branch), but only the ones the
//! requesting user may open: a document they cannot read is left out, and
//! the feature then says its source is not available. Sources of sources are
//! followed a few levels deep.

use super::{load_doc, vc::resolve_ref};
use crate::error::ApiResult;
use crate::AppState;
use gc_core::Document;
use gc_features::regen::{all_sources, source_key, Sources};
use std::collections::HashSet;
use std::future::Future;
use std::sync::Arc;

/// How many hops of document-to-document derivation are loaded.
const DEPTH: usize = 4;

async fn resolve_sources<F, Fut>(doc: &Document, mut fetch: F) -> ApiResult<Sources>
where
    F: FnMut(String, String) -> Fut,
    Fut: Future<Output = Option<Document>>,
{
    let mut sources = Sources::new();
    let mut seen = HashSet::new();
    let mut frontier = all_sources(doc);
    for _ in 0..DEPTH {
        let mut next = Vec::new();
        for (id, version) in frontier {
            let key = source_key(&id, &version);
            if !seen.insert(key.clone()) {
                continue;
            }
            let Some(resolved) = fetch(id, version).await else {
                continue;
            };
            next.extend(all_sources(&resolved));
            sources.insert(key, Arc::new(resolved));
        }
        if next.is_empty() {
            break;
        }
        frontier = next;
    }
    Ok(sources)
}

pub async fn sources_for(st: &AppState, user_id: &str, doc: &Document) -> ApiResult<Sources> {
    resolve_sources(doc, |id, version| async move {
        if load_doc(st, user_id, &id, false).await.is_err() {
            return None;
        }
        let r = if version.is_empty() {
            "branch:main".to_string()
        } else if version.starts_with("branch:") {
            version
        } else {
            format!("version:{version}")
        };
        resolve_ref(st, &id, &r).await.ok().map(|res| res.doc)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use gc_core::{Feature, ParamValue, PartStudio, Tab, TabKind};
    use std::collections::{BTreeMap, HashMap};

    fn doc_with_derived(
        id: &str,
        tab: &str,
        src_doc: &str,
        src_tab: &str,
        version: &str,
    ) -> Document {
        let mut doc = Document::new(id, id);
        let mut ps = PartStudio::default();
        let mut params = BTreeMap::new();
        params.insert("document".into(), ParamValue::Text(src_doc.into()));
        params.insert("tab".into(), ParamValue::Text(src_tab.into()));
        if !version.is_empty() {
            params.insert("version".into(), ParamValue::Text(version.into()));
        }
        ps.features.insert(
            "f1".into(),
            Feature {
                id: "f1".into(),
                kind: "derived".into(),
                name: "Derived".into(),
                order: "a0".into(),
                suppressed: false,
                params,
            },
        );
        doc.tabs.insert(
            tab.into(),
            Tab {
                id: tab.into(),
                name: tab.into(),
                order: "a0".into(),
                kind: TabKind::PartStudio(ps),
            },
        );
        doc
    }

    #[tokio::test]
    async fn resolves_multi_hop_back_to_root_doc_and_pinned_version() {
        // Doc A (tab2) -> Doc B (tab1) -> Doc A (tab1, live) and Doc A@v1 -> Doc C.
        let doc_a = doc_with_derived("docA", "tab2", "docB", "tab1", "");
        let doc_b = doc_with_derived("docB", "tab1", "docA", "tab1", "");
        let doc_a_v1 = doc_with_derived("docA", "tab1", "docC", "tab1", "");
        let doc_b_pinned = doc_with_derived("docB", "tab1", "docA", "tab1", "v1");
        let doc_c = Document::new("docC", "docC");

        // Case 1: A -> B -> A (live main)
        let store1: HashMap<(String, String), Document> = [
            (("docA".into(), "".into()), doc_a.clone()),
            (("docB".into(), "".into()), doc_b),
        ]
        .into_iter()
        .collect();
        let s1 = resolve_sources(&doc_a, |id, ver| {
            let d = store1.get(&(id, ver)).cloned();
            async move { d }
        })
        .await
        .unwrap();
        assert!(s1.contains_key(&source_key("docB", "")));
        assert!(s1.contains_key(&source_key("docA", "")));

        // Case 2: A -> B -> A@v1 -> C
        let store2: HashMap<(String, String), Document> = [
            (("docB".into(), "".into()), doc_b_pinned),
            (("docA".into(), "v1".into()), doc_a_v1),
            (("docC".into(), "".into()), doc_c),
        ]
        .into_iter()
        .collect();
        let s2 = resolve_sources(&doc_a, |id, ver| {
            let d = store2.get(&(id, ver)).cloned();
            async move { d }
        })
        .await
        .unwrap();
        assert!(s2.contains_key(&source_key("docB", "")));
        assert!(s2.contains_key(&source_key("docA", "v1")));
        assert!(s2.contains_key(&source_key("docC", "")));
    }

    #[tokio::test]
    async fn resolves_linked_assembly_instances_and_chained_derived_sources() {
        use gc_core::model::DataTab;
        use serde_json::json;

        let mut root = Document::new("root", "root");
        let mut asm = DataTab::default();
        asm.collections.insert(
            "instances".into(),
            [
                (
                    "i_main".into(),
                    json!({ "id": "i_main", "name": "Main part", "source": { "document": "libMain", "tab": "t1", "part": "b1" } }),
                ),
                (
                    "i_pin".into(),
                    json!({ "id": "i_pin", "name": "Pinned part", "source": { "document": "libPin", "tab": "t1", "part": "b1", "version": "v2" } }),
                ),
                (
                    "i_br".into(),
                    json!({ "id": "i_br", "name": "Branch part", "source": { "document": "libBr", "tab": "t1", "part": "b1", "version": "branch:exp" } }),
                ),
                (
                    "i_off".into(),
                    json!({ "id": "i_off", "name": "Suppressed", "suppressed": true, "source": { "document": "libOff", "tab": "t1", "part": "b1" } }),
                ),
            ]
            .into_iter()
            .collect(),
        );
        root.tabs.insert(
            "asm".into(),
            Tab {
                id: "asm".into(),
                name: "Asm".into(),
                order: "a0".into(),
                kind: TabKind::Assembly(asm),
            },
        );

        let lib_main = doc_with_derived("libMain", "t1", "baseDoc", "t1", "");
        let lib_pin = Document::new("libPin", "libPin");
        let lib_br = Document::new("libBr", "libBr");
        let base_doc = Document::new("baseDoc", "baseDoc");

        let store: HashMap<(String, String), Document> = [
            (("libMain".into(), "".into()), lib_main),
            (("libPin".into(), "v2".into()), lib_pin),
            (("libBr".into(), "branch:exp".into()), lib_br),
            (("baseDoc".into(), "".into()), base_doc),
        ]
        .into_iter()
        .collect();

        let s = resolve_sources(&root, |id, ver| {
            let d = store.get(&(id, ver)).cloned();
            async move { d }
        })
        .await
        .unwrap();
        assert!(s.contains_key(&source_key("libMain", "")));
        assert!(s.contains_key(&source_key("libPin", "v2")));
        assert!(s.contains_key(&source_key("libBr", "branch:exp")));
        assert!(s.contains_key(&source_key("baseDoc", "")));
        assert!(!s.contains_key(&source_key("libOff", "")));
    }
}
