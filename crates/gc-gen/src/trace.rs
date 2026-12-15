//! What every algorithm reports about its own run.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Trace {
    /// "simp", "beso", "lattice", "ga", "nelder-mead".
    pub algorithm: String,
    pub iterations: usize,
    /// Objective after each iteration (compliance N mm for SIMP/BESO; the
    /// penalised mass in g for GA/Nelder-Mead; per grading step for lattice).
    pub objective: Vec<f64>,
    /// What `objective` measures, in words with the unit.
    pub objective_label: String,
    pub converged: bool,
    /// Why it stopped: "change < 0.01", "stall limit 6", "max iterations".
    pub stop_reason: String,
    pub wall_ms: u64,
    pub eval_calls: usize,
    /// Solver iterations summed over all solves (cost of the linear algebra).
    pub solver_iterations: usize,
}

impl Trace {
    pub fn new(algorithm: &str, objective_label: &str) -> Self {
        Trace {
            algorithm: algorithm.into(),
            objective_label: objective_label.into(),
            ..Default::default()
        }
    }
}

/// Wall-clock stopwatch kept out of the deterministic maths.
pub struct Stopwatch(std::time::Instant);

impl Stopwatch {
    pub fn start() -> Self {
        Stopwatch(std::time::Instant::now())
    }
    pub fn ms(&self) -> u64 {
        self.0.elapsed().as_millis() as u64
    }
}

/// Progress callback: (what is running, fraction of the study done).
pub type ProgressFn = dyn Fn(&str, f64) + Sync;

/// Progress, cancellation and the deadline, shared by a running study.
pub struct Control<'a> {
    pub cancel: Option<&'a std::sync::atomic::AtomicBool>,
    pub progress: Option<&'a ProgressFn>,
    pub deadline: Option<std::time::Instant>,
    /// Incremented on every solve, so a caller can show the cost live.
    pub solves: Option<&'a std::sync::atomic::AtomicUsize>,
}

impl Control<'_> {
    pub fn none() -> Control<'static> {
        Control {
            cancel: None,
            progress: None,
            deadline: None,
            solves: None,
        }
    }
    pub fn stop(&self) -> bool {
        self.cancel
            .is_some_and(|c| c.load(std::sync::atomic::Ordering::Relaxed))
            || self
                .deadline
                .is_some_and(|d| std::time::Instant::now() >= d)
    }
    pub fn report(&self, what: &str, frac: f64) {
        if let Some(p) = self.progress {
            p(what, frac);
        }
    }
}
