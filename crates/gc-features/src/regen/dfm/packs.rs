//! R7-I: the DFM rule packs. One versioned JSON file per process, compiled
//! in, each rule with a `source` that names where its number comes from
//! (`typical` where no published guideline was checked). A document keeps
//! only its overrides; an organisation's shop profile would be one more
//! layer in [`Resolved::new`] (the seam: `shop` overrides before the document's).

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::OnceLock;

const PACKS: [(&str, &str); 6] = [
    (
        "injection_molding",
        include_str!("packs/injection_molding.json"),
    ),
    ("cnc_milling", include_str!("packs/cnc_milling.json")),
    ("fdm", include_str!("packs/fdm.json")),
    ("sla", include_str!("packs/sla.json")),
    ("sls", include_str!("packs/sls.json")),
    ("sheet_metal", include_str!("packs/sheet_metal.json")),
];
const SOURCES: &str = include_str!("packs/sources.json");

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct Rule {
    #[serde(default)]
    pub value: Option<f64>,
    #[serde(default)]
    pub per_material: bool,
    pub unit: String,
    pub severity: String,
    pub label: String,
    pub source: String,
    #[serde(default)]
    pub guideline: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Pack {
    pub id: String,
    pub version: u32,
    pub label: String,
    pub default_material: String,
    #[serde(default)]
    pub material_aliases: BTreeMap<String, String>,
    pub materials: BTreeMap<String, BTreeMap<String, f64>>,
    pub rules: BTreeMap<String, Rule>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Source {
    pub publisher: String,
    pub title: String,
    pub url: String,
    pub says: String,
    pub checked: String,
}

/// Every process, in the order the panel lists them.
pub const PROCESSES: [&str; 6] = [
    "injection_molding",
    "cnc_milling",
    "fdm",
    "sla",
    "sls",
    "sheet_metal",
];

pub fn packs() -> &'static BTreeMap<String, Pack> {
    static P: OnceLock<BTreeMap<String, Pack>> = OnceLock::new();
    P.get_or_init(|| {
        PACKS
            .iter()
            .map(|(id, text)| {
                let p: Pack =
                    serde_json::from_str(text).unwrap_or_else(|e| panic!("rule pack {id}: {e}"));
                (id.to_string(), p)
            })
            .collect()
    })
}

pub fn sources() -> &'static BTreeMap<String, Source> {
    static S: OnceLock<BTreeMap<String, Source>> = OnceLock::new();
    S.get_or_init(|| serde_json::from_str(SOURCES).expect("sources.json"))
}

pub fn pack(process: &str) -> Option<&'static Pack> {
    packs().get(process)
}

/// A source as an issue carries it: who says it, where to check, and
/// whether it is only typical.
pub fn source_json(id: &str) -> Value {
    match sources().get(id) {
        Some(s) => json!({
            "id": id, "publisher": s.publisher, "title": s.title, "url": s.url, "says": s.says,
            "typical": id == "typical", "checked": s.checked,
        }),
        None => json!({ "id": id, "typical": true }),
    }
}

impl Pack {
    /// The pack's material key for a part's material name (case-insensitive), else the default.
    pub fn material_key(&self, material: Option<&str>) -> String {
        let Some(m) = material.map(str::trim).filter(|m| !m.is_empty()) else {
            return self.default_material.clone();
        };
        if let Some(k) = self.materials.keys().find(|k| k.eq_ignore_ascii_case(m)) {
            return k.clone();
        }
        self.material_aliases
            .get(&m.to_lowercase())
            .cloned()
            .unwrap_or_else(|| self.default_material.clone())
    }
}

/// A pack's rules with the document's overrides, for one material.
#[derive(Debug, Clone)]
pub struct Resolved {
    pub pack: &'static Pack,
    pub material: String,
    pub values: BTreeMap<String, f64>,
    /// Rules the document overrides (their source becomes the document).
    pub overridden: Vec<String>,
}

impl Resolved {
    /// `overrides` keys are `<process>.<rule>` (every material) or
    /// `<process>.<rule>.<material>`.
    pub fn new(
        pack: &'static Pack,
        material: Option<&str>,
        overrides: &BTreeMap<String, f64>,
    ) -> Resolved {
        let mat = pack.material_key(material);
        let mut values = BTreeMap::new();
        for (k, r) in &pack.rules {
            let v = if r.per_material {
                pack.materials.get(&mat).and_then(|m| m.get(k)).copied()
            } else {
                r.value
            };
            if let Some(v) = v {
                values.insert(k.clone(), v);
            }
        }
        let mut overridden = Vec::new();
        for key in [String::new(), format!(".{mat}")] {
            for rule in pack.rules.keys() {
                if let Some(v) = overrides.get(&format!("{}.{rule}{key}", pack.id)) {
                    values.insert(rule.clone(), *v);
                    if !overridden.contains(rule) {
                        overridden.push(rule.clone());
                    }
                }
            }
        }
        Resolved {
            pack,
            material: mat,
            values,
            overridden,
        }
    }

    pub fn get(&self, rule: &str) -> Option<f64> {
        self.values.get(rule).copied()
    }

    pub fn rule(&self, rule: &str) -> &'static Rule {
        self.pack
            .rules
            .get(rule)
            .unwrap_or_else(|| panic!("rule {}.{rule} is not in the pack", self.pack.id))
    }

    pub fn severity(&self, rule: &str) -> &'static str {
        match self.rule(rule).severity.as_str() {
            "error" => "error",
            "info" => "info",
            _ => "warning",
        }
    }

    /// The source an issue cites: the document when it overrides the rule.
    pub fn source(&self, rule: &str) -> Value {
        if self.overridden.iter().any(|r| r == rule) {
            return json!({ "id": "document", "publisher": "This document", "title": "Rule override in the document's DFM profile", "url": "", "says": format!("{} set to {} {}", self.rule(rule).label, self.get(rule).unwrap_or_default(), self.rule(rule).unit), "typical": false, "checked": "" });
        }
        source_json(&self.rule(rule).source)
    }
}

/// Every pack with its limits and sources, as `list_dfm_checks` returns them.
pub fn packs_json() -> Value {
    let list: Vec<Value> = PROCESSES
        .iter()
        .filter_map(|p| pack(p))
        .map(|p| {
            let rules: Vec<Value> = p
                .rules
                .iter()
                .map(|(k, r)| {
                    let mut j = json!({ "id": k, "label": r.label, "unit": r.unit, "severity": r.severity, "guideline": r.guideline, "source": source_json(&r.source) });
                    if r.per_material {
                        j["by_material"] = json!(p.materials.iter().filter_map(|(m, v)| v.get(k).map(|x| (m.clone(), *x))).collect::<BTreeMap<_, _>>());
                    } else {
                        j["value"] = json!(r.value);
                    }
                    j
                })
                .collect();
            json!({ "id": format!("{}@{}", p.id, p.version), "process": p.id, "version": p.version, "label": p.label, "default_material": p.default_material, "materials": p.materials.keys().collect::<Vec<_>>(), "rules": rules })
        })
        .collect();
    json!(list)
}
