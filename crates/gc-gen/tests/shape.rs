//! Shape studies without a kernel: the variable space (mirror, pins,
//! refusals), CMA-ES on a known function, a deterministic synthetic study,
//! and the gc-fea evaluator against the internal test solver.

use gc_gen::cma::{self, CmaOptions};
use gc_gen::eval::Density;
use gc_gen::fea_eval::FeaEval;
use gc_gen::shape::{
    self, Cage, Limits, Mirror, ShapeEval, ShapeObjective, ShapeOptions, Variables, V3,
};
use gc_gen::test_solver::TestSolver;
use gc_gen::trace::Control;
use gc_gen::{Bcs, Eval, Grid, Material};

fn cage() -> Cage {
    Cage {
        dims: [3, 3, 3],
        origin: [0.0, -20.0, 0.0],
        size: [70.0, 40.0, 70.0],
    }
}

#[test]
fn mirror_and_pins_shape_the_variables() {
    let c = cage();
    let mut pinned = vec![false; c.n()];
    // A symmetric pair and one handle on the plane.
    pinned[c.idx(2, 0, 0)] = true;
    pinned[c.idx(2, 2, 0)] = true;
    pinned[c.idx(0, 1, 2)] = true;
    let v = Variables::new(
        c.clone(),
        12.8,
        pinned.clone(),
        Some(Mirror {
            axis: 1,
            position_mm: 0.0,
        }),
    )
    .unwrap();
    // 27 handles: 9 images (j = 2), 9 masters (j = 0, 3 vars), 9 on the
    // plane (j = 1, 2 vars: no y). Pinned: one master (3 vars), one on-plane (2).
    assert_eq!(v.len(), 8 * 3 + 8 * 2, "variables {:?}", v.vars);
    let x: Vec<f64> = (0..v.len()).map(|i| (i as f64 * 0.37).sin()).collect();
    let o = v.offsets(&x);
    for h in 0..c.n() {
        let [i, j, k] = c.ijk(h);
        let m = c.idx(i, 2 - j, k);
        assert_eq!(o[h][0], o[m][0]);
        assert_eq!(o[h][1], -o[m][1]);
        assert_eq!(o[h][2], o[m][2]);
        if j == 1 {
            assert_eq!(o[h][1], 0.0, "a handle on the mirror plane keeps its y");
        }
        if pinned[h] {
            assert_eq!(o[h], [0.0; 3], "pinned handle {:?} stays", c.ijk(h));
        }
        assert!(o[h].iter().all(|v| v.abs() <= 12.8));
    }
    let moves = v.lattice_moves(&o);
    assert!(moves.len() <= 27 - 3);
    println!(
        "{} variables, {} moved handles, fairness {:.4}, max second difference {:.3} of the bound",
        v.len(),
        moves.len(),
        v.fairness(&o),
        v.max_second_difference(&o)
    );
}

#[test]
fn a_pinned_handle_whose_mirror_is_free_is_refused() {
    let c = cage();
    let mut pinned = vec![false; c.n()];
    pinned[c.idx(2, 0, 0)] = true;
    let e = Variables::new(
        c.clone(),
        10.0,
        pinned,
        Some(Mirror {
            axis: 1,
            position_mm: 0.0,
        }),
    )
    .unwrap_err()
    .to_string();
    println!("{e}");
    assert!(
        e.contains("pinned-handle conflict") && e.contains("[2, 0, 0]") && e.contains("[2, 2, 0]"),
        "{e}"
    );
    let e = Variables::new(c.clone(), 10.0, vec![true; c.n()], None)
        .unwrap_err()
        .to_string();
    assert!(e.contains("every one of the 27 handles is pinned"), "{e}");
    let e = Variables::new(
        c,
        10.0,
        vec![false; 27],
        Some(Mirror {
            axis: 1,
            position_mm: 5.0,
        }),
    )
    .unwrap_err()
    .to_string();
    assert!(e.contains("not the middle of the lattice"), "{e}");
}

#[test]
fn a_plan_over_the_solve_cap_is_refused_with_the_number() {
    let o = ShapeOptions {
        max_solves: 100,
        ..Default::default()
    };
    let e = shape::check_budget(40, &o).unwrap_err().to_string();
    let (planned, stages) = shape::planned_solves(40, &o);
    println!("{e}; stages {stages:?}");
    assert!(
        e.contains(&format!("up to {planned} solves")) && e.contains("budget of 100"),
        "{e}"
    );
}

#[test]
fn bernstein_weights_reproduce_the_lattice() {
    let c = cage();
    for p in [
        [0.0, -20.0, 0.0],
        [35.0, 0.0, 35.0],
        [70.0, 20.0, 70.0],
        [12.0, 3.0, 61.0],
    ] {
        let w = c.weights(p);
        assert!((w.iter().sum::<f64>() - 1.0).abs() < 1e-12);
        // Linear precision: moving every handle by its own position maps p to 2p - origin… i.e. the identity map.
        let offs: Vec<V3> = (0..c.n()).map(|h| c.node(h)).collect();
        let d = c.displacement(&offs, p);
        for a in 0..3 {
            assert!((d[a] - p[a]).abs() < 1e-9, "{p:?} → {d:?}");
        }
    }
}

#[test]
fn cma_es_minimises_an_ill_conditioned_ellipsoid() {
    let n = 12;
    let f = |x: &[f64]| -> f64 {
        x.iter()
            .enumerate()
            .map(|(i, v)| 10f64.powf(3.0 * i as f64 / (n - 1) as f64) * (v - 0.1).powi(2))
            .sum()
    };
    let x0 = vec![0.6; n];
    let o = CmaOptions {
        sigma0: 0.3,
        max_generations: 300,
        stall_generations: 1000,
        min_sigma: 1e-6,
        seed: 7,
        ..Default::default()
    };
    let mut batch = |xs: &[Vec<f64>]| xs.iter().map(|x| (f(x), ())).collect::<Vec<_>>();
    let r = cma::minimize(&mut batch, &x0, &o, 100_000, &Control::none(), "ellipsoid");
    println!(
        "ellipsoid n={n}: f {:.3e} → {:.3e} in {} generations ({} evals), λ {}, μ_eff {:.2}, σ {:.3} → {:.2e}, capped {} times, condition {:.1e}, stop: {}",
        f(&x0), r.f, r.trace.iterations, r.trace.eval_calls, r.cma.lambda, r.cma.mu_eff, r.cma.sigma[0], r.cma.sigma.last().unwrap(), r.cma.sigma_capped, r.cma.condition, r.trace.stop_reason
    );
    assert!(r.f < 1e-6 * f(&x0), "f {}", r.f);
    assert!(
        r.cma.sigma.windows(2).all(|w| w[1] <= w[0]),
        "σ never grows with monotone_sigma"
    );
    assert!(
        r.cma.best.windows(2).all(|w| w[1] <= w[0]),
        "best objective never rises"
    );
    assert_eq!(r.cma.lambda, 4 + (3.0 * (n as f64).ln()).floor() as usize);
    assert!(
        r.cma.condition > 100.0,
        "the covariance learned the scaling: condition {}",
        r.cma.condition
    );
}

/// A part whose mass falls as handles move inward and whose safety factor
/// falls with it: the study must stop at the target, and do it the same
/// way twice.
struct Synthetic {
    vars: Variables,
}

impl ShapeObjective for Synthetic {
    fn evaluate(&self, o: &[V3]) -> ShapeEval {
        let c = &self.vars.cage;
        let mid = [35.0, 0.0, 35.0];
        // Mean inward move as a fraction of the bound, weighted per handle.
        let mut inward = 0.0;
        for (h, v) in o.iter().enumerate() {
            let p = c.node(h);
            let d: V3 = std::array::from_fn(|a| mid[a] - p[a]);
            let l = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt().max(1e-9);
            inward += (v[0] * d[0] + v[1] * d[1] + v[2] * d[2]) / l / self.vars.max_move_mm;
        }
        inward /= c.n() as f64;
        let rough = self.vars.fairness(o);
        let mass = 155.39 * (1.0 - 0.6 * inward + 0.01 * rough);
        let sf = 6.0 * (1.0 - 1.6 * inward.max(0.0)) - 0.5 * rough;
        ShapeEval {
            ok: true,
            mass_g: mass,
            volume_mm3: mass / 1.27 * 1000.0,
            safety_factor: sf,
            thinnest_mm: 3.0,
            thinnest_p1_mm: 3.0,
            fits_build_volume: true,
            handle_utilisation: vec![1.0 / sf.max(1e-3); c.n()],
            ..Default::default()
        }
    }
}

fn limits() -> Limits {
    Limits {
        target_sf: 2.0,
        source_mass_g: 155.39,
        target_mass_g: None,
        min_member_mm: 0.8,
        max_overhang_frac: 0.05,
        require_build_volume: true,
        fair_bound: shape::FAIR_BOUND,
    }
}

#[test]
fn a_synthetic_study_stops_at_the_target_and_repeats_bit_for_bit() {
    let c = cage();
    let vars = Variables::new(
        c.clone(),
        12.8,
        vec![false; c.n()],
        Some(Mirror {
            axis: 1,
            position_mm: 0.0,
        }),
    )
    .unwrap();
    let obj = Synthetic { vars: vars.clone() };
    let o = ShapeOptions {
        cma: CmaOptions {
            max_generations: 12,
            seed: 42,
            ..Default::default()
        },
        nm_evals: 60,
        ..Default::default()
    };
    let a = shape::run(&obj, &vars, &limits(), &o, &Control::none()).unwrap();
    let b = shape::run(&obj, &vars, &limits(), &o, &Control::none()).unwrap();
    let bits = |x: &[f64]| x.iter().map(|v| v.to_bits()).collect::<Vec<_>>();
    assert_eq!(
        bits(&a.polished.x),
        bits(&b.polished.x),
        "same seed, same offsets bit for bit"
    );
    for t in &a.traces {
        println!(
            "{}: {} iterations, {} solves, stop: {}",
            t.algorithm, t.iterations, t.eval_calls, t.stop_reason
        );
    }
    println!(
        "source {:.2} g SF {:.2}; greedy {:.2} g SF {:.2}; CMA-ES {:.2} g SF {:.2}; polished {:.2} g SF {:.2} ({} solves of {} planned); σ {:?}",
        a.source.eval.mass_g, a.source.eval.safety_factor, a.greedy.eval.mass_g, a.greedy.eval.safety_factor, a.cma.eval.mass_g, a.cma.eval.safety_factor,
        a.polished.eval.mass_g, a.polished.eval.safety_factor, a.solves, a.planned_solves, a.cma_trace.sigma
    );
    assert!(
        a.polished.eval.safety_factor >= 1.97,
        "SF {}",
        a.polished.eval.safety_factor
    );
    assert!(
        a.polished.eval.mass_g < 0.9 * a.source.eval.mass_g,
        "mass {}",
        a.polished.eval.mass_g
    );
    assert!(a.greedy.terms.total <= a.source.terms.total);
    assert!(
        a.polished.terms.total <= a.cma.terms.total && a.cma.terms.total <= a.greedy.terms.total
    );
    assert!(a.cma_trace.sigma.windows(2).all(|w| w[1] <= w[0]));
    assert!(a.cma_trace.best.windows(2).all(|w| w[1] <= w[0]));
    assert!(a.solves <= a.planned_solves);
}

// ---------------------------------------------------------------- gc-fea behind Eval

fn cantilever(n_len: usize, n_dep: usize, l: f64, b: f64, p: f64) -> (Bcs, Vec<usize>) {
    let h = b / n_dep as f64;
    let g = Grid::new(n_len, n_dep, n_dep, h, [0.0; 3]);
    let _ = l;
    let mut bcs = Bcs::new(g, Material::preset("petg").unwrap());
    let mut tip = Vec::new();
    let mut w = Vec::new();
    for k in 0..=n_dep {
        for j in 0..=n_dep {
            bcs.fix_node(g.node(0, j, k));
            let wj = if j == 0 || j == n_dep { 0.5 } else { 1.0 };
            let wk = if k == 0 || k == n_dep { 0.5 } else { 1.0 };
            tip.push(g.node(n_len, j, k));
            w.push(wj * wk);
        }
    }
    let ws: f64 = w.iter().sum();
    for (n, wi) in tip.iter().zip(&w) {
        bcs.loads.push((*n, [0.0, -p * wi / ws, 0.0]));
    }
    (bcs, tip)
}

#[test]
fn gc_fea_eval_against_beam_theory_and_the_test_solver() {
    let (l, b, p): (f64, f64, f64) = (100.0, 10.0, 100.0);
    let m = Material::preset("petg").unwrap();
    let i = b.powi(4) / 12.0;
    let gmod = m.e_mpa / (2.0 * (1.0 + m.nu));
    let theory = p * l.powi(3) / (3.0 * m.e_mpa * i) + p * l / (5.0 / 6.0 * gmod * b * b);
    let (bcs, tip) = cantilever(80, 8, l, b, p);
    let tip_defl = |u: &[f64]| -tip.iter().map(|n| u[3 * n + 1]).sum::<f64>() / tip.len() as f64;
    let t0 = std::time::Instant::now();
    let fe = FeaEval::default().solve(Density::Solid, &bcs);
    let fe_ms = t0.elapsed().as_millis();
    let ts = TestSolver::default().solve(Density::Solid, &bcs);
    let (df, dt) = (tip_defl(&fe.u), tip_defl(&ts.u));
    // Root stress: σ = M c / I at the clamp, from beam theory.
    let sigma_root = p * l * (b / 2.0) / i;
    let g = bcs.grid;
    let root_max = |f: &gc_gen::Field| {
        (0..g.n_elems())
            .filter(|&e| g.elem_ijk(e).0 == 1)
            .map(|e| f.von_mises(e))
            .fold(0.0, f64::max)
    };
    println!(
        "cantilever 80x8x8 PETG (E {} MPa): tip gc-fea {df:.4} mm, test solver {dt:.4} mm, Timoshenko {theory:.4} mm ({:+.1} % / {:+.1} %); \
         second-column max von Mises gc-fea {:.2} MPa, test solver {:.2} MPa, beam M c / I at the root {sigma_root:.2} MPa; gc-fea {} PCG iterations, {fe_ms} ms",
        m.e_mpa,
        100.0 * (df - theory) / theory,
        100.0 * (dt - theory) / theory,
        root_max(&fe),
        root_max(&ts),
        fe.iterations
    );
    // Linear tetrahedra are stiffer in bending than bricks; both within 25 % of theory at 8 through the depth.
    assert!((df - theory).abs() / theory < 0.25 && (dt - theory).abs() / theory < 0.25);
    assert!(fe.residual <= 1e-6);
    // Density::Solid is exactly the unit field, and a Field of ones agrees.
    let ones = vec![1.0f32; g.n_elems()];
    let f1 = FeaEval::default().solve(Density::Field(&ones), &bcs);
    assert!((f1.compliance - fe.compliance).abs() <= 1e-9 * fe.compliance);
    // Deterministic across thread counts.
    let single = FeaEval {
        threads: 1,
        ..Default::default()
    }
    .solve(Density::Solid, &bcs);
    assert_eq!(single.compliance.to_bits(), fe.compliance.to_bits());
}

/// The safety factor is gc-fea's criterion; the old gc-gen stand-in
/// (min(Y_xy/σ_vm, Y_z/σ_bb), no shear term) is computed here only to state
/// how far it was from the one implementation now used.
#[test]
fn safety_uses_gc_feas_criterion_and_the_old_stand_in_delta_is_stated() {
    let (bcs, _) = cantilever(40, 4, 100.0, 10.0, 100.0);
    let f = TestSolver::default().solve(Density::Solid, &bcs);
    let m = &bcs.material;
    let g = bcs.grid;
    let ones = vec![1.0; g.n_elems()];
    // Printed standing up (layers across the beam's axis), so bending opens
    // the layer bond and the inter-layer terms govern.
    let up = [1.0, 0.0, 0.0];
    let s = gc_gen::safety::layer_safety(&f, m, up, &ones, &ones, |e| g.elem_centre(e));
    // The same number straight from gc-fea.
    let k = m.strengths();
    let direct = f
        .stress
        .iter()
        .map(|st| gc_fea::print::safety(gc_fea::print::utilisation(st, up, &k).u))
        .fold(f64::INFINITY, f64::min);
    assert_eq!(
        s.safety_factor.to_bits(),
        direct.to_bits(),
        "one implementation, one answer"
    );
    // The stand-in, with gc-gen's former PETG numbers (Y_xy 45, Y_z 28 MPa).
    let old = f
        .stress
        .iter()
        .map(|st| {
            let vm = gc_gen::eval::von_mises(st);
            let bb = st[0].max(0.0);
            (45.0 / vm).min(if bb > 0.0 { 28.0 / bb } else { f64::INFINITY })
        })
        .fold(f64::INFINITY, f64::min);
    println!(
        "cantilever 40x4x4 printed standing, 100 N: gc-fea criterion SF {:.3} ({}), gc-fea PETG Y_xy {} Y_z {} S_z {:.2} MPa; former stand-in SF {:.3} ({:+.1} %)",
        s.safety_factor,
        s.governing,
        k.y_xy,
        k.y_z,
        k.s_z,
        old,
        100.0 * (old - s.safety_factor) / s.safety_factor
    );
}
