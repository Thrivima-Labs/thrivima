//! The internal test solver against closed-form beam theory, and its
//! determinism. These numbers justify trusting it for the optimiser tests.

use gc_gen::eval::Density;
use gc_gen::test_solver::TestSolver;
use gc_gen::{Bcs, Eval, Grid, Material};

fn petg() -> Material {
    Material::preset("petg").unwrap()
}

/// Cantilever L x b x b, clamped at x = 0, tip load P (-y) spread over the
/// tip face with bilinear consistent weights.
fn cantilever(n_len: usize, n_dep: usize, l: f64, b: f64, p: f64) -> (Bcs, Vec<usize>) {
    let h = b / n_dep as f64;
    assert!((l / h - n_len as f64).abs() < 1e-9);
    let g = Grid::new(n_len, n_dep, n_dep, h, [0.0; 3]);
    let mut bcs = Bcs::new(g, petg());
    let mut tip = Vec::new();
    let mut wsum = 0.0;
    let mut w = Vec::new();
    for k in 0..=n_dep {
        for j in 0..=n_dep {
            bcs.fix_node(g.node(0, j, k));
            let wj = if j == 0 || j == n_dep { 0.5 } else { 1.0 };
            let wk = if k == 0 || k == n_dep { 0.5 } else { 1.0 };
            let n = g.node(n_len, j, k);
            tip.push(n);
            w.push(wj * wk);
            wsum += wj * wk;
        }
    }
    for (n, wi) in tip.iter().zip(&w) {
        bcs.loads.push((*n, [0.0, -p * wi / wsum, 0.0]));
    }
    (bcs, tip)
}

#[test]
fn cantilever_matches_timoshenko_beam() {
    let (l, b, p): (f64, f64, f64) = (100.0, 10.0, 100.0);
    let m = petg();
    let i = b.powi(4) / 12.0;
    let gmod = m.e_mpa / (2.0 * (1.0 + m.nu));
    let theory = p * l.powi(3) / (3.0 * m.e_mpa * i) + p * l / (5.0 / 6.0 * gmod * b * b);
    let solver = TestSolver::default();
    let mut errs = Vec::new();
    for (nl, nd) in [(40, 4), (80, 8)] {
        let (bcs, tip) = cantilever(nl, nd, l, b, p);
        let rho = vec![1.0f32; bcs.grid.n_elems()];
        let t0 = std::time::Instant::now();
        let f = solver.solve(Density::Field(&rho), &bcs);
        let dt = t0.elapsed().as_millis();
        let defl = -tip.iter().map(|n| f.u[3 * n + 1]).sum::<f64>() / tip.len() as f64;
        let err = (defl - theory) / theory;
        println!(
            "cantilever {nl}x{nd}x{nd}: tip {defl:.4} mm vs Timoshenko {theory:.4} mm ({:+.2} %), {} PCG iterations, residual {:.1e}, {dt} ms",
            100.0 * err,
            f.iterations,
            f.residual
        );
        // Work balance: compliance = P * tip deflection.
        assert!((f.compliance - p * defl).abs() / f.compliance < 1e-3);
        errs.push(err);
        // Root bending stress: sigma = M c / I = P L (b/2) / I, at the first
        // element row (centroid half an element in) the expected value is
        // P (L - h/2) (b/2 - h/2) / I.
        let g = bcs.grid;
        let e = g.elem(0, nd - 1, 0);
        let expect = p * (l - g.h / 2.0) * (b / 2.0 - g.h / 2.0) / i;
        let sxx = f.stress[e][0];
        println!("  root sxx {sxx:.2} MPa vs beam {expect:.2} MPa");
        assert!(
            (sxx - expect).abs() / expect < 0.25,
            "root stress {sxx} vs {expect}"
        );
    }
    // Fully integrated bricks lock in bending: coarse is stiffer, refinement
    // converges toward theory.
    assert!(
        errs[1].abs() < 0.08,
        "8-element-deep beam within 8 % (got {:.2} %)",
        100.0 * errs[1]
    );
    assert!(errs[1].abs() < errs[0].abs(), "refinement converges");
}

#[test]
fn solves_are_bit_identical() {
    let (bcs, _) = cantilever(100, 10, 100.0, 10.0, 100.0);
    let rho: Vec<f32> = (0..bcs.grid.n_elems())
        .map(|e| 0.3 + 0.7 * ((e * 7919) % 13) as f32 / 13.0)
        .collect();
    let a = TestSolver::default().solve(Density::Field(&rho), &bcs);
    let single = TestSolver {
        threads: 1,
        ..Default::default()
    };
    let b = single.solve(Density::Field(&rho), &bcs);
    assert_eq!(a.u, b.u, "thread count must not change the result");
    assert_eq!(a.compliance.to_bits(), b.compliance.to_bits());
}
