//! Fillets where a cylinder meets a flat face (a boss on a plate, a rod through a wall),
//! checked against the exact ring volume (Pappus), including the tangent case where the
//! ring just reaches the face's edges.
use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::{edge_names, regenerate, Regen};
use serde_json::json;
use std::f64::consts::PI;

fn feature(id: &str, kind: &str, order: &str, params: Vec<(&str, ParamValue)>) -> Feature {
    Feature {
        id: id.into(),
        name: id.into(),
        order: order.into(),
        kind: kind.into(),
        params: params
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
        suppressed: false,
    }
}
fn expr(s: &str) -> ParamValue {
    ParamValue::Expr(s.into())
}
fn refs(v: &[&str]) -> ParamValue {
    ParamValue::Refs(v.iter().map(|s| s.to_string()).collect())
}
fn choice(s: &str) -> ParamValue {
    ParamValue::Choice(s.into())
}

/// An axis-aligned rectangle `l1..l4` from (x0, y0) to (x1, y1).
fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> serde_json::Value {
    json!({
        "points": [
            {"id":"a","x":x0,"y":y0},{"id":"b","x":x1,"y":y0},{"id":"c","x":x1,"y":y1},{"id":"d","x":x0,"y":y1}
        ],
        "entities": [
            {"type":"line","id":"l1","p1":"a","p2":"b"},{"type":"line","id":"l2","p1":"b","p2":"c"},
            {"type":"line","id":"l3","p1":"c","p2":"d"},{"type":"line","id":"l4","p1":"d","p2":"a"}
        ],
        "constraints": []
    })
}
/// A circle `c1` of radius `r` at (x, y).
fn circle(x: f64, y: f64, r: f64) -> serde_json::Value {
    json!({
        "points": [{"id":"k","x":x,"y":y}],
        "entities": [{"type":"circle","id":"c1","center":"k","r":r}],
        "constraints": []
    })
}
fn sketch(id: &str, order: &str, plane: &str, geometry: serde_json::Value) -> Feature {
    feature(
        id,
        "sketch",
        order,
        vec![
            ("plane", refs(&[plane])),
            ("geometry", ParamValue::Json(geometry)),
        ],
    )
}
fn extrude(id: &str, order: &str, region: &str, op: &str, end: &str, depth: &str) -> Feature {
    feature(
        id,
        "extrude",
        order,
        vec![
            ("profiles", refs(&[region])),
            ("operation", choice(op)),
            ("end", choice(end)),
            ("depth", expr(depth)),
        ],
    )
}

fn doc(features: Vec<Feature>) -> Document {
    let mut ps = PartStudio::default();
    for f in features {
        ps.features.insert(f.id.clone(), f);
    }
    let mut d = Document::new("d", "test");
    d.tabs.insert(
        "t".into(),
        Tab {
            id: "t".into(),
            name: "PS".into(),
            order: "V".into(),
            kind: TabKind::PartStudio(ps),
        },
    );
    d
}

fn run(features: &[Feature]) -> Regen {
    regenerate(&doc(features.to_vec()), "t", None).unwrap()
}

fn fillet(edges: &[&str], r: &str) -> Feature {
    feature(
        "fi",
        "fillet",
        "Z",
        vec![("edges", refs(edges)), ("radius", expr(r))],
    )
}

/// Edges of the last body whose name joins a face matching `a` and one matching `b`.
fn joining(rg: &Regen, a: &str, b: &str) -> Vec<String> {
    let body = rg.bodies.last().unwrap();
    edge_names(body)
        .into_iter()
        .filter(|n| n.contains(a) && n.contains(b))
        .collect()
}

fn volume(rg: &Regen) -> f64 {
    rg.bodies.iter().map(|b| b.shape.volume().unwrap()).sum()
}

/// The material a fillet of radius `r` adds in the corner where a rod of radius `rod` meets a flat face
/// (Pappus): the corner's cross-section (1 − π/4)·r², swept round a circle through its centroid,
/// which sits r·(10 − 3π)/(12 − 3π) out from the rod.
fn ring_fillet(rod: f64, r: f64) -> f64 {
    (1.0 - PI / 4.0) * r * r * 2.0 * PI * (rod + r * (10.0 - 3.0 * PI) / (12.0 - 3.0 * PI))
}

fn filleted(base: &[Feature], edges: &[String], r: f64) -> Regen {
    let mut fs = base.to_vec();
    let refs_: Vec<String> = edges.iter().map(|n| format!("edge:{n}")).collect();
    fs.push(fillet(
        &refs_.iter().map(String::as_str).collect::<Vec<_>>(),
        &format!("{r} mm"),
    ));
    run(&fs)
}

#[test]
fn fillets_where_a_cylinder_meets_a_flat_face() {
    let plate = || {
        vec![
            sketch("sk", "A", "plane:top", rect(-20.0, -20.0, 20.0, 20.0)),
            // 30 mm thick, so every fillet ring below stays on the face it blends into (a ring that runs
            // off the face is cut short there, and Pappus no longer gives its volume).
            extrude("ex", "B", "region:sk:l1+l2+l3+l4", "new", "blind", "30 mm"),
        ]
    };
    // A Ø10 boss standing on the plate's top face.
    let mut boss = plate();
    boss.push(sketch("sc", "C", "face:ex.end", circle(0.0, 0.0, 5.0)));
    boss.push(extrude(
        "boss",
        "D",
        "region:sc:c1",
        "add",
        "blind",
        "10 mm",
    ));
    // A Ø8 rod coming out through the plate's side face: the cylinder's seam crosses the junction
    // circle, where OCCT's blend came back with gaps BRepCheck rejected from 1 mm up.
    let mut rod = plate();
    rod.push(sketch("sr", "C", "plane:front", circle(0.0, 15.0, 4.0)));
    let mut ex = extrude("rod", "D", "region:sr:c1", "add", "blind", "30 mm");
    ex.params.insert("flip".into(), ParamValue::Bool(true));
    rod.push(ex);
    for (name, base, a, b, radius, sizes) in [
        (
            "boss",
            boss,
            "boss.side",
            "ex.end",
            5.0,
            vec![0.5, 1.0, 2.0],
        ),
        (
            "rod",
            rod,
            "rod.side",
            "ex.side",
            4.0,
            vec![0.5, 1.0, 2.0, 3.0],
        ),
    ] {
        let rg0 = run(&base);
        let edges = joining(&rg0, a, b);
        assert_eq!(edges.len(), 1, "{name}: one junction edge, got {edges:?}");
        let v0 = volume(&rg0);
        for r in sizes {
            let rg = filleted(&base, &edges, r);
            let s = &rg.status["fi"];
            assert_eq!(s.status, "ok", "{name} r {r}: {:?}", s.message);
            assert_eq!(rg.bodies.len(), 1, "{name} r {r}: still one part");
            let added = volume(&rg) - v0;
            let want = ring_fillet(radius, r);
            assert!(
                (added - want).abs() < 0.03 * want,
                "{name} r {r}: added {added:.3} mm³, want {want:.3}"
            );
            // The blend face is named after the fillet, so later features can pick it.
            let faces = &rg.bodies[0].faces;
            assert!(
                faces.iter().any(|f| f.contains("fi")),
                "{name} r {r}: no face named after the fillet in {faces:?}"
            );
        }
    }
}

#[test]
fn a_fillet_ring_that_just_reaches_the_face_edges_builds() {
    // A Ø8 rod through a 10 mm plate, centred at mid-thickness: a 1 mm fillet ring reaches out
    // 5 mm, exactly to the plate's top and bottom edges. OCCT's blend there failed BRepCheck by
    // a hair ("fillet produced an invalid shape") while 0.99 and 1.01 mm built; the repair
    // (gc-occt op_fillet) keeps it, and the material added is the exact ring.
    let mut rod = vec![
        sketch("sk", "A", "plane:top", rect(-20.0, -20.0, 20.0, 20.0)),
        extrude("ex", "B", "region:sk:l1+l2+l3+l4", "new", "blind", "10 mm"),
    ];
    rod.push(sketch("sr", "C", "plane:front", circle(0.0, 5.0, 4.0)));
    let mut ex = extrude("rod", "D", "region:sr:c1", "add", "blind", "30 mm");
    ex.params.insert("flip".into(), ParamValue::Bool(true));
    rod.push(ex);
    let rg0 = run(&rod);
    let edges = joining(&rg0, "rod.side", "ex.side");
    let v0 = volume(&rg0);
    for r in [0.99, 1.0, 1.01] {
        let rg = filleted(&rod, &edges, r);
        let s = &rg.status["fi"];
        assert_eq!(s.status, "ok", "r {r}: {:?}", s.message);
        let added = volume(&rg) - v0;
        let want = ring_fillet(4.0, r);
        assert!(
            (added - want).abs() < 0.005 * want,
            "r {r}: added {added:.4} mm³, want {want:.4}"
        );
    }
}

#[path = "common/incremental.rs"]
mod incremental;

/// Incremental regeneration equals a full rebuild, and leaves kept states
/// alone, through the fillet whose blend OCCT returns with gaps and ShapeFix
/// repairs (a rod through a plate's side face).
#[test]
fn incremental_matches_full_rebuild_through_a_repaired_fillet() {
    let mut fs = vec![
        sketch("sk", "A", "plane:top", rect(-20.0, -20.0, 20.0, 20.0)),
        extrude("ex", "B", "region:sk:l1+l2+l3+l4", "new", "blind", "30 mm"),
        sketch("sr", "C", "plane:front", circle(0.0, 15.0, 4.0)),
    ];
    let mut ex = extrude("rod", "D", "region:sr:c1", "add", "blind", "30 mm");
    ex.params.insert("flip".into(), ParamValue::Bool(true));
    fs.push(ex);
    let edges = joining(&run(&fs), "rod.side", "ex.side");
    let r: Vec<String> = edges.iter().map(|n| format!("edge:{n}")).collect();
    fs.push(fillet(
        &r.iter().map(String::as_str).collect::<Vec<_>>(),
        "2 mm",
    ));
    fs.push(sketch("sh", "ZB", "plane:top", circle(10.0, 10.0, 3.0)));
    let mut cut = extrude(
        "cut",
        "ZC",
        "region:sh:c1",
        "remove",
        "through_all",
        "10 mm",
    );
    cut.params.insert("flip".into(), ParamValue::Bool(true));
    fs.push(cut);
    let rg = run(&fs);
    assert!(
        rg.status.values().all(|s| s.status == "ok"),
        "{:?}",
        rg.status
    );
    let s = incremental::check(&doc(fs), "t", &[]);
    assert!(s.reused > 0, "{s:?}");
}
