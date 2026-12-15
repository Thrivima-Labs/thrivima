//! Whole-study acceptance on a bracket, plus the mesh and printability
//! measurements, ranking, caps and GA reproducibility.

use gc_gen::filter::Samples;
use gc_gen::ga::{self, Evaluator, GaOptions};
use gc_gen::mesh::{self, Mesh};
use gc_gen::param::Template;
use gc_gen::print::{self, PrintRules};
use gc_gen::study::{self, Algo, Candidate, StudySpec};
use gc_gen::test_solver::TestSolver;
use gc_gen::trace::Control;
use gc_gen::voxel::{self, GeometryInput, KeepFaces, LoadFaces, Tris};
use gc_gen::{GenError, Material};

/// Closed prism of a convex XZ profile, extruded y in [0, depth].
fn prism(label: &str, profile: &[[f64; 2]], depth: f64) -> Tris {
    let n = profile.len();
    let mut pos = Vec::new();
    for y in [0.0, depth] {
        for p in profile {
            pos.extend([p[0] as f32, y as f32, p[1] as f32]);
        }
    }
    let mut idx = Vec::new();
    // Profile counter-clockwise in (x, z): outward winding below.
    for i in 1..n - 1 {
        idx.extend([0u32, i as u32, i as u32 + 1]);
        idx.extend([n as u32, (n + i + 1) as u32, (n + i) as u32]);
    }
    for i in 0..n {
        let j = (i + 1) % n;
        let (a, b, c, d) = (i as u32, j as u32, (n + j) as u32, (n + i) as u32);
        idx.extend([a, c, b, a, d, c]);
    }
    Tris {
        label: label.into(),
        positions: pos,
        indices: idx,
    }
}

/// Axis-aligned rectangle patch (two triangles) on a plane `axis = at`.
fn patch(label: &str, axis: usize, at: f64, a: [f64; 2], b: [f64; 2]) -> Tris {
    let (u, v) = match axis {
        0 => (1, 2),
        1 => (0, 2),
        _ => (0, 1),
    };
    let mk = |s: f64, t: f64| {
        let mut p = [0.0f32; 3];
        p[axis] = at as f32;
        p[u] = s as f32;
        p[v] = t as f32;
        p
    };
    let pts = [
        mk(a[0], a[1]),
        mk(b[0], a[1]),
        mk(b[0], b[1]),
        mk(a[0], b[1]),
    ];
    Tris {
        label: label.into(),
        positions: pts.iter().flatten().copied().collect(),
        indices: vec![0, 1, 2, 0, 2, 3],
    }
}

/// A shelf bracket design space: base 70 x 40 x 10 mm, upright 10 mm thick
/// and 70 mm tall, solid gusset between them (pentagonal prism). Bolted
/// through two pads under the base; 50 N down on the top of the upright.
fn bracket() -> GeometryInput {
    let design = prism(
        "design",
        &[
            [0.0, 0.0],
            [70.0, 0.0],
            [70.0, 10.0],
            [10.0, 70.0],
            [0.0, 70.0],
        ],
        40.0,
    );
    let pad1 = patch("face:pad1", 2, 0.0, [50.0, 6.0], [62.0, 16.0]);
    let pad2 = patch("face:pad2", 2, 0.0, [50.0, 24.0], [62.0, 34.0]);
    let top = patch("face:top", 2, 70.0, [0.0, 14.0], [10.0, 26.0]);
    GeometryInput {
        design,
        keep_faces: vec![
            KeepFaces {
                tris: pad1.clone(),
                wall_mm: 3.0,
            },
            KeepFaces {
                tris: pad2.clone(),
                wall_mm: 3.0,
            },
            KeepFaces {
                tris: top.clone(),
                wall_mm: 3.0,
            },
        ],
        keep_bodies: vec![],
        avoid_bodies: vec![],
        fixtures: vec![pad1, pad2],
        loads: vec![LoadFaces {
            tris: top,
            force_n: [0.0, 0.0, -50.0],
        }],
        symmetry: vec![(1, 20.0)],
    }
}

fn table(cands: &[Candidate]) {
    println!("rank id  algorithm                                         mass g  err %   SF    tier flags");
    for c in cands {
        println!(
            "{:>4} {:<3} {:<48} {:>7.2} {:>6} {:>5.2} {:>4}  {}",
            c.rank,
            c.id,
            c.algorithm,
            c.mass_g,
            c.mass_error_pct
                .map(|e| format!("{e:+.2}"))
                .unwrap_or("-".into()),
            c.safety_factor,
            c.tier,
            c.flags.join("; ")
        );
        println!(
            "         trace: {} its, converged {}, {} solves (+{} finish), {} ms; mesh {} tris, watertight {}, {} shells; thinnest {:.2} mm (p1 {:.2}); overhang {:.0} mm² ({:.1} %); keep removed {}",
            c.trace.iterations,
            c.trace.converged,
            c.trace.eval_calls,
            c.finish_evals,
            c.trace.wall_ms,
            c.mesh.triangles,
            c.mesh.watertight,
            c.mesh.shells,
            c.print.thinnest_mm,
            c.print.thinnest_p1_mm,
            c.print.overhang_area_mm2,
            100.0 * c.print.overhang_frac,
            c.keep_removed_elements
        );
    }
}

#[test]
fn bracket_study_end_to_end() {
    let g = bracket();
    let vol = g.design.mesh().volume();
    assert!((vol - 124_000.0).abs() < 1.0, "design volume {vol}");
    let spec = StudySpec {
        name: "bracket".into(),
        element_mm: Some(2.5),
        mass_reduction_pct: Some(40.0),
        target_safety_factor: 2.0,
        ..Default::default()
    };
    let plan = study::plan(spec, g).expect("plan");
    println!("voxels: {:?}", plan.voxels);
    println!("planned solves: {}", plan.planned_evals);
    let solver = TestSolver::default();
    let out = study::run(&plan, &solver, &Control::none()).expect("run");
    let r = &out.report;
    println!(
        "study: {} solves of {} planned, {} ms, solver {}",
        r.eval_calls, r.planned_evals, r.wall_ms, r.solver
    );
    println!("lattice: {:?}", r.lattice_recommendation);
    table(&r.candidates);
    for t in &r.traces {
        println!(
            "trace {:<14} its {:>3} conv {} ({}) solves {:>4} pcg {:>7} {:>6} ms",
            t.algorithm,
            t.iterations,
            t.converged,
            t.stop_reason,
            t.eval_calls,
            t.solver_iterations,
            t.wall_ms
        );
    }
    let n = r.candidates.len();
    assert!((6..=12).contains(&n), "{n} candidates");
    assert!(
        r.eval_calls <= r.planned_evals,
        "used {} > planned {}",
        r.eval_calls,
        r.planned_evals
    );
    for c in &r.candidates {
        assert!(
            c.mesh.watertight,
            "{} not watertight: {} bad edges",
            c.id, c.mesh.bad_edges
        );
        assert_eq!(c.mesh.bad_edges, 0);
        assert_eq!(
            c.keep_removed_elements, 0,
            "{} lost keep-out material",
            c.id
        );
        if c.algorithm_key != Algo::Ga {
            let e = c.mass_error_pct.unwrap();
            assert!(
                e.abs() <= 1.0,
                "{} mass {:.2} g is {e:+.2} % from target",
                c.id,
                c.mass_g
            );
        }
        if matches!(c.algorithm_key, Algo::Simp | Algo::Bimodal | Algo::Ga) {
            assert!(
                c.print.thinnest_mm >= 0.8,
                "{} thinnest member {:.3} mm < 0.8 mm",
                c.id,
                c.print.thinnest_mm
            );
        }
    }
    // Ranking: safety before mass, flags before mass within the safe group.
    for a in &r.candidates {
        for b in &r.candidates {
            if a.rank < b.rank && !a.rejected && !b.rejected {
                assert!(
                    !(a.safety_factor < a.target_safety_factor
                        && b.safety_factor >= b.target_safety_factor),
                    "{} (SF {:.2}) outranks {} (SF {:.2})",
                    a.id,
                    a.safety_factor,
                    b.id,
                    b.safety_factor
                );
                assert!(a.tier <= b.tier);
            }
        }
    }
    // STL round trip of the winner.
    let best = &out.geometry[0];
    let stl = best.mesh.to_stl("gc-gen test");
    let back = Mesh::from_stl(&stl).unwrap();
    let rep = mesh::check(&back);
    println!(
        "STL: {} bytes, {} triangles, watertight {}, volume {:.1} mm³ vs {:.1}",
        stl.len(),
        rep.triangles,
        rep.watertight,
        rep.volume_mm3,
        r.candidates[0].volume_mm3
    );
    assert!(rep.watertight);
    assert!(
        (rep.volume_mm3 - r.candidates[0].volume_mm3).abs() / r.candidates[0].volume_mm3 < 1e-4
    );
    // Explanations carry numbers.
    let ex = study::explain(r, &r.candidates[0].id).unwrap();
    println!("{ex}");
    assert!(ex.contains("safety factor") && ex.contains(" g"));
    // Morph frames are watertight too.
    for t in [0.0, 0.5, 1.0] {
        let m = study::morph_frame(&out.source_samples, best, t);
        let rep = mesh::check(&m);
        println!(
            "morph t={t}: {} triangles, volume {:.0}, watertight {}",
            rep.triangles, rep.volume_mm3, rep.watertight
        );
        assert!(rep.watertight);
    }
}

#[test]
fn ga_terminates_by_stall_and_reruns_bit_for_bit() {
    let g = bracket();
    let (p, _) = voxel::build(&g, 5.0, Material::preset("petg").unwrap());
    let t = Template::new(&p);
    assert_eq!(t.lo.len(), 6, "6-parameter rib problem");
    let solver = TestSolver::default();
    let opt = GaOptions {
        seed: 42,
        target_sf: 2.0,
        max_generations: 40,
        ..Default::default()
    };
    let run = || {
        let mut ev = Evaluator::new(&p, &t, &solver, 2.0);
        ga::run(&mut ev, &opt, &Control::none())
    };
    let a = run();
    let b = run();
    println!(
        "GA: {} generations, stop: {}, {} solves, {} ms",
        a.trace.iterations, a.trace.stop_reason, a.trace.eval_calls, a.trace.wall_ms
    );
    println!(
        "best per generation: {:?}",
        a.best_per_generation
            .iter()
            .map(|v| (v * 100.0).round() / 100.0)
            .collect::<Vec<_>>()
    );
    println!(
        "best: {:?} -> {:.2} g, SF {:.2}",
        t.decode(&a.ranked[0].genes),
        a.ranked[0].eval.mass_g,
        a.ranked[0].eval.safety_factor
    );
    for w in a.best_per_generation.windows(2) {
        assert!(w[1] <= w[0], "best got worse: {} -> {}", w[0], w[1]);
    }
    assert!(
        a.best_per_generation.last() < a.best_per_generation.first(),
        "the search improved"
    );
    assert!(
        a.trace.converged && a.trace.stop_reason.starts_with("stall limit"),
        "{}",
        a.trace.stop_reason
    );
    let bits = |r: &ga::GaResult| {
        r.ranked[0]
            .genes
            .iter()
            .map(|g| g.to_bits())
            .collect::<Vec<_>>()
    };
    assert_eq!(bits(&a), bits(&b), "same seed, same genes");
    assert_eq!(
        a.best_per_generation
            .iter()
            .map(|v| v.to_bits())
            .collect::<Vec<_>>(),
        b.best_per_generation
            .iter()
            .map(|v| v.to_bits())
            .collect::<Vec<_>>()
    );
}

fn cand(id: &str, mass: f64, sf: f64, print_ok: bool) -> Candidate {
    let mut c: Candidate = serde_json::from_value(serde_json::json!({
        "id": id, "rank": 0, "algorithm": "x", "algorithm_key": "simp", "settings": {},
        "mass_g": mass, "volume_mm3": 0.0, "target_mass_g": null, "mass_error_pct": null,
        "safety": {"safety_factor": sf, "governing": "", "max_von_mises_mpa": 0.0, "max_layer_tension_mpa": 0.0, "critical_at": [0.0,0.0,0.0], "critical_element": 0},
        "safety_factor": sf, "target_safety_factor": 2.0, "compliance_nmm": 0.0, "max_displacement_mm": 0.0,
        "mesh": mesh::MeshReport::default(), "print": print::PrintReport::default(),
        "keep_removed_elements": 0, "keep_elements": 0, "tier": 0, "rejected": false, "flags": [],
        "trace": gc_gen::Trace::default(), "finish_evals": 0, "iso": 0.5, "summary": ""
    }))
    .unwrap();
    c.tier = if sf < 2.0 {
        2
    } else if print_ok {
        0
    } else {
        1
    };
    c
}

#[test]
fn unsafe_never_outranks_safe_whatever_the_mass() {
    let mut cs = vec![
        cand("light-unsafe", 5.0, 1.2, true),
        cand("heavy-safe", 50.0, 2.5, true),
        cand("mid-safe-overhang", 20.0, 3.0, false),
        cand("lighter-safe", 30.0, 2.0, true),
    ];
    study::rank(&mut cs);
    let order: Vec<&str> = cs.iter().map(|c| c.id.as_str()).collect();
    println!("{order:?}");
    assert_eq!(
        order,
        [
            "lighter-safe",
            "heavy-safe",
            "mid-safe-overhang",
            "light-unsafe"
        ]
    );
}

#[test]
fn caps_refuse_with_the_numbers() {
    let g = bracket();
    let spec = StudySpec {
        element_mm: Some(0.5),
        max_elements: 40_000,
        ..Default::default()
    };
    match study::plan(spec, g.clone()) {
        Err(GenError::TooManyElements { count, cap, .. }) => {
            println!(
                "refused: {}",
                GenError::TooManyElements {
                    count,
                    cap,
                    suggest_mm: 0.0
                }
            );
            assert_eq!(count, 140 * 80 * 140);
            assert_eq!(cap, 40_000);
        }
        other => panic!("expected element cap, got {:?}", other.err()),
    }
    let spec = StudySpec {
        element_mm: Some(5.0),
        max_evals: 100,
        ..Default::default()
    };
    match study::plan(spec, g) {
        Err(e @ GenError::EvalBudget { planned, cap }) => {
            println!("refused: {e}");
            assert!(planned > 100);
            assert_eq!(cap, 100);
        }
        other => panic!("expected eval budget, got {:?}", other.err()),
    }
}

fn field(n: usize, h: f64, f: impl Fn([f64; 3]) -> f64) -> Samples {
    let mut v = Vec::with_capacity(n * n * n);
    for k in 0..n {
        for j in 0..n {
            for i in 0..n {
                v.push(f([i as f64 * h, j as f64 * h, k as f64 * h]) as f32);
            }
        }
    }
    Samples {
        nx: n,
        ny: n,
        nz: n,
        h,
        origin: [0.0; 3],
        v,
    }
}

#[test]
fn sphere_mesh_is_watertight_with_the_right_volume() {
    let r = 10.0;
    let s = field(48, 0.5, |p| {
        let d = ((p[0] - 12.0).powi(2) + (p[1] - 12.0).powi(2) + (p[2] - 12.0).powi(2)).sqrt();
        (0.5 + (r - d) / 2.0).clamp(0.0, 1.0)
    });
    let m = mesh::isosurface(&s, 0.5);
    let rep = mesh::check(&m);
    let exact = 4.0 / 3.0 * std::f64::consts::PI * r.powi(3);
    println!(
        "sphere: {} tris, volume {:.1} vs {:.1}, euler {}, shells {}",
        rep.triangles, rep.volume_mm3, exact, rep.euler, rep.shells
    );
    assert!(rep.watertight && rep.bad_edges == 0 && rep.oriented);
    assert_eq!(rep.euler, 2, "a sphere");
    assert!((rep.volume_mm3 - exact).abs() / exact < 0.01);
}

#[test]
fn thickness_and_overhang_are_measured() {
    // A 2 mm wall standing on the plate: thinnest member 2 mm.
    let wall = field(60, 0.25, |p| {
        if (5.0..7.0).contains(&p[0]) && (2.0..12.0).contains(&p[1]) && p[2] < 12.0 {
            1.0
        } else {
            0.0
        }
    });
    let m = mesh::isosurface(&wall, 0.5);
    let (thin, p1, _) = print::thickness(&m, 4.0);
    println!("wall 2 mm: thinnest {thin:.3} mm, p1 {p1:.3}");
    assert!((thin - 2.0).abs() < 0.15, "measured {thin}");
    // A mushroom: stem radius 2 under a 12 x 12 cap from z = 8 to 10.
    let mush = field(64, 0.25, |p| {
        let (dx, dy) = (p[0] - 8.0, p[1] - 8.0);
        let stem = (dx * dx + dy * dy).sqrt() <= 2.0 && p[2] < 10.0;
        let cap = dx.abs() <= 6.0 && dy.abs() <= 6.0 && (8.0..10.0).contains(&p[2]);
        if stem || cap {
            1.0
        } else {
            0.0
        }
    });
    let m = mesh::isosurface(&mush, 0.5);
    let rep = print::check(&m, &PrintRules::default());
    let expect = 12.0 * 12.0 - std::f64::consts::PI * 4.0;
    println!("mushroom: overhang {:.1} mm² (cap underside {:.1}), {:.1} % of surface, ok {}, plate contact {:.1}", rep.overhang_area_mm2, expect, 100.0 * rep.overhang_frac, rep.overhang_ok, rep.plate_contact_mm2);
    assert!((rep.overhang_area_mm2 - expect).abs() / expect < 0.15);
    assert!(!rep.overhang_ok, "the cap must be flagged");
    assert!(rep.plate_contact_mm2 > 0.0);
}

/// Diagnostic (ignored by default): the thinnest facets of GA candidates at 3 mm voxels.
#[test]
#[ignore]
fn thin_spots_at_3mm() {
    let spec = StudySpec {
        element_mm: Some(3.0),
        algorithms: vec![Algo::Ga],
        ..Default::default()
    };
    let plan = study::plan(spec, bracket()).unwrap();
    let out = study::run(&plan, &TestSolver::default(), &Control::none()).unwrap();
    for (c, g) in out.report.candidates.iter().zip(&out.geometry) {
        let per = print::thickness_per_facet(&g.mesh, 4.0);
        let mut v: Vec<_> = per.iter().collect();
        v.sort_by(|a, b| a.0.total_cmp(&b.0));
        let areas: Vec<f64> = (0..g.mesh.n_tris())
            .map(|t| {
                let p = g.mesh.tri(t);
                let e1 = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
                let e2 = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
                let c = [
                    e1[1] * e2[2] - e1[2] * e2[1],
                    e1[2] * e2[0] - e1[0] * e2[2],
                    e1[0] * e2[1] - e1[1] * e2[0],
                ];
                0.5 * (c[0] * c[0] + c[1] * c[1] + c[2] * c[2]).sqrt()
            })
            .collect();
        let mut sa = areas.clone();
        sa.sort_by(|a, b| a.total_cmp(b));
        println!(
            "{} {}: thinnest {:.3}, median facet area {:.4}, iso {}, h {}",
            c.id,
            c.algorithm,
            c.print.thinnest_mm,
            sa[sa.len() / 2],
            g.iso,
            g.samples.h
        );
        for (th, a, at) in v.iter().take(6) {
            let s = &g.samples;
            let ci = [0, 1, 2].map(|q| ((at[q] - s.origin[q]) / s.h).round() as i64);
            let mut near = Vec::new();
            for d in [-1i64, 0, 1] {
                let i = (ci[0] + d).clamp(0, s.nx as i64 - 1) as usize;
                near.push(s.get(
                    i,
                    ci[1].clamp(0, s.ny as i64 - 1) as usize,
                    ci[2].clamp(0, s.nz as i64 - 1) as usize,
                ));
            }
            println!(
                "   th {:.3} area {:.5} at ({:.2},{:.2},{:.2}) samples x-1..x+1 {:?}",
                th, a, at[0], at[1], at[2], near
            );
        }
    }
}
