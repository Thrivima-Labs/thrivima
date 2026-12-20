//! Document model: documents hold tabs; Components hold an ordered feature list.
//!
//! All maps are `BTreeMap` so serialisation is canonical and content hashes are stable.

use crate::units::LengthUnit;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub type TabId = String;
pub type FeatureId = String;

/// Allocates collision-free ids by embedding the client id (Figma-style), so
/// clients can create objects offline without coordination.
#[derive(Debug, Clone)]
pub struct IdGen {
    client: u32,
    counter: u64,
}

impl IdGen {
    pub fn new(client: u32) -> Self {
        Self { client, counter: 0 }
    }
    pub fn next(&mut self, prefix: &str) -> String {
        self.counter += 1;
        format!(
            "{prefix}{}_{}",
            radix36(self.client as u64),
            radix36(self.counter)
        )
    }
}

fn radix36(mut n: u64) -> String {
    const D: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".into();
    }
    let mut s = Vec::new();
    while n > 0 {
        s.push(D[(n % 36) as usize]);
        n /= 36;
    }
    s.reverse();
    String::from_utf8(s).expect("ascii")
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Document {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub units: LengthUnit,
    pub tabs: BTreeMap<TabId, Tab>,
    /// Document variables (name → expression), shared by every Component.
    /// Skipped when empty so documents saved
    /// before they existed keep their content hash.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub variables: BTreeMap<String, String>,
}

impl Document {
    pub fn new(id: impl Into<String>, name: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            units: LengthUnit::Mm,
            tabs: BTreeMap::new(),
            variables: BTreeMap::new(),
        }
    }

    /// Tabs sorted by their order key.
    pub fn ordered_tabs(&self) -> Vec<&Tab> {
        let mut v: Vec<&Tab> = self.tabs.values().collect();
        v.sort_by(|a, b| a.order.cmp(&b.order).then(a.id.cmp(&b.id)));
        v
    }

    /// Stable content hash (blake3 over canonical JSON).
    pub fn content_hash(&self) -> String {
        let json = serde_json::to_vec(self).expect("document serialises");
        blake3::hash(&json).to_hex().to_string()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Tab {
    pub id: TabId,
    pub name: String,
    pub order: String,
    pub kind: TabKind,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TabKind {
    PartStudio(PartStudio),
    Scad(ScadFile),
    Assembly(DataTab),
    Drawing(DataTab),
    Bom(DataTab),
    /// CAM (Manufacture): setups, tools, operations and posts as collections.
    Cam(DataTab),
    /// Physics Simulation (MuJoCo): scenes, actuators, sensors and runs as collections.
    Sim(DataTab),
    /// Free-space ideation Canvas: strokes, shapes, annotations, dimensions, images and CAD links.
    Canvas(DataTab),
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct PartStudio {
    /// Variable name → expression source, e.g. `"bolt_d" → "4 mm"`.
    pub variables: BTreeMap<String, String>,
    /// Configurations: name → variable overrides (e.g. `"M5" → {"bolt_d": "5 mm"}`).
    /// The base variables are the "Default" configuration.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub configurations: BTreeMap<String, BTreeMap<String, String>>,
    pub features: BTreeMap<FeatureId, Feature>,
    /// Named maps of JSON objects. `"parts"` holds per-body name, material,
    /// density and colour so Properties can persist them with `Op::SetEntry`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub collections: BTreeMap<String, BTreeMap<String, serde_json::Value>>,
}

impl PartStudio {
    /// Variables with a configuration's overrides applied (`None` = Default).
    pub fn variables_for(&self, configuration: Option<&str>) -> BTreeMap<String, String> {
        let mut v = self.variables.clone();
        if let Some(over) = configuration.and_then(|c| self.configurations.get(c)) {
            // The empty-name entry only marks that the configuration exists;
            // `@feature.param` entries override features (configs.rs).
            for (k, e) in over
                .iter()
                .filter(|(k, _)| !k.is_empty() && !k.starts_with('@'))
            {
                v.insert(k.clone(), e.clone());
            }
        }
        v
    }

    pub fn ordered_features(&self) -> Vec<&Feature> {
        let mut v: Vec<&Feature> = self.features.values().collect();
        v.sort_by(|a, b| a.order.cmp(&b.order).then(a.id.cmp(&b.id)));
        v
    }
}

/// Entity collections for assembly, drawing, BOM, CAM, Simulation and Component tabs:
/// `collection → id → JSON`. Editing whole entities with `Op::SetEntry` gives
/// per-entity last-writer-wins merges and per-user undo, like features.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct DataTab {
    #[serde(default)]
    pub collections: BTreeMap<String, BTreeMap<String, serde_json::Value>>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct ScadFile {
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Feature {
    pub id: FeatureId,
    pub name: String,
    pub order: String,
    /// Feature type key: `sketch`, `extrude`, `fillet`, `scad`, ...
    pub kind: String,
    #[serde(default)]
    pub params: BTreeMap<String, ParamValue>,
    #[serde(default)]
    pub suppressed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", content = "v", rename_all = "snake_case")]
pub enum ParamValue {
    /// An expression evaluated with units, e.g. `"2 * bolt_d"`.
    Expr(String),
    Bool(bool),
    Text(String),
    /// One option of a closed set (end condition, operation type, ...).
    Choice(String),
    /// Persistent topology references (faces, edges, vertices).
    Refs(Vec<String>),
    /// Structured data owned by the feature (e.g. sketch geometry).
    Json(serde_json::Value),
}
