//! STEP export of an assembly tab with its product structure (XDE).
//!
//! The file a receiving CAD system opens as an assembly, not as a heap of
//! solids: one product per distinct part (`(tab, configuration, part)`), shared
//! by every instance of it, so 45 identical screws are one product placed 45
//! times; the assembly's folders (imported sub-assemblies) become
//! sub-assembly products; the root product is named after the tab.
//!
//! Instance transforms are the assembly's own (row-major, part → assembly,
//! mm). Folders carry no placement of their own, so a folder product sits at
//! the identity and its children keep their assembly transforms.

use crate::regen::{loaded_source, regenerate_config, Body, BodyKind};
use gc_core::{Document, TabKind};
use gc_occt::xde::{self, CadFormat, WriteInstance, WriteProduct, IDENTITY};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

/// The file and what had to be left out of it.
#[derive(Debug)]
pub struct AssemblyStep {
    pub bytes: Vec<u8>,
    /// Instances placed in the file.
    pub instances: usize,
    /// Distinct part products.
    pub parts: usize,
    /// One line per kind of instance left out (other documents, missing parts).
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
struct PartKey {
    /// Empty for the root document; otherwise the linked source document id.
    document: String,
    /// Empty for the root document or main branch; otherwise version id or `branch:<name>`.
    version: String,
    tab: String,
    configuration: Option<String>,
    part: String,
}

struct Inst<'a> {
    name: String,
    key: PartKey,
    transform: [f64; 16],
    folder: Option<&'a str>,
}

fn text<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(Value::as_str)
}

fn matrix(v: Option<&Value>) -> [f64; 16] {
    let mut m = IDENTITY;
    if let Some(a) = v.and_then(Value::as_array).filter(|a| a.len() == 16) {
        for (k, x) in a.iter().enumerate() {
            m[k] = x.as_f64().unwrap_or(m[k]);
        }
    }
    m
}

fn rgb(v: Option<&Value>) -> Option<[f32; 3]> {
    let a = v?.as_array()?;
    (a.len() >= 3).then(|| {
        let c = |i: usize| a[i].as_f64().unwrap_or(0.0).clamp(0.0, 1.0) as f32;
        [c(0), c(1), c(2)]
    })
}

/// STEP AP214 of assembly tab `tab_id`, in millimetres.
pub fn assembly_to_step(doc: &Document, tab_id: &str) -> Result<AssemblyStep, String> {
    let tab = doc.tabs.get(tab_id).ok_or("tab not found")?;
    let TabKind::Assembly(data) = &tab.kind else {
        return Err("not an assembly".into());
    };
    let empty = BTreeMap::new();
    let coll = |name: &str| data.collections.get(name).unwrap_or(&empty);

    let mut warnings = Vec::new();
    let mut other_doc = 0usize;
    let mut source_docs: BTreeMap<(String, String), Arc<Document>> = BTreeMap::new();
    let mut insts: Vec<Inst> = Vec::new();
    for v in coll("instances").values() {
        if v.get("suppressed")
            .and_then(Value::as_bool)
            .unwrap_or(false)
        {
            continue;
        }
        let Some(src) = v.get("source") else { continue };
        let document = text(src, "document").unwrap_or("").trim();
        let (doc_key, ver_key) = if !document.is_empty() && document != doc.id {
            let version = text(src, "version").unwrap_or("").trim();
            let k = (document.to_string(), version.to_string());
            if !source_docs.contains_key(&k) {
                match loaded_source(document, version) {
                    Some(sd) => {
                        source_docs.insert(k.clone(), sd);
                    }
                    None => {
                        other_doc += 1;
                        continue;
                    }
                }
            }
            k
        } else {
            (String::new(), String::new())
        };
        let (Some(t), Some(part)) = (text(src, "tab"), text(src, "part")) else {
            continue;
        };
        insts.push(Inst {
            name: text(v, "name").unwrap_or("").to_string(),
            key: PartKey {
                document: doc_key,
                version: ver_key,
                tab: t.to_string(),
                configuration: text(src, "configuration")
                    .filter(|c| !c.is_empty())
                    .map(str::to_string),
                part: part.to_string(),
            },
            transform: matrix(v.get("transform")),
            folder: text(v, "folder"),
        });
    }
    if other_doc > 0 {
        warnings.push(format!(
            "{other_doc} instance{} from other documents left out",
            if other_doc == 1 { "" } else { "s" }
        ));
    }
    // A stable file: instances in name order (the collection is keyed by id).
    insts.sort_by(|a, b| a.name.cmp(&b.name));

    // Each (document, version, tab, configuration) regenerated once, however many instances use it.
    let target_doc = |document: &str, version: &str| -> &Document {
        if document.is_empty() {
            doc
        } else {
            source_docs
                .get(&(document.to_string(), version.to_string()))
                .map(Arc::as_ref)
                .unwrap_or(doc)
        }
    };
    let mut studios: BTreeMap<(String, String, String, Option<String>), Vec<Body>> =
        BTreeMap::new();
    let mut failed: BTreeMap<(String, String, String), usize> = BTreeMap::new();
    for i in &insts {
        let k = (
            i.key.document.clone(),
            i.key.version.clone(),
            i.key.tab.clone(),
            i.key.configuration.clone(),
        );
        let tab_key = (
            i.key.document.clone(),
            i.key.version.clone(),
            i.key.tab.clone(),
        );
        if studios.contains_key(&k) || failed.contains_key(&tab_key) {
            continue;
        }
        let d = target_doc(&k.0, &k.1);
        match regenerate_config(d, &k.2, None, k.3.as_deref()) {
            Ok(rg) => {
                studios.insert(k, rg.bodies);
            }
            Err(e) => {
                let name = d
                    .tabs
                    .get(&k.2)
                    .map(|t| t.name.clone())
                    .unwrap_or_else(|| k.2.clone());
                warnings.push(format!("{name} could not be rebuilt: {e}"));
                failed.insert(tab_key, 0);
            }
        }
    }

    // Products: [0] the root, then folders, then parts.
    let mut products = vec![WriteProduct {
        name: if tab.name.is_empty() {
            "Assembly".into()
        } else {
            tab.name.clone()
        },
        shape: None,
        color: None,
    }];
    let mut instances: Vec<WriteInstance> = Vec::new();
    let folders = coll("folders");
    let mut folder_index: HashMap<String, usize> = HashMap::new();
    for (id, f) in folders {
        folder_index.insert(id.clone(), products.len());
        products.push(WriteProduct {
            name: text(f, "name")
                .filter(|n| !n.is_empty())
                .unwrap_or("Group")
                .to_string(),
            shape: None,
            color: None,
        });
    }
    let parent_of = |folder: Option<&str>| {
        folder
            .and_then(|f| folder_index.get(f).copied())
            .unwrap_or(0)
    };
    // Folders under their parents; a parent that is gone (or a cycle) puts the folder at the top.
    for (id, f) in folders {
        let me = folder_index[id];
        let mut parent = parent_of(text(f, "parent"));
        let mut seen = vec![me];
        let mut at = text(f, "parent");
        while let Some(p) = at {
            if seen.contains(&parent) {
                parent = 0;
                break;
            }
            seen.push(parent);
            at = folders.get(p).and_then(|x| text(x, "parent"));
        }
        instances.push(WriteInstance {
            parent,
            product: me,
            name: products[me].name.clone(),
            transform: IDENTITY,
        });
    }

    let mut part_index: BTreeMap<PartKey, usize> = BTreeMap::new();
    let mut missing = 0usize;
    let mut placed = 0usize;
    for i in &insts {
        let Some(bodies) = studios.get(&(
            i.key.document.clone(),
            i.key.version.clone(),
            i.key.tab.clone(),
            i.key.configuration.clone(),
        )) else {
            missing += 1;
            continue;
        };
        let product = match part_index.get(&i.key) {
            Some(&p) => p,
            None => {
                let Some(b) = bodies.iter().find(|b| b.id == i.key.part) else {
                    missing += 1;
                    continue;
                };
                if b.kind == BodyKind::Surface {
                    missing += 1;
                    continue;
                }
                let src_doc = target_doc(&i.key.document, &i.key.version);
                let props = match src_doc.tabs.get(&i.key.tab).map(|t| &t.kind) {
                    Some(TabKind::PartStudio(ps)) => {
                        ps.collections.get("parts").and_then(|c| c.get(&b.id))
                    }
                    _ => None,
                };
                let name = props
                    .and_then(|p| text(p, "name"))
                    .filter(|n| !n.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| b.name.clone());
                let name = match &i.key.configuration {
                    Some(c) => format!("{name} ({c})"),
                    None => name,
                };
                let color = rgb(props.and_then(|p| p.get("color"))).or(b.color);
                products.push(WriteProduct {
                    name,
                    shape: Some(b.shape.clone()),
                    color: color.map(|c| [c[0], c[1], c[2], 1.0]),
                });
                part_index.insert(i.key.clone(), products.len() - 1);
                products.len() - 1
            }
        };
        instances.push(WriteInstance {
            parent: parent_of(i.folder),
            product,
            name: if i.name.is_empty() {
                products[product].name.clone()
            } else {
                i.name.clone()
            },
            transform: i.transform,
        });
        placed += 1;
    }
    if missing > 0 {
        warnings.push(format!(
            "{missing} instance{} whose part no longer exists or is a surface left out",
            if missing == 1 { "" } else { "s" }
        ));
    }
    if placed == 0 {
        return Err("the assembly has no solid parts to export".into());
    }

    let path = std::env::temp_dir().join(format!(
        "gc-asm-{}-{}.step",
        std::process::id(),
        STEP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    ));
    let result = xde::write(&path, &products, &instances, CadFormat::Step, "MM")
        .map_err(|e| e.to_string())
        .and_then(|_| std::fs::read(&path).map_err(|e| e.to_string()));
    let _ = std::fs::remove_file(&path);
    Ok(AssemblyStep {
        bytes: result?,
        instances: placed,
        parts: part_index.len(),
        warnings,
    })
}

static STEP_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
