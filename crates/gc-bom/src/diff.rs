//! Differences between two BOMs, matched by line path (key path in the
//! structured view, item key otherwise).

use crate::{Bom, BomLine, PropValue};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DiffLine {
    pub path: String,
    pub key: String,
    pub item: String,
    pub name: String,
    pub quantity: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuantityChange {
    pub path: String,
    pub key: String,
    pub item: String,
    pub name: String,
    pub old: f64,
    pub new: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PropertyChange {
    pub path: String,
    pub key: String,
    pub item: String,
    pub property: String,
    pub old: Option<PropValue>,
    pub new: Option<PropValue>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct BomDiff {
    pub added: Vec<DiffLine>,
    pub removed: Vec<DiffLine>,
    pub quantity_changed: Vec<QuantityChange>,
    pub property_changed: Vec<PropertyChange>,
}

impl BomDiff {
    pub fn is_empty(&self) -> bool {
        self.added.is_empty()
            && self.removed.is_empty()
            && self.quantity_changed.is_empty()
            && self.property_changed.is_empty()
    }
}

fn name(l: &BomLine) -> String {
    l.properties
        .get("name")
        .map(PropValue::display)
        .unwrap_or_else(|| l.key.clone())
}

fn line(l: &BomLine) -> DiffLine {
    DiffLine {
        path: l.path.clone(),
        key: l.key.clone(),
        item: l.item.clone(),
        name: name(l),
        quantity: l.quantity,
    }
}

/// What changed from `old` to `new` (lines in `new`'s order; removals in `old`'s).
pub fn diff(old: &Bom, new: &Bom) -> BomDiff {
    let olds: HashMap<&str, &BomLine> = old.lines.iter().map(|l| (l.path.as_str(), l)).collect();
    let news: HashMap<&str, &BomLine> = new.lines.iter().map(|l| (l.path.as_str(), l)).collect();
    let mut d = BomDiff::default();
    for n in &new.lines {
        let Some(o) = olds.get(n.path.as_str()) else {
            d.added.push(line(n));
            continue;
        };
        if (o.quantity - n.quantity).abs() > 1e-9 {
            d.quantity_changed.push(QuantityChange {
                path: n.path.clone(),
                key: n.key.clone(),
                item: n.item.clone(),
                name: name(n),
                old: o.quantity,
                new: n.quantity,
            });
        }
        let keys: BTreeSet<&String> = o.properties.keys().chain(n.properties.keys()).collect();
        for k in keys {
            let (a, b) = (o.properties.get(k), n.properties.get(k));
            if a != b {
                d.property_changed.push(PropertyChange {
                    path: n.path.clone(),
                    key: n.key.clone(),
                    item: n.item.clone(),
                    property: k.clone(),
                    old: a.cloned(),
                    new: b.cloned(),
                });
            }
        }
    }
    for o in &old.lines {
        if !news.contains_key(o.path.as_str()) {
            d.removed.push(line(o));
        }
    }
    d
}
