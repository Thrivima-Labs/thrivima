//! Bills of materials from an assembly tree.
//!
//! Input is either the plain-data [`BomInput`] (JSON-friendly) or any
//! [`BomSource`]. [`generate`] expands the tree, merges identical items
//! (same source + configuration) into one line with a quantity, assigns
//! stable item numbers, evaluates columns (properties and formulas) and a
//! totals row. Views: structured (indented), flattened, parts-only and
//! top-level; optional purchased/manufactured filter. See the crate README
//! for the JSON shapes.

pub mod diff;
pub mod export;
pub mod formula;

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

pub use diff::{diff, BomDiff};
#[cfg(all(feature = "xlsx", not(target_arch = "wasm32")))]
pub use export::to_xlsx;
pub use export::{to_csv, to_json, CsvOptions};

/// A property value: boolean, number or text (plain JSON scalars).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum PropValue {
    Bool(bool),
    Number(f64),
    Text(String),
}

// Hand-written so JSON scalars map directly (a derived untagged enum
// buffers every value, which costs a lot of wasm code).
impl<'de> Deserialize<'de> for PropValue {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl serde::de::Visitor<'_> for V {
            type Value = PropValue;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a boolean, number or string")
            }
            fn visit_bool<E>(self, v: bool) -> Result<PropValue, E> {
                Ok(PropValue::Bool(v))
            }
            fn visit_i64<E>(self, v: i64) -> Result<PropValue, E> {
                Ok(PropValue::Number(v as f64))
            }
            fn visit_u64<E>(self, v: u64) -> Result<PropValue, E> {
                Ok(PropValue::Number(v as f64))
            }
            fn visit_f64<E>(self, v: f64) -> Result<PropValue, E> {
                Ok(PropValue::Number(v))
            }
            fn visit_str<E>(self, v: &str) -> Result<PropValue, E> {
                Ok(PropValue::Text(v.to_string()))
            }
            fn visit_string<E>(self, v: String) -> Result<PropValue, E> {
                Ok(PropValue::Text(v))
            }
        }
        d.deserialize_any(V)
    }
}

impl PropValue {
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            PropValue::Number(v) => Some(*v),
            _ => None,
        }
    }
    pub fn as_bool(&self) -> Option<bool> {
        match self {
            PropValue::Bool(b) => Some(*b),
            PropValue::Text(t) => match t.to_ascii_lowercase().as_str() {
                "true" | "yes" | "1" => Some(true),
                "false" | "no" | "0" | "" => Some(false),
                _ => None,
            },
            PropValue::Number(v) => Some(*v != 0.0),
        }
    }
    /// Human-readable text (CSV / UI).
    pub fn display(&self) -> String {
        match self {
            PropValue::Bool(true) => "Yes".into(),
            PropValue::Bool(false) => "No".into(),
            PropValue::Number(v) => fmt_num(*v),
            PropValue::Text(t) => t.clone(),
        }
    }
}

/// Display formatting: at most 10 decimals (hides float noise such as
/// 75.79999999999998), no trailing zeros, no `-0`.
pub fn fmt_num(v: f64) -> String {
    if !v.is_finite() {
        return String::new();
    }
    let s = format!("{v:.10}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" || s.is_empty() {
        "0".into()
    } else {
        s.to_string()
    }
}

/// Well-known keys: `part_number`, `name`, `description`, `material`,
/// `mass` (kg), `cost`, `vendor`, `finish`, `purchased` (bool); any other
/// key is a custom field.
pub type Properties = BTreeMap<String, PropValue>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ItemKind {
    #[default]
    Part,
    Assembly,
}

/// What an instance refers to: a part (or assembly) source plus configuration.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct ItemRef {
    #[serde(default)]
    pub kind: ItemKind,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub configuration: Option<String>,
}

impl ItemRef {
    /// Identity of a BOM line: identical source + configuration merge.
    pub fn key(&self) -> String {
        match &self.configuration {
            Some(c) if !c.is_empty() => format!("{}@{c}", self.source),
            _ => self.source.clone(),
        }
    }
}

fn one() -> f64 {
    1.0
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BomInstance {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub kind: ItemKind,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub configuration: Option<String>,
    #[serde(default)]
    pub suppressed: bool,
    #[serde(default)]
    pub exclude_from_bom: bool,
    /// Multiplier (e.g. one instance standing for a pattern of n).
    #[serde(default = "one")]
    pub quantity: f64,
}

impl BomInstance {
    pub fn new(id: &str, item: ItemRef) -> Self {
        BomInstance {
            id: id.into(),
            kind: item.kind,
            source: item.source,
            configuration: item.configuration,
            suppressed: false,
            exclude_from_bom: false,
            quantity: 1.0,
        }
    }

    pub fn item(&self) -> ItemRef {
        ItemRef {
            kind: self.kind,
            source: self.source.clone(),
            configuration: self.configuration.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct AssemblyDef {
    /// Properties of the assembly itself (its line in parent BOMs).
    #[serde(default)]
    pub properties: Properties,
    #[serde(default)]
    pub instances: Vec<BomInstance>,
}

/// Plain-data BOM input. Map keys are item keys: `source` or
/// `source@configuration`; configuration-specific entries override the
/// base `source` entry property by property.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct BomInput {
    /// Key of the top assembly in `assemblies`.
    pub root: String,
    #[serde(default)]
    pub assemblies: BTreeMap<String, AssemblyDef>,
    #[serde(default)]
    pub parts: BTreeMap<String, Properties>,
}

/// Abstract assembly tree, so the document model can feed the BOM directly.
pub trait BomSource {
    /// Instances of an assembly (`None` if unknown).
    fn children(&self, assembly: &ItemRef) -> Option<Vec<BomInstance>>;
    /// Properties of a part or assembly in a given configuration.
    fn properties(&self, item: &ItemRef) -> Properties;
}

impl BomSource for BomInput {
    fn children(&self, a: &ItemRef) -> Option<Vec<BomInstance>> {
        self.assemblies
            .get(&a.key())
            .or_else(|| self.assemblies.get(&a.source))
            .map(|d| d.instances.clone())
    }

    fn properties(&self, item: &ItemRef) -> Properties {
        let get = |k: &str| -> Option<&Properties> {
            match item.kind {
                ItemKind::Part => self.parts.get(k),
                ItemKind::Assembly => self.assemblies.get(k).map(|a| &a.properties),
            }
        };
        let mut p = get(&item.source).cloned().unwrap_or_default();
        let key = item.key();
        if key != item.source {
            if let Some(over) = get(&key) {
                p.extend(over.clone());
            }
        }
        p
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BomView {
    /// Indented tree with per-parent quantities and hierarchical item numbers.
    #[default]
    Structured,
    /// Every component at any depth (sub-assemblies included), total quantities.
    Flattened,
    /// Parts only (sub-assemblies dissolved; purchased sub-assemblies stay as items).
    PartsOnly,
    /// Direct children of the root only.
    TopLevel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PurchaseFilter {
    #[default]
    All,
    Purchased,
    Manufactured,
}

/// A column: a property key, a built-in (`item`, `qty`, `total_qty`,
/// `level`, `key`, `kind`) or a computed `formula` (see [`formula`]).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Column {
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub formula: Option<String>,
}

impl Column {
    pub fn prop(key: &str) -> Column {
        Column {
            key: key.into(),
            label: None,
            formula: None,
        }
    }
    pub fn computed(key: &str, label: &str, formula: &str) -> Column {
        Column {
            key: key.into(),
            label: Some(label.into()),
            formula: Some(formula.into()),
        }
    }
}

pub fn default_columns() -> Vec<Column> {
    [
        "item",
        "part_number",
        "name",
        "description",
        "qty",
        "material",
        "mass",
        "cost",
    ]
    .iter()
    .map(|k| Column::prop(k))
    .collect()
}

/// Drop an item (and everything under it) from the BOM, with a reason.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Exclusion {
    pub key: String,
    #[serde(default)]
    pub reason: String,
}

/// Item-number memory: line key → number (root scope), or
/// `"<assembly key> > <child key>"` → number for structured sub-levels.
pub type ItemNumbers = BTreeMap<String, u32>;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BomOptions {
    #[serde(default)]
    pub view: BomView,
    #[serde(default)]
    pub filter: PurchaseFilter,
    #[serde(default = "default_columns")]
    pub columns: Vec<Column>,
    #[serde(default)]
    pub item_numbers: ItemNumbers,
    /// Line key → quantity (per parent occurrence).
    #[serde(default)]
    pub quantity_overrides: BTreeMap<String, f64>,
    #[serde(default)]
    pub exclusions: Vec<Exclusion>,
}

impl Default for BomOptions {
    fn default() -> Self {
        BomOptions {
            view: BomView::Structured,
            filter: PurchaseFilter::All,
            columns: default_columns(),
            item_numbers: ItemNumbers::new(),
            quantity_overrides: BTreeMap::new(),
            exclusions: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ColumnHeader {
    pub key: String,
    pub label: String,
    /// All non-empty cells are numbers.
    pub numeric: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BomLine {
    /// Identity (source + configuration).
    pub key: String,
    /// Unique within this BOM: key path in the structured view, key otherwise.
    pub path: String,
    /// "3", or hierarchical "1.2.1" in the structured view.
    pub item: String,
    /// 0 = direct child of the root.
    pub level: usize,
    pub kind: ItemKind,
    /// Per parent (structured / top-level) or total (flattened / parts-only).
    pub quantity: f64,
    /// Total quantity in the root assembly.
    pub total_quantity: f64,
    pub purchased: bool,
    /// Not expanded in this view (counts toward totals).
    pub leaf: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub quantity_overridden: bool,
    pub properties: Properties,
    /// One value per column (`null` = empty).
    pub cells: Vec<Option<PropValue>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ExcludedLine {
    pub key: String,
    pub name: String,
    pub reason: String,
    /// Total quantity that was excluded.
    pub quantity: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Bom {
    pub view: BomView,
    pub columns: Vec<ColumnHeader>,
    pub lines: Vec<BomLine>,
    /// Column key → total over leaf lines (numeric columns, not `item`/`level`).
    pub totals: BTreeMap<String, f64>,
    /// Updated item-number memory (pass back in next time).
    pub item_numbers: ItemNumbers,
    pub excluded: Vec<ExcludedLine>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum BomError {
    #[error("unknown root assembly `{0}`")]
    UnknownRoot(String),
    #[error("column `{column}`: {error}")]
    Formula {
        column: String,
        error: formula::FormulaError,
    },
    #[error("xlsx export failed: {0}")]
    Xlsx(String),
}

// ---------------------------------------------------------------- tree

#[derive(Debug, Clone)]
struct Node {
    item: ItemRef,
    key: String,
    qty: f64,
    overridden: bool,
    props: Properties,
    purchased: bool,
    expanded: bool,
    children: Vec<Node>,
}

struct Builder<'a> {
    src: &'a dyn BomSource,
    opts: &'a BomOptions,
    excluded: Vec<ExcludedLine>,
    warnings: Vec<String>,
    excluded_keys: HashMap<&'a str, &'a str>,
    root_keys: HashSet<String>,
}

fn name_of(p: &Properties, key: &str) -> String {
    p.get("name")
        .map(PropValue::display)
        .unwrap_or_else(|| key.to_string())
}

impl Builder<'_> {
    /// Children of `asm`, identical items merged in order of first appearance.
    fn expand(
        &mut self,
        asm: &ItemRef,
        mult: f64,
        path: &str,
        stack: &mut Vec<String>,
    ) -> Option<Vec<Node>> {
        let insts = self.src.children(asm)?;
        let mut out: Vec<Node> = Vec::new();
        let mut index: HashMap<String, usize> = HashMap::new();
        for inst in insts.iter().filter(|i| !i.suppressed) {
            let item = inst.item();
            let key = item.key();
            let reason = if inst.exclude_from_bom {
                Some("excluded from BOM".to_string())
            } else {
                self.excluded_keys.get(key.as_str()).map(|r| r.to_string())
            };
            if let Some(reason) = reason {
                let props = self.src.properties(&item);
                let name = name_of(&props, &key);
                let q = inst.quantity * mult;
                match self
                    .excluded
                    .iter_mut()
                    .find(|e| e.key == key && e.reason == reason)
                {
                    Some(e) => e.quantity += q,
                    None => self.excluded.push(ExcludedLine {
                        key,
                        name,
                        reason,
                        quantity: q,
                    }),
                }
                continue;
            }
            if let Some(&i) = index.get(&key) {
                out[i].qty += inst.quantity;
                continue;
            }
            index.insert(key.clone(), out.len());
            let props = self.src.properties(&item);
            let purchased = props
                .get("purchased")
                .and_then(PropValue::as_bool)
                .unwrap_or(false);
            out.push(Node {
                item: item.clone(),
                key,
                qty: inst.quantity,
                overridden: false,
                props,
                purchased,
                expanded: false,
                children: Vec::new(),
            });
        }
        if path.is_empty() {
            for n in &out {
                self.root_keys.insert(n.key.clone());
            }
        }
        let is_flat = matches!(self.opts.view, BomView::Flattened | BomView::PartsOnly);
        for n in &mut out {
            let node_path = if path.is_empty() {
                n.key.clone()
            } else {
                format!("{path}/{}", n.key)
            };
            // In flat views, bare-key overrides apply post-aggregation so they set
            // the aggregated total instead of multiplying into every parent.
            // In tree views, prefer exact path overrides; fall back to bare key
            // only when that key is not itself a root-level path.
            let override_qty = if is_flat {
                (!path.is_empty())
                    .then(|| self.opts.quantity_overrides.get(&node_path).copied())
                    .flatten()
            } else {
                self.opts
                    .quantity_overrides
                    .get(&node_path)
                    .copied()
                    .or_else(|| {
                        (!path.is_empty() && !self.root_keys.contains(&n.key))
                            .then(|| self.opts.quantity_overrides.get(&n.key).copied())
                            .flatten()
                    })
            };
            if let Some(q) = override_qty {
                n.qty = q;
                n.overridden = true;
            }
            if n.item.kind == ItemKind::Assembly && !n.purchased {
                if stack.contains(&n.key) {
                    self.warnings
                        .push(format!("cycle: `{}` contains itself", n.key));
                    continue;
                }
                stack.push(n.key.clone());
                match self.expand(&n.item.clone(), mult * n.qty, &node_path, stack) {
                    Some(c) => {
                        n.children = c;
                        n.expanded = true;
                    }
                    None => self
                        .warnings
                        .push(format!("unknown sub-assembly `{}`", n.key)),
                }
                stack.pop();
                roll_up(n);
            }
        }
        Some(out)
    }
}

/// Assemblies without their own mass/cost get the sum over children.
fn roll_up(n: &mut Node) {
    for k in ["mass", "cost"] {
        if n.props.contains_key(k) {
            continue;
        }
        let mut sum = 0.0;
        let mut any = false;
        for c in &n.children {
            if let Some(v) = c.props.get(k).and_then(PropValue::as_f64) {
                sum += c.qty * v;
                any = true;
            }
        }
        if any {
            n.props.insert(k.into(), PropValue::Number(sum));
        }
    }
}

// ---------------------------------------------------------------- numbering

struct Numbering {
    map: ItemNumbers,
    max: HashMap<String, u32>,
}

const SCOPE_SEP: &str = " > ";

impl Numbering {
    fn new(map: ItemNumbers) -> Self {
        let mut max: HashMap<String, u32> = HashMap::new();
        for (k, &v) in &map {
            let scope = k.split_once(SCOPE_SEP).map(|s| s.0).unwrap_or("");
            let m = max.entry(scope.to_string()).or_insert(0);
            *m = (*m).max(v);
        }
        Numbering { map, max }
    }

    /// Existing number for (scope, key), or the next free one in the scope.
    fn get(&mut self, scope: &str, key: &str) -> u32 {
        let k = if scope.is_empty() {
            key.to_string()
        } else {
            format!("{scope}{SCOPE_SEP}{key}")
        };
        if let Some(&n) = self.map.get(&k) {
            return n;
        }
        let m = self.max.entry(scope.to_string()).or_insert(0);
        *m += 1;
        self.map.insert(k, *m);
        *m
    }
}

// ---------------------------------------------------------------- views

struct Raw {
    node: Node,
    path: String,
    item: String,
    level: usize,
    quantity: f64,
    total: f64,
    leaf: bool,
}

fn matches(filter: PurchaseFilter, purchased: bool) -> bool {
    match filter {
        PurchaseFilter::All => true,
        PurchaseFilter::Purchased => purchased,
        PurchaseFilter::Manufactured => !purchased,
    }
}

#[allow(clippy::too_many_arguments)]
fn structured(
    nodes: &[Node],
    scope: &str,
    prefix: &str,
    path: &str,
    level: usize,
    parent_total: f64,
    filter: PurchaseFilter,
    num: &mut Numbering,
    out: &mut Vec<Raw>,
) {
    for n in nodes {
        let no = num.get(scope, &n.key);
        let item = if prefix.is_empty() {
            no.to_string()
        } else {
            format!("{prefix}.{no}")
        };
        let p = if path.is_empty() {
            n.key.clone()
        } else {
            format!("{path}/{}", n.key)
        };
        let total = parent_total * n.qty;
        let at = out.len();
        out.push(Raw {
            node: n.clone(),
            path: p.clone(),
            item: item.clone(),
            level,
            quantity: n.qty,
            total,
            leaf: !n.expanded,
        });
        if n.expanded {
            let before = out.len();
            structured(
                &n.children,
                &n.key,
                &item,
                &p,
                level + 1,
                total,
                filter,
                num,
                out,
            );
            // Keep an assembly when it or any descendant matches the filter.
            if out.len() == before && !matches(filter, n.purchased) {
                out.truncate(at);
            }
        } else if !matches(filter, n.purchased) {
            out.truncate(at);
        }
    }
}

/// Aggregate by key over the whole tree (pre-order of first appearance).
fn flatten(
    nodes: &[Node],
    parent_total: f64,
    parts_only: bool,
    acc: &mut Vec<(Node, f64, bool)>,
    index: &mut HashMap<String, usize>,
) {
    for n in nodes {
        let total = parent_total * n.qty;
        if !(parts_only && n.expanded) {
            match index.get(&n.key) {
                Some(&i) => {
                    acc[i].1 += total;
                    acc[i].0.overridden |= n.overridden;
                }
                None => {
                    index.insert(n.key.clone(), acc.len());
                    acc.push((n.clone(), total, !n.expanded));
                }
            }
        }
        if n.expanded {
            flatten(&n.children, total, parts_only, acc, index);
        }
    }
}

// ---------------------------------------------------------------- columns

fn default_label(key: &str) -> String {
    match key {
        "item" => "Item".into(),
        "qty" | "quantity" => "Qty".into(),
        "total_qty" => "Total qty".into(),
        "part_number" => "Part number".into(),
        "mass" => "Mass (kg)".into(),
        _ => {
            let s = key.replace('_', " ");
            let mut c = s.chars();
            match c.next() {
                Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
                None => s,
            }
        }
    }
}

struct Compiled {
    key: String,
    formula: Option<formula::Expr>,
}

fn compile_columns(cols: &[Column]) -> Result<Vec<Compiled>, BomError> {
    cols.iter()
        .map(|c| {
            let formula = match &c.formula {
                Some(f) => Some(formula::parse(f).map_err(|error| BomError::Formula {
                    column: c.key.clone(),
                    error,
                })?),
                None => None,
            };
            Ok(Compiled {
                key: c.key.clone(),
                formula,
            })
        })
        .collect()
}

fn builtin(r: &Raw, key: &str, qty: f64) -> Option<PropValue> {
    Some(match key {
        "item" => PropValue::Text(r.item.clone()),
        "qty" | "quantity" => PropValue::Number(qty),
        "total_qty" => PropValue::Number(r.total),
        "level" => PropValue::Number(r.level as f64),
        "key" => PropValue::Text(r.node.key.clone()),
        "kind" => PropValue::Text(
            match r.node.item.kind {
                ItemKind::Part => "part",
                ItemKind::Assembly => "assembly",
            }
            .into(),
        ),
        _ => return None,
    })
}

fn cells(r: &Raw, cols: &[Compiled], qty: f64) -> Vec<Option<PropValue>> {
    let mut out: Vec<Option<PropValue>> = Vec::with_capacity(cols.len());
    for c in cols {
        let v = match &c.formula {
            Some(f) => {
                let var = |name: &str| -> Option<f64> {
                    if let Some(v) = builtin(r, name, qty) {
                        return v.as_f64();
                    }
                    if let Some(i) = cols.iter().position(|k| k.key == name) {
                        if i < out.len() {
                            return out[i].as_ref().and_then(PropValue::as_f64);
                        }
                    }
                    r.node.props.get(name).and_then(PropValue::as_f64)
                };
                formula::eval(f, &var).map(PropValue::Number)
            }
            None => builtin(r, &c.key, qty).or_else(|| r.node.props.get(&c.key).cloned()),
        };
        out.push(v);
    }
    out
}

// ---------------------------------------------------------------- generate

/// Generate a BOM for `input.root`.
pub fn generate_from_input(input: &BomInput, opts: &BomOptions) -> Result<Bom, BomError> {
    let root = ItemRef {
        kind: ItemKind::Assembly,
        source: input.root.clone(),
        configuration: None,
    };
    generate(input, &root, opts)
}

/// Generate a BOM for assembly `root` of any [`BomSource`].
pub fn generate(src: &dyn BomSource, root: &ItemRef, opts: &BomOptions) -> Result<Bom, BomError> {
    let cols = compile_columns(&opts.columns)?;
    let mut b = Builder {
        src,
        opts,
        excluded: Vec::new(),
        warnings: Vec::new(),
        excluded_keys: opts
            .exclusions
            .iter()
            .map(|e| (e.key.as_str(), e.reason.as_str()))
            .collect(),
        root_keys: HashSet::new(),
    };
    let mut stack = vec![root.key()];
    let tree = b
        .expand(root, 1.0, "", &mut stack)
        .ok_or_else(|| BomError::UnknownRoot(root.key()))?;
    let mut num = Numbering::new(opts.item_numbers.clone());
    let mut raws: Vec<Raw> = Vec::new();
    match opts.view {
        BomView::Structured => {
            structured(&tree, "", "", "", 0, 1.0, opts.filter, &mut num, &mut raws);
        }
        BomView::TopLevel => {
            for n in &tree {
                // Number before filtering so numbers do not depend on the filter.
                let item = num.get("", &n.key).to_string();
                if !matches(opts.filter, n.purchased) {
                    continue;
                }
                raws.push(Raw {
                    node: n.clone(),
                    path: n.key.clone(),
                    item,
                    level: 0,
                    quantity: n.qty,
                    total: n.qty,
                    leaf: true,
                });
            }
        }
        BomView::Flattened | BomView::PartsOnly => {
            let mut acc = Vec::new();
            let mut index = HashMap::new();
            flatten(
                &tree,
                1.0,
                opts.view == BomView::PartsOnly,
                &mut acc,
                &mut index,
            );
            for (mut n, mut total, leaf) in acc {
                if let Some(&q) = opts.quantity_overrides.get(&n.key) {
                    total = q;
                    n.overridden = true;
                }
                // Number before filtering so numbers do not depend on the filter.
                let item = num.get("", &n.key).to_string();
                if !matches(opts.filter, n.purchased) {
                    continue;
                }
                raws.push(Raw {
                    path: n.key.clone(),
                    item,
                    level: 0,
                    quantity: total,
                    total,
                    leaf,
                    node: n,
                });
            }
        }
    }

    let mut lines = Vec::with_capacity(raws.len());
    let mut sums: Vec<f64> = vec![0.0; cols.len()];
    let mut summed = vec![false; cols.len()];
    let mut numeric = vec![true; cols.len()];
    for r in &raws {
        let cs = cells(r, &cols, r.quantity);
        for (i, c) in cs.iter().enumerate() {
            if let Some(v) = c {
                numeric[i] &= matches!(v, PropValue::Number(_));
            }
        }
        if r.leaf {
            // Totals use the total quantity, so per-parent rows add up right.
            // Plain property columns hold per-unit values (cost, mass): weight
            // them by quantity so the totals row reads "total cost/mass".
            for (i, c) in cells(r, &cols, r.total).iter().enumerate() {
                if let Some(v) = c.as_ref().and_then(PropValue::as_f64) {
                    let per_unit =
                        cols[i].formula.is_none() && builtin(r, &cols[i].key, 0.0).is_none();
                    sums[i] += if per_unit { v * r.total } else { v };
                    summed[i] = true;
                }
            }
        }
        lines.push(BomLine {
            key: r.node.key.clone(),
            path: r.path.clone(),
            item: r.item.clone(),
            level: r.level,
            kind: r.node.item.kind,
            quantity: r.quantity,
            total_quantity: r.total,
            purchased: r.node.purchased,
            leaf: r.leaf,
            quantity_overridden: r.node.overridden,
            properties: r.node.props.clone(),
            cells: cs,
        });
    }
    let mut totals = BTreeMap::new();
    let mut headers = Vec::new();
    let mut seen = HashSet::new();
    for (i, c) in opts.columns.iter().enumerate() {
        let is_num = numeric[i] && lines.iter().any(|l| l.cells[i].is_some());
        if is_num && summed[i] && !matches!(c.key.as_str(), "item" | "level") && seen.insert(&c.key)
        {
            totals.insert(c.key.clone(), sums[i]);
        }
        headers.push(ColumnHeader {
            key: c.key.clone(),
            label: c.label.clone().unwrap_or_else(|| default_label(&c.key)),
            numeric: is_num,
        });
    }
    Ok(Bom {
        view: opts.view,
        columns: headers,
        lines,
        totals,
        item_numbers: num.map,
        excluded: b.excluded,
        warnings: b.warnings,
    })
}
