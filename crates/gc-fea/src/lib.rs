//! gc-fea: linear static structural analysis of one solid part, with a
//! strength criterion for 3D-printed parts that respects layer lines.
//!
//! - [`mesh`]: voxel → Kuhn tetrahedra volume mesh from any [`mesh::Domain`]
//!   (OCCT's solid classifier on the server), boundary fitted to the surface.
//! - [`solve`]: small-strain linear elasticity on 4-node tetrahedra, CSR
//!   assembly, Jacobi-preconditioned CG (envelope Cholesky when small),
//!   singular set-ups refused with the motion that is not held.
//! - [`print`]: per-element utilisation in the layer frame, the critical
//!   layer band, and the print-orientation study (stress rotated, not re-solved).
//! - [`field`]: nodal fields sampled onto the display mesh, legends, probes.
//!
//! Units: mm, N, MPa (N/mm²), tonnes/mm³ inside; g/cm³ and m/s² at the API.
//! Pure Rust with no kernel dependency, so it runs (and is tested) without OCCT.

pub mod beam;
pub mod cancel;
pub mod cfd;
pub mod elastic;
pub mod fatigue;
pub mod field;
pub mod linalg;
pub mod material;
pub mod mesh;
pub mod modal;
pub mod nonlinear;
pub mod print;
pub mod run;
pub mod shapes;
pub mod solve;
pub mod thermal;
pub mod trisoup;
pub mod trust;

use thiserror::Error;

/// The largest mesh a run accepts: measured to solve inside the 60 s cap
/// with margin (see the crate's perf test).
pub const MAX_TETS: usize = 400_000;
/// Standard gravity, mm/s².
pub const G0: f64 = 9806.65;

#[derive(Debug, Error)]
pub enum FeaError {
    #[error("{0}")]
    Input(String),
    #[error("{0}")]
    Material(String),
    #[error("{estimated_tets} tetrahedra at {element_size} mm elements ({grid_cells} grid cells) is over the limit of {max_tets}, which keeps a run under 60 s: use an element size of {suggested_size} mm or larger")]
    TooBig {
        element_size: f64,
        estimated_tets: usize,
        grid_cells: usize,
        max_tets: usize,
        suggested_size: f64,
    },
    #[error("there is no fixture: a part held by nothing is free to float and has no static answer. Fix at least one face (add_fea_fixture)")]
    NoFixture,
    #[error("there is no load: add a force, pressure, gravity or acceleration (add_fea_load)")]
    NoLoad,
    #[error("the part is not held: it can still {}. Fix more faces, or fix all three directions on a face", motions.join(" and "))]
    Floating { motions: Vec<String> },
    #[error("load `{load}` acts on faces a fixture holds, so it goes straight into the support and stresses nothing: put it on faces that are not held, or remove that fixture")]
    LoadHeld { load: String },
    #[error("at {element_size} mm elements the mesh falls into {pieces} pieces and {lost_pct:.0} % of the part would be left out: a wall thinner than an element joins them. Use an element size of {suggested_size} mm or less (if it still falls apart, the part's lumps only touch at an edge or point: join them properly)")]
    FellApart {
        element_size: f64,
        pieces: usize,
        lost_pct: f64,
        suggested_size: f64,
    },
    #[error("cancelled")]
    Cancelled,
    #[error("{what} is on face {face}, which no boundary triangle of the {element_size} mm mesh landed on (the face is smaller than an element): use a smaller element size")]
    EmptyFace {
        what: String,
        face: u32,
        element_size: f64,
    },
    #[error("the solver did not converge: relative residual {residual:.2e} after {iterations} iterations{}: use a larger element size, and hold the part on more than a sliver of a face", if *timed_out { " (stopped at the time limit)" } else { "" })]
    NotConverged {
        iterations: usize,
        residual: f64,
        timed_out: bool,
    },
    #[error("stopped at the 60 s limit while {phase}: use a larger element size")]
    Timeout { phase: String },
    #[error("the stiffness matrix is not positive definite: the mesh has a crushed element or the material constants are inconsistent")]
    NotPositiveDefinite,
    #[error("the result has a non-finite value in {0}; it was not returned")]
    NonFinite(String),
    #[error("{0}")]
    Kernel(String),
}

pub type Result<T> = std::result::Result<T, FeaError>;
