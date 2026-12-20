//! Structured document diff, and the op sequence that turns one document into another.

use gc_core::{Document, Feature, Op, ParamValue, PartStudio, Tab, TabKind};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct TabRef {
    pub id: String,
    pub name: String,
    /// `part_studio` | `scad`
    #[serde(rename = "type")]
    pub kind: &'static str,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct TabRename {
    pub id: String,
    pub old: String,
    pub new: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FeatureRef {
    pub tab_id: String,
    pub tab_name: String,
    pub id: String,
    pub name: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FeatureRename {
    pub tab_id: String,
    pub id: String,
    pub old: String,
    pub new: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FeatureMove {
    pub tab_id: String,
    pub id: String,
    pub name: String,
    /// Positions in the ordered feature list (0-based).
    pub old_index: usize,
    pub new_index: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FeatureSuppression {
    pub tab_id: String,
    pub id: String,
    pub name: String,
    pub suppressed: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ParamChange {
    pub tab_id: String,
    pub feature_id: String,
    pub feature_name: String,
    pub key: String,
    pub old: Option<ParamValue>,
    pub new: Option<ParamValue>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct VariableChange {
    pub tab_id: String,
    pub tab_name: String,
    pub name: String,
    pub old: Option<String>,
    pub new: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ScadChange {
    pub tab_id: String,
    pub tab_name: String,
    pub added_lines: usize,
    pub removed_lines: usize,
    /// Unified line diff (`--- a/<tab>` / `+++ b/<tab>`, 3 lines of context).
    pub unified: String,
}

/// A document variable, shared by every Component.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DocVariableChange {
    pub name: String,
    pub old: Option<String>,
    pub new: Option<String>,
}

/// A Component configuration's value (`name` empty: the configuration itself).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ConfigChange {
    pub tab_id: String,
    pub tab_name: String,
    pub configuration: String,
    pub name: String,
    pub old: Option<String>,
    pub new: Option<String>,
}

/// One entity of a tab's collections (assembly instances, mates, drawing
/// sheets, BOM properties, a Component's part properties), whole: the
/// client words it ("Added mate J1", "Moved Upper Arm") from both sides.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct EntryChange {
    pub tab_id: String,
    pub tab_name: String,
    /// `part_studio` | `assembly` | `drawing` | `bom`
    pub tab_type: &'static str,
    pub collection: String,
    pub id: String,
    pub old: Option<serde_json::Value>,
    pub new: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct TabChanges {
    pub added: Vec<TabRef>,
    pub removed: Vec<TabRef>,
    pub renamed: Vec<TabRename>,
    pub moved: Vec<TabRef>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct FeatureChanges {
    pub added: Vec<FeatureRef>,
    pub removed: Vec<FeatureRef>,
    pub moved: Vec<FeatureMove>,
    pub renamed: Vec<FeatureRename>,
    pub suppressed: Vec<FeatureSuppression>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct DocDiff {
    pub identical: bool,
    pub tabs: TabChanges,
    pub features: FeatureChanges,
    pub params: Vec<ParamChange>,
    pub variables: Vec<VariableChange>,
    pub scad: Vec<ScadChange>,
    pub configurations: Vec<ConfigChange>,
    pub entries: Vec<EntryChange>,
    pub doc_variables: Vec<DocVariableChange>,
}

pub fn tab_type(k: &TabKind) -> &'static str {
    match k {
        TabKind::PartStudio(_) => "part_studio",
        TabKind::Scad(_) => "scad",
        TabKind::Assembly(_) => "assembly",
        TabKind::Drawing(_) => "drawing",
        TabKind::Bom(_) => "bom",
        TabKind::Cam(_) => "cam",
        TabKind::Sim(_) => "sim",
        TabKind::Canvas(_) => "canvas",
    }
}

fn tab_ref(t: &Tab) -> TabRef {
    TabRef {
        id: t.id.clone(),
        name: t.name.clone(),
        kind: tab_type(&t.kind),
    }
}

fn feature_ref(t: &Tab, f: &Feature) -> FeatureRef {
    FeatureRef {
        tab_id: t.id.clone(),
        tab_name: t.name.clone(),
        id: f.id.clone(),
        name: f.name.clone(),
        kind: f.kind.clone(),
    }
}

fn same_type(a: &TabKind, b: &TabKind) -> bool {
    tab_type(a) == tab_type(b)
}

pub fn diff(from: &Document, to: &Document) -> DocDiff {
    let mut d = DocDiff::default();
    let names: BTreeSet<&String> = from.variables.keys().chain(to.variables.keys()).collect();
    for n in names {
        let (o, v) = (from.variables.get(n), to.variables.get(n));
        if o != v {
            d.doc_variables.push(DocVariableChange {
                name: n.clone(),
                old: o.cloned(),
                new: v.cloned(),
            });
        }
    }
    for (id, t) in &from.tabs {
        match to.tabs.get(id) {
            Some(n) if same_type(&t.kind, &n.kind) => {}
            _ => d.tabs.removed.push(tab_ref(t)),
        }
    }
    for (id, n) in &to.tabs {
        let Some(o) = from.tabs.get(id).filter(|o| same_type(&o.kind, &n.kind)) else {
            d.tabs.added.push(tab_ref(n));
            continue;
        };
        if o.name != n.name {
            d.tabs.renamed.push(TabRename {
                id: id.clone(),
                old: o.name.clone(),
                new: n.name.clone(),
            });
        }
        if o.order != n.order {
            d.tabs.moved.push(tab_ref(n));
        }
        match (&o.kind, &n.kind) {
            (TabKind::PartStudio(a), TabKind::PartStudio(b)) => {
                diff_studio(&mut d, n, a, b);
                diff_entries(&mut d, n, &a.collections, &b.collections);
            }
            (TabKind::Assembly(a), TabKind::Assembly(b))
            | (TabKind::Drawing(a), TabKind::Drawing(b))
            | (TabKind::Bom(a), TabKind::Bom(b))
            | (TabKind::Cam(a), TabKind::Cam(b))
            | (TabKind::Sim(a), TabKind::Sim(b))
            | (TabKind::Canvas(a), TabKind::Canvas(b)) => {
                diff_entries(&mut d, n, &a.collections, &b.collections)
            }
            (TabKind::Scad(a), TabKind::Scad(b)) if a.source != b.source => {
                let td = similar::TextDiff::from_lines(&a.source, &b.source);
                let (mut added, mut removed) = (0, 0);
                for ch in td.iter_all_changes() {
                    match ch.tag() {
                        similar::ChangeTag::Insert => added += 1,
                        similar::ChangeTag::Delete => removed += 1,
                        similar::ChangeTag::Equal => {}
                    }
                }
                let unified = td
                    .unified_diff()
                    .context_radius(3)
                    .header(&format!("a/{}", o.name), &format!("b/{}", n.name))
                    .to_string();
                d.scad.push(ScadChange {
                    tab_id: id.clone(),
                    tab_name: n.name.clone(),
                    added_lines: added,
                    removed_lines: removed,
                    unified,
                });
            }
            _ => {}
        }
    }
    d.identical = d.tabs == TabChanges::default()
        && d.features == FeatureChanges::default()
        && d.params.is_empty()
        && d.variables.is_empty()
        && d.scad.is_empty()
        && d.configurations.is_empty()
        && d.entries.is_empty()
        && d.doc_variables.is_empty();
    d
}

type Collections = BTreeMap<String, BTreeMap<String, serde_json::Value>>;

/// Every entity that differs between two states of a tab's collections.
fn diff_entries(d: &mut DocDiff, tab: &Tab, a: &Collections, b: &Collections) {
    each_entry_change(a, b, |collection, id, old, new| {
        d.entries.push(EntryChange {
            tab_id: tab.id.clone(),
            tab_name: tab.name.clone(),
            tab_type: tab_type(&tab.kind),
            collection: collection.clone(),
            id: id.clone(),
            old: old.cloned(),
            new: new.cloned(),
        })
    });
}

fn each_entry_change<'a>(
    a: &'a Collections,
    b: &'a Collections,
    mut f: impl FnMut(
        &'a String,
        &'a String,
        Option<&'a serde_json::Value>,
        Option<&'a serde_json::Value>,
    ),
) {
    let colls: BTreeSet<&String> = a.keys().chain(b.keys()).collect();
    for c in colls {
        let (ea, eb) = (a.get(c), b.get(c));
        let ids: BTreeSet<&String> = ea
            .into_iter()
            .flat_map(|m| m.keys())
            .chain(eb.into_iter().flat_map(|m| m.keys()))
            .collect();
        for id in ids {
            let (va, vb) = (ea.and_then(|m| m.get(id)), eb.and_then(|m| m.get(id)));
            if va != vb {
                f(c, id, va, vb);
            }
        }
    }
}

fn diff_studio(d: &mut DocDiff, tab: &Tab, a: &PartStudio, b: &PartStudio) {
    let confs: BTreeSet<&String> = a
        .configurations
        .keys()
        .chain(b.configurations.keys())
        .collect();
    for c in confs {
        let (ca, cb) = (a.configurations.get(c), b.configurations.get(c));
        let names: BTreeSet<&String> = ca
            .into_iter()
            .flat_map(|m| m.keys())
            .chain(cb.into_iter().flat_map(|m| m.keys()))
            .collect();
        for n in names {
            let (va, vb) = (ca.and_then(|m| m.get(n)), cb.and_then(|m| m.get(n)));
            if va != vb {
                d.configurations.push(ConfigChange {
                    tab_id: tab.id.clone(),
                    tab_name: tab.name.clone(),
                    configuration: c.clone(),
                    name: n.clone(),
                    old: va.cloned(),
                    new: vb.cloned(),
                });
            }
        }
    }
    let keys: BTreeSet<&String> = a.variables.keys().chain(b.variables.keys()).collect();
    for k in keys {
        let (o, n) = (a.variables.get(k), b.variables.get(k));
        if o != n {
            d.variables.push(VariableChange {
                tab_id: tab.id.clone(),
                tab_name: tab.name.clone(),
                name: k.clone(),
                old: o.cloned(),
                new: n.cloned(),
            });
        }
    }
    let old_order: Vec<&String> = a.ordered_features().iter().map(|f| &f.id).collect();
    let new_order: Vec<&String> = b.ordered_features().iter().map(|f| &f.id).collect();
    for (id, f) in &a.features {
        match b.features.get(id) {
            Some(n) if n.kind == f.kind => {}
            _ => d.features.removed.push(feature_ref(tab, f)),
        }
    }
    for n in b.ordered_features() {
        let Some(o) = a.features.get(&n.id).filter(|o| o.kind == n.kind) else {
            d.features.added.push(feature_ref(tab, n));
            continue;
        };
        if o.name != n.name {
            d.features.renamed.push(FeatureRename {
                tab_id: tab.id.clone(),
                id: n.id.clone(),
                old: o.name.clone(),
                new: n.name.clone(),
            });
        }
        if o.order != n.order {
            d.features.moved.push(FeatureMove {
                tab_id: tab.id.clone(),
                id: n.id.clone(),
                name: n.name.clone(),
                old_index: old_order.iter().position(|x| **x == n.id).unwrap_or(0),
                new_index: new_order.iter().position(|x| **x == n.id).unwrap_or(0),
            });
        }
        if o.suppressed != n.suppressed {
            d.features.suppressed.push(FeatureSuppression {
                tab_id: tab.id.clone(),
                id: n.id.clone(),
                name: n.name.clone(),
                suppressed: n.suppressed,
            });
        }
        let pkeys: BTreeSet<&String> = o.params.keys().chain(n.params.keys()).collect();
        for k in pkeys {
            let (ov, nv) = (o.params.get(k), n.params.get(k));
            if ov != nv {
                d.params.push(ParamChange {
                    tab_id: tab.id.clone(),
                    feature_id: n.id.clone(),
                    feature_name: n.name.clone(),
                    key: k.clone(),
                    old: ov.cloned(),
                    new: nv.cloned(),
                });
            }
        }
    }
}

/// Ops that transform `from` into `to` (apply them in order). Applying
/// `Op::Batch { ops: ops_between(a, b) }` to `a` yields exactly `b`, except
/// for the document `id`/`name`/`units`, which ops do not address.
pub fn ops_between(from: &Document, to: &Document) -> Vec<Op> {
    let mut ops = Vec::new();
    let names: BTreeSet<&String> = from.variables.keys().chain(to.variables.keys()).collect();
    for n in names {
        if from.variables.get(n) != to.variables.get(n) {
            ops.push(Op::SetDocVariable {
                name: n.clone(),
                expr: to.variables.get(n).cloned(),
            });
        }
    }
    for (id, t) in &from.tabs {
        match to.tabs.get(id) {
            Some(n) if same_type(&t.kind, &n.kind) => {}
            _ => ops.push(Op::DeleteTab { tab: id.clone() }),
        }
    }
    for (id, n) in &to.tabs {
        let Some(o) = from.tabs.get(id).filter(|o| same_type(&o.kind, &n.kind)) else {
            ops.push(Op::CreateTab { tab: n.clone() });
            continue;
        };
        if o.name != n.name {
            ops.push(Op::RenameTab {
                tab: id.clone(),
                name: n.name.clone(),
            });
        }
        if o.order != n.order {
            ops.push(Op::MoveTab {
                tab: id.clone(),
                order: n.order.clone(),
            });
        }
        match (&o.kind, &n.kind) {
            (TabKind::Scad(a), TabKind::Scad(b)) if a.source != b.source => {
                ops.push(Op::SetScadSource {
                    tab: id.clone(),
                    source: b.source.clone(),
                });
            }
            (TabKind::PartStudio(a), TabKind::PartStudio(b)) => studio_ops(&mut ops, id, a, b),
            (TabKind::Assembly(a), TabKind::Assembly(b))
            | (TabKind::Drawing(a), TabKind::Drawing(b))
            | (TabKind::Bom(a), TabKind::Bom(b))
            | (TabKind::Cam(a), TabKind::Cam(b))
            | (TabKind::Sim(a), TabKind::Sim(b))
            | (TabKind::Canvas(a), TabKind::Canvas(b)) => data_ops(&mut ops, id, a, b),
            _ => {}
        }
    }
    ops
}

/// Entity-level ops turning data tab `a` into `b`.
fn data_ops(
    ops: &mut Vec<Op>,
    tab: &str,
    a: &gc_core::model::DataTab,
    b: &gc_core::model::DataTab,
) {
    entry_ops(ops, tab, &a.collections, &b.collections);
}

fn entry_ops(ops: &mut Vec<Op>, tab: &str, a: &Collections, b: &Collections) {
    each_entry_change(a, b, |collection, id, _, new| {
        ops.push(Op::SetEntry {
            tab: tab.into(),
            collection: collection.clone(),
            id: id.clone(),
            value: new.cloned(),
        })
    });
}

fn studio_ops(ops: &mut Vec<Op>, tab: &str, a: &PartStudio, b: &PartStudio) {
    // Part properties (name, material, colour) merge like any entity.
    entry_ops(ops, tab, &a.collections, &b.collections);
    let confs: BTreeSet<&String> = a
        .configurations
        .keys()
        .chain(b.configurations.keys())
        .collect();
    for c in confs {
        let (ca, cb) = (a.configurations.get(c), b.configurations.get(c));
        let names: BTreeSet<&String> = ca
            .into_iter()
            .flat_map(|m| m.keys())
            .chain(cb.into_iter().flat_map(|m| m.keys()))
            .collect();
        for n in names {
            let (va, vb) = (ca.and_then(|m| m.get(n)), cb.and_then(|m| m.get(n)));
            if va != vb {
                ops.push(Op::SetConfigValue {
                    tab: tab.into(),
                    configuration: c.clone(),
                    name: n.clone(),
                    expr: vb.cloned(),
                });
            }
        }
    }
    let keys: BTreeSet<&String> = a.variables.keys().chain(b.variables.keys()).collect();
    for k in keys {
        if a.variables.get(k) != b.variables.get(k) {
            ops.push(Op::SetVariable {
                tab: tab.into(),
                name: k.clone(),
                expr: b.variables.get(k).cloned(),
            });
        }
    }
    for (id, f) in &a.features {
        match b.features.get(id) {
            Some(n) if n.kind == f.kind => {}
            _ => ops.push(Op::DeleteFeature {
                tab: tab.into(),
                feature: id.clone(),
            }),
        }
    }
    for (id, n) in &b.features {
        let Some(o) = a.features.get(id).filter(|o| o.kind == n.kind) else {
            ops.push(Op::AddFeature {
                tab: tab.into(),
                feature: n.clone(),
            });
            continue;
        };
        if o.name != n.name {
            ops.push(Op::RenameFeature {
                tab: tab.into(),
                feature: id.clone(),
                name: n.name.clone(),
            });
        }
        if o.order != n.order {
            ops.push(Op::MoveFeature {
                tab: tab.into(),
                feature: id.clone(),
                order: n.order.clone(),
            });
        }
        if o.suppressed != n.suppressed {
            ops.push(Op::SetSuppressed {
                tab: tab.into(),
                feature: id.clone(),
                suppressed: n.suppressed,
            });
        }
        let pkeys: BTreeSet<&String> = o.params.keys().chain(n.params.keys()).collect();
        for k in pkeys {
            if o.params.get(k) != n.params.get(k) {
                ops.push(Op::SetParam {
                    tab: tab.into(),
                    feature: id.clone(),
                    key: k.clone(),
                    value: n.params.get(k).cloned(),
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vcs::testutil::*;
    use gc_core::apply;

    #[test]
    fn diff_and_ops_roundtrip() {
        let a = sample();
        let mut b = a.clone();
        set_param(&mut b, "f1", "depth", "20 mm");
        studio_mut(&mut b)
            .features
            .get_mut("f2")
            .unwrap()
            .suppressed = true;
        studio_mut(&mut b).features.get_mut("f2").unwrap().name = "Round".into();
        studio_mut(&mut b)
            .variables
            .insert("wall".into(), "3 mm".into());
        studio_mut(&mut b).features.remove("f1b");
        b.variables.insert("pitch".into(), "31 mm".into());
        if let TabKind::Scad(s) = &mut b.tabs.get_mut("s").unwrap().kind {
            s.source = "cube(2);\nsphere(1);\n".into();
        }
        let d = diff(&a, &b);
        assert!(!d.identical);
        assert_eq!(d.params.len(), 1);
        assert_eq!(d.params[0].key, "depth");
        assert_eq!(d.params[0].old, Some(ParamValue::Expr("10 mm".into())));
        assert_eq!(d.params[0].new, Some(ParamValue::Expr("20 mm".into())));
        assert_eq!(d.features.renamed.len(), 1);
        assert_eq!(d.features.suppressed.len(), 1);
        assert_eq!(d.features.removed.len(), 1);
        assert_eq!(d.variables.len(), 1);
        assert_eq!(d.doc_variables.len(), 1);
        assert_eq!(d.doc_variables[0].new.as_deref(), Some("31 mm"));
        assert_eq!(d.scad.len(), 1);
        assert!(d.scad[0].unified.contains("+sphere(1);"));

        let mut x = a.clone();
        apply(
            &mut x,
            &Op::Batch {
                ops: ops_between(&a, &b),
            },
        )
        .unwrap();
        assert_eq!(x, b);
        assert!(diff(&a, &a).identical);
    }

    #[test]
    fn entries_configurations_and_part_properties() {
        use gc_core::model::DataTab;
        use serde_json::json;
        let mut a = sample();
        let mut asm = DataTab::default();
        asm.collections
            .entry("instances".into())
            .or_default()
            .insert(
                "i1".into(),
                json!({"id": "i1", "name": "Upper Arm", "transform": [1, 0, 0, 0]}),
            );
        a.tabs.insert(
            "a".into(),
            Tab {
                id: "a".into(),
                name: "Assembly 1".into(),
                order: "X".into(),
                kind: TabKind::Assembly(asm),
            },
        );
        let mut b = a.clone();
        if let TabKind::Assembly(d) = &mut b.tabs.get_mut("a").unwrap().kind {
            let inst = d.collections.get_mut("instances").unwrap();
            inst.get_mut("i1").unwrap()["transform"] = json!([1, 0, 0, 5]);
            d.collections.entry("mates".into()).or_default().insert(
                "m1".into(),
                json!({"id": "m1", "name": "J1", "kind": "revolute"}),
            );
        }
        studio_mut(&mut b)
            .configurations
            .entry("Long".into())
            .or_default()
            .insert("len".into(), "230 mm".into());
        studio_mut(&mut b)
            .collections
            .entry("parts".into())
            .or_default()
            .insert(
                "body1".into(),
                json!({"name": "Upper Arm", "material": "PLA"}),
            );

        let d = diff(&a, &b);
        assert!(!d.identical);
        assert_eq!(d.configurations.len(), 1);
        assert_eq!(d.configurations[0].configuration, "Long");
        assert_eq!(d.configurations[0].new.as_deref(), Some("230 mm"));
        let keys: Vec<_> = d
            .entries
            .iter()
            .map(|e| {
                (
                    e.tab_type,
                    e.collection.as_str(),
                    e.id.as_str(),
                    e.old.is_some(),
                )
            })
            .collect();
        assert_eq!(
            keys,
            [
                ("assembly", "instances", "i1", true),
                ("assembly", "mates", "m1", false),
                ("part_studio", "parts", "body1", false),
            ]
        );
        // A merge carries part properties across like assembly entities.
        let mut x = a.clone();
        apply(
            &mut x,
            &Op::Batch {
                ops: ops_between(&a, &b),
            },
        )
        .unwrap();
        assert_eq!(x, b);
    }

    #[test]
    fn sim_tab_diff_and_ops_roundtrip() {
        use gc_core::model::DataTab;
        use serde_json::json;
        let mut a = sample();
        a.tabs.insert(
            "sim1".into(),
            Tab {
                id: "sim1".into(),
                name: "Simulation 1".into(),
                order: "Y".into(),
                kind: TabKind::Sim(DataTab::default()),
            },
        );
        let mut b = a.clone();
        if let TabKind::Sim(s) = &mut b.tabs.get_mut("sim1").unwrap().kind {
            s.collections.entry("actuators".into()).or_default().insert(
                "act1".into(),
                json!({"id": "act1", "name": "Joint 1 Motor", "kp": 40}),
            );
        }
        let d = diff(&a, &b);
        assert!(!d.identical);
        assert_eq!(d.entries.len(), 1);
        assert_eq!(d.entries[0].tab_type, "sim");
        assert_eq!(d.entries[0].collection, "actuators");
        assert_eq!(d.entries[0].id, "act1");

        let mut x = a.clone();
        apply(
            &mut x,
            &Op::Batch {
                ops: ops_between(&a, &b),
            },
        )
        .unwrap();
        assert_eq!(x, b);
    }
}
