//! Three-way merge at feature and property granularity.
//!
//! Documents are flattened into `path → JSON value` maps. Paths (segments are
//! escaped like JSON Pointer: `~` → `~0`, `/` → `~1`):
//!
//! ```text
//! tabs/<tab>                              entity marker {"type": "part_studio"|"scad"}
//! tabs/<tab>/name | order | source
//! tabs/<tab>/variables/<name>
//! tabs/<tab>/features/<f>                 entity marker {"kind": "..."}
//! tabs/<tab>/features/<f>/name | order | suppressed
//! tabs/<tab>/features/<f>/params/<key>    a ParamValue
//! tabs/<tab>/data/<collection>/<id>       entity JSON (assembly, drawing, BOM, part properties)
//! variables/<name>                        document variable (like a Component's)
//! ```
//!
//! Each path merges independently (changed on one side → take it; changed
//! identically → take it; changed differently → conflict). SCAD sources
//! changed on both sides get a line-level 3-way merge first. Deleting an
//! entity on one side while the other side modified something inside it is
//! a single delete/modify conflict on the entity's marker path.
//!
//! Convention: **ours = the target branch, theirs = the source branch**.

use gc_core::{Document, Feature, ParamValue, PartStudio, ScadFile, Tab, TabKind};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

pub type Flat = BTreeMap<String, Value>;

pub fn esc(s: &str) -> String {
    s.replace('~', "~0").replace('/', "~1")
}

fn unesc(s: &str) -> String {
    s.replace("~1", "/").replace("~0", "~")
}

pub fn flatten(doc: &Document) -> Flat {
    let mut m = Flat::new();
    for (k, v) in &doc.variables {
        m.insert(format!("variables/{}", esc(k)), json!(v));
    }
    for (tid, tab) in &doc.tabs {
        let p = format!("tabs/{}", esc(tid));
        m.insert(
            p.clone(),
            json!({ "type": crate::vcs::diff::tab_type(&tab.kind) }),
        );
        m.insert(format!("{p}/name"), json!(tab.name));
        m.insert(format!("{p}/order"), json!(tab.order));
        match &tab.kind {
            TabKind::Scad(s) => {
                m.insert(format!("{p}/source"), json!(s.source));
            }
            TabKind::Assembly(d)
            | TabKind::Drawing(d)
            | TabKind::Bom(d)
            | TabKind::Cam(d)
            | TabKind::Sim(d)
            | TabKind::Canvas(d) => {
                for (c, items) in &d.collections {
                    for (id, v) in items {
                        m.insert(format!("{p}/data/{}/{}", esc(c), esc(id)), v.clone());
                    }
                }
            }
            TabKind::PartStudio(ps) => {
                for (k, v) in &ps.variables {
                    m.insert(format!("{p}/variables/{}", esc(k)), json!(v));
                }
                for (c, vars) in &ps.configurations {
                    for (k, v) in vars {
                        m.insert(
                            format!("{p}/configurations/{}/{}", esc(c), esc(k)),
                            json!(v),
                        );
                    }
                }
                for (c, items) in &ps.collections {
                    for (id, v) in items {
                        m.insert(format!("{p}/data/{}/{}", esc(c), esc(id)), v.clone());
                    }
                }
                for (fid, f) in &ps.features {
                    let fp = format!("{p}/features/{}", esc(fid));
                    m.insert(fp.clone(), json!({ "kind": f.kind }));
                    m.insert(format!("{fp}/name"), json!(f.name));
                    m.insert(format!("{fp}/order"), json!(f.order));
                    m.insert(format!("{fp}/suppressed"), json!(f.suppressed));
                    for (k, v) in &f.params {
                        m.insert(
                            format!("{fp}/params/{}", esc(k)),
                            serde_json::to_value(v).expect("param serialises"),
                        );
                    }
                }
            }
        }
    }
    m
}

#[derive(Default)]
struct TabBuild {
    kind: Option<String>,
    name: Option<String>,
    order: Option<String>,
    source: Option<String>,
    variables: BTreeMap<String, String>,
    features: BTreeMap<String, FeatBuild>,
    data: BTreeMap<String, BTreeMap<String, Value>>,
    configurations: BTreeMap<String, BTreeMap<String, String>>,
}

#[derive(Default)]
struct FeatBuild {
    kind: Option<String>,
    name: Option<String>,
    order: Option<String>,
    suppressed: bool,
    params: BTreeMap<String, ParamValue>,
}

fn as_string(path: &str, v: &Value) -> Result<String, String> {
    v.as_str()
        .map(str::to_string)
        .ok_or_else(|| format!("value at `{path}` must be a string"))
}

/// Rebuild a document from a flat map. Properties of entities without a
/// marker are dropped. `meta` supplies id/name/units.
pub fn unflatten(flat: &Flat, meta: &Document) -> Result<Document, String> {
    let mut tabs: BTreeMap<String, TabBuild> = BTreeMap::new();
    let mut variables = BTreeMap::new();
    for (path, v) in flat {
        let seg: Vec<String> = path.split('/').map(unesc).collect();
        if seg.len() == 2 && seg[0] == "variables" {
            variables.insert(seg[1].clone(), as_string(path, v)?);
            continue;
        }
        if seg.first().map(String::as_str) != Some("tabs") || seg.len() < 2 {
            return Err(format!("unknown path `{path}`"));
        }
        let t = tabs.entry(seg[1].clone()).or_default();
        match seg.len() {
            2 => {
                let k = v
                    .get("type")
                    .and_then(Value::as_str)
                    .ok_or_else(|| format!("value at `{path}` must be {{\"type\": ...}}"))?;
                if ![
                    "part_studio",
                    "scad",
                    "assembly",
                    "drawing",
                    "bom",
                    "cam",
                    "sim",
                    "canvas",
                ]
                .contains(&k)
                {
                    return Err(format!("unknown tab type `{k}` at `{path}`"));
                }
                t.kind = Some(k.to_string());
            }
            3 => match seg[2].as_str() {
                "name" => t.name = Some(as_string(path, v)?),
                "order" => t.order = Some(as_string(path, v)?),
                "source" => t.source = Some(as_string(path, v)?),
                _ => return Err(format!("unknown path `{path}`")),
            },
            4 if seg[2] == "variables" => {
                t.variables.insert(seg[3].clone(), as_string(path, v)?);
            }
            4 if seg[2] == "features" => {
                let k = v
                    .get("kind")
                    .and_then(Value::as_str)
                    .ok_or_else(|| format!("value at `{path}` must be {{\"kind\": ...}}"))?;
                t.features.entry(seg[3].clone()).or_default().kind = Some(k.to_string());
            }
            5 if seg[2] == "features" => {
                let f = t.features.entry(seg[3].clone()).or_default();
                match seg[4].as_str() {
                    "name" => f.name = Some(as_string(path, v)?),
                    "order" => f.order = Some(as_string(path, v)?),
                    "suppressed" => {
                        f.suppressed = v
                            .as_bool()
                            .ok_or_else(|| format!("value at `{path}` must be a boolean"))?
                    }
                    _ => return Err(format!("unknown path `{path}`")),
                }
            }
            5 if seg[2] == "configurations" => {
                t.configurations
                    .entry(seg[3].clone())
                    .or_default()
                    .insert(seg[4].clone(), as_string(path, v)?);
            }
            5 if seg[2] == "data" => {
                t.data
                    .entry(seg[3].clone())
                    .or_default()
                    .insert(seg[4].clone(), v.clone());
            }
            6 if seg[2] == "features" && seg[4] == "params" => {
                let pv: ParamValue = serde_json::from_value(v.clone())
                    .map_err(|e| format!("value at `{path}` is not a parameter value: {e}"))?;
                t.features
                    .entry(seg[3].clone())
                    .or_default()
                    .params
                    .insert(seg[5].clone(), pv);
            }
            _ => return Err(format!("unknown path `{path}`")),
        }
    }
    let mut doc = Document::new(meta.id.clone(), meta.name.clone());
    doc.units = meta.units;
    doc.variables = variables;
    for (tid, t) in tabs {
        let Some(kind) = t.kind else { continue };
        let data = || gc_core::model::DataTab {
            collections: t.data.clone(),
        };
        let kind = if kind == "scad" {
            TabKind::Scad(ScadFile {
                source: t.source.unwrap_or_default(),
            })
        } else if kind == "assembly" {
            TabKind::Assembly(data())
        } else if kind == "drawing" {
            TabKind::Drawing(data())
        } else if kind == "bom" {
            TabKind::Bom(data())
        } else if kind == "cam" {
            TabKind::Cam(data())
        } else if kind == "sim" {
            TabKind::Sim(data())
        } else if kind == "canvas" {
            TabKind::Canvas(data())
        } else {
            let mut ps = PartStudio {
                variables: t.variables,
                configurations: t.configurations.clone(),
                collections: t.data.clone(),
                ..Default::default()
            };
            for (fid, f) in t.features {
                let Some(fk) = f.kind else { continue };
                ps.features.insert(
                    fid.clone(),
                    Feature {
                        name: f.name.unwrap_or_else(|| fid.clone()),
                        order: f.order.unwrap_or_else(|| "V".into()),
                        id: fid,
                        kind: fk,
                        params: f.params,
                        suppressed: f.suppressed,
                    },
                );
            }
            TabKind::PartStudio(ps)
        };
        doc.tabs.insert(
            tid.clone(),
            Tab {
                name: t.name.unwrap_or_else(|| tid.clone()),
                order: t.order.unwrap_or_else(|| "V".into()),
                id: tid,
                kind,
            },
        );
    }
    Ok(doc)
}

/// How to resolve one conflict: `"ours"`, `"theirs"`, or any other JSON value
/// used literally as the merged value (`null` removes the property).
#[derive(Debug, Clone, PartialEq)]
pub enum Resolution {
    Ours,
    Theirs,
    Value(Value),
}

impl<'de> Deserialize<'de> for Resolution {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let v = Value::deserialize(d)?;
        Ok(match v.as_str() {
            Some("ours") => Resolution::Ours,
            Some("theirs") => Resolution::Theirs,
            _ => Resolution::Value(v),
        })
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Conflict {
    pub path: String,
    /// `value` (property changed differently), `delete_modify` (entity deleted
    /// on one side, modified on the other) or `text` (overlapping SCAD edits).
    pub kind: &'static str,
    pub description: String,
    pub base: Option<Value>,
    pub ours: Option<Value>,
    pub theirs: Option<Value>,
    /// For `text` conflicts: the merged source with conflict markers.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub merged_with_markers: Option<String>,
}

#[derive(Debug, Clone)]
pub struct MergeResult {
    /// Merged document; unresolved conflicts take "ours".
    pub doc: Document,
    /// Every conflict found (resolved or not).
    pub conflicts: Vec<Conflict>,
    /// Paths of conflicts without a resolution.
    pub unresolved: Vec<String>,
}

fn under(path: &str, prefix: &str) -> bool {
    path == prefix
        || (path.len() > prefix.len()
            && path.starts_with(prefix)
            && path.as_bytes()[prefix.len()] == b'/')
}

fn subtree<'a>(m: &'a Flat, prefix: &'a str) -> impl Iterator<Item = (&'a String, &'a Value)> + 'a {
    m.range(prefix.to_string()..)
        .take_while(move |(k, _)| k.starts_with(prefix))
        .filter(move |(k, _)| under(k, prefix))
}

fn subtree_eq(a: &Flat, b: &Flat, prefix: &str) -> bool {
    subtree(a, prefix).eq(subtree(b, prefix))
}

fn is_marker(path: &str) -> bool {
    let n = path.split('/').count();
    (n == 2 && path.starts_with("tabs/")) || (n == 4 && path.split('/').nth(2) == Some("features"))
}

/// JSON of the entity at a marker path (tab or feature), for conflict display.
fn entity_json(doc: &Document, path: &str) -> Option<Value> {
    let seg: Vec<String> = path.split('/').map(unesc).collect();
    let tab = doc.tabs.get(seg.get(1)?)?;
    if seg.len() == 2 {
        return serde_json::to_value(tab).ok();
    }
    match &tab.kind {
        TabKind::PartStudio(ps) => serde_json::to_value(ps.features.get(seg.get(3)?)?).ok(),
        _ => None,
    }
}

fn describe(path: &str) -> String {
    let seg: Vec<String> = path.split('/').map(unesc).collect();
    match seg.as_slice() {
        [v, n] if v == "variables" => format!("document variable {n}"),
        [_, t] => format!("tab {t}"),
        [_, t, p] => format!("{p} of tab {t}"),
        [_, t, _, v] if seg[2] == "variables" => format!("variable {v} in tab {t}"),
        [_, _, _, f] => format!("feature {f}"),
        [_, _, _, f, p] => format!("{p} of feature {f}"),
        [_, _, _, f, _, k] => format!("parameter {k} of feature {f}"),
        _ => path.to_string(),
    }
}

pub fn merge3(
    base: &Document,
    ours: &Document,
    theirs: &Document,
    resolutions: &BTreeMap<String, Resolution>,
) -> Result<MergeResult, String> {
    let (fb, fo, ft) = (flatten(base), flatten(ours), flatten(theirs));
    let mut out = Flat::new();
    let mut conflicts = Vec::new();
    let mut unresolved = Vec::new();
    let mut handled: Vec<String> = Vec::new();

    // Entity-level delete/modify, outermost entities first.
    let mut markers: Vec<&String> = fb.keys().filter(|k| is_marker(k)).collect();
    markers.sort_by_key(|k| k.split('/').count());
    for m in markers {
        if handled.iter().any(|h| under(m, h)) {
            continue;
        }
        let (o_has, t_has) = (fo.contains_key(m), ft.contains_key(m));
        if o_has && t_has {
            continue;
        }
        let modified_other = if o_has {
            !subtree_eq(&fo, &fb, m)
        } else if t_has {
            !subtree_eq(&ft, &fb, m)
        } else {
            false
        };
        if modified_other {
            conflicts.push(Conflict {
                path: m.clone(),
                kind: "delete_modify",
                description: format!(
                    "{} was deleted on one side and modified on the other",
                    describe(m)
                ),
                base: entity_json(base, m),
                ours: entity_json(ours, m),
                theirs: entity_json(theirs, m),
                merged_with_markers: None,
            });
            let side = match resolutions.get(m.as_str()) {
                Some(Resolution::Ours) => &fo,
                Some(Resolution::Theirs) => &ft,
                Some(Resolution::Value(_)) => {
                    return Err(format!(
                        "conflict at `{m}` can only be resolved with \"ours\" or \"theirs\""
                    ))
                }
                None => {
                    unresolved.push(m.clone());
                    &fo
                }
            };
            for (k, v) in subtree(side, m) {
                out.insert(k.clone(), v.clone());
            }
        }
        // Otherwise the deletion wins cleanly: copy nothing.
        handled.push(m.clone());
    }

    let paths: BTreeSet<&String> = fb.keys().chain(fo.keys()).chain(ft.keys()).collect();
    for p in paths {
        if handled.iter().any(|h| under(p, h)) {
            continue;
        }
        let (b, o, t) = (fb.get(p), fo.get(p), ft.get(p));
        let merged = if o == t || t == b {
            o.cloned()
        } else if o == b {
            t.cloned()
        } else {
            let mut markers_text = None;
            if p.ends_with("/source") {
                if let (Some(os), Some(ts)) = (o.and_then(Value::as_str), t.and_then(Value::as_str))
                {
                    let bs = b.and_then(Value::as_str).unwrap_or("");
                    let tm = similar::TextMerge::from_lines(bs, os, ts);
                    if !tm.is_conflicted() {
                        out.insert(p.clone(), json!(tm.to_string()));
                        continue;
                    }
                    markers_text = Some(tm.to_string());
                }
            }
            conflicts.push(Conflict {
                path: p.clone(),
                kind: if markers_text.is_some() {
                    "text"
                } else {
                    "value"
                },
                description: format!("{} changed differently on both sides", describe(p)),
                base: b.cloned(),
                ours: o.cloned(),
                theirs: t.cloned(),
                merged_with_markers: markers_text,
            });
            match resolutions.get(p.as_str()) {
                Some(Resolution::Ours) => o.cloned(),
                Some(Resolution::Theirs) => t.cloned(),
                Some(Resolution::Value(Value::Null)) => None,
                Some(Resolution::Value(v)) => Some(v.clone()),
                None => {
                    unresolved.push(p.clone());
                    o.cloned()
                }
            }
        };
        if let Some(v) = merged {
            out.insert(p.clone(), v);
        }
    }
    let doc = unflatten(&out, ours)?;
    Ok(MergeResult {
        doc,
        conflicts,
        unresolved,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vcs::testutil::*;

    fn none() -> BTreeMap<String, Resolution> {
        BTreeMap::new()
    }

    #[test]
    fn flatten_roundtrip() {
        let d = sample();
        assert_eq!(unflatten(&flatten(&d), &d).unwrap(), d);
    }

    /// Every kind a tab can have has to survive the trip: one left off the list refuses the whole merge.
    #[test]
    fn a_canvas_survives_the_roundtrip() {
        let mut d = sample();
        let mut tab = d.tabs.values().next().unwrap().clone();
        tab.id = "cv".into();
        tab.kind = TabKind::Canvas(Default::default());
        d.tabs.insert("cv".into(), tab);
        assert_eq!(unflatten(&flatten(&d), &d).unwrap(), d);
    }

    #[test]
    fn clean_property_merge() {
        let base = sample();
        let mut ours = base.clone();
        set_param(&mut ours, "f1", "depth", "20 mm");
        let mut theirs = base.clone();
        set_param(&mut theirs, "f1", "taper", "2 deg");
        studio_mut(&mut theirs).features.get_mut("f2").unwrap().name = "Round".into();
        let r = merge3(&base, &ours, &theirs, &none()).unwrap();
        assert!(r.conflicts.is_empty(), "{:?}", r.conflicts);
        let f1 = &studio(&r.doc).features["f1"];
        assert_eq!(f1.params["depth"], ParamValue::Expr("20 mm".into()));
        assert_eq!(f1.params["taper"], ParamValue::Expr("2 deg".into()));
        assert_eq!(studio(&r.doc).features["f2"].name, "Round");
    }

    #[test]
    fn same_property_conflict_and_resolution() {
        let base = sample();
        let mut ours = base.clone();
        set_param(&mut ours, "f1", "depth", "20 mm");
        let mut theirs = base.clone();
        set_param(&mut theirs, "f1", "depth", "30 mm");
        let r = merge3(&base, &ours, &theirs, &none()).unwrap();
        assert_eq!(r.conflicts.len(), 1);
        let path = r.conflicts[0].path.clone();
        assert_eq!(path, "tabs/t/features/f1/params/depth");
        assert_eq!(r.unresolved, vec![path.clone()]);

        let mut res = BTreeMap::new();
        res.insert(path.clone(), Resolution::Theirs);
        let r = merge3(&base, &ours, &theirs, &res).unwrap();
        assert!(r.unresolved.is_empty());
        assert_eq!(
            studio(&r.doc).features["f1"].params["depth"],
            ParamValue::Expr("30 mm".into())
        );

        res.insert(path, Resolution::Value(json!({"t": "expr", "v": "25 mm"})));
        let r = merge3(&base, &ours, &theirs, &res).unwrap();
        assert_eq!(
            studio(&r.doc).features["f1"].params["depth"],
            ParamValue::Expr("25 mm".into())
        );
    }

    #[test]
    fn delete_modify_conflict() {
        let base = sample();
        let mut ours = base.clone();
        studio_mut(&mut ours).features.remove("f1");
        let mut theirs = base.clone();
        set_param(&mut theirs, "f1", "depth", "30 mm");
        let r = merge3(&base, &ours, &theirs, &none()).unwrap();
        assert_eq!(r.conflicts.len(), 1);
        assert_eq!(r.conflicts[0].kind, "delete_modify");
        assert!(!studio(&r.doc).features.contains_key("f1"));
        let mut res = BTreeMap::new();
        res.insert("tabs/t/features/f1".to_string(), Resolution::Theirs);
        let r = merge3(&base, &ours, &theirs, &res).unwrap();
        assert_eq!(
            studio(&r.doc).features["f1"].params["depth"],
            ParamValue::Expr("30 mm".into())
        );
        // Deleting an untouched feature merges cleanly.
        let r = merge3(&base, &ours, &base, &none()).unwrap();
        assert!(r.conflicts.is_empty());
        assert!(!studio(&r.doc).features.contains_key("f1"));
    }

    #[test]
    fn additions_on_both_sides() {
        let base = sample();
        let mut ours = base.clone();
        add_feature(&mut ours, "fa", "Fillet A");
        let mut theirs = base.clone();
        add_feature(&mut theirs, "fb", "Fillet B");
        let r = merge3(&base, &ours, &theirs, &none()).unwrap();
        assert!(r.conflicts.is_empty());
        assert!(studio(&r.doc).features.contains_key("fa"));
        assert!(studio(&r.doc).features.contains_key("fb"));
    }

    #[test]
    fn document_variables_merge_like_studio_variables() {
        let mut base = sample();
        base.variables.insert("pitch".into(), "31 mm".into());
        assert_eq!(unflatten(&flatten(&base), &base).unwrap(), base);
        let mut ours = base.clone();
        ours.variables.insert("wall".into(), "2 mm".into());
        let mut theirs = base.clone();
        theirs.variables.insert("pitch".into(), "31.5 mm".into());
        let r = merge3(&base, &ours, &theirs, &none()).unwrap();
        assert!(r.conflicts.is_empty(), "{:?}", r.conflicts);
        assert_eq!(r.doc.variables["pitch"], "31.5 mm");
        assert_eq!(r.doc.variables["wall"], "2 mm");

        // Changed differently on both sides: one conflict, resolvable either way.
        ours.variables.insert("pitch".into(), "30 mm".into());
        let r = merge3(&base, &ours, &theirs, &none()).unwrap();
        assert_eq!(r.conflicts.len(), 1);
        assert_eq!(r.conflicts[0].path, "variables/pitch");
        assert_eq!(r.conflicts[0].kind, "value");
        assert!(r.conflicts[0]
            .description
            .contains("document variable pitch"));
        assert_eq!(r.doc.variables["pitch"], "30 mm");
        let res = BTreeMap::from([("variables/pitch".to_string(), Resolution::Theirs)]);
        let r = merge3(&base, &ours, &theirs, &res).unwrap();
        assert!(r.unresolved.is_empty());
        assert_eq!(r.doc.variables["pitch"], "31.5 mm");

        // Deleted on one side and untouched on the other: the deletion wins.
        let mut gone = base.clone();
        gone.variables.remove("pitch");
        let r = merge3(&base, &gone, &base, &none()).unwrap();
        assert!(r.conflicts.is_empty());
        assert!(!r.doc.variables.contains_key("pitch"));
    }

    #[test]
    fn scad_line_merge() {
        let base = sample();
        let set = |d: &mut Document, s: &str| {
            if let TabKind::Scad(f) = &mut d.tabs.get_mut("s").unwrap().kind {
                f.source = s.into();
            }
        };
        let mut b = base.clone();
        set(&mut b, "a\nb\nc\nd\n");
        let mut o = b.clone();
        set(&mut o, "A\nb\nc\nd\n");
        let mut t = b.clone();
        set(&mut t, "a\nb\nc\nD\n");
        let r = merge3(&b, &o, &t, &none()).unwrap();
        assert!(r.conflicts.is_empty());
        let TabKind::Scad(f) = &r.doc.tabs["s"].kind else {
            panic!()
        };
        assert_eq!(f.source, "A\nb\nc\nD\n");
        let mut t2 = b.clone();
        set(&mut t2, "Z\nb\nc\nd\n");
        let r = merge3(&b, &o, &t2, &none()).unwrap();
        assert_eq!(r.conflicts.len(), 1);
        assert_eq!(r.conflicts[0].kind, "text");
        assert!(r.conflicts[0].merged_with_markers.is_some());
    }

    /// A sub-assembly instance (gc-assembly `InstanceKind::Assembly`) is one
    /// entity under `tabs/<asm>/data/instances`, like a part's: inserts on
    /// both branches merge cleanly, and a change to the same one on both is
    /// one conflict on that entity.
    #[test]
    fn subassembly_instances_merge_as_entities() {
        use gc_core::model::{DataTab, Tab};
        let sub = |id: &str, version: &str| {
            json!({ "id": id, "name": "Leg", "kind": "assembly",
                    "source": { "document": "lib", "tab": "leg", "part": "", "version": version },
                    "transform": [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1], "fixed": false, "suppressed": false, "hidden": false })
        };
        // A fn, not a closure: a closure cannot tie the returned borrow to its argument.
        fn insts(d: &mut Document) -> &mut BTreeMap<String, Value> {
            let TabKind::Assembly(a) = &mut d.tabs.get_mut("asm").unwrap().kind else {
                panic!()
            };
            a.collections.entry("instances".into()).or_default()
        }
        let mut base = sample();
        base.tabs.insert(
            "asm".into(),
            Tab {
                id: "asm".into(),
                name: "Robot".into(),
                order: "z".into(),
                kind: TabKind::Assembly(DataTab::default()),
            },
        );
        assert_eq!(unflatten(&flatten(&base), &base).unwrap(), base);
        assert!(flatten(&{
            let mut d = base.clone();
            insts(&mut d).insert("s1".into(), sub("s1", "v1"));
            d
        })
        .contains_key("tabs/asm/data/instances/s1"));

        // Each branch inserts a sub-assembly: both arrive, no conflict.
        let mut ours = base.clone();
        insts(&mut ours).insert("s1".into(), sub("s1", "v1"));
        let mut theirs = base.clone();
        insts(&mut theirs).insert("s2".into(), sub("s2", "v1"));
        let r = merge3(&base, &ours, &theirs, &none()).unwrap();
        assert!(r.conflicts.is_empty(), "{:?}", r.conflicts);
        let TabKind::Assembly(a) = &r.doc.tabs["asm"].kind else {
            panic!()
        };
        assert_eq!(a.collections["instances"].len(), 2);
        assert_eq!(a.collections["instances"]["s2"]["kind"], "assembly");

        // Both branches move the same one's pin to different versions: one conflict, on the entity.
        let mut b2 = base.clone();
        insts(&mut b2).insert("s1".into(), sub("s1", "v1"));
        let mut o2 = b2.clone();
        insts(&mut o2).insert("s1".into(), sub("s1", "v2"));
        let mut t2 = b2.clone();
        insts(&mut t2).insert("s1".into(), sub("s1", "v3"));
        let r = merge3(&b2, &o2, &t2, &none()).unwrap();
        assert_eq!(r.conflicts.len(), 1, "{:?}", r.conflicts);
        assert_eq!(r.conflicts[0].path, "tabs/asm/data/instances/s1");
        let res = BTreeMap::from([("tabs/asm/data/instances/s1".to_string(), Resolution::Theirs)]);
        let r = merge3(&b2, &o2, &t2, &res).unwrap();
        let TabKind::Assembly(a) = &r.doc.tabs["asm"].kind else {
            panic!()
        };
        assert_eq!(a.collections["instances"]["s1"]["source"]["version"], "v3");
    }

    #[test]
    fn cam_tab_merge_and_roundtrip() {
        use gc_core::model::{DataTab, Tab};
        fn ops_map(d: &mut Document) -> &mut BTreeMap<String, Value> {
            let TabKind::Cam(c) = &mut d.tabs.get_mut("cam1").unwrap().kind else {
                panic!()
            };
            c.collections.entry("operations".into()).or_default()
        }
        let mut base = sample();
        base.tabs.insert(
            "cam1".into(),
            Tab {
                id: "cam1".into(),
                name: "Manufacture 1".into(),
                order: "z".into(),
                kind: TabKind::Cam(DataTab::default()),
            },
        );
        assert_eq!(unflatten(&flatten(&base), &base).unwrap(), base);

        let mut ours = base.clone();
        ops_map(&mut ours).insert(
            "op1".into(),
            json!({ "id": "op1", "name": "Face 1", "kind": "face" }),
        );
        let mut theirs = base.clone();
        ops_map(&mut theirs).insert(
            "op2".into(),
            json!({ "id": "op2", "name": "Contour 1", "kind": "contour" }),
        );
        let r = merge3(&base, &ours, &theirs, &none()).unwrap();
        assert!(r.conflicts.is_empty(), "{:?}", r.conflicts);
        let TabKind::Cam(c) = &r.doc.tabs["cam1"].kind else {
            panic!()
        };
        assert_eq!(c.collections["operations"].len(), 2);
        assert_eq!(c.collections["operations"]["op1"]["name"], "Face 1");
        assert_eq!(c.collections["operations"]["op2"]["name"], "Contour 1");
    }

    #[test]
    fn sim_tab_merge_and_roundtrip() {
        use gc_core::model::{DataTab, Tab};
        fn acts_map(d: &mut Document) -> &mut BTreeMap<String, Value> {
            let TabKind::Sim(s) = &mut d.tabs.get_mut("sim1").unwrap().kind else {
                panic!()
            };
            s.collections.entry("actuators".into()).or_default()
        }
        let mut base = sample();
        base.tabs.insert(
            "sim1".into(),
            Tab {
                id: "sim1".into(),
                name: "Simulation 1".into(),
                order: "z".into(),
                kind: TabKind::Sim(DataTab::default()),
            },
        );
        assert_eq!(unflatten(&flatten(&base), &base).unwrap(), base);

        let mut ours = base.clone();
        acts_map(&mut ours).insert(
            "a1".into(),
            json!({ "id": "a1", "name": "Shoulder", "kp": 50 }),
        );
        let mut theirs = base.clone();
        acts_map(&mut theirs).insert(
            "a2".into(),
            json!({ "id": "a2", "name": "Elbow", "kp": 30 }),
        );
        let r = merge3(&base, &ours, &theirs, &none()).unwrap();
        assert!(r.conflicts.is_empty(), "{:?}", r.conflicts);
        let TabKind::Sim(s) = &r.doc.tabs["sim1"].kind else {
            panic!()
        };
        assert_eq!(s.collections["actuators"].len(), 2);
        assert_eq!(s.collections["actuators"]["a1"]["name"], "Shoulder");
        assert_eq!(s.collections["actuators"]["a2"]["name"], "Elbow");
    }
}
