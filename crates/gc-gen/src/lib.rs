//! gc-gen: generative design for printable parts.
//!
//! Algorithms (each reports a [`trace::Trace`]):
//! - [`simp`]: density topology optimisation, SIMP p = 3, sensitivity filter,
//!   optimality-criteria update under a volume constraint.
//! - [`beso`]: bimodal (0/1) threshold update with a perimeter term.
//! - [`lattice`]: graded TPMS / honeycomb / octet fill driven by utilisation.
//! - [`ga`]: genetic search over a parametric rib/boss template.
//! - [`nelder_mead`]: gradient-free polish of the best GA candidates and of
//!   the best shape-study individual.
//! - [`shape`]: shape studies — bend the real solid with a body-cage lattice
//!   (greedy pass, [`cma`] CMA-ES, Nelder–Mead), output a deform feature.
//!
//! Structural solves: [`fea_eval::FeaEval`] (gc-fea's tetrahedra and PCG) is
//! the default [`Eval`]; safety factors use gc-fea's print criterion.
//!
//! Output: [`mesh`] (marching tetrahedra on the Kuhn split of each cube, so
//! there are no ambiguous cases and the surface is closed by construction)
//! and [`print`] checks (member size, overhang, build volume).

// Finite-element kernels index several parallel arrays (densities, masks,
// energies, stresses) by the same element number; iterator zips of four or
// five slices read worse than the index.
#![allow(clippy::needless_range_loop)]

pub mod beso;
pub mod cma;
pub mod dihedral;
pub mod eval;
pub mod fea_eval;
pub mod filter;
pub mod ga;
pub mod lattice;
pub mod mesh;
pub mod nelder_mead;
pub mod param;
pub mod pareto;
pub mod print;
pub mod problem;
pub mod safety;
pub mod shape;
pub mod simp;
pub mod study;
pub mod trace;
pub mod voxel;

#[cfg(feature = "test-solver")]
pub mod test_solver;

pub use eval::{Bcs, Density, Eval, Field, Grid, Material};
pub use trace::Trace;

#[derive(Debug, thiserror::Error)]
pub enum GenError {
    #[error("design space has {count} elements, over the cap of {cap}; use a coarser resolution (element size above {suggest_mm:.2} mm)")]
    TooManyElements {
        count: usize,
        cap: usize,
        suggest_mm: f64,
    },
    #[error("study plans up to {planned} solves, over the budget of {cap}; run fewer algorithms or lower the iteration limits")]
    EvalBudget { planned: usize, cap: usize },
    #[error("invalid study: {0}")]
    Invalid(String),
    #[error("study cancelled")]
    Cancelled,
    #[error("study ran past its deadline of {0} s")]
    Deadline(u64),
}

/// The default structural evaluator: gc-fea.
pub fn default_eval() -> Box<dyn Eval + Send> {
    Box::new(fea_eval::FeaEval::default())
}
