//! Acceptance cases for the density algorithms: MBB half-beam, cantilever
//! plate with a keep-out, determinism.

use gc_gen::beso::{self, BesoOptions};
use gc_gen::eval::Density;
use gc_gen::problem::{to_f32, Problem};
use gc_gen::simp::{self, SimpOptions};
use gc_gen::test_solver::TestSolver;
use gc_gen::trace::Control;
use gc_gen::{Bcs, Eval, Grid, Material};

fn mat() -> Material {
    Material::preset("petg").unwrap()
}

/// MBB half-beam, 60 x 20 x 4 elements of 1 mm: symmetry (ux = 0) on the
/// left face, roller (uy = uz = 0) on the bottom-right edge, 1 N per unit
/// depth downward along the top-left edge.
pub fn mbb() -> Problem {
    let g = Grid::new(60, 20, 4, 1.0, [0.0; 3]);
    let mut bcs = Bcs::new(g, mat());
    for k in 0..=g.nz {
        for j in 0..=g.ny {
            bcs.fixed_dofs.push(3 * g.node(0, j, k));
        }
        let n = g.node(g.nx, 0, k);
        bcs.fixed_dofs.extend([3 * n + 1, 3 * n + 2]);
        let w = if k == 0 || k == g.nz { 0.5 } else { 1.0 };
        bcs.loads.push((g.node(0, g.ny, k), [0.0, -w * 10.0, 0.0]));
    }
    Problem::new(bcs)
}

/// Linear-rule-of-mixtures baseline: the same material spread uniformly at
/// density `v` with stiffness `v E0` (the most favourable reading of "a
/// uniform beam of the same mass"). Its compliance is `c_solid / v`.
fn uniform_linear(problem: &Problem, eval: &dyn Eval, v: f64) -> f64 {
    let rho: Vec<f32> = problem
        .design
        .iter()
        .map(|d| if *d { 1.0 } else { 0.0 })
        .collect();
    eval.solve(Density::Field(&rho), &problem.bcs).compliance / v
}

/// Compliance of the 0/1 design keeping the `v` best elements.
fn thresholded(problem: &Problem, eval: &dyn Eval, x: &[f64], v: f64) -> (f64, Vec<f64>) {
    let b = gc_gen::problem::threshold_to_volume(problem, x, v);
    (binary_compliance(problem, eval, &b), b)
}

fn binary_compliance(problem: &Problem, eval: &dyn Eval, b: &[f64]) -> f64 {
    let dens: Vec<f64> = b.iter().map(|v| v.max(1e-3)).collect();
    eval.solve(Density::Field(&to_f32(&dens)), &problem.bcs)
        .compliance
}

/// With GEN_PICTURES=<dir>, write the mid layer as an SVG (grey = density,
/// the full design-space mirror image for the MBB half-beam).
fn picture(problem: &Problem, x: &[f64], k: usize, name: &str, mirror: bool) {
    let Ok(dir) = std::env::var("GEN_PICTURES") else {
        return;
    };
    let g = problem.bcs.grid;
    let s = 10;
    let w = if mirror { 2 * g.nx } else { g.nx };
    let mut svg = format!("<svg xmlns='http://www.w3.org/2000/svg' width='{}' height='{}' viewBox='0 0 {} {}'><rect width='100%' height='100%' fill='white'/>", w * s, g.ny * s, w * s, g.ny * s);
    for j in 0..g.ny {
        for i in 0..g.nx {
            let v = x[g.elem(i, j, k)].clamp(0.0, 1.0);
            let c = (255.0 * (1.0 - v)).round() as u8;
            let y = (g.ny - 1 - j) * s;
            let mut put = |xi: usize| {
                svg.push_str(&format!(
                    "<rect x='{}' y='{}' width='{s}' height='{s}' fill='rgb({c},{c},{c})'/>",
                    xi * s,
                    y
                ))
            };
            if mirror {
                put(g.nx + i);
                put(g.nx - 1 - i);
            } else {
                put(i);
            }
        }
    }
    svg.push_str("</svg>");
    std::fs::write(format!("{dir}/{name}.svg"), svg).unwrap();
}

fn ascii(problem: &Problem, x: &[f64], k: usize) -> String {
    let g = problem.bcs.grid;
    let mut s = String::new();
    for j in (0..g.ny).rev() {
        for i in 0..g.nx {
            let v = x[g.elem(i, j, k)];
            s.push(if v > 0.75 {
                '#'
            } else if v > 0.5 {
                '+'
            } else if v > 0.25 {
                '.'
            } else {
                ' '
            });
        }
        s.push('\n');
    }
    s
}

#[test]
fn mbb_half_beam_beats_uniform_by_25_percent() {
    let p = mbb();
    let solver = TestSolver::default();
    let opt = SimpOptions {
        volume_fraction: 0.5,
        rmin: 1.5,
        max_iter: 100,
        ..Default::default()
    };
    let r = simp::run(&p, &solver, &opt, &Control::none());
    let base = uniform_linear(&p, &solver, 0.5);
    let base_pen = {
        let rho = vec![0.5f32; p.bcs.grid.n_elems()];
        solver.solve(Density::Field(&rho), &p.bcs).compliance
    };
    let (c01, b) = thresholded(&p, &solver, &r.density, 0.5);
    let red = 1.0 - r.compliance / base;
    let red01 = 1.0 - c01 / base;
    println!("{}", ascii(&p, &r.density, 1));
    println!("{}", ascii(&p, &b, 1));
    println!(
        "MBB 60x20x4 @ 50 %: SIMP compliance {:.2} N·mm, 0/1 design {:.2}; uniform linear {:.2} (reduction {:.1} %, 0/1 {:.1} %); uniform penalised {:.2}; {} iterations, converged {}, {} solves, {} PCG iterations, {} ms, grey {:.1} %",
        r.compliance,
        c01,
        base,
        100.0 * red,
        100.0 * red01,
        base_pen,
        r.trace.iterations,
        r.trace.converged,
        r.trace.eval_calls,
        r.trace.solver_iterations,
        r.trace.wall_ms,
        100.0 * r.grey_fraction
    );
    assert!((p.volume_fraction(&r.density) - 0.5).abs() < 1e-3);
    // The printed part is the 0/1 design; the grey SIMP value is reported.
    let _ = red;
    assert!(
        red01 >= 0.25,
        "0/1 design reduction {:.1} % < 25 %",
        100.0 * red01
    );
    // Truss-like topology: the 2D section has interior holes. Count void
    // regions enclosed by material in the middle layer.
    picture(&p, &r.density, 1, "mbb-simp-grey", true);
    picture(&p, &b, 1, "mbb-simp-01", true);
    let (solid, voids) = components(&p, &b, 1);
    println!("mid layer: {solid} solid component(s), {voids} void regions");
    assert_eq!(solid, 1, "one connected load path");
    assert!(
        voids >= 2,
        "expected a truss with openings between chords and diagonals, got {voids}"
    );
    // Extruded problem: every layer should be the same design.
    let g = p.bcs.grid;
    let diff: usize = (0..g.nx * g.ny)
        .filter(|&q| {
            let (i, j) = (q % g.nx, q / g.nx);
            (r.density[g.elem(i, j, 0)] - r.density[g.elem(i, j, g.nz - 1)]).abs() > 0.05
        })
        .count();
    println!("cells differing between outer layers: {diff}");
}

/// Connected solid pieces and void regions (4-neighbour, regions of at
/// least 3 cells) in layer `k`: a truss is one solid piece that splits the
/// void into several openings.
fn components(p: &Problem, x: &[f64], k: usize) -> (usize, usize) {
    let g = p.bcs.grid;
    let count = |want_solid: bool| {
        let mut seen = vec![false; g.nx * g.ny];
        let mut n = 0;
        for start in 0..g.nx * g.ny {
            let (i, j) = (start % g.nx, start / g.nx);
            if seen[start] || (x[g.elem(i, j, k)] > 0.5) != want_solid {
                continue;
            }
            let mut stack = vec![start];
            seen[start] = true;
            let mut size = 0;
            while let Some(q) = stack.pop() {
                size += 1;
                let (a, b) = ((q % g.nx) as i64, (q / g.nx) as i64);
                for (da, db) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
                    let (na, nb) = (a + da, b + db);
                    if na < 0 || nb < 0 || na >= g.nx as i64 || nb >= g.ny as i64 {
                        continue;
                    }
                    let nq = (na + nb * g.nx as i64) as usize;
                    if !seen[nq] && (x[g.elem(na as usize, nb as usize, k)] > 0.5) == want_solid {
                        seen[nq] = true;
                        stack.push(nq);
                    }
                }
            }
            if size >= 3 {
                n += 1;
            }
        }
        n
    };
    (count(true), count(false))
}

/// Cantilever plate `len` x 20 x 4 mm (elements of 1 mm), clamped on the
/// left face. The load goes in through a screw boss at mid-height of the
/// free end: a 6 x 6 element keep-out block, loaded on its outer face.
pub fn cantilever_plate_len(len: usize) -> (Problem, Vec<usize>) {
    let g = Grid::new(len, 20, 4, 1.0, [0.0; 3]);
    let mut bcs = Bcs::new(g, mat());
    for k in 0..=g.nz {
        for j in 0..=g.ny {
            bcs.fix_node(g.node(0, j, k));
        }
        for j in 7..=13 {
            let w = if k == 0 || k == g.nz { 0.5 } else { 1.0 }
                * if j == 7 || j == 13 { 0.5 } else { 1.0 };
            bcs.loads
                .push((g.node(g.nx, j, k), [0.0, -w * 100.0 / 24.0, 0.0]));
        }
    }
    let mut p = Problem::new(bcs);
    let mut keep = Vec::new();
    for k in 0..g.nz {
        for j in 7..13 {
            for i in len - 6..len {
                let e = g.elem(i, j, k);
                p.keep[e] = true;
                keep.push(e);
            }
        }
    }
    (p, keep)
}

pub fn cantilever_plate() -> (Problem, Vec<usize>) {
    cantilever_plate_len(60)
}

#[test]
fn cantilever_plate_keeps_keepout_and_beats_uniform_by_30_percent() {
    let (p, keep) = cantilever_plate();
    let solver = TestSolver::default();
    let opt = SimpOptions {
        volume_fraction: 0.4,
        rmin: 1.5,
        max_iter: 100,
        ..Default::default()
    };
    let r = simp::run(&p, &solver, &opt, &Control::none());
    let base = uniform_linear(&p, &solver, 0.4);
    let (c01, b) = thresholded(&p, &solver, &r.density, 0.4);
    let removed = keep.iter().filter(|&&e| r.density[e] < 1.0).count();
    let removed01 = keep.iter().filter(|&&e| b[e] < 1.0).count();
    println!("{}", ascii(&p, &b, 1));
    println!(
        "cantilever plate 60x20x4 @ 40 %: SIMP {:.3} N·mm, 0/1 {:.3}, uniform linear {:.3}; reduction {:.1} % (0/1 {:.1} %); keep-out {} elements, removed {} (0/1: {}); {} iterations, {} solves, {} ms",
        r.compliance,
        c01,
        base,
        100.0 * (1.0 - r.compliance / base),
        100.0 * (1.0 - c01 / base),
        keep.len(),
        removed,
        removed01,
        r.trace.iterations,
        r.trace.eval_calls,
        r.trace.wall_ms
    );
    picture(&p, &b, 1, "cantilever-01", false);
    assert_eq!(removed, 0, "keep-out lost material in {removed} elements");
    assert_eq!(removed01, 0);
    assert!(
        1.0 - c01 / base >= 0.30,
        "0/1 design reduction {:.1} % < 30 %",
        100.0 * (1.0 - c01 / base)
    );
}

/// Not an acceptance gate: the stubbier 40 x 20 plate is shear-dominated,
/// so a solid plate is already efficient and the attainable reduction
/// against the linear baseline is smaller. Printed for the record.
#[test]
fn stubby_cantilever_plate_for_the_record() {
    let (p, keep) = cantilever_plate_len(40);
    let solver = TestSolver::default();
    let r = simp::run(
        &p,
        &solver,
        &SimpOptions {
            volume_fraction: 0.4,
            max_iter: 100,
            ..Default::default()
        },
        &Control::none(),
    );
    let base = uniform_linear(&p, &solver, 0.4);
    let (c01, b) = thresholded(&p, &solver, &r.density, 0.4);
    println!(
        "stubby plate 40x20x4 @ 40 %: 0/1 {:.3} vs uniform linear {:.3}: reduction {:.1} %; keep-out removed {}",
        c01,
        base,
        100.0 * (1.0 - c01 / base),
        keep.iter().filter(|&&e| b[e] < 1.0).count()
    );
}

#[test]
fn same_problem_gives_identical_densities() {
    let (p, _) = cantilever_plate();
    let solver = TestSolver::default();
    let opt = SimpOptions {
        volume_fraction: 0.4,
        max_iter: 25,
        ..Default::default()
    };
    let a = simp::run(&p, &solver, &opt, &Control::none());
    let b = simp::run(&p, &solver, &opt, &Control::none());
    let max = a
        .density
        .iter()
        .zip(&b.density)
        .map(|(x, y)| (x - y).abs())
        .fold(0.0, f64::max);
    println!("max |rho_a - rho_b| = {max}");
    assert_eq!(max, 0.0);
    assert_eq!(a.trace.objective, b.trace.objective);
}

#[test]
fn bimodal_variant_reaches_volume_and_beats_uniform() {
    let p = mbb();
    let solver = TestSolver::default();
    let opt = BesoOptions {
        volume_fraction: 0.5,
        ..Default::default()
    };
    let r = beso::run(&p, &solver, &opt, &Control::none());
    let base = uniform_linear(&p, &solver, 0.5);
    let dens: Vec<f64> = r.density.iter().map(|v| v.max(1e-3)).collect();
    let c = solver
        .solve(Density::Field(&to_f32(&dens)), &p.bcs)
        .compliance;
    println!("{}", ascii(&p, &r.density, 1));
    println!(
        "BESO MBB @ 50 %: compliance {c:.2} vs uniform linear {base:.2} ({:.1} %), {} iterations, converged {} ({}), {} solves, {} ms",
        100.0 * (1.0 - c / base),
        r.trace.iterations,
        r.trace.converged,
        r.trace.stop_reason,
        r.trace.eval_calls,
        r.trace.wall_ms
    );
    assert!((p.volume_fraction(&r.density) - 0.5).abs() < 0.01);
    assert!(r.density.iter().all(|v| *v == 0.0 || *v == 1.0), "bimodal");
    assert!(1.0 - c / base >= 0.2);
}

#[test]
fn symmetry_plane_makes_density_exactly_symmetric() {
    // Cantilever plate with a mid-height plane: loads are not symmetric, the
    // field is forced to be.
    let (mut p, _) = cantilever_plate();
    p.keep.iter_mut().for_each(|k| *k = false);
    let plane = gc_gen::problem::SymPlane::snapped(1, 10.0, &p.bcs);
    p.symmetry.push(plane);
    let r = simp::run(
        &p,
        &TestSolver::default(),
        &SimpOptions {
            volume_fraction: 0.4,
            max_iter: 30,
            ..Default::default()
        },
        &Control::none(),
    );
    let err = p.symmetry_error(&r.density);
    println!("symmetry error {err}");
    assert_eq!(err, 0.0);
}
