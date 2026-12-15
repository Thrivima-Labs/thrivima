//! The change that adds an imported DXF to a Component: one sketch
//! feature per layer (or one for the file), filed in a feature folder named
//! after the file when there are several, as a single batch op so one undo
//! removes the whole import.

use crate::sketch::{LayerMode, SketchPart};
use gc_core::folders;
use gc_core::{Feature, Op, ParamValue, PartStudio};
use serde::Serialize;
use std::collections::{BTreeMap, HashSet};

#[derive(Debug, Clone, Serialize)]
pub struct PlannedSketch {
    pub id: String,
    pub name: String,
    pub layers: Vec<String>,
    pub entities: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct PlannedFolder {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Plan {
    pub tab: String,
    pub mode: LayerMode,
    pub plane: String,
    pub op: Op,
    pub sketches: Vec<PlannedSketch>,
    pub folder: Option<PlannedFolder>,
}

/// `top`, `front` or `right` as a plane ref; any other ref (`plane:…`,
/// `face:…`) as given. None for anything else.
pub fn plane_ref(s: &str) -> Option<String> {
    let s = s.trim();
    match s.to_ascii_lowercase().as_str() {
        "top" | "xy" => Some("plane:top".into()),
        "front" | "xz" => Some("plane:front".into()),
        "right" | "yz" => Some("plane:right".into()),
        _ if s.contains(':') && !s.starts_with(':') && !s.ends_with(':') => Some(s.to_string()),
        _ => None,
    }
}

/// The file name without its extension: the sketches' and folder's name.
pub fn file_stem(file: &str) -> String {
    let base = file.rsplit(['/', '\\']).next().unwrap_or(file);
    match base.rfind('.') {
        Some(i) if i > 0 => base[..i].to_string(),
        _ => base.to_string(),
    }
}

/// The batch op adding `parts` to Component `tab` (whose current state is
/// `studio`) on plane ref `plane`, after its last feature. `new_id` hands
/// out candidate ids; ones already used are skipped.
pub fn plan(
    studio: &PartStudio,
    tab: &str,
    plane: &str,
    file: &str,
    mode: LayerMode,
    parts: Vec<SketchPart>,
    new_id: &mut dyn FnMut() -> String,
) -> Plan {
    let stem = file_stem(file);
    let mut taken: HashSet<String> = studio.features.keys().cloned().collect();
    let mut fresh = |taken: &mut HashSet<String>| loop {
        let id = new_id();
        if taken.insert(id.clone()) {
            return id;
        }
    };
    let last = studio
        .features
        .values()
        .map(|f| f.order.as_str())
        .max()
        .map(str::to_string);
    let orders = gc_core::order::keys_after(last, parts.len());
    let mut ops = Vec::new();
    let mut sketches = Vec::new();
    for (part, order) in parts.into_iter().zip(orders) {
        let id = fresh(&mut taken);
        let name = match mode {
            LayerMode::PerLayer => format!("{stem} · {}", part.layers.join(", ")),
            LayerMode::Single => stem.clone(),
        };
        let mut params = BTreeMap::new();
        params.insert("plane".into(), ParamValue::Refs(vec![plane.to_string()]));
        // As the sketcher makes new sketches: (0, 0) is the world origin projected onto the plane.
        params.insert("origin".into(), ParamValue::Choice("projected".into()));
        params.insert(
            "geometry".into(),
            ParamValue::Json(serde_json::to_value(&part.geometry).unwrap_or_default()),
        );
        params.insert(
            "construction".into(),
            ParamValue::Json(serde_json::json!([])),
        );
        ops.push(Op::AddFeature {
            tab: tab.to_string(),
            feature: Feature {
                id: id.clone(),
                name: name.clone(),
                order,
                kind: "sketch".into(),
                params,
                suppressed: false,
            },
        });
        sketches.push(PlannedSketch {
            id,
            name,
            layers: part.layers,
            entities: part.entities,
        });
    }
    let mut folder = None;
    if sketches.len() > 1 {
        let mut used: HashSet<String> = studio
            .collections
            .get(folders::COLLECTION)
            .map(|c| c.keys().cloned().collect())
            .unwrap_or_default();
        used.extend(taken.iter().cloned());
        let id = fresh(&mut used);
        let value = serde_json::to_value(folders::FeatureFolder {
            name: stem.clone(),
            kind: None,
            members: sketches.iter().map(|s| s.id.clone()).collect(),
            exclude: vec![],
        })
        .unwrap_or_default();
        ops.push(Op::SetEntry {
            tab: tab.to_string(),
            collection: folders::COLLECTION.into(),
            id: id.clone(),
            value: Some(value),
        });
        folder = Some(PlannedFolder { id, name: stem });
    }
    Plan {
        tab: tab.to_string(),
        mode,
        plane: plane.to_string(),
        op: Op::Batch { ops },
        sketches,
        folder,
    }
}
