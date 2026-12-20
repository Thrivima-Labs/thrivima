//! Human-readable one-line summaries of ops for history views.

use gc_core::{Document, Op, ParamValue, TabKind};

fn tab_name(doc: &Document, tab: &str) -> String {
    doc.tabs
        .get(tab)
        .map(|t| t.name.clone())
        .unwrap_or_else(|| tab.to_string())
}

fn feature_name(doc: &Document, tab: &str, feature: &str) -> String {
    doc.tabs
        .get(tab)
        .and_then(|t| match &t.kind {
            TabKind::PartStudio(ps) => ps.features.get(feature).map(|f| f.name.clone()),
            _ => None,
        })
        .unwrap_or_else(|| feature.to_string())
}

pub fn param_display(v: &ParamValue) -> String {
    match v {
        ParamValue::Expr(s) | ParamValue::Choice(s) => s.clone(),
        ParamValue::Text(s) => format!("\"{s}\""),
        ParamValue::Bool(b) => b.to_string(),
        ParamValue::Refs(r) => match r.len() {
            1 => "1 reference".into(),
            n => format!("{n} references"),
        },
        ParamValue::Json(_) => "new data".into(),
    }
}

fn tab_kind_label(k: &TabKind) -> &'static str {
    match k {
        TabKind::PartStudio(_) => "Component",
        TabKind::Scad(_) => "SCAD file",
        TabKind::Assembly(_) => "Assembly",
        TabKind::Drawing(_) => "Drawing",
        TabKind::Bom(_) => "BOM",
        TabKind::Cam(_) => "Manufacture",
        TabKind::Sim(_) => "Simulation",
        TabKind::Canvas(_) => "Canvas",
    }
}

/// The entity `collection/id` of a tab's collections in `doc`.
fn entry<'a>(
    doc: &'a Document,
    tab: &str,
    collection: &str,
    id: &str,
) -> Option<&'a serde_json::Value> {
    let colls = match &doc.tabs.get(tab)?.kind {
        TabKind::PartStudio(ps) => &ps.collections,
        TabKind::Assembly(d)
        | TabKind::Drawing(d)
        | TabKind::Bom(d)
        | TabKind::Cam(d)
        | TabKind::Sim(d)
        | TabKind::Canvas(d) => &d.collections,
        TabKind::Scad(_) => return None,
    };
    colls.get(collection)?.get(id)
}

/// One entity of a collection, in words: `explode_steps` → "explode step".
fn entity_word(collection: &str) -> String {
    let one = match collection {
        "properties" => "property".to_string(),
        "parts" => "part properties".to_string(),
        c => c.strip_suffix('s').unwrap_or(c).to_string(),
    };
    one.replace('_', " ")
}

/// Longest history label a client may give, in characters.
pub const MAX_LABEL_CHARS: usize = 200;

/// A client's label for an edit ("Assistant: added 4 holes"), as history
/// shows it: one line, inner whitespace collapsed, at most
/// [`MAX_LABEL_CHARS`] characters (cut with "…"). `None` when it is blank,
/// so the generated summary stands.
pub fn clean_label(label: Option<&str>) -> Option<String> {
    let one_line = label?
        .split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if one_line.is_empty() {
        return None;
    }
    if one_line.chars().count() <= MAX_LABEL_CHARS {
        return Some(one_line);
    }
    let mut cut: String = one_line.chars().take(MAX_LABEL_CHARS - 1).collect();
    cut.truncate(cut.trim_end().len());
    cut.push('…');
    Some(cut)
}

/// Summarise `op` as applied to `before` (the document state before the op).
pub fn summarize(op: &Op, before: &Document) -> String {
    match op {
        Op::CreateTab { tab } => format!("Created {} {}", tab_kind_label(&tab.kind), tab.name),
        Op::SetConfigValue {
            tab,
            configuration,
            name,
            expr,
        } => match expr {
            Some(e) if !name.is_empty() => format!(
                "{}: configuration {configuration}: {name} = {e}",
                tab_name(before, tab)
            ),
            Some(_) => format!(
                "{}: added configuration {configuration}",
                tab_name(before, tab)
            ),
            None => format!(
                "{}: configuration {configuration}: removed {name}",
                tab_name(before, tab)
            ),
        },
        Op::SetEntry {
            tab,
            collection,
            id,
            value,
        } => {
            let old = entry(before, tab, collection, id);
            let what = entity_word(collection);
            // The entity's own name, from either side; never the raw id when a name exists.
            let name = [value.as_ref(), old]
                .into_iter()
                .flatten()
                .find_map(|v| v.get("name").and_then(|n| n.as_str()))
                .filter(|n| !n.trim().is_empty())
                .map(str::to_string);
            let verb = match (old, value) {
                (None, Some(_)) => "added",
                (Some(_), None) => "removed",
                _ => "changed",
            };
            match name {
                Some(n) => format!("{}: {verb} {what} {n}", tab_name(before, tab)),
                None => format!("{}: {verb} a {what}", tab_name(before, tab)),
            }
        }
        Op::DeleteTab { tab } => format!("Deleted tab {}", tab_name(before, tab)),
        Op::RenameTab { tab, name } => {
            format!("Renamed tab {} to {}", tab_name(before, tab), name)
        }
        Op::MoveTab { tab, .. } => format!("Moved tab {}", tab_name(before, tab)),
        Op::AddFeature { feature, .. } => format!("Added feature {}", feature.name),
        Op::DeleteFeature { tab, feature } => {
            format!("Deleted feature {}", feature_name(before, tab, feature))
        }
        Op::MoveFeature { tab, feature, .. } => {
            format!("Reordered feature {}", feature_name(before, tab, feature))
        }
        Op::RenameFeature { tab, feature, name } => format!(
            "Renamed feature {} to {}",
            feature_name(before, tab, feature),
            name
        ),
        Op::SetSuppressed {
            tab,
            feature,
            suppressed,
        } => format!(
            "{} feature {}",
            if *suppressed {
                "Suppressed"
            } else {
                "Unsuppressed"
            },
            feature_name(before, tab, feature)
        ),
        Op::SetParam {
            tab,
            feature,
            key,
            value,
        } => {
            let f = feature_name(before, tab, feature);
            match value {
                Some(v) => format!("Set {f} {key} to {}", param_display(v)),
                None => format!("Cleared {f} {key}"),
            }
        }
        Op::SetVariable { name, expr, .. } => match expr {
            Some(e) => format!("Set variable {name} to {e}"),
            None => format!("Removed variable {name}"),
        },
        Op::SetDocVariable { name, expr } => match expr {
            Some(e) if before.variables.contains_key(name) => {
                format!("Set document variable {name} to {e}")
            }
            Some(e) => format!("Added document variable {name} = {e}"),
            None => format!("Removed document variable {name}"),
        },
        Op::SetScadSource { tab, source } => {
            let old = match before.tabs.get(tab).map(|t| &t.kind) {
                Some(TabKind::Scad(s)) => s.source.as_str(),
                _ => "",
            };
            let diff = similar::TextDiff::from_lines(old, source.as_str());
            let (mut add, mut del) = (0usize, 0usize);
            for ch in diff.iter_all_changes() {
                match ch.tag() {
                    similar::ChangeTag::Insert => add += 1,
                    similar::ChangeTag::Delete => del += 1,
                    similar::ChangeTag::Equal => {}
                }
            }
            format!("Edited {} (+{add} −{del} lines)", tab_name(before, tab))
        }
        Op::Batch { ops } => match ops.as_slice() {
            [] => "No changes".into(),
            [one] => summarize(one, before),
            many => format!("{} changes", many.len()),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gc_core::{Feature, PartStudio, Tab};

    #[test]
    fn readable() {
        let mut d = Document::new("d", "D");
        let mut ps = PartStudio::default();
        ps.features.insert(
            "f1".into(),
            Feature {
                id: "f1".into(),
                name: "Extrude 1".into(),
                order: "V".into(),
                kind: "extrude".into(),
                params: Default::default(),
                suppressed: false,
            },
        );
        d.tabs.insert(
            "t".into(),
            Tab {
                id: "t".into(),
                name: "Component 1".into(),
                order: "V".into(),
                kind: TabKind::PartStudio(ps),
            },
        );
        let s = summarize(
            &Op::SetParam {
                tab: "t".into(),
                feature: "f1".into(),
                key: "depth".into(),
                value: Some(ParamValue::Expr("20 mm".into())),
            },
            &d,
        );
        assert_eq!(s, "Set Extrude 1 depth to 20 mm");
        let s = summarize(
            &Op::DeleteFeature {
                tab: "t".into(),
                feature: "f1".into(),
            },
            &d,
        );
        assert_eq!(s, "Deleted feature Extrude 1");
        let set = |expr: Option<&str>| Op::SetDocVariable {
            name: "pitch".into(),
            expr: expr.map(Into::into),
        };
        assert_eq!(
            summarize(&set(Some("31 mm")), &d),
            "Added document variable pitch = 31 mm"
        );
        d.variables.insert("pitch".into(), "31 mm".into());
        assert_eq!(
            summarize(&set(Some("32 mm")), &d),
            "Set document variable pitch to 32 mm"
        );
        assert_eq!(summarize(&set(None), &d), "Removed document variable pitch");
    }

    #[test]
    fn entries_are_named_not_ids() {
        use gc_core::model::DataTab;
        use serde_json::json;
        let mut d = Document::new("d", "D");
        let mut bom = DataTab::default();
        bom.collections
            .entry("properties".into())
            .or_default()
            .insert("ps:b1@Long".into(), json!({"purchased": false}));
        d.tabs.insert(
            "b".into(),
            Tab {
                id: "b".into(),
                name: "BOM 1".into(),
                order: "V".into(),
                kind: TabKind::Bom(bom),
            },
        );
        let set = |collection: &str, id: &str, value| Op::SetEntry {
            tab: "b".into(),
            collection: collection.into(),
            id: id.into(),
            value,
        };
        let s = summarize(
            &set("properties", "ps:b1@Long", Some(json!({"purchased": true}))),
            &d,
        );
        assert_eq!(s, "BOM 1: changed a property");
        let s = summarize(
            &set("explode_steps", "e1", Some(json!({"name": "Lift"}))),
            &d,
        );
        assert_eq!(s, "BOM 1: added explode step Lift");
        let s = summarize(&set("properties", "ps:b1@Long", None), &d);
        assert_eq!(s, "BOM 1: removed a property");

        let sim_tab = Tab {
            id: "s1".into(),
            name: "Simulation 1".into(),
            order: "W".into(),
            kind: TabKind::Sim(DataTab::default()),
        };
        assert_eq!(
            summarize(
                &Op::CreateTab {
                    tab: sim_tab.clone()
                },
                &d
            ),
            "Created Simulation Simulation 1"
        );
        d.tabs.insert("s1".into(), sim_tab);
        let s = summarize(
            &Op::SetEntry {
                tab: "s1".into(),
                collection: "actuators".into(),
                id: "a1".into(),
                value: Some(json!({"name": "Base Motor"})),
            },
            &d,
        );
        assert_eq!(s, "Simulation 1: added actuator Base Motor");
    }

    #[test]
    fn labels_are_one_tidy_line() {
        assert_eq!(clean_label(None), None);
        assert_eq!(clean_label(Some("  \n\t ")), None);
        assert_eq!(
            clean_label(Some(" Assistant:\n added  4 holes ")).as_deref(),
            Some("Assistant: added 4 holes")
        );
        let long = "word ".repeat(100);
        let cut = clean_label(Some(&long)).unwrap();
        assert_eq!(cut.chars().count(), MAX_LABEL_CHARS);
        assert!(cut.ends_with("d…"), "{cut}");
    }
}
