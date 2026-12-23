//! Links from a document to other documents: linked assembly instances,
//! linked subassemblies and Derived features. The server keeps them in the
//! `document_links` table (store/links.rs) so "where used" is one indexed
//! query instead of a scan of every document.

use gc_core::{Document, Op, ParamValue, TabKind};
use std::collections::BTreeSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum LinkKind {
    Instance,
    Subassembly,
    Derived,
}

impl LinkKind {
    pub fn as_str(self) -> &'static str {
        match self {
            LinkKind::Instance => "instance",
            LinkKind::Subassembly => "subassembly",
            LinkKind::Derived => "derived",
        }
    }
}

/// One tab of a document reading another document.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct DocLink {
    pub consumer_tab: String,
    pub consumer_tab_name: String,
    pub source_document: String,
    pub source_tab: String,
    pub kind: LinkKind,
    /// A version id, `branch:<name>`, or "" for the main branch / workspace.
    pub version: String,
}

/// `doc` as its copy `to`. Assemblies and drawings name their document even when
/// it is their own, so a copy that kept them would go on showing the original's
/// parts. A link pinned to a version or a branch still points at the original:
/// the copy starts with neither.
pub fn retarget(doc: Document, from: &str, to: &str) -> serde_json::Result<Document> {
    use serde_json::Value;
    fn pinned(v: Option<&Value>) -> bool {
        match v {
            Some(Value::String(s)) => !s.trim().is_empty(),
            // A feature's parameter: {"t": "text", "v": "..."}.
            Some(Value::Object(m)) => pinned(m.get("v")),
            _ => false,
        }
    }
    fn walk(v: &mut Value, from: &str, to: &str) {
        match v {
            Value::String(s) if s == from => *s = to.to_string(),
            Value::Array(a) => a.iter_mut().for_each(|x| walk(x, from, to)),
            Value::Object(m) => {
                let keep = pinned(m.get("version"));
                for (k, x) in m.iter_mut() {
                    if !(keep && k == "document") {
                        walk(x, from, to);
                    }
                }
            }
            _ => {}
        }
    }
    let mut v = serde_json::to_value(doc)?;
    walk(&mut v, from, to);
    let mut out: Document = serde_json::from_value(v)?;
    out.id = to.to_string();
    Ok(out)
}

/// Every link from `doc` (stored as document `doc_id`) to another document,
/// sorted and without duplicates, so two calls can be compared to see
/// whether anything changed.
///
/// An instance is linked when its `source` has a `version` key and names
/// another document (the web client's `isLinked`); suppressed instances still
/// count, since the assembly keeps reading that document once unsuppressed.
/// Derived features count only unsuppressed, as regeneration loads only those.
pub fn extract(doc_id: &str, doc: &Document) -> Vec<DocLink> {
    let mut out = BTreeSet::new();
    let other = |d: &str| !d.is_empty() && d != doc_id && d != doc.id;
    for tab in doc.tabs.values() {
        match &tab.kind {
            TabKind::PartStudio(ps) => {
                for f in ps
                    .features
                    .values()
                    .filter(|f| f.kind == "derived" && !f.suppressed)
                {
                    let text = |k: &str| match f.params.get(k) {
                        Some(ParamValue::Text(s)) => s.trim().to_string(),
                        _ => String::new(),
                    };
                    let source = text("document");
                    if !other(&source) {
                        continue;
                    }
                    out.insert(DocLink {
                        consumer_tab: tab.id.clone(),
                        consumer_tab_name: tab.name.clone(),
                        source_document: source,
                        source_tab: text("tab"),
                        kind: LinkKind::Derived,
                        version: text("version"),
                    });
                }
            }
            TabKind::Assembly(dt) => {
                let Some(instances) = dt.collections.get("instances") else {
                    continue;
                };
                for inst in instances.values() {
                    let Some(src) = inst.get("source").and_then(|s| s.as_object()) else {
                        continue;
                    };
                    let Some(version) = src.get("version") else {
                        continue;
                    };
                    let field = |k: &str| {
                        src.get(k)
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_string()
                    };
                    let source = field("document");
                    if !other(&source) {
                        continue;
                    }
                    let kind = if inst.get("kind").and_then(|k| k.as_str()) == Some("assembly") {
                        LinkKind::Subassembly
                    } else {
                        LinkKind::Instance
                    };
                    out.insert(DocLink {
                        consumer_tab: tab.id.clone(),
                        consumer_tab_name: tab.name.clone(),
                        source_document: source,
                        source_tab: field("tab"),
                        kind,
                        version: version.as_str().unwrap_or("").trim().to_string(),
                    });
                }
            }
            _ => {}
        }
    }
    out.into_iter().collect()
}

/// Whether applying `op` can change what [`extract`] returns. Lets a branch
/// session skip the walk for the common edits (sketches, variables, moves).
pub fn may_change(op: &Op) -> bool {
    match op {
        Op::CreateTab { .. }
        | Op::DeleteTab { .. }
        | Op::RenameTab { .. }
        | Op::AddFeature { .. }
        | Op::DeleteFeature { .. }
        | Op::SetSuppressed { .. } => true,
        Op::SetParam { key, .. } => matches!(key.as_str(), "document" | "version" | "tab"),
        Op::SetEntry { collection, .. } => collection == "instances",
        Op::Batch { ops } => ops.iter().any(may_change),
        Op::MoveTab { .. }
        | Op::MoveFeature { .. }
        | Op::RenameFeature { .. }
        | Op::SetVariable { .. }
        | Op::SetScadSource { .. }
        | Op::SetConfigValue { .. }
        | Op::SetDocVariable { .. } => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gc_core::model::DataTab;
    use gc_core::{Feature, PartStudio, Tab};
    use serde_json::json;
    use std::collections::BTreeMap;

    fn derived(id: &str, params: &[(&str, &str)], suppressed: bool) -> Feature {
        Feature {
            id: id.into(),
            name: id.into(),
            order: format!("a{id}"),
            kind: "derived".into(),
            params: params
                .iter()
                .map(|(k, v)| (k.to_string(), ParamValue::Text(v.to_string())))
                .collect(),
            suppressed,
        }
    }

    fn doc() -> Document {
        let mut d = Document::new("self", "Self");
        let mut ps = PartStudio::default();
        for f in [
            derived("d1", &[("document", "A"), ("tab", "t1")], false),
            derived(
                "d2",
                &[("document", "A"), ("tab", "t1"), ("version", "v1")],
                false,
            ),
            // Same as d1: deduplicated.
            derived("d3", &[("document", " A "), ("tab", "t1")], false),
            derived("d4", &[("document", "B"), ("tab", "t9")], true),
            derived("d5", &[("document", "self"), ("tab", "t2")], false),
            derived("d6", &[("tab", "t2")], false),
        ] {
            ps.features.insert(f.id.clone(), f);
        }
        d.tabs.insert(
            "ps".into(),
            Tab {
                id: "ps".into(),
                name: "Bracket".into(),
                order: "a0".into(),
                kind: TabKind::PartStudio(ps),
            },
        );
        let mut inst = BTreeMap::new();
        let mut put = |id: &str, v: serde_json::Value| {
            inst.insert(id.to_string(), v);
        };
        put(
            "i1",
            json!({"id":"i1","kind":"part","source":{"document":"A","tab":"t1","part":"p","version":"v2"}}),
        );
        put(
            "i2",
            json!({"id":"i2","kind":"assembly","source":{"document":"C","tab":"asm","version":"branch:dev"},"suppressed":true}),
        );
        put(
            "i3",
            json!({"id":"i3","kind":"part","source":{"document":"A","tab":"t1","version":null}}),
        );
        // Not linked: no version key, own document, empty document.
        put(
            "i4",
            json!({"id":"i4","kind":"part","source":{"document":"A","tab":"t1"}}),
        );
        put(
            "i5",
            json!({"id":"i5","kind":"part","source":{"document":"self","tab":"ps","version":"v"}}),
        );
        put(
            "i6",
            json!({"id":"i6","kind":"part","source":{"document":"","tab":"ps","version":"v"}}),
        );
        let mut collections = BTreeMap::new();
        collections.insert("instances".to_string(), inst);
        d.tabs.insert(
            "asm".into(),
            Tab {
                id: "asm".into(),
                name: "Main".into(),
                order: "a1".into(),
                kind: TabKind::Assembly(DataTab { collections }),
            },
        );
        d
    }

    fn row(l: &DocLink) -> (String, String, String, &'static str, String) {
        (
            l.consumer_tab.clone(),
            l.source_document.clone(),
            l.source_tab.clone(),
            l.kind.as_str(),
            l.version.clone(),
        )
    }

    #[test]
    fn extracts_derived_and_linked_instances() {
        let got: Vec<_> = extract("self", &doc()).iter().map(row).collect();
        let want = vec![
            ("asm".into(), "A".into(), "t1".into(), "instance", "".into()),
            (
                "asm".into(),
                "A".into(),
                "t1".into(),
                "instance",
                "v2".into(),
            ),
            (
                "asm".into(),
                "C".into(),
                "asm".into(),
                "subassembly",
                "branch:dev".into(),
            ),
            ("ps".into(), "A".into(), "t1".into(), "derived", "".into()),
            ("ps".into(), "A".into(), "t1".into(), "derived", "v1".into()),
        ];
        let mut want: Vec<(String, String, String, &str, String)> = want;
        want.sort();
        let mut got = got;
        got.sort();
        assert_eq!(got, want);
        let names: BTreeSet<_> = extract("self", &doc())
            .into_iter()
            .map(|l| (l.consumer_tab, l.consumer_tab_name))
            .collect();
        assert!(names.contains(&("ps".to_string(), "Bracket".to_string())));
        assert!(names.contains(&("asm".to_string(), "Main".to_string())));
    }

    #[test]
    fn the_server_id_counts_as_self_too() {
        // An archive keeps the original id inside the document; links to the
        // server id it was stored under are still to itself.
        let mut d = doc();
        d.id = "orig".into();
        let got = extract("self", &d);
        assert!(got.iter().all(|l| l.source_document != "self"));
    }

    #[test]
    fn empty_document_has_no_links() {
        assert!(extract("x", &Document::new("x", "x")).is_empty());
    }

    #[test]
    fn may_change_filters_unrelated_edits() {
        let tab = "ps".to_string();
        assert!(!may_change(&Op::SetVariable {
            tab: tab.clone(),
            name: "w".into(),
            expr: Some("1".into()),
        }));
        assert!(!may_change(&Op::SetParam {
            tab: tab.clone(),
            feature: "f".into(),
            key: "depth".into(),
            value: None,
        }));
        assert!(may_change(&Op::SetParam {
            tab: tab.clone(),
            feature: "f".into(),
            key: "version".into(),
            value: None,
        }));
        assert!(!may_change(&Op::SetEntry {
            tab: tab.clone(),
            collection: "mates".into(),
            id: "m".into(),
            value: None,
        }));
        assert!(may_change(&Op::Batch {
            ops: vec![Op::SetEntry {
                tab,
                collection: "instances".into(),
                id: "i".into(),
                value: None,
            }],
        }));
    }
}
