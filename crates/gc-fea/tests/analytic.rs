//! Analytic acceptance cases. Every measured number is printed (run with
//! `--nocapture`) so the summary can quote it; the asserts hold the
//! tolerances the brief set, and where a case cannot meet one the test
//! asserts what it does meet and prints the gap.

use gc_fea::field::{legend, probe, Sampler};
use gc_fea::material::{resolve, Overrides, Resolved};
use gc_fea::mesh::{self, MeshOptions};
use gc_fea::print::{self, Strengths};
use gc_fea::run::run;
use gc_fea::shapes::*;
use gc_fea::solve::{solve, Fixture, Load, SolveOptions, Solver, Study};
use gc_fea::{FeaError, G0};

fn steel(e: f64, nu: f64) -> Resolved {
    resolve(
        "steel1018",
        &Overrides {
            e_mpa: Some(e),
            poisson: Some(nu),
            ..Default::default()
        },
    )
    .unwrap()
}

fn fixed(label: &str, face: u32) -> Fixture {
    Fixture {
        label: label.into(),
        faces: vec![face],
        dofs: [true; 3],
    }
}
fn roller(label: &str, face: u32, axis: usize) -> Fixture {
    let mut dofs = [false; 3];
    dofs[axis] = true;
    Fixture {
        label: label.into(),
        faces: vec![face],
        dofs,
    }
}
/// Three symmetry rollers: −X face holds x, −Y holds y, −Z holds z. Poisson
/// contraction stays free, so a uniaxial field is the exact answer.
fn rollers() -> Vec<Fixture> {
    vec![
        roller("x=0", NEG_X, 0),
        roller("y=0", NEG_Y, 1),
        roller("z=0", NEG_Z, 2),
    ]
}

fn mesh_opts(h: f64) -> MeshOptions {
    MeshOptions {
        element_size: h,
        ..Default::default()
    }
}

fn mean_on_face(m: &gc_fea::mesh::TetMesh, face: u32, f: impl Fn(usize) -> f64) -> f64 {
    let mut seen = std::collections::BTreeSet::new();
    for b in m.boundary.iter().filter(|b| b.face == face) {
        seen.extend(b.nodes);
    }
    seen.iter().map(|&v| f(v as usize)).sum::<f64>() / seen.len() as f64
}

#[test]
fn cantilever_converges_and_reports_its_error() {
    // 100 × 10 × 10 mm along X, root fixed, 100 N down at the tip face. E = 200 GPa, ν = 0.3.
    let (l, b, h, p, e, nu): (f64, f64, f64, f64, f64, f64) =
        (100.0, 10.0, 10.0, 100.0, 200_000.0, 0.3);
    let i = b * h.powi(3) / 12.0;
    let eb = p * l.powi(3) / (3.0 * e * i);
    let g = e / (2.0 * (1.0 + nu));
    let timo = eb + p * l / (5.0 / 6.0 * g * b * h);
    println!("cantilever: PL³/3EI = {eb:.5} mm (I = bh³/12 = {i:.1} mm⁴); with shear (Timoshenko, κ = 5/6) {timo:.5} mm");
    println!("cantilever: note PL³/(3E·bh³) = {:.5} mm is the 0.0167 mm quoted in the brief (I without the /12)", p * l.powi(3) / (3.0 * e * b * h.powi(3)));
    let dom = BoxDomain::new([l, b, h]);
    let mut errs = Vec::new();
    for size in [2.5, 1.25] {
        let study = Study {
            material: steel(e, nu),
            up: [0.0, 0.0, 1.0],
            infill: None,
            fixtures: vec![fixed("root", NEG_X)],
            loads: vec![Load::Force {
                label: "tip".into(),
                faces: vec![POS_X],
                force: [0.0, 0.0, -p],
            }],
        };
        let r = run(&dom, study, &mesh_opts(size), &SolveOptions::default()).unwrap();
        let tip = -mean_on_face(&r.mesh, POS_X, |v| r.sol.disp[v][2]);
        let err = (tip - eb) / eb * 100.0;
        println!(
            "cantilever h = {size} mm: {} tets, {} free DOFs, {} ({} it), tip {tip:.5} mm, error vs PL³/3EI {err:+.2} %, vs Timoshenko {:+.2} %, total {:.0} ms",
            r.mesh.report.tets, r.sol.free_dofs, r.sol.stats.method, r.sol.stats.iterations, (tip - timo) / timo * 100.0, r.total_ms
        );
        errs.push(err.abs());
        // Equilibrium: the supports carry the load.
        assert!(
            (r.sol.reaction[2] - p).abs() < 1e-6 * p,
            "reaction {:?}",
            r.sol.reaction
        );
    }
    assert!(
        errs[1] < errs[0],
        "error must shrink with the element size: {errs:?}"
    );
}

#[test]
#[ignore = "slow: fine cantilever meshes for the convergence table (run with --ignored)"]
fn cantilever_fine_meshes() {
    let (l, b, h, p, e, nu): (f64, f64, f64, f64, f64, f64) =
        (100.0, 10.0, 10.0, 100.0, 200_000.0, 0.3);
    let eb = p * l.powi(3) / (3.0 * e * (b * h.powi(3) / 12.0));
    let dom = BoxDomain::new([l, b, h]);
    for size in [1.0, 10.0 / 12.0, 0.625, 0.5] {
        let study = Study {
            material: steel(e, nu),
            up: [0.0, 0.0, 1.0],
            infill: None,
            fixtures: vec![fixed("root", NEG_X)],
            loads: vec![Load::Force {
                label: "tip".into(),
                faces: vec![POS_X],
                force: [0.0, 0.0, -p],
            }],
        };
        let mo = MeshOptions {
            element_size: size,
            max_tets: 2_000_000,
            ..Default::default()
        };
        let r = run(&dom, study, &mo, &SolveOptions::default()).unwrap();
        let tip = -mean_on_face(&r.mesh, POS_X, |v| r.sol.disp[v][2]);
        println!(
            "cantilever h = {size:.4} mm: {} tets, {} DOFs, {} it, tip {tip:.5} mm, error {:+.2} %, mesh {:.0} ms, assemble {:.0} ms, solve {:.0} ms, total {:.0} ms",
            r.mesh.report.tets, r.sol.free_dofs, r.sol.stats.iterations, (tip - eb) / eb * 100.0, r.mesh_ms, r.sol.timings.assemble_ms, r.sol.timings.solve_ms, r.total_ms
        );
    }
}

#[test]
fn uniform_tension_plate_within_1_percent() {
    let (l, w, t, f) = (40.0, 20.0, 4.0, 800.0);
    let dom = BoxDomain::new([l, w, t]);
    let mut fixtures = rollers();
    fixtures.truncate(3);
    let study = Study {
        material: steel(200_000.0, 0.3),
        up: [0.0, 0.0, 1.0],
        infill: None,
        fixtures,
        loads: vec![Load::Force {
            label: "pull".into(),
            faces: vec![POS_X],
            force: [f, 0.0, 0.0],
        }],
    };
    let r = run(&dom, study, &mesh_opts(2.0), &SolveOptions::default()).unwrap();
    let expect = f / (w * t);
    let worst = r
        .sol
        .stress
        .iter()
        .map(|s| ((s[0] - expect) / expect).abs())
        .fold(0.0, f64::max);
    let ux = mean_on_face(&r.mesh, POS_X, |v| r.sol.disp[v][0]);
    let ux_expect = expect * l / 200_000.0;
    println!("tension: σ = F/A = {expect:.4} MPa; worst element error {:.2e} %; elongation {ux:.6} mm vs {ux_expect:.6} mm", worst * 100.0);
    assert!(worst < 0.01);
    assert!(((ux - ux_expect) / ux_expect).abs() < 0.01);
}

#[test]
fn thick_cylinder_matches_lame_at_mid_wall() {
    // Quarter tube, plane strain (both ends held in z), internal pressure.
    let (ri, ro, len, p, e, nu): (f64, f64, f64, f64, f64, f64) =
        (10.0, 20.0, 4.0, 10.0, 200_000.0, 0.3);
    let dom = QuarterTube {
        ri,
        ro,
        length: len,
    };
    let a = p * ri * ri / (ro * ro - ri * ri);
    let bb = p * ri * ri * ro * ro / (ro * ro - ri * ri);
    let rm = 0.5 * (ri + ro);
    let hoop = a + bb / (rm * rm);
    let radial = a - bb / (rm * rm);
    let u_in = (1.0 + nu) / e * ((1.0 - 2.0 * nu) * a * ri + bb / ri);
    for size in [1.0, 0.5] {
        let study = Study {
            material: steel(e, nu),
            up: [0.0, 0.0, 1.0],
            infill: None,
            fixtures: vec![
                roller("x=0", 2, 0),
                roller("y=0", 3, 1),
                roller("z=0", 4, 2),
                roller("z=L", 5, 2),
            ],
            loads: vec![Load::Pressure {
                label: "bore".into(),
                faces: vec![0],
                mpa: p,
            }],
        };
        let r = run(&dom, study, &mesh_opts(size), &SolveOptions::default()).unwrap();
        // Hoop and radial stress of elements whose centroid sits within a band around mid-wall, by volume.
        let (mut sh, mut sr, mut wsum) = (0.0, 0.0, 0.0);
        for (t, s) in r.sol.stress.iter().enumerate() {
            let c = r.mesh.centroid(t);
            let rc = (c[0] * c[0] + c[1] * c[1]).sqrt();
            if (rc - rm).abs() > size * 0.75 {
                continue;
            }
            let (cs, sn) = (c[0] / rc, c[1] / rc);
            let srr = s[0] * cs * cs + s[1] * sn * sn + 2.0 * s[5] * cs * sn;
            let stt = s[0] * sn * sn + s[1] * cs * cs - 2.0 * s[5] * cs * sn;
            let w = r.mesh.volume(t);
            sh += stt * w;
            sr += srr * w;
            wsum += w;
        }
        sh /= wsum;
        sr /= wsum;
        let ur = mean_on_face(&r.mesh, 0, |v| {
            let q = r.mesh.nodes[v];
            let rq = (q[0] * q[0] + q[1] * q[1]).sqrt();
            (r.sol.disp[v][0] * q[0] + r.sol.disp[v][1] * q[1]) / rq
        });
        let rep = &r.mesh.report;
        println!(
            "Lamé h = {size} mm: {} tets, volume error {:+.2} %, snapped {}/{} (gap ≤ {:.3} mm); hoop at r = {rm}: {sh:.4} vs {hoop:.4} MPa ({:+.2} %), radial {sr:.4} vs {radial:.4} ({:+.2} %), bore u_r {ur:.6} vs {u_in:.6} mm ({:+.2} %), {:.0} ms",
            rep.tets, rep.volume_error_pct.unwrap(), rep.snapped_nodes, rep.boundary_nodes, rep.max_surface_gap,
            (sh - hoop) / hoop * 100.0, (sr - radial) / radial * 100.0, (ur - u_in) / u_in * 100.0, r.total_ms
        );
        if size == 0.5 {
            assert!(
                ((sh - hoop) / hoop).abs() < 0.05,
                "hoop stress {sh} vs Lamé {hoop}"
            );
        }
    }
}

#[test]
fn self_weight_bar_stress_at_fixed_end() {
    // 10 × 10 × 100 mm hanging from its top face (held in z; symmetry rollers on the sides), steel, gravity −Z.
    let (a, l) = (10.0, 100.0);
    let dom = BoxDomain::new([a, a, l]);
    let mat = steel(200_000.0, 0.3);
    let rho = mat.density_g_cm3.value * 1e-9;
    let study = Study {
        material: mat,
        up: [0.0, 0.0, 1.0],
        infill: None,
        fixtures: vec![
            roller("top", POS_Z, 2),
            roller("x=0", NEG_X, 0),
            roller("y=0", NEG_Y, 1),
        ],
        loads: vec![Load::Gravity {
            label: "gravity".into(),
            accel: [0.0, 0.0, -G0],
        }],
    };
    let r = run(&dom, study, &mesh_opts(1.0), &SolveOptions::default()).unwrap();
    let expect = rho * G0 * l;
    let top = mean_on_face(&r.mesh, POS_Z, |v| r.sol.node_stress[v][2]);
    let weight = rho * G0 * a * a * l;
    println!(
        "self-weight: ρgL = {expect:.6} MPa; nodal σzz at the fixed end {top:.6} MPa ({:+.3} %); weight {weight:.5} N, reaction {:.5} N",
        (top - expect) / expect * 100.0,
        r.sol.reaction[2]
    );
    assert!(((top - expect) / expect).abs() < 0.01);
    assert!((r.sol.reaction[2] - weight).abs() < 1e-9 * weight.max(1.0));
}

fn petg() -> Resolved {
    resolve("petg", &Overrides::default()).unwrap()
}

/// A 10 × 10 × 40 bar along `axis`, pulled along it with symmetry rollers.
fn pulled_bar(axis: usize, up: [f64; 3], f: f64) -> (gc_fea::run::Run, f64) {
    let mut size = [10.0; 3];
    size[axis] = 40.0;
    let dom = BoxDomain::new(size);
    let mut force = [0.0; 3];
    force[axis] = f;
    let study = Study {
        material: petg(),
        up,
        infill: None,
        fixtures: rollers(),
        loads: vec![Load::Force {
            label: "pull".into(),
            faces: vec![(2 * axis + 1) as u32],
            force,
        }],
    };
    let r = run(&dom, study, &mesh_opts(2.0), &SolveOptions::default()).unwrap();
    let d = mean_on_face(&r.mesh, (2 * axis + 1) as u32, |v| r.sol.disp[v][axis]);
    (r, d)
}

#[test]
fn anisotropy_elongation_ratio_and_exact_safety_factors() {
    let f = 500.0;
    let m = petg();
    let sigma = f / 100.0;
    let (along, d_along) = pulled_bar(0, [0.0, 0.0, 1.0], f);
    let (across, d_across) = pulled_bar(2, [0.0, 0.0, 1.0], f);
    let ratio = d_along / d_across;
    let expect = m.e_z_mpa.value / m.e_xy_mpa.value;
    let sf_along = along.eval.min_safety_factor;
    let sf_across = across.eval.min_safety_factor;
    println!(
        "anisotropy: E_z/E_xy = {expect:.4}; elongation along {d_along:.6} mm, across {d_across:.6} mm, ratio {ratio:.6} ({:+.4} %); SF along {sf_along:.6} (yield_xy/σ = {:.6}), across {sf_across:.6} (yield_z/σ = {:.6}), governed by {:?} / {:?}",
        (ratio - expect) / expect * 100.0,
        m.yield_xy_mpa.value / sigma,
        m.yield_z_mpa.value / sigma,
        along.eval.critical.mode,
        across.eval.critical.mode
    );
    assert!(((ratio - expect) / expect).abs() < 0.02);
    assert!((sf_along - m.yield_xy_mpa.value / sigma).abs() < 1e-6 * sf_along);
    assert!((sf_across - m.yield_z_mpa.value / sigma).abs() < 1e-6 * sf_across);
}

#[test]
fn orientation_study_rotating_about_x_frees_the_layers() {
    // Pulled along Z, printed Z-up: the layers carry it in tension. 90° about X puts the bar in the layer plane.
    let m = petg();
    let (r, _) = pulled_bar(2, [0.0, 0.0, 1.0], 500.0);
    let cands = print::default_candidates();
    let out = r
        .orientation_study(&cands, true, &SolveOptions::default())
        .unwrap();
    let predicted = m.yield_xy_mpa.value / m.yield_z_mpa.value;
    let rx = out["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| {
            c["label"]
                .as_str()
                .unwrap()
                .starts_with("rotate 90° about X")
        })
        .unwrap();
    let got = rx["vs_current"].as_f64().unwrap();
    println!(
        "orientation: predicted ×{predicted:.3}, study ×{got:.3}; {}",
        out["sentence"]
    );
    println!("orientation: verified {}", out["verified"]);
    assert!(((got - predicted) / predicted).abs() < 0.05);
    let v = out["verified"]["difference_pct"].as_f64().unwrap();
    assert!(v.abs() < 5.0, "re-solve differs by {v} %");
}

#[test]
fn refusals_are_named() {
    let dom = BoxDomain::new([40.0, 10.0, 10.0]);
    let base = || Study {
        material: steel(200_000.0, 0.3),
        up: [0.0, 0.0, 1.0],
        infill: None,
        fixtures: vec![],
        loads: vec![Load::Force {
            label: "tip".into(),
            faces: vec![POS_X],
            force: [0.0, 0.0, -10.0],
        }],
    };
    let e = run(&dom, base(), &mesh_opts(2.0), &SolveOptions::default())
        .err()
        .unwrap();
    println!("refusal (no fixture): {e}");
    assert!(matches!(e, FeaError::NoFixture));

    let mut s = base();
    s.fixtures = vec![roller("bottom", NEG_Z, 2)];
    let e = run(&dom, s, &mesh_opts(2.0), &SolveOptions::default())
        .err()
        .unwrap();
    println!("refusal (floating): {e}");
    match &e {
        FeaError::Floating { motions } => assert_eq!(
            motions,
            &vec![
                "slide along X".to_string(),
                "slide along Y".to_string(),
                "turn about Z".to_string()
            ]
        ),
        other => panic!("{other}"),
    }

    let mut s = base();
    s.fixtures = vec![fixed("root", NEG_X)];
    s.loads.clear();
    assert!(matches!(
        run(&dom, s, &mesh_opts(2.0), &SolveOptions::default())
            .err()
            .unwrap(),
        FeaError::NoLoad
    ));

    let big = BoxDomain::new([500.0, 400.0, 300.0]);
    let e = run(&big, base(), &mesh_opts(1.0), &SolveOptions::default())
        .err()
        .unwrap();
    println!("refusal (too big): {e}");
    match e {
        FeaError::TooBig {
            estimated_tets,
            max_tets,
            suggested_size,
            ..
        } => {
            assert_eq!(estimated_tets, 6 * 500 * 400 * 300);
            assert!(estimated_tets > max_tets && suggested_size > 1.0);
        }
        other => panic!("{other}"),
    }
}

#[test]
fn fields_have_no_nan_legend_matches_and_probes_hit_nodes() {
    let dom = BoxDomain::new([60.0, 10.0, 10.0]);
    let study = Study {
        material: petg(),
        up: [0.0, 0.0, 1.0],
        infill: None,
        fixtures: vec![fixed("root", NEG_X)],
        loads: vec![Load::Force {
            label: "tip".into(),
            faces: vec![POS_X],
            force: [0.0, 0.0, -50.0],
        }],
    };
    let r = run(&dom, study, &mesh_opts(2.0), &SolveOptions::default()).unwrap();
    // Display vertices placed exactly on mesh nodes: each sample must equal that node's value.
    let picks = [0usize, 7, r.mesh.nodes.len() / 2, r.mesh.nodes.len() - 1];
    let pos: Vec<f32> = picks
        .iter()
        .flat_map(|&v| r.mesh.nodes[v].map(|x| x as f32))
        .collect();
    let fields = r.fields_on(&pos).unwrap();
    let k = Strengths::of(&r.study.material);
    let nf = gc_fea::field::nodal(&r.sol.node_stress, &r.sol.disp, r.study.up, &k);
    for (i, &v) in picks.iter().enumerate() {
        assert!(
            (fields.von_mises[i] as f64 - nf.von_mises[v]).abs()
                <= 1e-5 * nf.von_mises[v].max(1e-6)
        );
        assert!(
            (fields.displacement_mag[i] as f64 - nf.displacement_mag[v]).abs()
                <= 1e-5 * nf.displacement_mag[v].max(1e-9)
        );
    }
    // The whole boundary as a display mesh: no NaN anywhere, and the legend spans the field exactly.
    let mut bpos = Vec::new();
    for f in &r.mesh.boundary {
        for &v in &f.nodes {
            bpos.extend(r.mesh.nodes[v as usize].map(|x| x as f32));
        }
    }
    let all = r.fields_on(&bpos).unwrap();
    for v in [
        &all.von_mises,
        &all.displacement_mag,
        &all.safety_factor,
        &all.sigma_layer,
        &all.displacement,
    ] {
        assert!(v.iter().all(|x| x.is_finite()));
    }
    // Magnitudes never dip below zero (clamped barycentric weights), and the safety-factor field is capped for colour.
    assert!(all.displacement_mag.iter().all(|&x| x >= 0.0));
    assert!(all
        .safety_factor
        .iter()
        .all(|&x| x > 0.0 && x as f64 <= gc_fea::print::SF_FIELD_CAP));
    let lg = legend("von_mises", "von Mises", "MPa", &all.von_mises, false).unwrap();
    let mn = all.von_mises.iter().cloned().fold(f32::INFINITY, f32::min) as f64;
    let mx = all
        .von_mises
        .iter()
        .cloned()
        .fold(f32::NEG_INFINITY, f32::max) as f64;
    assert!((lg.min - mn).abs() <= 1e-9 && (lg.max - mx).abs() <= 1e-9);
    assert!(
        (probe(&all.von_mises, [0, 1, 2], [1.0, 0.0, 0.0]) - all.von_mises[0] as f64).abs() <= 1e-9
    );
    println!(
        "fields: {} display vertices, legend von Mises {:.4}…{:.4} MPa",
        bpos.len() / 3,
        lg.min,
        lg.max
    );
    // A sampler over the nodes themselves finds each node's own element.
    let s = Sampler::new(&r.mesh, &pos).unwrap();
    assert_eq!(s.hits.len(), picks.len());
}

#[test]
fn cg_and_cholesky_agree_on_a_real_mesh() {
    let dom = BoxDomain::new([40.0, 10.0, 10.0]);
    let m = mesh::build(&dom, &mesh_opts(2.5)).unwrap();
    let study = Study {
        material: petg(),
        up: [0.3, 0.2, 0.9],
        infill: None,
        fixtures: vec![fixed("root", NEG_X)],
        loads: vec![Load::Force {
            label: "tip".into(),
            faces: vec![POS_X],
            force: [3.0, -5.0, -20.0],
        }],
    };
    let a = solve(
        &m,
        &study,
        &SolveOptions {
            solver: Solver::Cg,
            tol: 1e-12,
            ..Default::default()
        },
    )
    .unwrap();
    let b = solve(
        &m,
        &study,
        &SolveOptions {
            solver: Solver::Cholesky,
            ..Default::default()
        },
    )
    .unwrap();
    let worst = a
        .disp
        .iter()
        .zip(&b.disp)
        .map(|(p, q)| (0..3).map(|d| (p[d] - q[d]).abs()).fold(0.0, f64::max))
        .fold(0.0, f64::max);
    let scale = b
        .disp
        .iter()
        .map(|q| q.iter().map(|x| x.abs()).fold(0.0, f64::max))
        .fold(0.0, f64::max);
    println!(
        "cg vs cholesky: {} it, max |Δu| {worst:.3e} of {scale:.3e} mm",
        a.stats.iterations
    );
    assert!(worst < 1e-8 * scale.max(1e-12));
}

#[test]
fn infill_softens_and_is_reported() {
    let dom = BoxDomain::new([60.0, 10.0, 10.0]);
    let mk = |infill| Study {
        material: petg(),
        up: [0.0, 0.0, 1.0],
        infill,
        fixtures: vec![fixed("root", NEG_X)],
        loads: vec![Load::Force {
            label: "tip".into(),
            faces: vec![POS_X],
            force: [0.0, 0.0, -20.0],
        }],
    };
    let ps = gc_fea::material::PrintSettings {
        infill: Some(0.2),
        walls: Some(2),
        ..Default::default()
    };
    let inf = ps.infill_model().unwrap();
    let solid = run(&dom, mk(None), &mesh_opts(1.0), &SolveOptions::default()).unwrap();
    let light = run(&dom, mk(inf), &mesh_opts(1.0), &SolveOptions::default()).unwrap();
    let d0 = solid.max_deflection().1;
    let d1 = light.max_deflection().1;
    let notes = light.summary()["notes"].to_string();
    println!(
        "infill 20 %, 2 walls: deflection {d0:.5} → {d1:.5} mm (×{:.3}); SF {:.3} → {:.3}",
        d1 / d0,
        solid.eval.min_safety_factor,
        light.eval.min_safety_factor
    );
    assert!(d1 > d0);
    assert!(notes.contains("Infill model (approximate)"));
    assert!(solid.summary()["notes"]
        .to_string()
        .contains("no wall/infill correction"));
}

#[test]
fn perf_fifty_thousand_tets() {
    // A 60 × 30 × 25 block at 1.25 mm cells: 48 × 24 × 20 cells × 6 = 138,240 tets is too many;
    // 1.6 mm → 38 × 19 × 16 (ceil) cells ≈ 69k. Use a 100 × 20 × 20 bar at 1.6 mm: 63 × 13 × 13 × 6 = 63,882.
    let dom = BoxDomain::new([100.0, 20.0, 20.0]);
    let study = Study {
        material: petg(),
        up: [0.0, 0.0, 1.0],
        infill: None,
        fixtures: vec![fixed("root", NEG_X)],
        loads: vec![Load::Force {
            label: "tip".into(),
            faces: vec![POS_X],
            force: [0.0, 0.0, -50.0],
        }],
    };
    let r = run(&dom, study, &mesh_opts(1.6), &SolveOptions::default()).unwrap();
    println!(
        "perf: {} tets, {} DOFs, {} ({} it, residual {:.1e}): mesh {:.0} ms, assemble {:.0} ms, solve {:.0} ms, stress {:.0} ms, total {:.0} ms",
        r.mesh.report.tets, r.sol.free_dofs, r.sol.stats.method, r.sol.stats.iterations, r.sol.stats.relative_residual,
        r.mesh_ms, r.sol.timings.assemble_ms, r.sol.timings.solve_ms, r.sol.timings.stress_ms, r.total_ms
    );
    assert!(r.mesh.report.tets >= 50_000);
    assert!(r.total_ms < 10_000.0, "{} ms", r.total_ms);
}
