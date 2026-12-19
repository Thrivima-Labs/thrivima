//! The Derived feature (R6): parts and sketches of another Component,
//! regenerated from their source every time, so they follow it.
//!
//! - The source is a tab of this document (live), or of another document at a
//!   pinned version or its main branch. Other documents arrive through
//!   [`with_sources`]: the server loads the ones the user may read before it
//!   regenerates; a source it did not load is "not available".
//! - Body ids are `{feature}.{source body}` and face names
//!   `{feature}.{source face}`, so references to a derived part survive
//!   rebuilds of the source that keep its names.
//! - Sketches become `{feature}.{source sketch}` (regions and points keep
//!   their ids), usable by Extrude, Hole and the rest.
//! - A Component deriving from itself, directly or through others, is refused.

use super::{Body, Params, Regen, R};
use gc_core::{Document, Feature, TabKind};
use serde_json::Value;
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;

/// Documents of other Components' documents, keyed by [`source_key`].
pub type Sources = HashMap<String, Arc<Document>>;

thread_local! {
    static SOURCES: RefCell<Sources> = RefCell::new(HashMap::new());
    /// (document, tab, configuration) being regenerated, outermost first.
    static STACK: RefCell<Vec<(String, String, String)>> = const { RefCell::new(Vec::new()) };
}

/// Key of another document at a version (`""` = its main branch head).
pub fn source_key(document: &str, version: &str) -> String {
    format!("{document}@{version}")
}

/// Run `f` with the other documents Derived features may read.
pub fn with_sources<T>(sources: &Sources, f: impl FnOnce() -> T) -> T {
    let before = SOURCES.with(|s| std::mem::replace(&mut *s.borrow_mut(), sources.clone()));
    struct Restore(Option<Sources>);
    impl Drop for Restore {
        fn drop(&mut self) {
            if let Some(b) = self.0.take() {
                SOURCES.with(|s| *s.borrow_mut() = b);
            }
        }
    }
    let _r = Restore(Some(before));
    f()
}

/// The other documents this thread's regeneration may read (key and content
/// hash, sorted): what a Derived feature's result depends on outside its own
/// document. The regeneration cache (regen/cache.rs) keys on it.
pub(crate) fn sources_fingerprint() -> Vec<(String, String)> {
    let mut v: Vec<(String, String)> = SOURCES.with(|s| {
        s.borrow()
            .iter()
            .map(|(k, d)| (k.clone(), d.content_hash()))
            .collect()
    });
    v.sort();
    v
}

/// Returns the loaded source document for `(document, version)` from the current thread-local map, if present.
pub fn loaded_source(document: &str, version: &str) -> Option<Arc<Document>> {
    SOURCES.with(|s| s.borrow().get(&source_key(document, version)).cloned())
}

/// Other documents (id, version) that `doc`'s Derived features name.
pub fn referenced(doc: &Document) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for t in doc.tabs.values() {
        let TabKind::PartStudio(ps) = &t.kind else {
            continue;
        };
        for f in ps
            .features
            .values()
            .filter(|f| f.kind == "derived" && !f.suppressed)
        {
            let text = |k: &str| match f.params.get(k) {
                Some(gc_core::ParamValue::Text(s)) => s.trim().to_string(),
                _ => String::new(),
            };
            let d = text("document");
            if !d.is_empty() && d != doc.id && !out.contains(&(d.clone(), text("version"))) {
                out.push((d, text("version")));
            }
        }
    }
    out
}

/// Other documents (id, version) that `doc`'s non-suppressed assembly instances name.
pub fn linked_instance_sources(doc: &Document) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for t in doc.tabs.values() {
        let TabKind::Assembly(dt) = &t.kind else {
            continue;
        };
        let Some(instances) = dt.collections.get("instances") else {
            continue;
        };
        for inst in instances.values() {
            if inst
                .get("suppressed")
                .and_then(Value::as_bool)
                .unwrap_or(false)
            {
                continue;
            }
            let Some(src) = inst.get("source").and_then(Value::as_object) else {
                continue;
            };
            let document = src
                .get("document")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if document.is_empty() || document == doc.id {
                continue;
            }
            let version = src
                .get("version")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let pair = (document.to_string(), version);
            if !out.contains(&pair) {
                out.push(pair);
            }
        }
    }
    out
}

/// Every external document (id, version) referenced by `doc`, via Derived features or linked assembly instances.
pub fn all_sources(doc: &Document) -> Vec<(String, String)> {
    let mut out = referenced(doc);
    for pair in linked_instance_sources(doc) {
        if !out.contains(&pair) {
            out.push(pair);
        }
    }
    out
}

/// Guards one level of the derivation stack.
struct Frame;
impl Drop for Frame {
    fn drop(&mut self) {
        STACK.with(|s| {
            s.borrow_mut().pop();
        });
    }
}

fn enter(doc: &str, tab: &str, cfg: &str) -> R<Frame> {
    STACK.with(|s| {
        let mut s = s.borrow_mut();
        if s.iter().any(|(d, t, _)| d == doc && t == tab) {
            return Err("this Component derives from itself (directly or through another Component): remove the loop".to_string());
        }
        if s.len() > 8 {
            return Err("derived parts are nested more than 8 deep".to_string());
        }
        s.push((doc.to_string(), tab.to_string(), cfg.to_string()));
        Ok(Frame)
    })
}

fn ids(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

impl Regen {
    pub(super) fn derived(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let tab = p.text("tab").trim().to_string();
        if tab.is_empty() {
            return Err("pick a Component to derive from".into());
        }
        let document = p.text("document").trim().to_string();
        let version = p.text("version").trim().to_string();
        let cfg = p.text("configuration").trim().to_string();
        let this = self.r6.doc.clone().ok_or("the document is not available")?;
        let src: Arc<Document> = if document.is_empty() || document == this.id {
            if tab == self.r6.tab {
                return Err("a Component cannot derive from itself".into());
            }
            Arc::new((*this).clone())
        } else {
            SOURCES
                .with(|s| s.borrow().get(&source_key(&document, &version)).cloned())
                .ok_or(
                    "the source document is not available: it was deleted, or you cannot open it",
                )?
        };
        let t = src
            .tabs
            .get(&tab)
            .ok_or("the source Component no longer exists")?;
        let TabKind::PartStudio(sps) = &t.kind else {
            return Err("the source is not a Component".into());
        };
        // Our own place on the stack first, so a loop through the source is seen.
        let _me = if STACK.with(|s| s.borrow().is_empty()) {
            Some(enter(
                &this.id,
                &self.r6.tab,
                self.r6.configuration.as_deref().unwrap_or(""),
            )?)
        } else {
            None
        };
        let _src = enter(&src.id, &tab, &cfg)?;
        let rg =
            super::regenerate_config(&src, &tab, None, (!cfg.is_empty()).then_some(cfg.as_str()))?;
        let failed: Vec<&str> = rg
            .status
            .iter()
            .filter(|(_, s)| s.status == "error")
            .filter_map(|(k, _)| sps.features.get(k).map(|f| f.name.as_str()))
            .collect();
        let want_parts = ids(p.json("parts"));
        let want_sketches = ids(p.json("sketches"));
        let names = sps.collections.get("parts");
        let part_name = |b: &Body| {
            names
                .and_then(|m| m.get(&b.id))
                .and_then(|v| v.get("name"))
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| b.name.clone())
        };
        let mut available = Vec::new();
        let mut copied = 0usize;
        for b in &rg.bodies {
            available.push(serde_json::json!({ "id": b.id, "name": part_name(b), "kind": b.kind }));
            if !want_parts.is_empty() && !want_parts.contains(&b.id) {
                continue;
            }
            if want_parts.is_empty() && !want_sketches.is_empty() {
                // Only sketches were asked for.
                continue;
            }
            let shape = b.shape.clone();
            self.bodies.push(Body {
                id: format!("{fid}.{}", b.id),
                name: part_name(b),
                shape,
                faces: b.faces.iter().map(|n| format!("{fid}.{n}")).collect(),
                kind: b.kind,
                sheet: b.sheet.clone(),
                color: b.color,
                pre: None,
            });
            copied += 1;
        }
        let mut sketches = Vec::new();
        for (sid, sk) in &rg.sketches {
            let sname = sps
                .features
                .get(sid)
                .map(|f| f.name.clone())
                .unwrap_or_default();
            sketches.push(serde_json::json!({ "id": sid, "name": sname }));
            if want_sketches.contains(sid) {
                self.sketches.insert(format!("{fid}.{sid}"), sk.clone());
            }
        }
        sketches.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
        let missing: Vec<&String> = want_parts
            .iter()
            .filter(|w| !rg.bodies.iter().any(|b| &&b.id == w))
            .collect();
        let source_name = format!(
            "{}{}",
            t.name,
            if cfg.is_empty() {
                String::new()
            } else {
                format!(" ({cfg})")
            }
        );
        self.feature_data.insert(
            fid.to_string(),
            serde_json::json!({
                "source": source_name,
                "parts": available,
                "sketches": sketches,
                "configurations": sps.configurations.keys().collect::<Vec<_>>(),
            }),
        );
        if !missing.is_empty() {
            return Err(format!(
                "{} part{} of {source_name} no longer exist{}",
                missing.len(),
                if missing.len() == 1 { "" } else { "s" },
                if missing.len() == 1 { "s" } else { "" }
            ));
        }
        if copied == 0 && want_sketches.is_empty() {
            return Ok(Some(format!("{source_name} has no parts yet")));
        }
        if !failed.is_empty() {
            return Ok(Some(format!(
                "{source_name} has errors in {}",
                failed.join(", ")
            )));
        }
        Ok(None)
    }
}
