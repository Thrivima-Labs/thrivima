//! Shape studies: lighten a real solid by bending it with a body-cage
//! lattice (the `deform` feature's `body_cage`), instead of carving a voxel
//! field. The output is the source solid plus one deform feature carrying
//! the winning `lattice_moves`: a B-rep, editable afterwards.
//!
//! Variable space: a lattice of `dims` handles over the part's bounding box
//! (the Bernstein lattice gc-occt warps with). Each free handle has an
//! offset vector bounded to ±`max_move_mm` per component; the optimisers see
//! offsets as fractions of that bound (x ∈ [-1, 1]), so every variable has
//! the same scale. A mirror plane makes one handle the image of another
//! (offsets reflected, so the result is symmetric) and holds a handle on the
//! plane to it. Pinned handles (whose lattice cell holds a fixture, a load,
//! a mate or a keep-out) are frozen at zero; the warp also pins those faces
//! exactly (gc-occt `Pins`), because a Bernstein lattice has global support
//! and freezing handles alone still moves every face a little.
//!
//! Objective (minimised): the mass as a fraction of the source's, plus
//! λ_f × the fairness term Σ‖ô_i − mean(ô_neighbours)‖² (ô = offsets / bound;
//! a discrete Laplacian, so a winning shape is one a designer would draw),
//! plus penalties for a safety factor under target, overhang, thin members
//! and the build volume. An invalid solid (fold, collapse, a pinned face
//! that moved) scores 10 + its distance from the start: it is a reject.
//!
//! Algorithms, each with a [`Trace`]: a stress-driven greedy pass (cheap,
//! deterministic start), CMA-ES ([`crate::cma`]) on the whole offset vector,
//! and a Nelder–Mead polish ([`crate::nelder_mead::minimize`]) of the best.
//! These suit a smooth, low-dimensional (tens of variables) problem whose
//! objective has no cheap gradient; topology optimisation's sensitivities do
//! not exist here because the variable is geometry, not density.

use crate::cma::{self, CmaOptions, CmaTrace};
use crate::trace::{Control, Stopwatch, Trace};
use crate::GenError;
use serde::{Deserialize, Serialize};

pub type V3 = [f64; 3];

/// The lattice: `dims` points per axis spanning `origin` + `size`. Handle
/// index `(i * ny + j) * nz + k`, as the deform feature's `lattice_moves`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Cage {
    pub dims: [usize; 3],
    pub origin: V3,
    pub size: V3,
}

impl Cage {
    pub fn n(&self) -> usize {
        self.dims[0] * self.dims[1] * self.dims[2]
    }
    pub fn idx(&self, i: usize, j: usize, k: usize) -> usize {
        (i * self.dims[1] + j) * self.dims[2] + k
    }
    pub fn ijk(&self, h: usize) -> [usize; 3] {
        let k = h % self.dims[2];
        let j = (h / self.dims[2]) % self.dims[1];
        let i = h / (self.dims[1] * self.dims[2]);
        [i, j, k]
    }
    pub fn node(&self, h: usize) -> V3 {
        let c = self.ijk(h);
        std::array::from_fn(|a| {
            self.origin[a] + self.size[a] * c[a] as f64 / (self.dims[a] - 1) as f64
        })
    }
    /// The region a handle answers for: its node ± half a lattice step per
    /// axis, clipped to the box (the handles' Voronoi cells tile the box).
    pub fn cell(&self, h: usize) -> (V3, V3) {
        let c = self.node(h);
        let mut lo = [0.0; 3];
        let mut hi = [0.0; 3];
        for a in 0..3 {
            let half = 0.5 * self.size[a] / (self.dims[a] - 1) as f64;
            lo[a] = (c[a] - half).max(self.origin[a]);
            hi[a] = (c[a] + half).min(self.origin[a] + self.size[a]);
        }
        (lo, hi)
    }
    /// Bernstein weight of every handle at `p` (they sum to 1 in the box).
    pub fn weights(&self, p: V3) -> Vec<f64> {
        let b: [Vec<f64>; 3] = std::array::from_fn(|a| {
            let n = self.dims[a] - 1;
            let t = if self.size[a] > 1e-12 {
                ((p[a] - self.origin[a]) / self.size[a]).clamp(0.0, 1.0)
            } else {
                0.0
            };
            (0..=n)
                .map(|i| binom(n, i) * t.powi(i as i32) * (1.0 - t).powi((n - i) as i32))
                .collect()
        });
        let mut w = vec![0.0; self.n()];
        for i in 0..self.dims[0] {
            for j in 0..self.dims[1] {
                for k in 0..self.dims[2] {
                    w[self.idx(i, j, k)] = b[0][i] * b[1][j] * b[2][k];
                }
            }
        }
        w
    }
    /// The lattice displacement at `p` (no pins): what gc-occt applies.
    pub fn displacement(&self, offsets: &[V3], p: V3) -> V3 {
        let w = self.weights(p);
        let mut d = [0.0; 3];
        for (h, o) in offsets.iter().enumerate() {
            for a in 0..3 {
                d[a] += w[h] * o[a];
            }
        }
        d
    }
    /// The 6-connected lattice neighbours of a handle.
    pub fn neighbours(&self, h: usize) -> Vec<usize> {
        let c = self.ijk(h);
        let mut out = Vec::with_capacity(6);
        for a in 0..3 {
            for s in [-1i64, 1] {
                let v = c[a] as i64 + s;
                if v >= 0 && (v as usize) < self.dims[a] {
                    let mut d = c;
                    d[a] = v as usize;
                    out.push(self.idx(d[0], d[1], d[2]));
                }
            }
        }
        out
    }
}

fn binom(n: usize, k: usize) -> f64 {
    let mut c = 1.0;
    for i in 1..=k {
        c = c * (n - i + 1) as f64 / i as f64;
    }
    c
}

/// A mirror plane `x[axis] = position_mm`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Mirror {
    pub axis: usize,
    pub position_mm: f64,
}

/// The independent variables and how they expand to every handle's offset.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Variables {
    pub cage: Cage,
    pub max_move_mm: f64,
    pub pinned: Vec<bool>,
    pub mirror: Option<Mirror>,
    /// (handle, axis) of each variable.
    pub vars: Vec<(usize, usize)>,
    /// For a mirror image: the handle it reflects.
    pub image_of: Vec<Option<usize>>,
}

impl Variables {
    /// Build the variable space. Refuses (with the handles named) when a
    /// pinned handle's mirror image is free — symmetric offsets would have
    /// to move a frozen handle — and when nothing is left to move.
    pub fn new(
        cage: Cage,
        max_move_mm: f64,
        pinned: Vec<bool>,
        mirror: Option<Mirror>,
    ) -> Result<Variables, GenError> {
        let n = cage.n();
        if pinned.len() != n {
            return Err(GenError::Invalid(format!(
                "{} pin flags for {n} handles",
                pinned.len()
            )));
        }
        if max_move_mm.is_nan() || max_move_mm <= 0.0 {
            return Err(GenError::Invalid("max_move_mm must be above 0".into()));
        }
        let mut image_of = vec![None; n];
        let mirror_of = |h: usize| -> Option<usize> {
            let m = mirror?;
            let mut c = cage.ijk(h);
            c[m.axis] = cage.dims[m.axis] - 1 - c[m.axis];
            Some(cage.idx(c[0], c[1], c[2]))
        };
        if let Some(m) = mirror {
            let centre = cage.origin[m.axis] + 0.5 * cage.size[m.axis];
            let tol = 1e-6 * cage.size.iter().cloned().fold(0.0, f64::max).max(1.0);
            if (centre - m.position_mm).abs() > tol {
                return Err(GenError::Invalid(format!(
                    "the mirror plane at {:.3} mm is not the middle of the lattice ({:.3} mm along {}), so handles have no mirror images; drop the symmetry",
                    m.position_mm,
                    centre,
                    ["x", "y", "z"][m.axis]
                )));
            }
            let mut conflicts = Vec::new();
            for h in 0..n {
                let q = mirror_of(h).expect("mirror set");
                if pinned[h] != pinned[q] {
                    conflicts.push(format!(
                        "{:?} is pinned but its mirror {:?} is free",
                        cage.ijk(if pinned[h] { h } else { q }),
                        cage.ijk(if pinned[h] { q } else { h })
                    ));
                }
                if q < h {
                    image_of[h] = Some(q);
                }
            }
            if !conflicts.is_empty() {
                conflicts.sort();
                conflicts.dedup();
                return Err(GenError::Invalid(format!(
                    "pinned-handle conflict under the {} mirror: {}. Symmetric offsets would move a frozen handle; pin the mirrored faces too, or drop the symmetry",
                    ["x", "y", "z"][m.axis],
                    conflicts.join("; ")
                )));
            }
        }
        let mut vars = Vec::new();
        for h in 0..n {
            if pinned[h] || image_of[h].is_some() {
                continue;
            }
            let on_plane = mirror_of(h) == Some(h);
            for a in 0..3 {
                if on_plane && mirror.is_some_and(|m| m.axis == a) {
                    continue;
                }
                vars.push((h, a));
            }
        }
        if vars.is_empty() {
            return Err(GenError::Invalid(format!("every one of the {n} handles is pinned (or the mirror image of a pinned one): nothing is left to move; use a finer lattice or fewer pins")));
        }
        Ok(Variables {
            cage,
            max_move_mm,
            pinned,
            mirror,
            vars,
            image_of,
        })
    }

    /// Hold the build-plate face: handles in the lowest layer along `axis`
    /// keep that component (they may still slide in the other two), so the
    /// face the part stands on stays a plane on the plate. Without this,
    /// any lift of the bottom face turns it into overhang.
    pub fn hold_plate(mut self, axis: usize) -> Result<Variables, GenError> {
        let c = self.cage.clone();
        self.vars
            .retain(|&(h, a)| !(a == axis && c.ijk(h)[axis] == 0));
        if self.vars.is_empty() {
            return Err(GenError::Invalid(
                "holding the plate face leaves nothing to move".into(),
            ));
        }
        Ok(self)
    }

    pub fn len(&self) -> usize {
        self.vars.len()
    }
    pub fn is_empty(&self) -> bool {
        self.vars.is_empty()
    }

    /// Offsets in mm for every handle from x ∈ [-1, 1]^n (clamped).
    pub fn offsets(&self, x: &[f64]) -> Vec<V3> {
        let n = self.cage.n();
        let mut o = vec![[0.0; 3]; n];
        for (v, &(h, a)) in self.vars.iter().enumerate() {
            o[h][a] = x[v].clamp(-1.0, 1.0) * self.max_move_mm;
        }
        if let Some(m) = self.mirror {
            for h in 0..n {
                if let Some(q) = self.image_of[h] {
                    let mut r = o[q];
                    r[m.axis] = -r[m.axis];
                    o[h] = r;
                }
            }
        }
        o
    }

    /// The deform feature's `lattice_moves` for these offsets (moved handles
    /// only; mirrored ones written out, so the feature needs no symmetry ref).
    pub fn lattice_moves(&self, offsets: &[V3]) -> Vec<serde_json::Value> {
        offsets
            .iter()
            .enumerate()
            .filter(|(_, o)| o.iter().any(|v| *v != 0.0))
            .map(|(h, o)| {
                let [i, j, k] = self.cage.ijk(h);
                serde_json::json!({ "i": i, "j": j, "k": k, "xyz": o.map(|v| (v * 1e4).round() / 1e4) })
            })
            .collect()
    }

    /// Σ‖ô_h − mean(ô_neighbours)‖² over every handle, ô = offset / bound.
    pub fn fairness(&self, offsets: &[V3]) -> f64 {
        (0..self.cage.n())
            .map(|h| self.second_difference(offsets, h).powi(2))
            .sum()
    }

    /// ‖ô_h − mean(ô_neighbours)‖ (a fraction of the bound).
    pub fn second_difference(&self, offsets: &[V3], h: usize) -> f64 {
        let nb = self.cage.neighbours(h);
        let mut m = [0.0; 3];
        for &q in &nb {
            for a in 0..3 {
                m[a] += offsets[q][a] / nb.len() as f64;
            }
        }
        (0..3)
            .map(|a| ((offsets[h][a] - m[a]) / self.max_move_mm).powi(2))
            .sum::<f64>()
            .sqrt()
    }

    pub fn max_second_difference(&self, offsets: &[V3]) -> f64 {
        (0..self.cage.n())
            .map(|h| self.second_difference(offsets, h))
            .fold(0.0, f64::max)
    }

    /// The largest handle move, mm.
    pub fn max_move(offsets: &[V3]) -> f64 {
        offsets
            .iter()
            .map(|o| (o[0] * o[0] + o[1] * o[1] + o[2] * o[2]).sqrt())
            .fold(0.0, f64::max)
    }
}

/// What evaluating one candidate shape measured.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct ShapeEval {
    /// The rebuilt solid passed every validity check and was analysed.
    pub ok: bool,
    /// Why it is a reject (invalid solid, a pinned face moved, a failed warp
    /// or solve), with the measured number.
    pub reject: Option<String>,
    /// From the rebuilt B-rep: volume × density.
    pub mass_g: f64,
    pub volume_mm3: f64,
    /// The FEA mesh's volume (voxel tetrahedra fitted to the surface).
    pub mesh_volume_mm3: f64,
    pub safety_factor: f64,
    pub sf_at_mm: V3,
    pub governing: String,
    pub max_displacement_mm: f64,
    pub thinnest_mm: f64,
    /// Thinnest member, 1st percentile by area (robust to sliver triangles
    /// at sharp edges of a B-rep tessellation): the constraint.
    #[serde(default)]
    pub thinnest_p1_mm: f64,
    pub overhang_mm2: f64,
    pub overhang_frac: f64,
    pub extents_mm: V3,
    pub fits_build_volume: bool,
    /// Largest displacement of any pinned face, mm (must be 0).
    pub pinned_move_mm: f64,
    /// The warp's refit deviation, mm.
    pub refit_deviation_mm: f64,
    /// Utilisation each handle sees (Bernstein-weighted 4-norm of 1/SF over
    /// the FEA elements), for the greedy pass.
    pub handle_utilisation: Vec<f64>,
    pub tets: usize,
    pub solve_ms: f64,
    /// Smallest Jacobian determinant of the lattice map over the box
    /// (≤ 0 would fold the part through itself).
    #[serde(default)]
    pub min_jacobian: f64,
    /// Wall time by stage, ms: warp, solid check, tessellation, FEA, print checks.
    #[serde(default)]
    pub stage_ms: [f64; 5],
}

/// What a study evaluates candidate offsets with (OCCT + gc-fea on the server).
pub trait ShapeObjective: Sync {
    fn evaluate(&self, offsets: &[V3]) -> ShapeEval;
    /// A batch (a CMA-ES generation); implementations may run it in parallel
    /// but must return results in order and identical to `evaluate`.
    fn evaluate_many(&self, batch: &[Vec<V3>]) -> Vec<ShapeEval> {
        batch.iter().map(|o| self.evaluate(o)).collect()
    }
    /// The expensive validity checks a search skips (OCCT's face-pair
    /// self-interference test), on the final candidates: None when valid,
    /// else why not.
    fn validate(&self, batch: &[Vec<V3>]) -> Vec<Option<String>> {
        vec![None; batch.len()]
    }
}

/// Limits a candidate is held to.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Limits {
    pub target_sf: f64,
    pub source_mass_g: f64,
    /// Mass target (g) instead of "as light as possible".
    pub target_mass_g: Option<f64>,
    pub min_member_mm: f64,
    /// Largest overhang fraction allowed (the source's own when it is higher).
    pub max_overhang_frac: f64,
    pub require_build_volume: bool,
    /// Largest second difference of the offset field, as a fraction of the
    /// move bound (no handle may stray further from its neighbours' mean).
    #[serde(default = "default_fair_bound")]
    pub fair_bound: f64,
}

/// The fairness bound stated up front: half the move bound.
pub const FAIR_BOUND: f64 = 0.5;

fn default_fair_bound() -> f64 {
    FAIR_BOUND
}

fn default_lambda_f() -> f64 {
    0.02
}

/// Penalised objective, broken into its terms (each reported).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Terms {
    pub total: f64,
    pub mass: f64,
    pub fairness: f64,
    pub safety: f64,
    pub print: f64,
    pub invalid: f64,
}

pub fn objective(e: &ShapeEval, x: &[f64], vars: &Variables, lim: &Limits, lambda_f: f64) -> Terms {
    let offsets = vars.offsets(x);
    // λ_f Σ‖ô_i − mean(neighbours)‖² keeps the field smooth on the whole;
    // the stated bound on the largest second difference is a constraint.
    let fair = lambda_f * vars.fairness(&offsets)
        + 2.0 * (vars.max_second_difference(&offsets) - lim.fair_bound).max(0.0);
    if !e.ok {
        let dist = x.iter().map(|v| v * v).sum::<f64>() / x.len().max(1) as f64;
        return Terms {
            total: 10.0 + dist + fair,
            invalid: 10.0 + dist,
            fairness: fair,
            ..Default::default()
        };
    }
    let mass = match lim.target_mass_g {
        None => e.mass_g / lim.source_mass_g,
        Some(t) => (e.mass_g / t - 1.0).abs(),
    };
    let d = (1.0 - e.safety_factor / lim.target_sf).max(0.0);
    let safety = 5.0 * d + 50.0 * d * d;
    let mut print = 0.0;
    if e.thinnest_p1_mm < lim.min_member_mm {
        print += 2.0 * (1.0 - e.thinnest_p1_mm / lim.min_member_mm);
    }
    if e.overhang_frac > lim.max_overhang_frac {
        print += 4.0 * (e.overhang_frac - lim.max_overhang_frac);
    }
    if lim.require_build_volume && !e.fits_build_volume {
        print += 1.0;
    }
    Terms {
        total: mass + fair + safety + print,
        mass,
        fairness: fair,
        safety,
        print,
        invalid: 0.0,
    }
}

/// A candidate meets every constraint (it may still rank below others).
pub fn feasible(e: &ShapeEval, lim: &Limits) -> bool {
    e.ok && e.safety_factor >= lim.target_sf
        && e.thinnest_p1_mm >= lim.min_member_mm
        && e.overhang_frac <= lim.max_overhang_frac + 1e-9
        && (!lim.require_build_volume || e.fits_build_volume)
        && lim
            .target_mass_g
            .is_none_or(|t| (e.mass_g / t - 1.0).abs() <= 0.01)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ShapeOptions {
    #[serde(default = "default_lambda_f")]
    pub lambda_f: f64,
    pub greedy_iterations: usize,
    /// Greedy step, as a fraction of the bound.
    pub greedy_step: f64,
    pub cma: CmaOptions,
    pub nm_evals: usize,
    /// Most solves the study may use; refused at planning when over.
    pub max_solves: usize,
    /// Pull each at-bound component of the winner in by this fraction and
    /// re-solve, to show the bound is active (costs one solve each).
    pub bound_check_step: f64,
    pub max_bound_checks: usize,
}

impl Default for ShapeOptions {
    fn default() -> Self {
        ShapeOptions {
            lambda_f: default_lambda_f(),
            greedy_iterations: 12,
            greedy_step: 0.4,
            cma: CmaOptions {
                max_generations: 16,
                stall_generations: 8,
                ..CmaOptions::default()
            },
            nm_evals: 60,
            max_solves: 600,
            bound_check_step: 0.1,
            max_bound_checks: 6,
        }
    }
}

/// Solves a study will use at most, by stage.
pub fn planned_solves(n_vars: usize, o: &ShapeOptions) -> (usize, Vec<(String, usize)>) {
    let lambda = if o.cma.lambda > 0 {
        o.cma.lambda
    } else {
        cma::default_lambda(n_vars)
    };
    let stages = vec![
        ("source".to_string(), 1),
        ("greedy".to_string(), 4 * o.greedy_iterations),
        ("cma-es".to_string(), o.cma.max_generations * lambda),
        ("nelder-mead".to_string(), o.nm_evals.max(n_vars + 1)),
        ("bound checks".to_string(), o.max_bound_checks),
    ];
    (stages.iter().map(|s| s.1).sum(), stages)
}

/// Refuses a plan over the cap, with the numbers.
pub fn check_budget(n_vars: usize, o: &ShapeOptions) -> Result<usize, GenError> {
    let (planned, _) = planned_solves(n_vars, o);
    if planned > o.max_solves {
        return Err(GenError::EvalBudget {
            planned,
            cap: o.max_solves,
        });
    }
    Ok(planned)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Point {
    pub x: Vec<f64>,
    pub eval: ShapeEval,
    pub terms: Terms,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BoundCheck {
    pub handle: [usize; 3],
    pub axis: usize,
    pub at: f64,
    /// Objective with the component pulled in, minus the winner's (> 0: the
    /// bound is holding the objective down).
    pub delta_objective: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ShapeOutcome {
    pub source: Point,
    pub greedy: Point,
    pub cma: Point,
    pub polished: Point,
    /// Extra candidates from the CMA-ES archive (feasible, distinct masses).
    pub extras: Vec<Point>,
    pub traces: Vec<Trace>,
    pub cma_trace: CmaTrace,
    pub bound_checks: Vec<BoundCheck>,
    pub solves: usize,
    pub planned_solves: usize,
    pub wall_ms: u64,
    pub stopped_early: Option<String>,
    /// Evaluations that were rejects, by reason (first words), and how many
    /// were valid but penalised (safety factor or print checks).
    pub rejects: Vec<(String, usize)>,
    /// Final candidates through the full validity check: (which, valid,
    /// why not). Order: polished, cma-es, greedy, then the extras.
    pub validated: Vec<(String, bool, Option<String>)>,
    /// Wall time of the validation step, ms (the checks run side by side).
    #[serde(default)]
    pub validate_ms: u64,
    /// The limits the run held candidates to: overhang and thinnest member
    /// are never asked to be better than the source's own.
    pub limits: Limits,
}

struct Counter<'a> {
    obj: &'a dyn ShapeObjective,
    vars: &'a Variables,
    lim: &'a Limits,
    lambda_f: f64,
    solves: usize,
    ctl: &'a Control<'a>,
    rejects: std::collections::BTreeMap<String, usize>,
}

fn reject_kind(e: &ShapeEval, t: &Terms) -> Option<String> {
    if let Some(r) = &e.reject {
        let k = if r.contains("folds the part:") {
            "fold (Jacobian under the limit)"
        } else if r.contains("fold the part over itself") {
            "warp refused (surface folds)"
        } else if r.starts_with("invalid solid") {
            "invalid solid"
        } else if r.contains("pinned face moved") {
            "a pinned face moved"
        } else if r.starts_with("gc-fea") {
            "FEA failed"
        } else {
            "other"
        };
        return Some(k.to_string());
    }
    if t.safety > 0.0 {
        return Some("valid, safety factor under target".into());
    }
    if t.print > 0.0 {
        return Some("valid, print check penalised".into());
    }
    None
}

impl Counter<'_> {
    fn tally(&mut self, p: &Point) {
        if let Some(k) = reject_kind(&p.eval, &p.terms) {
            *self.rejects.entry(k).or_default() += 1;
        }
    }
    fn one(&mut self, x: &[f64]) -> Point {
        let e = self.obj.evaluate(&self.vars.offsets(x));
        self.solves += 1;
        if let Some(s) = self.ctl.solves {
            s.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        }
        let terms = objective(&e, x, self.vars, self.lim, self.lambda_f);
        let p = Point {
            x: x.to_vec(),
            eval: e,
            terms,
        };
        self.tally(&p);
        p
    }
    fn many(&mut self, xs: &[Vec<f64>]) -> Vec<Point> {
        let batch: Vec<Vec<V3>> = xs.iter().map(|x| self.vars.offsets(x)).collect();
        let es = self.obj.evaluate_many(&batch);
        self.solves += xs.len();
        if let Some(s) = self.ctl.solves {
            s.fetch_add(xs.len(), std::sync::atomic::Ordering::Relaxed);
        }
        let out: Vec<Point> = xs
            .iter()
            .zip(es)
            .map(|(x, e)| {
                let terms = objective(&e, x, self.vars, self.lim, self.lambda_f);
                Point {
                    x: x.clone(),
                    eval: e,
                    terms,
                }
            })
            .collect();
        for p in &out {
            self.tally(p);
        }
        out
    }
}

/// Direction "outward" for each handle: from the part's centre to the node,
/// unit (zero at the centre).
fn outward(vars: &Variables) -> Vec<V3> {
    let c = &vars.cage;
    let mid: V3 = std::array::from_fn(|a| c.origin[a] + 0.5 * c.size[a]);
    (0..c.n())
        .map(|h| {
            let p = c.node(h);
            let d: V3 = std::array::from_fn(|a| (p[a] - mid[a]) / c.size[a].max(1e-9));
            let l = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
            if l > 1e-9 {
                d.map(|v| v / l)
            } else {
                [0.0; 3]
            }
        })
        .collect()
}

/// Stress-driven greedy pass: handles that see little utilisation move
/// inward (deflate: material leaves where it carries little), handles near
/// the target utilisation move outward (inflate: material arrives where it
/// is needed). Each round proposes the move along x only, y only, z only and
/// all three (a part usually thins best along one axis at a time), solves
/// the four side by side and keeps the best if it improves the objective;
/// otherwise the step halves. Deterministic.
fn greedy(cn: &mut Counter, start: &Point, o: &ShapeOptions) -> (Point, Trace) {
    let sw = Stopwatch::start();
    let mut tr = Trace::new("greedy", "penalised objective (mass fraction + penalties)");
    let dirs = outward(cn.vars);
    let u_target = 1.0 / cn.lim.target_sf;
    let mut cur = start.clone();
    let mut step = o.greedy_step;
    let s0 = cn.solves;
    let mut stop = format!("iteration limit {}", o.greedy_iterations);
    for _ in 0..o.greedy_iterations {
        if cn.ctl.stop() {
            stop = "stopped (deadline or cancel)".into();
            break;
        }
        if !cur.eval.ok || cur.eval.handle_utilisation.len() != cn.vars.cage.n() {
            stop = "no stress field to steer by".into();
            break;
        }
        let u = cur.eval.handle_utilisation.clone();
        let mut proposals: Vec<Vec<f64>> = Vec::new();
        for axis in [Some(0), Some(1), Some(2), None] {
            let mut x = cur.x.clone();
            let mut moved = false;
            for (v, &(h, a)) in cn.vars.vars.iter().enumerate() {
                if axis.is_some_and(|ax| ax != a) {
                    continue;
                }
                let s = if u[h] < 0.5 * u_target {
                    -1.0
                } else if u[h] > 0.9 * u_target {
                    1.0
                } else {
                    0.0
                };
                if s != 0.0 && dirs[h][a] != 0.0 {
                    let d = if axis.is_some() {
                        dirs[h][a].signum()
                    } else {
                        dirs[h][a]
                    };
                    x[v] = (x[v] + s * step * d).clamp(-1.0, 1.0);
                    moved |= x[v] != cur.x[v];
                }
            }
            if moved && !proposals.contains(&x) {
                proposals.push(x);
            }
        }
        tr.iterations += 1;
        if proposals.is_empty() {
            stop = "no handle left to move (all at their bound or neutral)".into();
            tr.converged = true;
            break;
        }
        let pts = cn.many(&proposals);
        let best = pts
            .into_iter()
            .min_by(|a, b| a.terms.total.total_cmp(&b.terms.total))
            .expect("proposals are not empty");
        if best.terms.total < cur.terms.total {
            cur = best;
        } else {
            step *= 0.5;
        }
        tr.objective.push(cur.terms.total);
        if step < 0.02 {
            stop = format!("step {step:.3} of the bound: no improving move");
            tr.converged = true;
            break;
        }
    }
    tr.stop_reason = stop;
    tr.eval_calls = cn.solves - s0;
    tr.wall_ms = sw.ms();
    (cur, tr)
}

/// Run greedy → CMA-ES → Nelder–Mead on `obj`.
pub fn run(
    obj: &dyn ShapeObjective,
    vars: &Variables,
    lim: &Limits,
    o: &ShapeOptions,
    ctl: &Control,
) -> Result<ShapeOutcome, GenError> {
    let sw = Stopwatch::start();
    let planned = check_budget(vars.len(), o)?;
    let n = vars.len();
    ctl.report("Source solid", 0.0);
    let e0 = obj.evaluate(&vars.offsets(&vec![0.0; n]));
    if let Some(s) = ctl.solves {
        s.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    }
    if !e0.ok {
        return Err(GenError::Invalid(format!(
            "the source body cannot be analysed: {}",
            e0.reject.clone().unwrap_or_else(|| "unknown".into())
        )));
    }
    let mut lim_eff = lim.clone();
    lim_eff.max_overhang_frac = lim.max_overhang_frac.max(e0.overhang_frac);
    lim_eff.min_member_mm = lim.min_member_mm.min(e0.thinnest_p1_mm);
    let lim = &lim_eff;
    let mut cn = Counter {
        obj,
        vars,
        lim,
        lambda_f: o.lambda_f,
        solves: 1,
        ctl,
        rejects: Default::default(),
    };
    let mut traces = Vec::new();
    let mut stopped = None;
    let source = Point {
        x: vec![0.0; n],
        terms: objective(&e0, &vec![0.0; n], vars, lim, o.lambda_f),
        eval: e0,
    };

    ctl.report("Stress-driven greedy pass", 0.05);
    let (greedy_best, tg) = greedy(&mut cn, &source, o);
    traces.push(tg);

    ctl.report("CMA-ES", 0.15);
    let budget_cma = o
        .max_solves
        .saturating_sub(cn.solves + o.nm_evals.max(n + 1) + o.max_bound_checks);
    let budget_cma = budget_cma.min(
        o.cma.max_generations
            * if o.cma.lambda > 0 {
                o.cma.lambda
            } else {
                cma::default_lambda(n)
            },
    );
    let mut evals_done = 0usize;
    let total_gens = o.cma.max_generations.max(1);
    let lambda = if o.cma.lambda > 0 {
        o.cma.lambda
    } else {
        cma::default_lambda(n)
    };
    let res = {
        let cn_ref = &mut cn;
        let mut f = |xs: &[Vec<f64>]| -> Vec<(f64, Point)> {
            evals_done += xs.len();
            ctl.report(
                "CMA-ES",
                0.15 + 0.6 * (evals_done as f64 / (total_gens * lambda) as f64).min(1.0),
            );
            cn_ref
                .many(xs)
                .into_iter()
                .map(|p| (p.terms.total, p))
                .collect()
        };
        cma::minimize(
            &mut f,
            &greedy_best.x,
            &o.cma,
            budget_cma,
            ctl,
            "penalised objective (mass fraction + penalties)",
        )
    };
    let mut cma_best = res.extra.clone();
    // (mutable: the validation step below may mark it a reject)
    if greedy_best.terms.total < cma_best.terms.total {
        // CMA-ES never beat its start: keep the greedy point as its result.
        cma_best = greedy_best.clone();
    }
    let mut tc = res.trace.clone();
    tc.eval_calls = res.trace.eval_calls;
    traces.push(tc);
    if ctl.stop() {
        stopped = Some("deadline or cancel during CMA-ES".to_string());
    }

    ctl.report("Nelder–Mead polish", 0.8);
    let polished = if ctl.stop() {
        cma_best.clone()
    } else {
        let cn_ref = &mut cn;
        let mut f = |x: &[f64]| {
            let p = cn_ref.one(x);
            (p.terms.total, p)
        };
        let (_, p, tn) = crate::nelder_mead::minimize(
            &mut f,
            &cma_best.x,
            0.1,
            (-1.0, 1.0),
            o.nm_evals.max(n + 1),
            ctl,
            "penalised objective (mass fraction + penalties)",
        );
        traces.push(tn);
        if p.terms.total < cma_best.terms.total {
            p
        } else {
            cma_best.clone()
        }
    };

    // Bound checks on the winner: each component at its bound pulled in.
    ctl.report("Bound checks", 0.95);
    let mut bound_checks = Vec::new();
    for (v, &(h, a)) in vars.vars.iter().enumerate() {
        if bound_checks.len() >= o.max_bound_checks || ctl.stop() {
            break;
        }
        let xv = polished.x[v];
        if xv.abs() < 0.999 {
            continue;
        }
        let mut x = polished.x.clone();
        x[v] = xv - xv.signum() * o.bound_check_step;
        let p = cn.one(&x);
        bound_checks.push(BoundCheck {
            handle: vars.cage.ijk(h),
            axis: a,
            at: xv,
            delta_objective: p.terms.total - polished.terms.total,
        });
    }

    // Extra candidates: feasible archive points at distinct masses.
    let mut extras: Vec<Point> = Vec::new(); // the validation step may mark these rejects
    let mut pool: Vec<&Point> = res
        .archive
        .iter()
        .map(|(_, _, p)| p)
        .filter(|p| feasible(&p.eval, lim))
        .collect();
    pool.sort_by(|a, b| {
        a.eval
            .mass_g
            .total_cmp(&b.eval.mass_g)
            .then(a.terms.total.total_cmp(&b.terms.total))
    });
    for p in pool {
        if extras.len() >= 3 {
            break;
        }
        let taken = [&polished, &cma_best, &greedy_best]
            .iter()
            .map(|q| q.eval.mass_g)
            .chain(extras.iter().map(|q| q.eval.mass_g))
            .any(|m| (m - p.eval.mass_g).abs() < 0.02 * lim.source_mass_g);
        if !taken {
            extras.push(p.clone());
        }
    }
    // The full validity check on every candidate, side by side: a solid
    // whose faces cross is a reject, not a flag.
    ctl.report("Validating candidates (self-intersection)", 0.97);
    let mut polished = polished;
    let mut greedy_best = greedy_best;
    // The algorithms' three results only (archive extras are not validated
    // and are dropped): the check costs tens of seconds a solid. Identical
    // points are checked once.
    extras.clear();
    let pts: Vec<Vec<f64>> = vec![
        polished.x.clone(),
        cma_best.x.clone(),
        greedy_best.x.clone(),
    ];
    let mut uniq: Vec<Vec<f64>> = Vec::new();
    for x in &pts {
        if !uniq
            .iter()
            .any(|u| u.iter().zip(x).all(|(a, b)| a.to_bits() == b.to_bits()))
        {
            uniq.push(x.clone());
        }
    }
    let tv = Stopwatch::start();
    let checked = obj.validate(&uniq.iter().map(|x| vars.offsets(x)).collect::<Vec<_>>());
    let validate_ms = tv.ms();
    let verdicts: Vec<Option<String>> = pts
        .iter()
        .map(|x| {
            uniq.iter()
                .position(|u| u.iter().zip(x).all(|(a, b)| a.to_bits() == b.to_bits()))
                .and_then(|i| checked[i].clone())
        })
        .collect();
    let mut validated = Vec::new();
    {
        let names = ["polished", "cma-es", "greedy"];
        let mut all: Vec<&mut Point> = vec![&mut polished, &mut cma_best, &mut greedy_best];
        all.extend(extras.iter_mut());
        for (k, (p, v)) in all.into_iter().zip(verdicts).enumerate() {
            let name = names
                .get(k)
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("archive #{}", k - 2));
            validated.push((name, v.is_none(), v.clone()));
            if let Some(why) = v {
                if p.eval.ok {
                    p.eval.ok = false;
                    p.eval.reject = Some(why);
                    p.terms = objective(&p.eval, &p.x.clone(), vars, lim, o.lambda_f);
                    *cn.rejects
                        .entry("invalid solid (final check)".into())
                        .or_default() += 1;
                }
            }
        }
    }
    ctl.report("done", 1.0);
    Ok(ShapeOutcome {
        validated,
        validate_ms,
        source,
        greedy: greedy_best,
        cma: cma_best,
        polished,
        extras,
        traces,
        cma_trace: res.cma,
        bound_checks,
        solves: cn.solves,
        planned_solves: planned,
        wall_ms: sw.ms(),
        stopped_early: stopped,
        rejects: cn.rejects.into_iter().collect(),
        limits: lim.clone(),
    })
}
