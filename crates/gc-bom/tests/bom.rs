use gc_bom::*;
use std::collections::BTreeMap;

fn props(pairs: &[(&str, PropValue)]) -> Properties {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string(), v.clone()))
        .collect()
}

fn t(s: &str) -> PropValue {
    PropValue::Text(s.into())
}
fn n(v: f64) -> PropValue {
    PropValue::Number(v)
}

fn part(source: &str) -> ItemRef {
    ItemRef {
        kind: ItemKind::Part,
        source: source.into(),
        configuration: None,
    }
}

fn inst(id: &str, item: ItemRef) -> BomInstance {
    BomInstance::new(id, item)
}

fn bolt() -> ItemRef {
    ItemRef {
        kind: ItemKind::Part,
        source: "bolt".into(),
        configuration: Some("M6x20".into()),
    }
}

fn asm(source: &str) -> ItemRef {
    ItemRef {
        kind: ItemKind::Assembly,
        source: source.into(),
        configuration: None,
    }
}

/// cart → frame, 2× wheel_assy, 4× bolt
/// wheel_assy → wheel, axle_assy, 2× bolt
/// axle_assy → axle, bolt (qty 2), suppressed washer, grease (excluded)
fn cart() -> BomInput {
    let mut assemblies = BTreeMap::new();
    assemblies.insert(
        "cart".into(),
        AssemblyDef {
            properties: props(&[("name", t("Cart")), ("part_number", t("A-1"))]),
            instances: vec![
                inst("i1", part("frame")),
                inst("i2", asm("wheel_assy")),
                inst("i3", asm("wheel_assy")),
                inst("b1", bolt()),
                inst("b2", bolt()),
                inst("b3", bolt()),
                inst("b4", bolt()),
            ],
        },
    );
    assemblies.insert(
        "wheel_assy".into(),
        AssemblyDef {
            properties: props(&[("name", t("Wheel assembly")), ("part_number", t("A-2"))]),
            instances: vec![
                inst("w", part("wheel")),
                inst("ax", asm("axle_assy")),
                inst("b1", bolt()),
                inst("b2", bolt()),
            ],
        },
    );
    let mut washer = inst("wa", part("washer"));
    washer.suppressed = true;
    let mut grease = inst("gr", part("grease"));
    grease.exclude_from_bom = true;
    let mut bolts = inst("b", bolt());
    bolts.quantity = 2.0;
    assemblies.insert(
        "axle_assy".into(),
        AssemblyDef {
            properties: props(&[("name", t("Axle assembly")), ("part_number", t("A-3"))]),
            instances: vec![inst("a", part("axle")), bolts, washer, grease],
        },
    );
    let mut parts = BTreeMap::new();
    parts.insert(
        "frame".into(),
        props(&[
            ("name", t("Frame")),
            ("part_number", t("P-100")),
            ("material", t("Steel")),
            ("mass", n(2.5)),
            ("cost", n(40.0)),
        ]),
    );
    parts.insert(
        "wheel".into(),
        props(&[
            ("name", t("Wheel")),
            ("part_number", t("P-200")),
            ("mass", n(0.8)),
            ("cost", n(12.0)),
            ("vendor", t("Wheels Inc")),
        ]),
    );
    parts.insert(
        "axle".into(),
        props(&[
            ("name", t("Axle")),
            ("part_number", t("P-300")),
            ("mass", n(0.5)),
            ("cost", n(5.0)),
        ]),
    );
    // Base properties + a configuration-specific override.
    parts.insert(
        "bolt".into(),
        props(&[
            ("name", t("Bolt")),
            ("purchased", PropValue::Bool(true)),
            ("mass", n(0.01)),
            ("cost", n(0.15)),
        ]),
    );
    parts.insert(
        "bolt@M6x20".into(),
        props(&[("part_number", t("ISO4017-M6x20"))]),
    );
    parts.insert("grease".into(), props(&[("name", t("Grease"))]));
    BomInput {
        root: "cart".into(),
        assemblies,
        parts,
    }
}

fn opts(view: BomView) -> BomOptions {
    BomOptions {
        view,
        ..Default::default()
    }
}

fn summary(b: &Bom) -> Vec<(String, String, usize, f64)> {
    b.lines
        .iter()
        .map(|l| (l.item.clone(), l.key.clone(), l.level, l.quantity))
        .collect()
}

fn s(item: &str, key: &str, level: usize, q: f64) -> (String, String, usize, f64) {
    (item.into(), key.into(), level, q)
}

#[test]
fn structured_view() {
    let b = generate_from_input(&cart(), &opts(BomView::Structured)).unwrap();
    assert_eq!(
        summary(&b),
        vec![
            s("1", "frame", 0, 1.0),
            s("2", "wheel_assy", 0, 2.0),
            s("2.1", "wheel", 1, 1.0),
            s("2.2", "axle_assy", 1, 1.0),
            s("2.2.1", "axle", 2, 1.0),
            s("2.2.2", "bolt@M6x20", 2, 2.0),
            s("2.3", "bolt@M6x20", 1, 2.0),
            s("3", "bolt@M6x20", 0, 4.0),
        ]
    );
    let totals: Vec<f64> = b.lines.iter().map(|l| l.total_quantity).collect();
    assert_eq!(totals, vec![1.0, 2.0, 2.0, 2.0, 2.0, 4.0, 4.0, 4.0]);
    // Paths are unique; configuration properties override the base.
    assert_eq!(b.lines[5].path, "wheel_assy/axle_assy/bolt@M6x20");
    assert_eq!(b.lines[7].properties["part_number"], t("ISO4017-M6x20"));
    assert!(b.lines[7].purchased);
    // Sub-assembly mass rolls up: wheel 0.8 + axle_assy (0.5 + 2·0.01) + 2·0.01.
    let m = b.lines[1].properties["mass"].as_f64().unwrap();
    assert!((m - 1.34).abs() < 1e-12, "{m}");
    // Suppressed washer is absent; excluded grease is reported.
    assert!(b
        .lines
        .iter()
        .all(|l| l.key != "washer" && l.key != "grease"));
    assert_eq!(b.excluded.len(), 1);
    assert_eq!(b.excluded[0].key, "grease");
    assert_eq!(b.excluded[0].quantity, 2.0);
    // Totals: quantity-weighted cost and mass over leaves.
    assert!((b.totals["cost"] - 75.8).abs() < 1e-9, "{:?}", b.totals);
    assert!((b.totals["mass"] - 5.22).abs() < 1e-9, "{:?}", b.totals);
}

#[test]
fn flattened_parts_only_top_level() {
    let input = cart();
    let f = generate_from_input(&input, &opts(BomView::Flattened)).unwrap();
    let keys: Vec<(&str, f64)> = f
        .lines
        .iter()
        .map(|l| (l.key.as_str(), l.quantity))
        .collect();
    assert_eq!(
        keys,
        vec![
            ("frame", 1.0),
            ("wheel_assy", 2.0),
            ("wheel", 2.0),
            ("axle_assy", 2.0),
            ("axle", 2.0),
            ("bolt@M6x20", 12.0),
        ]
    );
    let items: Vec<&str> = f.lines.iter().map(|l| l.item.as_str()).collect();
    assert_eq!(items, vec!["1", "2", "3", "4", "5", "6"]);
    assert!((f.totals["cost"] - 75.8).abs() < 1e-9);

    let p = generate_from_input(&input, &opts(BomView::PartsOnly)).unwrap();
    let keys: Vec<(&str, f64)> = p
        .lines
        .iter()
        .map(|l| (l.key.as_str(), l.quantity))
        .collect();
    assert_eq!(
        keys,
        vec![
            ("frame", 1.0),
            ("wheel", 2.0),
            ("axle", 2.0),
            ("bolt@M6x20", 12.0)
        ]
    );
    assert!((p.totals["mass"] - 5.22).abs() < 1e-9);

    let top = generate_from_input(&input, &opts(BomView::TopLevel)).unwrap();
    let keys: Vec<(&str, f64)> = top
        .lines
        .iter()
        .map(|l| (l.key.as_str(), l.quantity))
        .collect();
    assert_eq!(
        keys,
        vec![("frame", 1.0), ("wheel_assy", 2.0), ("bolt@M6x20", 4.0)]
    );
    // Same totals in every view thanks to roll-ups.
    assert!((top.totals["cost"] - 75.8).abs() < 1e-9, "{:?}", top.totals);
}

#[test]
fn purchased_and_manufactured_filters() {
    let input = cart();
    let mut o = opts(BomView::PartsOnly);
    o.filter = PurchaseFilter::Purchased;
    let b = generate_from_input(&input, &o).unwrap();
    assert_eq!(summary(&b), vec![s("4", "bolt@M6x20", 0, 12.0)]);

    let mut o = opts(BomView::Structured);
    o.filter = PurchaseFilter::Manufactured;
    let b = generate_from_input(&input, &o).unwrap();
    assert!(b.lines.iter().all(|l| !l.purchased));
    assert_eq!(b.lines.len(), 5); // frame, wheel_assy, wheel, axle_assy, axle
                                  // Item numbers are those of the unfiltered BOM.
    assert_eq!(b.lines[4].item, "2.2.1");

    let mut o = opts(BomView::Structured);
    o.filter = PurchaseFilter::Purchased;
    let b = generate_from_input(&input, &o).unwrap();
    // Assemblies stay as the path to purchased parts.
    assert_eq!(
        summary(&b),
        vec![
            s("2", "wheel_assy", 0, 2.0),
            s("2.2", "axle_assy", 1, 1.0),
            s("2.2.2", "bolt@M6x20", 2, 2.0),
            s("2.3", "bolt@M6x20", 1, 2.0),
            s("3", "bolt@M6x20", 0, 4.0),
        ]
    );
}

#[test]
fn stable_item_numbers_after_adding_a_part() {
    let mut input = cart();
    let first = generate_from_input(&input, &opts(BomView::Flattened)).unwrap();
    let first_struct = generate_from_input(&input, &opts(BomView::Structured)).unwrap();

    // Insert a caster at the *front* of the root and into the wheel assembly.
    input
        .assemblies
        .get_mut("cart")
        .unwrap()
        .instances
        .insert(0, inst("c", part("caster")));
    input
        .assemblies
        .get_mut("wheel_assy")
        .unwrap()
        .instances
        .insert(0, inst("c", part("caster")));
    input
        .parts
        .insert("caster".into(), props(&[("name", t("Caster"))]));

    let mut o = opts(BomView::Flattened);
    o.item_numbers = first.item_numbers.clone();
    let second = generate_from_input(&input, &o).unwrap();
    let item = |b: &Bom, k: &str| {
        b.lines
            .iter()
            .find(|l| l.key == k)
            .map(|l| l.item.clone())
            .unwrap()
    };
    for l in &first.lines {
        assert_eq!(item(&second, &l.key), l.item, "{}", l.key);
    }
    assert_eq!(item(&second, "caster"), "7");
    assert_eq!(second.lines[0].key, "caster"); // order follows the tree
    assert_eq!(second.item_numbers.len(), 7);

    let mut o = opts(BomView::Structured);
    o.item_numbers = first_struct.item_numbers.clone();
    let s2 = generate_from_input(&input, &o).unwrap();
    for l in &first_struct.lines {
        let now = s2.lines.iter().find(|x| x.path == l.path).unwrap();
        assert_eq!(now.item, l.item, "{}", l.path);
    }
    let caster: Vec<&str> = s2
        .lines
        .iter()
        .filter(|l| l.key == "caster")
        .map(|l| l.item.as_str())
        .collect();
    assert_eq!(caster, vec!["4", "2.4"]);
}

#[test]
fn formula_columns_and_totals() {
    let mut o = opts(BomView::PartsOnly);
    o.columns = vec![
        Column::prop("item"),
        Column::prop("name"),
        Column::prop("qty"),
        Column::prop("cost"),
        Column::computed("ext_cost", "Extended cost", "qty * cost"),
        Column::computed("ext_mass", "Extended mass", "round(qty * mass, 2)"),
        Column::computed("with_tax", "Incl. tax", "round(ext_cost * 1.2, 2)"),
        Column::prop("vendor"),
    ];
    let b = generate_from_input(&cart(), &o).unwrap();
    let bolt = b.lines.iter().find(|l| l.key == "bolt@M6x20").unwrap();
    assert_eq!(bolt.cells[4], Some(n(12.0 * 0.15)));
    assert_eq!(bolt.cells[5], Some(n(0.12)));
    assert_eq!(bolt.cells[6], Some(n(2.16)));
    assert_eq!(bolt.cells[7], None);
    assert!((b.totals["ext_cost"] - 75.8).abs() < 1e-9);
    assert!((b.totals["ext_mass"] - 5.22).abs() < 1e-9);
    assert!((b.totals["qty"] - 17.0).abs() < 1e-9);
    assert!(!b.totals.contains_key("vendor") && !b.totals.contains_key("item"));
    assert!(b.columns[4].numeric && !b.columns[7].numeric);
    assert_eq!(b.columns[4].label, "Extended cost");
    assert_eq!(b.columns[1].label, "Name");

    // Formula errors are reported with the column.
    let mut bad = opts(BomView::PartsOnly);
    bad.columns = vec![Column::computed("x", "X", "qty * (cost")];
    match generate_from_input(&cart(), &bad) {
        Err(BomError::Formula { column, .. }) => assert_eq!(column, "x"),
        other => panic!("{other:?}"),
    }
}

#[test]
fn overrides_and_exclusions() {
    let mut o = opts(BomView::Structured);
    o.quantity_overrides.insert("frame".into(), 2.0);
    o.exclusions.push(Exclusion {
        key: "wheel".into(),
        reason: "customer supplied".into(),
    });
    let b = generate_from_input(&cart(), &o).unwrap();
    let frame = &b.lines[0];
    assert_eq!(frame.quantity, 2.0);
    assert!(frame.quantity_overridden);
    assert!(b.lines.iter().all(|l| l.key != "wheel"));
    let ex: Vec<(&str, &str, f64)> = b
        .excluded
        .iter()
        .map(|e| (e.key.as_str(), e.reason.as_str(), e.quantity))
        .collect();
    assert!(ex.contains(&("wheel", "customer supplied", 2.0)), "{ex:?}");
    // +40 for the second frame, −24 for the excluded wheels.
    assert!((b.totals["cost"] - (75.8 + 40.0 - 24.0)).abs() < 1e-9);
}

#[test]
fn csv_export_quotes() {
    let mut input = cart();
    input.parts.get_mut("frame").unwrap().insert(
        "description".into(),
        t("Welded, \"heavy\" frame\nwith lugs"),
    );
    let b = generate_from_input(&input, &opts(BomView::Structured)).unwrap();
    let csv = to_csv(&b, &CsvOptions::default());
    let first_line = csv.split("\r\n").next().unwrap();
    assert_eq!(
        first_line,
        "Item,Part number,Name,Description,Qty,Material,Mass (kg),Cost"
    );
    assert!(
        csv.contains("1,P-100,Frame,\"Welded, \"\"heavy\"\" frame\nwith lugs\",1,Steel,2.5,40\r\n"),
        "{csv}"
    );
    assert!(
        csv.contains("2.2.2,ISO4017-M6x20,Bolt,,2,,0.01,0.15\r\n"),
        "{csv}"
    );
    // Totals row: label in the first non-numeric column, sums below numbers.
    let last = csv.trim_end().rsplit("\r\n").next().unwrap();
    assert_eq!(last, "Total,,,,17,,5.22,75.8");
    let with_bom = to_csv(
        &b,
        &CsvOptions {
            utf8_bom: true,
            totals: false,
            indent: true,
        },
    );
    assert!(with_bom.starts_with('\u{feff}'));
    assert!(with_bom.contains(",    Axle,"));
    assert!(!with_bom.contains("Total"));
    assert_eq!(export::csv_field("plain"), "plain");
    assert_eq!(export::csv_field("a,b"), "\"a,b\"");
    assert_eq!(export::csv_field("x\r"), "\"x\r\"");
}

#[test]
fn json_shapes() {
    let input: BomInput = serde_json::from_str(
        r#"{
          "root": "top",
          "assemblies": {
            "top": { "instances": [
              { "id": "1", "source": "p" },
              { "id": "2", "source": "p", "configuration": "long", "quantity": 3 },
              { "id": "3", "kind": "assembly", "source": "sub" }
            ]},
            "sub": { "properties": { "name": "Sub" }, "instances": [ { "source": "p" } ] }
          },
          "parts": {
            "p": { "name": "Pin", "cost": 1.5, "purchased": true, "lead_time": "2w" },
            "p@long": { "name": "Long pin", "cost": 2 }
          }
        }"#,
    )
    .unwrap();
    let o: BomOptions =
        serde_json::from_str(r#"{ "view": "parts_only", "columns": [ {"key":"name"}, {"key":"qty"}, {"key":"lead_time"}, {"key":"total","label":"Total","formula":"qty*cost"} ] }"#)
            .unwrap();
    let b = generate_from_input(&input, &o).unwrap();
    let v = serde_json::to_value(&b).unwrap();
    assert_eq!(v["view"], "parts_only");
    assert_eq!(
        v["lines"][0]["cells"],
        serde_json::json!(["Pin", 2.0, "2w", 3.0])
    );
    assert_eq!(
        v["lines"][1]["cells"],
        serde_json::json!(["Long pin", 3.0, "2w", 6.0])
    );
    assert_eq!(v["totals"]["total"], 9.0);
    assert_eq!(v["item_numbers"]["p@long"], 2);
    let back: Bom = serde_json::from_str(&to_json(&b)).unwrap();
    assert_eq!(back, b);
}

#[test]
fn bom_diff() {
    let old_input = cart();
    let old = generate_from_input(&old_input, &opts(BomView::Structured)).unwrap();
    let mut input = cart();
    // Add a caster, drop the axle, more bolts on the cart, frame got cheaper.
    let root = input.assemblies.get_mut("cart").unwrap();
    root.instances.push(inst("c", part("caster")));
    root.instances.push(inst("b5", bolt()));
    input
        .assemblies
        .get_mut("axle_assy")
        .unwrap()
        .instances
        .retain(|i| i.source != "axle");
    input
        .parts
        .get_mut("frame")
        .unwrap()
        .insert("cost".into(), n(35.0));
    let mut o = opts(BomView::Structured);
    o.item_numbers = old.item_numbers.clone();
    let new = generate_from_input(&input, &o).unwrap();
    let d = diff(&old, &new);
    assert_eq!(
        d.added.iter().map(|l| l.key.as_str()).collect::<Vec<_>>(),
        vec!["caster"]
    );
    assert_eq!(
        d.removed
            .iter()
            .map(|l| l.path.as_str())
            .collect::<Vec<_>>(),
        vec!["wheel_assy/axle_assy/axle"]
    );
    let q: Vec<(&str, f64, f64)> = d
        .quantity_changed
        .iter()
        .map(|c| (c.path.as_str(), c.old, c.new))
        .collect();
    assert_eq!(q, vec![("bolt@M6x20", 4.0, 5.0)]);
    let p: Vec<(&str, &str)> = d
        .property_changed
        .iter()
        .map(|c| (c.path.as_str(), c.property.as_str()))
        .collect();
    // Frame cost changed; rolled-up masses/costs of the sub-assemblies changed too.
    assert!(p.contains(&("frame", "cost")), "{p:?}");
    assert!(p.contains(&("wheel_assy", "mass")), "{p:?}");
    assert!(diff(&new, &new).is_empty());
}

#[cfg(all(feature = "xlsx", not(target_arch = "wasm32")))]
#[test]
fn xlsx_export() {
    let b = generate_from_input(&cart(), &opts(BomView::Structured)).unwrap();
    let bytes = to_xlsx(&b).unwrap();
    assert!(bytes.len() > 1000);
    assert_eq!(&bytes[..2], b"PK");
}

#[test]
fn errors_and_cycles() {
    let mut input = cart();
    input.root = "nope".into();
    assert!(matches!(
        generate_from_input(&input, &BomOptions::default()),
        Err(BomError::UnknownRoot(_))
    ));
    let mut input = cart();
    input
        .assemblies
        .get_mut("axle_assy")
        .unwrap()
        .instances
        .push(inst("loop", asm("wheel_assy")));
    input
        .assemblies
        .get_mut("cart")
        .unwrap()
        .instances
        .push(inst("ghost", asm("missing")));
    let b = generate_from_input(&input, &BomOptions::default()).unwrap();
    assert!(
        b.warnings.iter().any(|w| w.contains("cycle")),
        "{:?}",
        b.warnings
    );
    assert!(b.warnings.iter().any(|w| w.contains("missing")));
}

/// The input the app's bomRequest builds for sub-assemblies (bomRows.ts): a
/// root with two uses of one sub-assembly key and a part of its own.
fn robot_with_legs() -> BomInput {
    serde_json::from_str(
        r#"{
          "root": "root",
          "assemblies": {
            "root": { "properties": { "name": "Robot" }, "instances": [
              { "source": "asm:leg", "kind": "assembly", "suppressed": false },
              { "source": "asm:leg", "kind": "assembly", "suppressed": false },
              { "source": "ps1:b1", "suppressed": false } ] },
            "asm:leg": { "properties": { "name": "Leg", "type": "Assembly" }, "instances": [
              { "source": "ps1:b2", "suppressed": false },
              { "source": "ps1:b2", "suppressed": false },
              { "source": "ps1:b1", "suppressed": false } ] }
          },
          "parts": { "ps1:b1": { "name": "Bracket", "mass": 0.1 }, "ps1:b2": { "name": "Servo", "mass": 0.05 } }
        }"#,
    )
    .unwrap()
}

#[test]
fn subassembly_rollup_quantities_and_flatten() {
    let input = robot_with_legs();
    let s = generate_from_input(&input, &opts(BomView::Structured)).unwrap();
    let row = |b: &Bom, key: &str, level: usize| {
        b.lines
            .iter()
            .find(|l| l.key == key && l.level == level)
            .map(|l| (l.quantity, l.total_quantity))
    };
    // Per parent: two legs, each holding two servos and a bracket.
    assert_eq!(row(&s, "asm:leg", 0), Some((2.0, 2.0)));
    assert_eq!(row(&s, "ps1:b2", 1), Some((2.0, 4.0)));
    assert_eq!(row(&s, "ps1:b1", 1), Some((1.0, 2.0)));
    assert_eq!(row(&s, "ps1:b1", 0), Some((1.0, 1.0)));
    // Parts only: the legs dissolve and quantities total.
    let f = generate_from_input(&input, &opts(BomView::PartsOnly)).unwrap();
    assert_eq!(row(&f, "ps1:b2", 0), Some((4.0, 4.0)));
    assert_eq!(row(&f, "ps1:b1", 0), Some((3.0, 3.0)));
    assert!(f.lines.iter().all(|l| l.key != "asm:leg"));
    // Mass totals count every part at every depth: 3 × 0.1 + 4 × 0.05.
    assert!((f.totals["mass"] - 0.5).abs() < 1e-9, "{:?}", f.totals);
}

#[test]
fn path_scoped_and_flattened_quantity_overrides() {
    // Structured: override only one parent's occurrence by path without touching siblings.
    let mut s_opts = opts(BomView::Structured);
    s_opts
        .quantity_overrides
        .insert("wheel_assy/bolt@M6x20".into(), 6.0);
    let s = generate_from_input(&cart(), &s_opts).unwrap();
    let wheel_bolt = s
        .lines
        .iter()
        .find(|l| l.path == "wheel_assy/bolt@M6x20")
        .unwrap();
    let axle_bolt = s
        .lines
        .iter()
        .find(|l| l.path == "wheel_assy/axle_assy/bolt@M6x20")
        .unwrap();
    let root_bolt = s.lines.iter().find(|l| l.path == "bolt@M6x20").unwrap();
    assert_eq!(wheel_bolt.quantity, 6.0);
    assert!(wheel_bolt.quantity_overridden);
    assert_eq!(axle_bolt.quantity, 2.0);
    assert!(!axle_bolt.quantity_overridden);
    assert_eq!(root_bolt.quantity, 4.0);
    assert!(!root_bolt.quantity_overridden);

    // Structured: root-level override for a key that also exists nested must not leak into nested.
    let mut r_opts = opts(BomView::Structured);
    r_opts.quantity_overrides.insert("ps1:b1".into(), 5.0);
    let r = generate_from_input(&robot_with_legs(), &r_opts).unwrap();
    let root_b1 = r.lines.iter().find(|l| l.path == "ps1:b1").unwrap();
    let leg_b1 = r.lines.iter().find(|l| l.path == "asm:leg/ps1:b1").unwrap();
    assert_eq!(root_b1.quantity, 5.0);
    assert!(root_b1.quantity_overridden);
    assert_eq!(leg_b1.quantity, 1.0);
    assert!(!leg_b1.quantity_overridden);

    // PartsOnly / Flattened: bare-key override sets aggregated total instead of multiplying into every parent.
    for view in [BomView::PartsOnly, BomView::Flattened] {
        let mut f_opts = opts(view);
        f_opts.quantity_overrides.insert("bolt@M6x20".into(), 10.0);
        let f = generate_from_input(&cart(), &f_opts).unwrap();
        let bolt = f.lines.iter().find(|l| l.key == "bolt@M6x20").unwrap();
        assert_eq!(bolt.quantity, 10.0, "{view:?}");
        assert_eq!(bolt.total_quantity, 10.0, "{view:?}");
        assert!(bolt.quantity_overridden, "{view:?}");
    }
}

#[test]
fn top_level_numbers_before_purchase_filter() {
    // Root of cart() has frame (1, mfg), wheel_assy (2, mfg), bolt@M6x20 (3, purchased).
    let all = generate_from_input(&cart(), &opts(BomView::TopLevel)).unwrap();
    let bolt_all = all.lines.iter().find(|l| l.key == "bolt@M6x20").unwrap();
    assert_eq!(bolt_all.item, "3");

    let mut filt = opts(BomView::TopLevel);
    filt.filter = PurchaseFilter::Purchased;
    let only = generate_from_input(&cart(), &filt).unwrap();
    assert_eq!(only.lines.len(), 1);
    assert_eq!(only.lines[0].key, "bolt@M6x20");
    assert_eq!(only.lines[0].item, "3");
}
