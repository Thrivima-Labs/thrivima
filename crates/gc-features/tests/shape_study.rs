//! Shape study on the generative e2e bracket (pentagon 70 × 70 profile,
//! 40 deep, two Ø5.5 screw holes, a Ø6 load hole; 122,350.66 mm³ =
//! 155.39 g PETG), 50 N down on the load hole, screw holes fixed, SF 2.
//!
//! The study bends the real solid (gc-occt warp, pins exact), analyses each
//! candidate with gc-fea, and the winner is applied as the source's
//! features plus one `deform` feature. Checked on the applied body:
//! pinned faces 0.000 mm, one valid closed shell with no self-intersection,
//! volume = candidate mass / density, and `fea()` (what `POST …/fea` runs)
//! gives the study's safety factor within 2 %.

use gc_core::model::{Document, Feature, ParamValue, PartStudio, Tab, TabKind};
use gc_features::regen::fea::{fea, study_from_setup, FeaRequest};
use gc_features::regen::{regenerate, Regen};
use gc_features::shape_study::{self, Objective, Setup};
use gc_gen::cma::CmaOptions;
use gc_gen::print::PrintRules;
use gc_gen::shape::{self, Limits, Mirror, ShapeObjective, ShapeOptions, Variables};
use gc_gen::trace::Control;
use gc_occt::deform::Pins;
use serde_json::{json, Map, Value};
use std::time::Duration;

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

fn polyline(pts: &[[f64; 2]]) -> Value {
    let points: Vec<Value> = pts
        .iter()
        .enumerate()
        .map(|(i, p)| json!({"id": format!("p{i}"), "x": p[0], "y": p[1]}))
        .collect();
    let entities: Vec<Value> = (0..pts.len()).map(|i| json!({"type": "line", "id": format!("l{i}"), "p1": format!("p{i}"), "p2": format!("p{}", (i + 1) % pts.len())})).collect();
    json!({ "points": points, "entities": entities, "constraints": [] })
}

fn circles(c: &[[f64; 2]], r: f64) -> Value {
    let points: Vec<Value> = c
        .iter()
        .enumerate()
        .map(|(i, p)| json!({"id": format!("k{i}"), "x": p[0], "y": p[1]}))
        .collect();
    let entities: Vec<Value> = (0..c.len())
        .map(
            |i| json!({"type": "circle", "id": format!("c{i}"), "center": format!("k{i}"), "r": r}),
        )
        .collect();
    json!({ "points": points, "entities": entities, "constraints": [] })
}

fn sketch(id: &str, order: &str, plane: &str, g: Value) -> Feature {
    feature(
        id,
        "sketch",
        order,
        vec![
            ("plane", ParamValue::Refs(vec![plane.into()])),
            ("geometry", ParamValue::Json(g)),
        ],
    )
}

fn extrude(
    id: &str,
    order: &str,
    regions: Vec<String>,
    op: &str,
    end: &str,
    depth: &str,
) -> Feature {
    feature(
        id,
        "extrude",
        order,
        vec![
            ("profiles", ParamValue::Refs(regions)),
            ("operation", ParamValue::Choice(op.into())),
            ("end", ParamValue::Choice(end.into())),
            ("depth", ParamValue::Expr(depth.into())),
        ],
    )
}

/// The e2e bracket (apps/web/e2e/lib/genBracket.mjs), as features.
fn bracket_features() -> Vec<Feature> {
    // plane:front: sketch x → X, y → Z, normal −Y: the extrude runs y 0 → −40.
    vec![
        sketch(
            "prof",
            "a",
            "plane:front",
            polyline(&[
                [0.0, 0.0],
                [70.0, 0.0],
                [70.0, 10.0],
                [10.0, 70.0],
                [0.0, 70.0],
            ]),
        ),
        extrude(
            "body",
            "b",
            vec!["region:prof:l0+l1+l2+l3+l4".into()],
            "new",
            "blind",
            "40 mm",
        ),
        sketch(
            "hs",
            "c",
            "plane:top",
            circles(&[[56.0, -11.0], [56.0, -29.0]], 2.75),
        ),
        extrude(
            "holes",
            "d",
            vec!["region:hs:c0".into(), "region:hs:c1".into()],
            "remove",
            "symmetric",
            "200 mm",
        ),
        // plane:right: sketch x → Y, y → Z.
        sketch("ls", "e", "plane:right", circles(&[[-20.0, 62.0]], 3.0)),
        extrude(
            "load",
            "f",
            vec!["region:ls:c0".into()],
            "remove",
            "symmetric",
            "200 mm",
        ),
    ]
}

fn doc_with(features: Vec<Feature>) -> Document {
    let mut ps = PartStudio::default();
    for f in features {
        ps.features.insert(f.id.clone(), f);
    }
    let mut d = Document::new("d", "test");
    d.tabs.insert(
        "t".into(),
        Tab {
            id: "t".into(),
            name: "Bracket".into(),
            order: "V".into(),
            kind: TabKind::PartStudio(ps),
        },
    );
    d
}

fn regen_ok(d: &Document) -> Regen {
    let rg = regenerate(d, "t", None).unwrap();
    for (id, s) in &rg.status {
        assert_eq!(s.status, "ok", "{id}: {:?}", s.message);
    }
    assert_eq!(rg.bodies.len(), 1);
    rg
}

/// Cylinder faces of the body, split into (screw holes, load hole) by height.
fn holes(rg: &Regen) -> (Vec<String>, Vec<String>) {
    let b = &rg.bodies[0];
    let mut screw = Vec::new();
    let mut load = Vec::new();
    for f in b.face_descriptors() {
        if f.surface == gc_occt::SurfaceType::Cylinder {
            let r = format!("face:{}", b.faces[f.index as usize]);
            if f.centroid[2] < 40.0 {
                screw.push(r);
            } else {
                load.push(r);
            }
        }
    }
    (screw, load)
}

fn fea_setup(screw: &[String], load: &[String], element: f64) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert(
        "study".into(),
        json!({ "kind": "study", "material": "petg", "element_size": element }),
    );
    m.insert(
        "fx".into(),
        json!({ "kind": "fixture", "name": "Screw holes", "faces": screw }),
    );
    m.insert("ld".into(), json!({ "kind": "load", "name": "50 N down", "type": "force", "faces": load, "force_n": 50.0, "direction": "-z" }));
    m
}

#[test]
fn shape_study_on_the_e2e_bracket() {
    let d = doc_with(bracket_features());
    let rg = regen_ok(&d);
    let src = &rg.bodies[0].shape;
    let vol = src.volume().unwrap();
    println!(
        "bracket volume {vol:.2} mm³ = {:.2} g PETG",
        vol * 1.27 / 1000.0
    );
    assert!((vol - 122_350.66).abs() < 0.5, "the e2e bracket: {vol}");
    let (screw, load) = holes(&rg);
    assert_eq!((screw.len(), load.len()), (2, 1), "{screw:?} {load:?}");

    let element = 3.0;
    let setup = fea_setup(&screw, &load, element);
    let (bi, study, _, _) = study_from_setup(&rg, &setup).unwrap();
    assert_eq!(bi, 0);
    let face_index = |r: &String| {
        rg.bodies[0]
            .faces
            .iter()
            .position(|f| *f == r[5..])
            .unwrap() as u32
    };
    let pinned_refs: Vec<String> = screw.iter().chain(&load).cloned().collect();
    let pin_faces: Vec<u32> = pinned_refs.iter().map(face_index).collect();

    let mirror = shape_study::detect_mirror(src).unwrap();
    println!("mirror plane detected: {mirror:?}");
    let (axis, pos, _) = mirror.expect("the bracket is symmetric about y = −20");
    assert_eq!(axis, 1);
    assert!((pos + 20.0).abs() < 1e-6);

    let cage = shape_study::cage_for(src, [3, 3, 3]).unwrap();
    let diag = cage.size.iter().map(|s| s * s).sum::<f64>().sqrt();
    let max_move = 0.12 * diag;
    let pinned = shape_study::pinned_handles(src, &cage, &pin_faces).unwrap();
    let pinned_ijk: Vec<[usize; 3]> = (0..cage.n())
        .filter(|&h| pinned[h])
        .map(|h| cage.ijk(h))
        .collect();
    let vars = Variables::new(
        cage.clone(),
        max_move,
        pinned.clone(),
        Some(Mirror {
            axis,
            position_mm: pos,
        }),
    )
    .unwrap()
    .hold_plate(2)
    .unwrap();
    let cell = (0..3)
        .map(|k| cage.size[k] / (cage.dims[k] - 1) as f64)
        .fold(f64::INFINITY, f64::min);
    let blend = gc_features::regen::deform::default_pin_blend(cell);
    println!(
        "cage {:?} over {:?} + {:?}, diagonal {diag:.2} mm, max move {max_move:.2} mm; pinned handles {pinned_ijk:?}; {} variables; pin blend {blend:.2} mm",
        cage.dims, cage.origin, cage.size, vars.len()
    );
    let workers = std::thread::available_parallelism()
        .map(|n| n.get().min(8))
        .unwrap_or(1);
    let obj = Objective {
        setup: Setup {
            key: 1,
            brep: src.to_brep_bin().unwrap(),
            cage: cage.clone(),
            pins: Pins {
                faces: pin_faces.clone(),
                blend_mm: blend,
                margin_mm: gc_features::regen::deform::PIN_MARGIN_MM,
            },
            refit_tolerance_mm: 0.05,
            study: study.clone(),
            element_size_mm: element,
            density_g_cm3: 1.27,
            rules: PrintRules {
                auto_orient: false,
                ..Default::default()
            },
            workers,
            eval_timeout: Duration::from_secs(50),
            self_intersection_each: false,
            fold_points: shape_study::fold_points(src, &cage).unwrap(),
        },
    };
    println!(
        "fold check samples: {} grid points inside the material",
        obj.setup.fold_points.len()
    );
    let t0 = std::time::Instant::now();
    let base = obj.evaluate(&vec![[0.0; 3]; cage.n()]);
    println!(
        "source evaluation: {:.0} ms, {base:?}",
        t0.elapsed().as_secs_f64() * 1e3
    );
    assert!(base.ok, "{:?}", base.reject);
    let source_mass = vol * 1.27 / 1000.0;
    let lim = Limits {
        target_sf: 2.0,
        source_mass_g: source_mass,
        target_mass_g: None,
        min_member_mm: 0.8f64.min(base.thinnest_mm),
        max_overhang_frac: 0.05f64.max(base.overhang_frac),
        require_build_volume: true,
        fair_bound: shape::FAIR_BOUND,
    };

    // Frozen handles alone do not hold a face: the Bernstein lattice has
    // global support. Measured with the same moves, without the pin mask.
    let x_probe: Vec<f64> = (0..vars.len())
        .map(|i| if i % 2 == 0 { -0.6 } else { 0.4 })
        .collect();
    let probe = vars.offsets(&x_probe);
    let (unpinned, _) = shape_study::warp(src, &cage, &Pins::default(), 0.05, &probe).unwrap();
    let (masked, _) = shape_study::warp(src, &cage, &obj.setup.pins, 0.05, &probe).unwrap();
    let mut free_move: f64 = 0.0;
    let mut mask_move: f64 = 0.0;
    for &f in &pin_faces {
        free_move = free_move.max(shape_study::face_displacement(src, &unpinned, f).unwrap());
        mask_move = mask_move.max(shape_study::face_displacement(src, &masked, f).unwrap());
    }
    println!("same moves, pinned handles frozen: pinned faces move {free_move:.3} mm without the pin mask, {mask_move:.6} mm with it");
    assert_eq!(mask_move, 0.0);

    let o = ShapeOptions {
        cma: CmaOptions {
            max_generations: 10,
            seed: 20261128,
            ..Default::default()
        },
        nm_evals: 40,
        max_solves: 400,
        ..Default::default()
    };
    let (planned, stages) = shape::planned_solves(vars.len(), &o);
    println!("planned {planned} solves: {stages:?}");
    let t0 = std::time::Instant::now();
    let t_run = std::time::Instant::now();
    let report = move |what: &str, f: f64| {
        println!(
            "  [{:6.1} s] {what} {:.0} %",
            t_run.elapsed().as_secs_f64(),
            100.0 * f
        )
    };
    let solves = std::sync::atomic::AtomicUsize::new(0);
    let ctl = Control {
        cancel: None,
        progress: Some(&report),
        deadline: None,
        solves: Some(&solves),
    };
    let out = shape::run(&obj, &vars, &lim, &o, &ctl).unwrap();
    println!(
        "study: {} solves of {} planned, {:.1} s",
        out.solves,
        out.planned_solves,
        t0.elapsed().as_secs_f64()
    );
    for t in &out.traces {
        println!(
            "  {}: {} iterations, {} solves, {} ms, stop: {}; objective {:?}",
            t.algorithm,
            t.iterations,
            t.eval_calls,
            t.wall_ms,
            t.stop_reason,
            t.objective
                .iter()
                .map(|v| (v * 1e4).round() / 1e4)
                .collect::<Vec<_>>()
        );
    }
    println!(
        "  CMA-ES σ {:?} (CSA proposals {:?}, capped {} times), λ {}, μ_eff {:.2}",
        out.cma_trace.sigma,
        out.cma_trace.sigma_csa,
        out.cma_trace.sigma_capped,
        out.cma_trace.lambda,
        out.cma_trace.mu_eff
    );
    for (name, p) in [
        ("source", &out.source),
        ("greedy", &out.greedy),
        ("cma-es", &out.cma),
        ("polished", &out.polished),
    ] {
        let off = vars.offsets(&p.x);
        println!(
            "  {name}: {:.2} g ({:+.1} %), SF {:.2} at {:?} ({}), thinnest (p1) {:.2} mm, overhang {:.1} %, max move {:.2} mm, fairness {:.4} (λ_f·Σ = {:.4}), max second difference {:.3} of the bound, B-rep {:.1} mm³ vs FEA mesh {:.1} mm³, terms {:?}",
            p.eval.mass_g,
            100.0 * (p.eval.mass_g / source_mass - 1.0),
            p.eval.safety_factor,
            p.eval.sf_at_mm.map(|v| (v * 10.0).round() / 10.0),
            p.eval.governing,
            p.eval.thinnest_p1_mm,
            100.0 * p.eval.overhang_frac,
            Variables::max_move(&off),
            vars.fairness(&off),
            p.terms.fairness,
            vars.max_second_difference(&off),
            p.eval.volume_mm3,
            p.eval.mesh_volume_mm3,
            p.terms
        );
    }
    println!("  bound checks {:?}", out.bound_checks);
    println!(
        "  full validity check of the final candidates: {:?}",
        out.validated
    );
    println!(
        "  rejects and penalised evaluations by reason: {:?}",
        out.rejects
    );
    println!("  stage ms (warp, check, tessellation, FEA, print) source {:?} winner {:?}; min Jacobian of the winner {:.3}", out.source.eval.stage_ms, out.polished.eval.stage_ms, out.polished.eval.min_jacobian);
    // The winner: the best feasible candidate that passed the full check.
    let mut pool: Vec<&shape::Point> = std::iter::once(&out.polished)
        .chain([&out.cma, &out.greedy])
        .chain(out.extras.iter())
        .filter(|p| {
            shape::feasible(&p.eval, &out.limits)
                && vars.max_second_difference(&vars.offsets(&p.x)) <= shape::FAIR_BOUND
        })
        .collect();
    pool.sort_by(|a, b| a.terms.total.total_cmp(&b.terms.total));
    let win = *pool.first().expect("a feasible, valid candidate");
    println!(
        "winner: {:.2} g, SF {:.2}, objective {:.4}",
        win.eval.mass_g, win.eval.safety_factor, win.terms.total
    );
    assert!(out.cma_trace.sigma.windows(2).all(|w| w[1] <= w[0]));
    assert!(out.cma_trace.best.windows(2).all(|w| w[1] <= w[0]));

    // Apply: the source's features + one deform feature, in a new document state.
    let offsets = vars.offsets(&win.x);
    let mut feats = bracket_features();
    feats.push(Feature {
        id: "shape".into(),
        name: "Shape study".into(),
        order: "z".into(),
        kind: "deform".into(),
        params: shape_study::deform_params(
            cage.dims,
            vars.lattice_moves(&offsets),
            &pinned_refs[0],
            &pinned_refs,
            0.05,
            blend,
        ),
        suppressed: false,
    });
    let applied = regen_ok(&doc_with(feats));
    let ab = &applied.bodies[0];
    let chk = ab.shape.solid_check(true).unwrap();
    println!("applied body: {chk:?}");
    assert!(chk.ok());
    let mass = chk.volume * 1.27 / 1000.0;
    println!(
        "applied volume {:.3} mm³ → {:.3} g; candidate {:.3} g ({:+.4} %)",
        chk.volume,
        mass,
        win.eval.mass_g,
        100.0 * (mass / win.eval.mass_g - 1.0)
    );
    assert!((mass / win.eval.mass_g - 1.0).abs() < 0.005);
    for r in &pinned_refs {
        let si = face_index(r);
        let ai = ab
            .faces
            .iter()
            .position(|f| *f == r[5..])
            .expect("a pinned face keeps its name") as u32;
        let dmax = shape_study::face_displacement(src, &ab.shape, si).unwrap();
        let _ = ai;
        let area = ab.shape.faces_mass(&[ai], [0.0; 3]).unwrap().area;
        println!("pinned {r}: area {area:.2} mm², displacement {dmax:.3} mm");
        assert_eq!(dmax, 0.0);
    }
    // FEA agreement: what POST …/fea runs, on the applied body.
    let applied_setup = fea_setup(&screw, &load, element);
    let res = fea(
        &applied,
        &FeaRequest {
            action: "run".into(),
            ..Default::default()
        },
        &applied_setup,
    )
    .unwrap();
    let fea_sf = res["summary"]["min_safety_factor"]["value"]
        .as_f64()
        .or_else(|| res["min_safety_factor"]["value"].as_f64())
        .unwrap_or_else(|| {
            panic!(
                "{}",
                serde_json::to_string(&res).unwrap()[..600].to_string()
            )
        });
    let diff = 100.0 * (fea_sf - win.eval.safety_factor) / win.eval.safety_factor;
    println!(
        "FEA agreement: study SF {:.4}, …/fea SF {fea_sf:.2} ({diff:+.2} %)",
        win.eval.safety_factor
    );
    assert!(diff.abs() <= 2.0);

    // Export quality: the applied solid at 0.12 mm chord.
    let (m, all, inner) = shape_study::stl_quality(&ab.shape, 0.12).unwrap();
    println!("STL at 0.12 mm: {} triangles; dihedral all edges median {:.2}° p90 {:.2}° over 20° {:.2} %; inside B-rep faces median {:.2}° p90 {:.2}° over 20° {:.2} %", m.indices.len() / 3, all.median_deg, all.p90_deg, 100.0 * all.over_20_frac, inner.median_deg, inner.p90_deg, 100.0 * inner.over_20_frac);
    assert_eq!(all.non_manifold_edges, 0);

    // Determinism of the offsets is asserted in gc-gen's synthetic study;
    // here: the same seed reproduces the CMA-ES start (greedy) bit for bit.
    let again = obj.evaluate(&vars.offsets(&out.greedy.x));
    assert_eq!(again.mass_g.to_bits(), out.greedy.eval.mass_g.to_bits());
    assert_eq!(
        again.safety_factor.to_bits(),
        out.greedy.eval.safety_factor.to_bits()
    );
    println!(
        "mass reduction {:.1} % at SF {:.2}",
        100.0 * (1.0 - win.eval.mass_g / source_mass),
        win.eval.safety_factor
    );
}

/// One deformed evaluation with its stage timings (for tuning; not an acceptance test).
#[test]
#[ignore]
fn probe_one_deformed_evaluation() {
    let d = doc_with(bracket_features());
    let rg = regen_ok(&d);
    let src = &rg.bodies[0].shape;
    let (screw, load) = holes(&rg);
    let setup = fea_setup(&screw, &load, 3.0);
    let (_, study, _, _) = study_from_setup(&rg, &setup).unwrap();
    let face_index = |r: &String| {
        rg.bodies[0]
            .faces
            .iter()
            .position(|f| *f == r[5..])
            .unwrap() as u32
    };
    let pin_faces: Vec<u32> = screw.iter().chain(&load).map(face_index).collect();
    let cage = shape_study::cage_for(src, [3, 3, 3]).unwrap();
    let pinned = shape_study::pinned_handles(src, &cage, &pin_faces).unwrap();
    let vars = Variables::new(
        cage.clone(),
        12.81,
        pinned,
        Some(Mirror {
            axis: 1,
            position_mm: -20.0,
        }),
    )
    .unwrap();
    let tol: f64 = std::env::var("REFIT_TOL")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(0.05);
    let blend: f64 = std::env::var("PIN_BLEND")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(5.0);
    let mk = |threads: usize| Objective {
        setup: Setup {
            key: 2,
            brep: src.to_brep_bin().unwrap(),
            cage: cage.clone(),
            pins: Pins {
                faces: pin_faces.clone(),
                blend_mm: blend,
                margin_mm: 0.01,
            },
            refit_tolerance_mm: tol,
            study: study.clone(),
            element_size_mm: 3.0,
            density_g_cm3: 1.27,
            rules: PrintRules {
                auto_orient: false,
                ..Default::default()
            },
            workers: threads,
            eval_timeout: Duration::from_secs(300),
            self_intersection_each: false,
            fold_points: shape_study::fold_points(src, &cage).unwrap(),
        },
    };
    let obj = mk(1);
    let vars = vars.hold_plate(2).unwrap();
    for (name, x) in [
        ("all 0.25", vec![0.25; vars.len()]),
        (
            "alternating ±0.25",
            (0..vars.len())
                .map(|i| if i % 2 == 0 { 0.25 } else { -0.25 })
                .collect::<Vec<_>>(),
        ),
        ("all -0.5", vec![-0.5; vars.len()]),
    ] {
        let off = vars.offsets(&x);
        let t0 = std::time::Instant::now();
        let (w, dev) = shape_study::warp(src, &cage, &obj.setup.pins, tol, &off).unwrap();
        let warp_ms = t0.elapsed().as_secs_f64() * 1e3;
        let full = std::env::var("FULL_CHECK").is_ok();
        let t1 = std::time::Instant::now();
        let chk = w.solid_check(full).unwrap();
        let si_ms = t1.elapsed().as_secs_f64() * 1e3;
        let (j, at) =
            shape_study::fold_check(src, &cage, &obj.setup.pins, &off, &obj.setup.fold_points)
                .unwrap();
        let cls_us = 0.0;
        let t3 = std::time::Instant::now();
        let e = obj.evaluate(&off);
        println!(
            "{name}: refit tol {tol} → warp {warp_ms:.0} ms (deviation {dev:.5} mm), full check {si_ms:.0} ms {chk:?}, min Jacobian {j:.3} at {at:?}, classify {cls_us:.0} µs/point; evaluation {:.0} ms single-threaded: stages {:?}, ok {} {:?}, mass {:.2} g, SF {:.2}, thinnest {:.3} mm (p1 {:.3}), overhang {:.2} % ({:.0} mm²), extents {:?}",
            t3.elapsed().as_secs_f64() * 1e3,
            e.stage_ms,
            e.ok,
            e.reject,
            e.mass_g,
            e.safety_factor,
            e.thinnest_mm,
            e.thinnest_p1_mm,
            100.0 * e.overhang_frac,
            e.overhang_mm2,
            e.extents_mm
        );
    }
}

/// Ray parity on the tessellation against OCCT's solid classifier, on the
/// source bracket (analytic faces, where OCCT is fast) and on a deformed one.
#[test]
fn parity_classification_agrees_with_occt() {
    let d = doc_with(bracket_features());
    let rg = regen_ok(&d);
    let src = &rg.bodies[0].shape;
    let m = src.analysis_mesh(0.0854, 0.12).unwrap();
    let par = gc_fea::trisoup::Parity::new(&m.positions, &m.indices);
    let mut pts = Vec::new();
    for i in 0..48 {
        for j in 0..28 {
            for k in 0..48 {
                pts.push([
                    -2.0 + 74.0 * (i as f64 + 0.37) / 48.0,
                    -42.0 + 44.0 * (j as f64 + 0.61) / 28.0,
                    -2.0 + 74.0 * (k as f64 + 0.13) / 48.0,
                ]);
            }
        }
    }
    let t0 = std::time::Instant::now();
    let occ: Vec<bool> = src
        .classify_points(&pts)
        .unwrap()
        .into_iter()
        .map(|s| s >= 0)
        .collect();
    let occ_us = t0.elapsed().as_secs_f64() * 1e6 / pts.len() as f64;
    let t1 = std::time::Instant::now();
    let pa: Vec<bool> = pts.iter().map(|&p| par.inside(p)).collect();
    let par_us = t1.elapsed().as_secs_f64() * 1e6 / pts.len() as f64;
    let differ: Vec<usize> = (0..pts.len()).filter(|&i| occ[i] != pa[i]).collect();
    let mut far: f64 = 0.0;
    for &i in &differ {
        if let Ok(dd) = src.distance_to_point(pts[i]) {
            far = far.max(dd.distance);
        }
    }
    println!("{} points: OCCT {occ_us:.1} µs/point, parity {par_us:.2} µs/point; {} disagree (inside OCCT {}), all within {far:.4} mm of the surface", pts.len(), differ.len(), occ.iter().filter(|v| **v).count());
    assert!(
        far < 0.1,
        "disagreements only within the chord deflection of the surface"
    );
}

/// Determinism on the real solid: the same short study twice, offsets
/// compared bit for bit (the kernel warp, the parity mesher and the solver
/// are deterministic, and a batch's results do not depend on which thread
/// ran which point).
#[test]
#[ignore]
fn same_seed_same_offsets_on_the_bracket() {
    let d = doc_with(bracket_features());
    let rg = regen_ok(&d);
    let src = &rg.bodies[0].shape;
    let (screw, load) = holes(&rg);
    let setup = fea_setup(&screw, &load, 3.0);
    let (_, study, _, _) = study_from_setup(&rg, &setup).unwrap();
    let face_index = |r: &String| {
        rg.bodies[0]
            .faces
            .iter()
            .position(|f| *f == r[5..])
            .unwrap() as u32
    };
    let pin_faces: Vec<u32> = screw.iter().chain(&load).map(face_index).collect();
    let cage = shape_study::cage_for(src, [3, 3, 3]).unwrap();
    let pinned = shape_study::pinned_handles(src, &cage, &pin_faces).unwrap();
    let vars = Variables::new(
        cage.clone(),
        12.81,
        pinned,
        Some(Mirror {
            axis: 1,
            position_mm: -20.0,
        }),
    )
    .unwrap()
    .hold_plate(2)
    .unwrap();
    let obj = Objective {
        setup: Setup {
            key: 3,
            brep: src.to_brep_bin().unwrap(),
            cage: cage.clone(),
            pins: Pins {
                faces: pin_faces.clone(),
                blend_mm: 5.0,
                margin_mm: 0.01,
            },
            refit_tolerance_mm: 0.05,
            study,
            element_size_mm: 3.0,
            density_g_cm3: 1.27,
            rules: PrintRules {
                auto_orient: false,
                ..Default::default()
            },
            workers: 8,
            eval_timeout: Duration::from_secs(60),
            self_intersection_each: false,
            fold_points: shape_study::fold_points(src, &cage).unwrap(),
        },
    };
    let lim = Limits {
        target_sf: 2.0,
        source_mass_g: 155.385,
        target_mass_g: None,
        min_member_mm: 0.8,
        max_overhang_frac: 0.05,
        require_build_volume: true,
        fair_bound: shape::FAIR_BOUND,
    };
    let o = ShapeOptions {
        greedy_iterations: 4,
        cma: CmaOptions {
            max_generations: 3,
            seed: 7,
            ..Default::default()
        },
        nm_evals: 30,
        max_solves: 200,
        ..Default::default()
    };
    let a = shape::run(&obj, &vars, &lim, &o, &Control::none()).unwrap();
    let b = shape::run(&obj, &vars, &lim, &o, &Control::none()).unwrap();
    let bits = |x: &[f64]| x.iter().map(|v| v.to_bits()).collect::<Vec<_>>();
    println!(
        "run A {:.4} g SF {:.4}, run B {:.4} g SF {:.4}; {} solves each",
        a.polished.eval.mass_g,
        a.polished.eval.safety_factor,
        b.polished.eval.mass_g,
        b.polished.eval.safety_factor,
        a.solves
    );
    assert_eq!(
        bits(&a.polished.x),
        bits(&b.polished.x),
        "same seed, same offsets bit for bit"
    );
    assert_eq!(bits(&a.cma.x), bits(&b.cma.x));
    assert_eq!(
        a.polished.eval.mass_g.to_bits(),
        b.polished.eval.mass_g.to_bits()
    );
    println!("identical: {} offsets, bit for bit", a.polished.x.len());
}
