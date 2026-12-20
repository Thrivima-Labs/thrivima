//! Operations: every edit is an `Op`. Applying an op returns its inverse, which
//! gives per-user undo; an append-only `OpLog` gives history (micro-versions),
//! audit and collaboration from one mechanism.
//!
//! Conflict model (server-sequenced, Figma-style): ops address individual
//! properties, so concurrent edits to different properties both apply and the
//! later write wins per property. Ops on deleted objects are rejected.

use crate::model::{Document, Feature, FeatureId, ParamValue, Tab, TabId, TabKind};
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Op {
    CreateTab {
        tab: Tab,
    },
    DeleteTab {
        tab: TabId,
    },
    RenameTab {
        tab: TabId,
        name: String,
    },
    MoveTab {
        tab: TabId,
        order: String,
    },
    AddFeature {
        tab: TabId,
        feature: Feature,
    },
    DeleteFeature {
        tab: TabId,
        feature: FeatureId,
    },
    MoveFeature {
        tab: TabId,
        feature: FeatureId,
        order: String,
    },
    RenameFeature {
        tab: TabId,
        feature: FeatureId,
        name: String,
    },
    SetSuppressed {
        tab: TabId,
        feature: FeatureId,
        suppressed: bool,
    },
    /// `value: None` removes the parameter.
    SetParam {
        tab: TabId,
        feature: FeatureId,
        key: String,
        value: Option<ParamValue>,
    },
    /// `expr: None` removes the variable.
    SetVariable {
        tab: TabId,
        name: String,
        expr: Option<String>,
    },
    SetScadSource {
        tab: TabId,
        source: String,
    },
    /// Set (`Some`) or remove (`None`) a configuration's override of a variable.
    /// A configuration exists while it has at least one entry (an empty marker
    /// entry `""` keeps a configuration with no overrides).
    SetConfigValue {
        tab: TabId,
        configuration: String,
        name: String,
        expr: Option<String>,
    },
    /// Set (`Some`) or remove (`None`) one entity of a data tab
    /// (assembly instance, mate, drawing view, annotation, part properties, …).
    SetEntry {
        tab: TabId,
        collection: String,
        id: String,
        value: Option<serde_json::Value>,
    },
    /// Set (`Some`) or remove (`None`) a document variable, which every
    /// Component reads unless it has a variable of the same name.
    SetDocVariable {
        name: String,
        expr: Option<String>,
    },
    /// Several ops applied atomically (one undo step).
    Batch {
        ops: Vec<Op>,
    },
}

#[derive(Debug, Error, Clone, PartialEq)]
pub enum OpError {
    #[error("tab `{0}` not found")]
    NoTab(String),
    #[error("tab `{0}` already exists")]
    TabExists(String),
    #[error("feature `{0}` not found")]
    NoFeature(String),
    #[error("feature `{0}` already exists")]
    FeatureExists(String),
    #[error("tab `{0}` has the wrong type for this operation")]
    WrongTabKind(String),
    #[error("invalid name: {0}")]
    InvalidName(String),
}

fn tab_mut<'a>(doc: &'a mut Document, id: &str) -> Result<&'a mut Tab, OpError> {
    doc.tabs
        .get_mut(id)
        .ok_or_else(|| OpError::NoTab(id.to_string()))
}

fn studio_mut<'a>(
    doc: &'a mut Document,
    id: &str,
) -> Result<&'a mut crate::model::PartStudio, OpError> {
    match &mut tab_mut(doc, id)?.kind {
        TabKind::PartStudio(ps) => Ok(ps),
        _ => Err(OpError::WrongTabKind(id.to_string())),
    }
}

fn feature_mut<'a>(doc: &'a mut Document, tab: &str, f: &str) -> Result<&'a mut Feature, OpError> {
    studio_mut(doc, tab)?
        .features
        .get_mut(f)
        .ok_or_else(|| OpError::NoFeature(f.to_string()))
}

fn valid_ident(name: &str) -> bool {
    let mut c = name.chars();
    matches!(c.next(), Some(ch) if ch.is_alphabetic() || ch == '_')
        && c.all(|ch| ch.is_alphanumeric() || ch == '_')
}

/// Apply `op` to `doc`. On success returns the inverse op. On error `doc` is unchanged.
pub fn apply(doc: &mut Document, op: &Op) -> Result<Op, OpError> {
    Ok(match op {
        Op::CreateTab { tab } => {
            if doc.tabs.contains_key(&tab.id) {
                return Err(OpError::TabExists(tab.id.clone()));
            }
            doc.tabs.insert(tab.id.clone(), tab.clone());
            Op::DeleteTab {
                tab: tab.id.clone(),
            }
        }
        Op::DeleteTab { tab } => {
            let old = doc
                .tabs
                .remove(tab)
                .ok_or_else(|| OpError::NoTab(tab.clone()))?;
            Op::CreateTab { tab: old }
        }
        Op::RenameTab { tab, name } => {
            let t = tab_mut(doc, tab)?;
            let old = std::mem::replace(&mut t.name, name.clone());
            Op::RenameTab {
                tab: tab.clone(),
                name: old,
            }
        }
        Op::MoveTab { tab, order } => {
            let t = tab_mut(doc, tab)?;
            let old = std::mem::replace(&mut t.order, order.clone());
            Op::MoveTab {
                tab: tab.clone(),
                order: old,
            }
        }
        Op::AddFeature { tab, feature } => {
            let ps = studio_mut(doc, tab)?;
            if ps.features.contains_key(&feature.id) {
                return Err(OpError::FeatureExists(feature.id.clone()));
            }
            ps.features.insert(feature.id.clone(), feature.clone());
            Op::DeleteFeature {
                tab: tab.clone(),
                feature: feature.id.clone(),
            }
        }
        Op::DeleteFeature { tab, feature } => {
            let ps = studio_mut(doc, tab)?;
            let old = ps
                .features
                .remove(feature)
                .ok_or_else(|| OpError::NoFeature(feature.clone()))?;
            Op::AddFeature {
                tab: tab.clone(),
                feature: old,
            }
        }
        Op::MoveFeature {
            tab,
            feature,
            order,
        } => {
            let f = feature_mut(doc, tab, feature)?;
            let old = std::mem::replace(&mut f.order, order.clone());
            Op::MoveFeature {
                tab: tab.clone(),
                feature: feature.clone(),
                order: old,
            }
        }
        Op::RenameFeature { tab, feature, name } => {
            let f = feature_mut(doc, tab, feature)?;
            let old = std::mem::replace(&mut f.name, name.clone());
            Op::RenameFeature {
                tab: tab.clone(),
                feature: feature.clone(),
                name: old,
            }
        }
        Op::SetSuppressed {
            tab,
            feature,
            suppressed,
        } => {
            let f = feature_mut(doc, tab, feature)?;
            let old = std::mem::replace(&mut f.suppressed, *suppressed);
            Op::SetSuppressed {
                tab: tab.clone(),
                feature: feature.clone(),
                suppressed: old,
            }
        }
        Op::SetParam {
            tab,
            feature,
            key,
            value,
        } => {
            let f = feature_mut(doc, tab, feature)?;
            let old = match value {
                Some(v) => f.params.insert(key.clone(), v.clone()),
                None => f.params.remove(key),
            };
            Op::SetParam {
                tab: tab.clone(),
                feature: feature.clone(),
                key: key.clone(),
                value: old,
            }
        }
        Op::SetVariable { tab, name, expr } => {
            if !valid_ident(name) {
                return Err(OpError::InvalidName(name.clone()));
            }
            let ps = studio_mut(doc, tab)?;
            let old = match expr {
                Some(e) => ps.variables.insert(name.clone(), e.clone()),
                None => ps.variables.remove(name),
            };
            Op::SetVariable {
                tab: tab.clone(),
                name: name.clone(),
                expr: old,
            }
        }
        Op::SetScadSource { tab, source } => match &mut tab_mut(doc, tab)?.kind {
            TabKind::Scad(s) => {
                let old = std::mem::replace(&mut s.source, source.clone());
                Op::SetScadSource {
                    tab: tab.clone(),
                    source: old,
                }
            }
            _ => return Err(OpError::WrongTabKind(tab.clone())),
        },
        Op::SetConfigValue {
            tab,
            configuration,
            name,
            expr,
        } => {
            let feature_override = crate::configs::parse_override(name).is_some();
            if !name.is_empty() && !valid_ident(name) && !feature_override {
                return Err(OpError::InvalidName(name.clone()));
            }
            let ps = studio_mut(doc, tab)?;
            // A feature override must name a real, overridable parameter (R7-C).
            // Checked natively (the server, which every saved op passes); the
            // browser build skips it for size, and ai-core checks cells first.
            #[cfg(not(target_arch = "wasm32"))]
            if let (true, Some(e)) = (feature_override, expr) {
                crate::configs::check_override(ps, name, e).map_err(OpError::InvalidName)?;
            }
            let conf = ps.configurations.entry(configuration.clone()).or_default();
            let old = match expr {
                Some(e) => conf.insert(name.clone(), e.clone()),
                None => conf.remove(name),
            };
            if conf.is_empty() {
                ps.configurations.remove(configuration);
            }
            Op::SetConfigValue {
                tab: tab.clone(),
                configuration: configuration.clone(),
                name: name.clone(),
                expr: old,
            }
        }
        Op::SetEntry {
            tab,
            collection,
            id,
            value,
        } => {
            let colls = match &mut tab_mut(doc, tab)?.kind {
                TabKind::PartStudio(ps) => &mut ps.collections,
                TabKind::Assembly(d)
                | TabKind::Drawing(d)
                | TabKind::Bom(d)
                | TabKind::Cam(d)
                | TabKind::Sim(d)
                | TabKind::Canvas(d) => &mut d.collections,
                _ => return Err(OpError::WrongTabKind(tab.clone())),
            };
            let coll = colls.entry(collection.clone()).or_default();
            let old = match value {
                Some(v) => coll.insert(id.clone(), v.clone()),
                None => coll.remove(id),
            };
            if coll.is_empty() {
                colls.remove(collection);
            }
            Op::SetEntry {
                tab: tab.clone(),
                collection: collection.clone(),
                id: id.clone(),
                value: old,
            }
        }
        Op::SetDocVariable { name, expr } => {
            if !valid_ident(name) {
                return Err(OpError::InvalidName(name.clone()));
            }
            let old = match expr {
                Some(e) => doc.variables.insert(name.clone(), e.clone()),
                None => doc.variables.remove(name),
            };
            Op::SetDocVariable {
                name: name.clone(),
                expr: old,
            }
        }
        Op::Batch { ops } => {
            // Atomic: apply on a scratch copy, commit only if all succeed.
            let mut scratch = doc.clone();
            let mut inverses = Vec::with_capacity(ops.len());
            for o in ops {
                inverses.push(apply(&mut scratch, o)?);
            }
            *doc = scratch;
            inverses.reverse();
            Op::Batch { ops: inverses }
        }
    })
}

/// One sequenced entry in a branch's op log.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OpRecord {
    /// Server-assigned sequence number (dense, starting at 1).
    pub seq: u64,
    pub client: u32,
    pub user: String,
    /// Milliseconds since the Unix epoch.
    pub time_ms: u64,
    pub op: Op,
    /// Inverse op, kept so a user can undo their own edits.
    pub inverse: Op,
    /// Set when this record is an undo of an earlier record.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undo_of: Option<u64>,
}

/// Append-only log of applied ops plus the current document state.
#[derive(Debug, Clone)]
pub struct OpLog {
    base: Document,
    head: Document,
    records: Vec<OpRecord>,
    undone: std::collections::BTreeSet<u64>,
}

impl OpLog {
    pub fn new(base: Document) -> Self {
        Self {
            head: base.clone(),
            base,
            records: Vec::new(),
            undone: Default::default(),
        }
    }

    pub fn head(&self) -> &Document {
        &self.head
    }

    pub fn records(&self) -> &[OpRecord] {
        &self.records
    }

    /// Apply and record an op. Returns its sequence number.
    pub fn push(&mut self, client: u32, user: &str, time_ms: u64, op: Op) -> Result<u64, OpError> {
        self.push_inner(client, user, time_ms, op, None)
    }

    fn push_inner(
        &mut self,
        client: u32,
        user: &str,
        time_ms: u64,
        op: Op,
        undo_of: Option<u64>,
    ) -> Result<u64, OpError> {
        let inverse = apply(&mut self.head, &op)?;
        let seq = self.records.len() as u64 + 1;
        self.records.push(OpRecord {
            seq,
            client,
            user: user.to_string(),
            time_ms,
            op,
            inverse,
            undo_of,
        });
        Ok(seq)
    }

    /// Document state after the first `seq` ops (a micro-version).
    pub fn at(&self, seq: u64) -> Document {
        let mut d = self.base.clone();
        for r in self.records.iter().take(seq as usize) {
            apply(&mut d, &r.op).expect("recorded ops replay deterministically");
        }
        d
    }

    /// Undo the most recent not-yet-undone edit by `user` (per-user undo:
    /// never reverts other people's ops). Fails if a later edit by someone
    /// else made the inverse inapplicable (e.g. they deleted the feature).
    pub fn undo_last_by(
        &mut self,
        client: u32,
        user: &str,
        time_ms: u64,
    ) -> Result<Option<u64>, OpError> {
        let Some((seq, inverse)) = self
            .records
            .iter()
            .rev()
            .find(|r| r.user == user && r.undo_of.is_none() && !self.undone.contains(&r.seq))
            .map(|r| (r.seq, r.inverse.clone()))
        else {
            return Ok(None);
        };
        let new_seq = self.push_inner(client, user, time_ms, inverse, Some(seq))?;
        self.undone.insert(seq);
        Ok(Some(new_seq))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{PartStudio, ScadFile};
    use crate::order::key_between;

    fn doc_with_studio() -> Document {
        let mut d = Document::new("d1", "Bracket");
        let tab = Tab {
            id: "t1".into(),
            name: "Component 1".into(),
            order: key_between(None, None),
            kind: TabKind::PartStudio(PartStudio::default()),
        };
        apply(&mut d, &Op::CreateTab { tab }).unwrap();
        d
    }

    fn feature(id: &str, order: &str) -> Feature {
        Feature {
            id: id.into(),
            name: id.into(),
            order: order.into(),
            kind: "extrude".into(),
            params: Default::default(),
            suppressed: false,
        }
    }

    #[test]
    fn apply_and_inverse_roundtrip() {
        let mut d = doc_with_studio();
        let before = d.clone();
        let ops = vec![
            Op::AddFeature {
                tab: "t1".into(),
                feature: feature("f1", "V"),
            },
            Op::SetParam {
                tab: "t1".into(),
                feature: "f1".into(),
                key: "depth".into(),
                value: Some(ParamValue::Expr("10 mm".into())),
            },
            Op::SetVariable {
                tab: "t1".into(),
                name: "wall".into(),
                expr: Some("2 mm".into()),
            },
            Op::RenameFeature {
                tab: "t1".into(),
                feature: "f1".into(),
                name: "Base".into(),
            },
            Op::SetDocVariable {
                name: "pitch".into(),
                expr: Some("31 mm".into()),
            },
            Op::SetDocVariable {
                name: "pitch".into(),
                expr: Some("31.5 mm".into()),
            },
            Op::SetDocVariable {
                name: "pitch".into(),
                expr: None,
            },
            Op::SetDocVariable {
                name: "bolt".into(),
                expr: Some("3 mm".into()),
            },
        ];
        let mut inv = Vec::new();
        for o in &ops {
            inv.push(apply(&mut d, o).unwrap());
        }
        assert_ne!(d, before);
        for o in inv.iter().rev() {
            apply(&mut d, o).unwrap();
        }
        assert_eq!(d, before);
    }

    #[test]
    fn batch_is_atomic() {
        let mut d = doc_with_studio();
        let before = d.clone();
        let bad = Op::Batch {
            ops: vec![
                Op::AddFeature {
                    tab: "t1".into(),
                    feature: feature("f1", "V"),
                },
                Op::DeleteFeature {
                    tab: "t1".into(),
                    feature: "missing".into(),
                },
            ],
        };
        assert!(apply(&mut d, &bad).is_err());
        assert_eq!(d, before);
    }

    #[test]
    fn oplog_microversions_and_per_user_undo() {
        let mut log = OpLog::new(doc_with_studio());
        log.push(
            1,
            "alice",
            1,
            Op::AddFeature {
                tab: "t1".into(),
                feature: feature("f1", "V"),
            },
        )
        .unwrap();
        log.push(
            2,
            "bob",
            2,
            Op::SetVariable {
                tab: "t1".into(),
                name: "w".into(),
                expr: Some("2".into()),
            },
        )
        .unwrap();
        // Alice undoes: removes her feature, keeps Bob's variable.
        log.undo_last_by(1, "alice", 3).unwrap().unwrap();
        // Nothing left for Alice to undo; Bob's op is untouched.
        assert_eq!(log.undo_last_by(1, "alice", 4).unwrap(), None);
        let TabKind::PartStudio(ps) = &log.head().tabs["t1"].kind else {
            panic!()
        };
        assert!(ps.features.is_empty());
        assert_eq!(ps.variables["w"], "2");
        // Micro-version 1 still has the feature.
        let TabKind::PartStudio(ps1) = &log.at(1).tabs["t1"].kind else {
            panic!()
        };
        assert!(ps1.features.contains_key("f1"));
        assert_eq!(log.at(log.records().len() as u64), *log.head());
    }

    #[test]
    fn configurations_roundtrip() {
        let mut d = doc_with_studio();
        let before = d.clone();
        let inv = apply(
            &mut d,
            &Op::SetConfigValue {
                tab: "t1".into(),
                configuration: "Long".into(),
                name: "len".into(),
                expr: Some("80 mm".into()),
            },
        )
        .unwrap();
        let TabKind::PartStudio(ps) = &d.tabs["t1"].kind else {
            panic!()
        };
        assert_eq!(ps.variables_for(Some("Long"))["len"], "80 mm");
        apply(&mut d, &inv).unwrap();
        assert_eq!(d, before, "empty configuration removed on undo");
    }

    #[test]
    fn feature_overrides_roundtrip_and_are_checked() {
        let mut d = doc_with_studio();
        apply(
            &mut d,
            &Op::AddFeature {
                tab: "t1".into(),
                feature: feature("f1", "V"),
            },
        )
        .unwrap();
        let before = d.clone();
        let set = |name: &str, expr: &str| Op::SetConfigValue {
            tab: "t1".into(),
            configuration: "Small".into(),
            name: name.into(),
            expr: Some(expr.into()),
        };
        let batch = Op::Batch {
            ops: vec![set("@f1.depth", "4 mm"), set("@f1.suppressed", "true")],
        };
        let inv = apply(&mut d, &batch).unwrap();
        let TabKind::PartStudio(ps) = &d.tabs["t1"].kind else {
            panic!()
        };
        let small = ps.configured(Some("Small"));
        assert!(small.features["f1"].suppressed);
        assert_eq!(
            small.features["f1"].params["depth"],
            ParamValue::Expr("4 mm".into())
        );
        apply(&mut d, &inv).unwrap();
        assert_eq!(d, before);
        let err = apply(&mut d, &set("@f1.nope", "1")).unwrap_err();
        assert!(matches!(err, OpError::InvalidName(m) if m.contains("no parameter `nope`")));
        assert_eq!(d, before, "a rejected override changes nothing");
    }

    #[test]
    fn data_tab_entries_roundtrip() {
        let mut d = Document::new("d", "x");
        let tab = Tab {
            id: "a".into(),
            name: "Assembly 1".into(),
            order: "V".into(),
            kind: TabKind::Assembly(Default::default()),
        };
        apply(&mut d, &Op::CreateTab { tab }).unwrap();
        let before = d.clone();
        let op = Op::SetEntry {
            tab: "a".into(),
            collection: "instances".into(),
            id: "i1".into(),
            value: Some(serde_json::json!({"name": "Bolt"})),
        };
        let inv = apply(&mut d, &op).unwrap();
        let TabKind::Assembly(data) = &d.tabs["a"].kind else {
            panic!()
        };
        assert_eq!(data.collections["instances"]["i1"]["name"], "Bolt");
        apply(&mut d, &inv).unwrap();
        assert_eq!(d, before);
    }

    #[test]
    fn path_drive_entry_roundtrip() {
        // A conveyor belt is one assembly entity: adding, editing (attach a part, run the belt) and removing it
        // each invert exactly, so it merges and undoes as one.
        let mut d = Document::new("d", "x");
        let tab = Tab {
            id: "a".into(),
            name: "Assembly 1".into(),
            order: "V".into(),
            kind: TabKind::Assembly(Default::default()),
        };
        apply(&mut d, &Op::CreateTab { tab }).unwrap();
        let belt = serde_json::json!({
            "id": "pd1", "name": "Infeed belt", "kind": "belt", "closed": true, "pitch": 12.7, "width": 30.0, "thickness": 2.0,
            "nodes": [{ "id": "n1", "kind": "pulley", "instance": "p1", "mate": "J1", "center": [0, 0, 15], "radius": 20 },
                      { "id": "n2", "kind": "pulley", "instance": "p2", "mate": "J2", "center": [0, 0, 15], "radius": 20 }],
            "cleats": { "spacing": 80, "height": 6 }, "phase": 0.0, "attached": []
        });
        let set = |v: Option<serde_json::Value>| Op::SetEntry {
            tab: "a".into(),
            collection: "path_drives".into(),
            id: "pd1".into(),
            value: v,
        };
        let empty = d.clone();
        let inv_add = apply(&mut d, &set(Some(belt.clone()))).unwrap();
        let added = d.clone();
        let mut moved = belt.clone();
        moved["attached"] = serde_json::json!([{ "instance": "box" }]);
        moved["phase"] = serde_json::json!(21.99);
        let inv_edit = apply(&mut d, &set(Some(moved))).unwrap();
        apply(&mut d, &inv_edit).unwrap();
        assert_eq!(d, added);
        let inv_del = apply(&mut d, &set(None)).unwrap();
        apply(&mut d, &inv_del).unwrap();
        assert_eq!(d, added);
        apply(&mut d, &inv_add).unwrap();
        assert_eq!(d, empty);
    }

    #[test]
    fn cam_tab_entries_roundtrip_and_json() {
        // A Manufacture tab is a data tab: setups, tools, operations and posts.
        let tab: Tab = serde_json::from_str(r#"{"id":"m","name":"Manufacture 1","order":"W","kind":{"type":"cam","collections":{}}}"#).unwrap();
        let mut d = Document::new("d", "x");
        apply(&mut d, &Op::CreateTab { tab }).unwrap();
        let before = d.clone();
        let op = Op::SetEntry {
            tab: "m".into(),
            collection: "operations".into(),
            id: "o1".into(),
            value: Some(serde_json::json!({"kind": "adaptive", "tool": "t1"})),
        };
        let inv = apply(&mut d, &op).unwrap();
        let TabKind::Cam(data) = &d.tabs["m"].kind else {
            panic!()
        };
        assert_eq!(data.collections["operations"]["o1"]["kind"], "adaptive");
        apply(&mut d, &inv).unwrap();
        assert_eq!(d, before);
    }

    #[test]
    fn sim_tab_entries_roundtrip_and_json() {
        // A Simulation tab is a data tab: scenes, actuators, sensors, runs, etc.
        let tab: Tab = serde_json::from_str(
            r#"{"id":"sim1","name":"Simulation 1","order":"W","kind":{"type":"sim","collections":{}}}"#,
        )
        .unwrap();
        assert_eq!(serde_json::to_value(&tab.kind).unwrap()["type"], "sim");
        let mut d = Document::new("d", "x");
        let empty = d.clone();
        let inv_create = apply(&mut d, &Op::CreateTab { tab }).unwrap();
        let after_create = d.clone();
        let set_entry = Op::SetEntry {
            tab: "sim1".into(),
            collection: "actuators".into(),
            id: "a1".into(),
            value: Some(serde_json::json!({"name": "Shoulder Motor", "joint": "j1", "kp": 50.0})),
        };
        let inv_add = apply(&mut d, &set_entry).unwrap();
        let TabKind::Sim(data) = &d.tabs["sim1"].kind else {
            panic!()
        };
        assert_eq!(
            data.collections["actuators"]["a1"]["name"],
            "Shoulder Motor"
        );
        let after_add = d.clone();
        let inv_update = apply(
            &mut d,
            &Op::SetEntry {
                tab: "sim1".into(),
                collection: "actuators".into(),
                id: "a1".into(),
                value: Some(
                    serde_json::json!({"name": "Shoulder Motor", "joint": "j1", "kp": 80.0}),
                ),
            },
        )
        .unwrap();
        apply(&mut d, &inv_update).unwrap();
        assert_eq!(d, after_add);
        apply(&mut d, &inv_add).unwrap();
        assert_eq!(d, after_create);
        apply(&mut d, &inv_create).unwrap();
        assert_eq!(d, empty);
    }

    #[test]
    fn part_studio_entries_roundtrip() {
        let mut d = doc_with_studio();
        let before = d.clone();
        let op = Op::SetEntry {
            tab: "t1".into(),
            collection: "parts".into(),
            id: "b1".into(),
            value: Some(serde_json::json!({"material": "Aluminium 6061", "density": 2.7})),
        };
        let inv = apply(&mut d, &op).unwrap();
        let TabKind::PartStudio(ps) = &d.tabs["t1"].kind else {
            panic!()
        };
        assert_eq!(ps.collections["parts"]["b1"]["material"], "Aluminium 6061");
        apply(&mut d, &inv).unwrap();
        assert_eq!(d, before, "empty parts collection removed on undo");
    }

    #[test]
    fn doc_variables_ops_and_json() {
        let mut d = doc_with_studio();
        let before = d.clone();
        let op: Op =
            serde_json::from_str(r#"{"op":"set_doc_variable","name":"pitch","expr":"31 mm"}"#)
                .unwrap();
        let inv = apply(&mut d, &op).unwrap();
        assert_eq!(d.variables["pitch"], "31 mm");
        assert_eq!(
            serde_json::to_value(&inv).unwrap(),
            serde_json::json!({"op": "set_doc_variable", "name": "pitch", "expr": null})
        );
        apply(&mut d, &inv).unwrap();
        assert_eq!(d, before);
        assert!(apply(
            &mut d,
            &Op::SetDocVariable {
                name: "2bad".into(),
                expr: Some("1".into())
            }
        )
        .is_err());
        // A rename is a delete and an add in one batch; its inverse restores the old name.
        apply(&mut d, &op).unwrap();
        let mid = d.clone();
        let rename = Op::Batch {
            ops: vec![
                Op::SetDocVariable {
                    name: "pitch".into(),
                    expr: None,
                },
                Op::SetDocVariable {
                    name: "hole_pitch".into(),
                    expr: Some("31 mm".into()),
                },
            ],
        };
        let inv = apply(&mut d, &rename).unwrap();
        assert!(d.variables.contains_key("hole_pitch") && !d.variables.contains_key("pitch"));
        apply(&mut d, &inv).unwrap();
        assert_eq!(d, mid);
    }

    #[test]
    fn documents_without_variables_load_and_keep_their_hash() {
        let d = doc_with_studio();
        let json = serde_json::to_string(&d).unwrap();
        assert!(!serde_json::to_value(&d)
            .unwrap()
            .as_object()
            .unwrap()
            .contains_key("variables"));
        let back: Document = serde_json::from_str(&json).unwrap();
        assert_eq!(back, d);
        assert_eq!(back.content_hash(), d.content_hash());
        let mut with = d.clone();
        with.variables.insert("pitch".into(), "31 mm".into());
        assert_ne!(with.content_hash(), d.content_hash());
        let back: Document = serde_json::from_str(&serde_json::to_string(&with).unwrap()).unwrap();
        assert_eq!(back.variables["pitch"], "31 mm");
    }

    #[test]
    fn scad_tab_and_hash() {
        let mut d = Document::new("d", "x");
        let tab = Tab {
            id: "s".into(),
            name: "gear.scad".into(),
            order: "V".into(),
            kind: TabKind::Scad(ScadFile {
                source: "cube(1);".into(),
            }),
        };
        apply(&mut d, &Op::CreateTab { tab }).unwrap();
        let h1 = d.content_hash();
        apply(
            &mut d,
            &Op::SetScadSource {
                tab: "s".into(),
                source: "cube(2);".into(),
            },
        )
        .unwrap();
        assert_ne!(h1, d.content_hash());
        assert!(apply(
            &mut d,
            &Op::SetVariable {
                tab: "s".into(),
                name: "a".into(),
                expr: None
            }
        )
        .is_err());
    }
}
