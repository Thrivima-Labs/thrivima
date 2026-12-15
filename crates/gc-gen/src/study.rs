//! A generative study: plan (voxelise, check caps), run the selected
//! algorithms, turn every result into a watertight mesh, evaluate it again
//! (safety factor with the layer criterion, keep-outs, printability), rank
//! and explain.
//!
//! Ranking: rejected candidates (a keep-out lost material, or the mesh is
//! not watertight) are listed last and never recommended. The rest are
//! ordered by tier, then mass:
//!   tier 0: safety factor >= target and every print check passes;
//!   tier 1: safety factor >= target, some print check flagged;
//!   tier 2: safety factor below target.
//! So a candidate under the safety target never outranks one above it,
//! whatever its mass, and a print flag never hides: it is listed with its
//! number.

use crate::eval::Density;
use serde::{Deserialize, Serialize};

use crate::beso::{self, BesoOptions};
use crate::eval::{Eval, Field, Material};
use crate::filter::{open, Samples};
use crate::ga::{self, Evaluator, GaOptions};
use crate::lattice::{self, Cell, LatticeOptions};
use crate::mesh::{self, Mesh, MeshReport};
use crate::param::Template;
use crate::print::{self, PrintReport, PrintRules};
use crate::problem::{to_f32, Problem};
use crate::safety::{layer_safety, Safety};
use crate::simp::{self, SimpOptions};
use crate::trace::{Control, Stopwatch, Trace};
use crate::voxel::{self, GeometryInput, VoxelReport};
use crate::{nelder_mead, GenError};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Hash)]
#[serde(rename_all = "kebab-case")]
pub enum Algo {
    /// SIMP + optimality criteria.
    Simp,
    /// Bimodal threshold update with a perimeter term.
    Bimodal,
    /// Graded lattice fill.
    Lattice,
    /// Genetic parametric search, polished by Nelder-Mead.
    Ga,
}

impl Algo {
    pub fn all() -> Vec<Algo> {
        vec![Algo::Simp, Algo::Bimodal, Algo::Lattice, Algo::Ga]
    }
}

fn default_sf() -> f64 {
    2.0
}
fn default_algos() -> Vec<Algo> {
    Algo::all()
}
fn default_max_elements() -> usize {
    40_000
}
fn default_max_evals() -> usize {
    1500
}
fn default_seed() -> u64 {
    1
}
fn default_candidates() -> usize {
    8
}
fn default_deadline() -> u64 {
    900
}
fn default_material() -> String {
    "PETG".into()
}
fn default_target_elements() -> usize {
    14_000
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudySpec {
    #[serde(default)]
    pub name: String,
    /// Preset name: PLA, PETG, ABS, ASA, PA-CF, aluminium.
    #[serde(default = "default_material")]
    pub material: String,
    #[serde(default = "default_sf")]
    pub target_safety_factor: f64,
    /// "40 % lighter": target mass = (1 - pct/100) x source mass.
    #[serde(default)]
    pub mass_reduction_pct: Option<f64>,
    #[serde(default)]
    pub target_mass_g: Option<f64>,
    #[serde(default = "default_algos")]
    pub algorithms: Vec<Algo>,
    /// Element edge, mm; default sizes the grid to about
    /// `target_elements`.
    #[serde(default)]
    pub element_mm: Option<f64>,
    #[serde(default = "default_target_elements")]
    pub target_elements: usize,
    #[serde(default = "default_max_elements")]
    pub max_elements: usize,
    #[serde(default = "default_max_evals")]
    pub max_evals: usize,
    #[serde(default)]
    pub rules: PrintRules,
    #[serde(default = "default_seed")]
    pub seed: u64,
    #[serde(default = "default_candidates")]
    pub candidates: usize,
    #[serde(default = "default_deadline")]
    pub deadline_s: u64,
    /// Volume of the source body (the part being lightened), mm^3; defaults
    /// to the design-space volume.
    #[serde(default)]
    pub source_volume_mm3: Option<f64>,
}

impl Default for StudySpec {
    fn default() -> Self {
        serde_json::from_str("{}").expect("defaults")
    }
}

/// A validated, voxelised study ready to run.
pub struct Plan {
    pub spec: StudySpec,
    pub material: Material,
    pub geometry: GeometryInput,
    pub problem: Problem,
    pub voxels: VoxelReport,
    pub source_volume_mm3: f64,
    pub target_volume_mm3: Option<f64>,
    pub planned_evals: usize,
    pub simp_runs: Vec<SimpOptions>,
    /// Also run SIMP once more, sized to the safety factor, if the target
    /// mass leaves a large margin.
    pub simp_sized: bool,
    pub beso: Option<BesoOptions>,
    pub lattice_cells: usize,
    pub ga: Option<GaOptions>,
    pub nm_seeds: usize,
    pub nm_evals: usize,
}

impl Plan {
    pub fn source_mass_g(&self) -> f64 {
        self.source_volume_mm3 * self.material.density_g_cm3 / 1000.0
    }
    pub fn target_mass_g(&self) -> Option<f64> {
        self.target_volume_mm3
            .map(|v| v * self.material.density_g_cm3 / 1000.0)
    }
}

pub fn plan(spec: StudySpec, geometry: GeometryInput) -> Result<Plan, GenError> {
    let material = Material::preset(&spec.material).ok_or_else(|| {
        GenError::Invalid(format!(
            "unknown material {:?}; use PLA, PETG, ABS, ASA, PA-CF or aluminium",
            spec.material
        ))
    })?;
    if geometry.design.indices.is_empty() {
        return Err(GenError::Invalid(
            "the design space has no triangles".into(),
        ));
    }
    if geometry.fixtures.iter().all(|f| f.indices.is_empty()) {
        return Err(GenError::Invalid(
            "at least one fixture face is needed".into(),
        ));
    }
    if geometry
        .loads
        .iter()
        .all(|l| l.tris.indices.is_empty() || l.force_n.iter().all(|f| *f == 0.0))
    {
        return Err(GenError::Invalid(
            "at least one load with a non-zero force is needed".into(),
        ));
    }
    if !(spec.target_safety_factor > 0.0 && spec.target_safety_factor <= 20.0) {
        return Err(GenError::Invalid(
            "target safety factor must be in (0, 20]".into(),
        ));
    }
    if spec.algorithms.is_empty() {
        return Err(GenError::Invalid("choose at least one algorithm".into()));
    }
    let design_vol = geometry.design.mesh().volume().abs();
    let h = match spec.element_mm {
        Some(h) if h > 0.0 => h,
        _ => voxel::auto_element_size(&geometry.design, spec.target_elements.max(500)),
    };
    // Members must span at least two elements to survive meshing; never
    // let the element exceed what the minimum member size can resolve.
    let g = voxel::grid_for(&geometry.design, h);
    if g.n_elems() > spec.max_elements {
        let suggest = h * (g.n_elems() as f64 / spec.max_elements as f64).cbrt();
        return Err(GenError::TooManyElements {
            count: g.n_elems(),
            cap: spec.max_elements,
            suggest_mm: suggest,
        });
    }
    let (problem, voxels) = voxel::build(&geometry, h, material.clone());
    if problem.bcs.fixed_dofs.is_empty() {
        return Err(GenError::Invalid(format!(
            "no grid node lies on the fixture faces at {h:.2} mm elements; use smaller elements"
        )));
    }
    if problem.bcs.loads.is_empty() {
        return Err(GenError::Invalid(format!(
            "no grid node lies on the load faces at {h:.2} mm elements; use smaller elements"
        )));
    }
    let source = spec.source_volume_mm3.unwrap_or(design_vol);
    let target_volume = match (spec.target_mass_g, spec.mass_reduction_pct) {
        (Some(m), _) => Some(m / material.density_g_cm3 * 1000.0),
        (None, Some(p)) => {
            if !(0.0..95.0).contains(&p) {
                return Err(GenError::Invalid(
                    "mass reduction must be between 0 and 95 %".into(),
                ));
            }
            Some(source * (1.0 - p / 100.0))
        }
        (None, None) => Some(source * 0.6),
    };
    let vf = target_volume
        .map(|v| (v / voxels.voxel_volume_mm3.max(1e-9)).clamp(0.05, 0.95))
        .unwrap_or(0.5);
    let keep_frac = problem.n_keep() as f64 / problem.n_design().max(1) as f64;
    if keep_frac > vf {
        return Err(GenError::Invalid(format!(
            "keep-outs alone are {:.0} % of the design space, above the {:.0} % material target; lower the reduction or shrink the keep-out walls",
            100.0 * keep_frac,
            100.0 * vf
        )));
    }
    // Filter radius covers the minimum member at this element size.
    let rmin = (spec.rules.min_member_mm / h).max(1.5);
    let mut planned = 0;
    let mut simp_runs = Vec::new();
    let mut beso = None;
    let mut lattice_cells = 0;
    let mut ga_opt = None;
    let (nm_seeds, nm_evals) = (3, 30);
    for a in &spec.algorithms {
        match a {
            Algo::Simp => {
                for r in [rmin, rmin * 1.7] {
                    let o = SimpOptions {
                        volume_fraction: vf,
                        rmin: r,
                        max_iter: 70,
                        ..Default::default()
                    };
                    planned += o.max_iter + 1;
                    simp_runs.push(o);
                }
                // The possible safety-sized run.
                planned += 71;
            }
            Algo::Bimodal => {
                let o = BesoOptions {
                    volume_fraction: vf,
                    rmin: rmin.max(2.0),
                    max_iter: 60,
                    ..Default::default()
                };
                planned += o.max_iter + 1;
                beso = Some(o);
            }
            Algo::Lattice => {
                lattice_cells = 2;
                planned += 1 + lattice_cells * (3 + 1);
            }
            Algo::Ga => {
                let o = GaOptions {
                    seed: spec.seed,
                    target_sf: spec.target_safety_factor,
                    ..Default::default()
                };
                planned += o.population * o.max_generations + nm_seeds * nm_evals + 1 + nm_seeds;
                ga_opt = Some(o);
            }
        }
    }
    if planned > spec.max_evals {
        return Err(GenError::EvalBudget {
            planned,
            cap: spec.max_evals,
        });
    }
    let simp_sized = spec.algorithms.contains(&Algo::Simp);
    Ok(Plan {
        spec,
        material,
        geometry,
        problem,
        voxels,
        source_volume_mm3: source,
        target_volume_mm3: target_volume,
        planned_evals: planned,
        simp_sized,
        simp_runs,
        beso,
        lattice_cells,
        ga: ga_opt,
        nm_seeds,
        nm_evals,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Candidate {
    pub id: String,
    pub rank: usize,
    /// Plain-language name of what produced it.
    pub algorithm: String,
    pub algorithm_key: Algo,
    /// Settings that distinguish it (filter radius, cell type, genes...).
    pub settings: serde_json::Value,
    pub mass_g: f64,
    pub volume_mm3: f64,
    pub target_mass_g: Option<f64>,
    /// (mass - target) / target, percent.
    pub mass_error_pct: Option<f64>,
    pub safety: Safety,
    pub safety_factor: f64,
    pub target_safety_factor: f64,
    pub compliance_nmm: f64,
    /// Largest displacement under the load, mm.
    pub max_displacement_mm: f64,
    pub mesh: MeshReport,
    pub print: PrintReport,
    /// Keep-out elements that lost material (must be 0).
    pub keep_removed_elements: usize,
    pub keep_elements: usize,
    pub tier: u8,
    pub rejected: bool,
    /// Every failed check, with its number.
    pub flags: Vec<String>,
    /// The producing algorithm's own trace.
    pub trace: Trace,
    /// Solves spent turning the result into a checked part.
    pub finish_evals: usize,
    pub iso: f32,
    /// Why it ranks where it does, in words.
    pub summary: String,
}

/// Mesh and fields kept for transport, morphing and export.
pub struct CandidateGeometry {
    pub mesh: Mesh,
    pub samples: Samples,
    pub iso: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudyReport {
    pub name: String,
    pub material: Material,
    pub voxels: VoxelReport,
    pub source_mass_g: f64,
    pub target_mass_g: Option<f64>,
    pub target_safety_factor: f64,
    pub rules: PrintRules,
    pub planned_evals: usize,
    pub eval_calls: usize,
    pub solver: String,
    pub wall_ms: u64,
    pub traces: Vec<Trace>,
    pub candidates: Vec<Candidate>,
    /// Lattice cell recommendation and its reason.
    pub lattice_recommendation: Option<String>,
    pub stopped_early: Option<String>,
}

pub struct StudyOutput {
    pub report: StudyReport,
    pub geometry: Vec<CandidateGeometry>,
    /// The design space at the candidates' sample spacing (morph start).
    pub source_samples: Samples,
}

/// Sample spacing factor: two samples per element on small grids, one on
/// large ones (keeps meshes under a few hundred thousand triangles).
fn upsample(problem: &Problem) -> usize {
    if problem.bcs.grid.n_elems() <= 30_000 {
        2
    } else {
        1
    }
}

/// Element densities to a sample field: node values average the 8
/// surrounding elements (outside the design space counts as 0, so the
/// surface stays inside it), keep-out nodes are 1, then trilinear
/// upsampling by `u`.
pub fn density_samples(problem: &Problem, x: &[f64], u: usize) -> Samples {
    let g = problem.bcs.grid;
    let mut node = vec![0.0f64; g.n_nodes()];
    for e in 0..g.n_elems() {
        if problem.design[e] {
            for n in g.elem_nodes(e) {
                node[n] += x[e] / 8.0;
            }
        }
    }
    for e in 0..g.n_elems() {
        if problem.keep[e] {
            for n in g.elem_nodes(e) {
                node[n] = 1.0;
            }
        }
    }
    let n = [g.nx * u + 1, g.ny * u + 1, g.nz * u + 1];
    let mut v = vec![0f32; n[0] * n[1] * n[2]];
    for k in 0..n[2] {
        for j in 0..n[1] {
            for i in 0..n[0] {
                let (ei, ej, ek) = (
                    (i / u).min(g.nx - 1),
                    (j / u).min(g.ny - 1),
                    (k / u).min(g.nz - 1),
                );
                let (tx, ty, tz) = (
                    (i - ei * u) as f64 / u as f64,
                    (j - ej * u) as f64 / u as f64,
                    (k - ek * u) as f64 / u as f64,
                );
                let mut s = 0.0;
                for c in 0..8 {
                    let w = (if c & 1 == 1 { tx } else { 1.0 - tx })
                        * (if c & 2 == 2 { ty } else { 1.0 - ty })
                        * (if c & 4 == 4 { tz } else { 1.0 - tz });
                    if w > 0.0 {
                        s += w * node
                            [g.node(ei + (c & 1), ej + ((c >> 1) & 1), ek + ((c >> 2) & 1))];
                    }
                }
                v[i + n[0] * (j + n[1] * k)] = s as f32;
            }
        }
    }
    Samples {
        nx: n[0],
        ny: n[1],
        nz: n[2],
        h: g.h / u as f64,
        origin: g.origin,
        v,
    }
}

/// Whether sample (i, j, k) at spacing `hs` lies in a keep-out element.
fn keep_sampler(problem: &Problem, hs: f64) -> impl Fn(usize, usize, usize) -> bool + '_ {
    let g = problem.bcs.grid;
    move |i, j, k| {
        let e = [i, j, k].map(|q| q as f64 * hs / g.h);
        let (a, b, c) = (
            (e[0] as usize).min(g.nx - 1),
            (e[1] as usize).min(g.ny - 1),
            (e[2] as usize).min(g.nz - 1),
        );
        problem.keep[g.elem(a, b, c)]
    }
}

/// Samples lying in (the closure of) keep-out elements are forced to 1.
fn restore_keep(problem: &Problem, s: &mut Samples, u: usize) {
    let g = problem.bcs.grid;
    for e in 0..g.n_elems() {
        if !problem.keep[e] {
            continue;
        }
        let (i, j, k) = g.elem_ijk(e);
        for dk in 0..=u {
            for dj in 0..=u {
                for di in 0..=u {
                    let id = s.idx(i * u + di, j * u + dj, k * u + dk);
                    s.v[id] = 1.0;
                }
            }
        }
    }
}

/// Fraction of each element's samples at or above `iso` (samples are
/// binned by position; boundary samples count for the lower element).
pub fn element_fraction(problem: &Problem, s: &Samples, iso: f32) -> Vec<f64> {
    let g = problem.bcs.grid;
    let mut inside = vec![0u32; g.n_elems()];
    let mut total = vec![0u32; g.n_elems()];
    for k in 0..s.nz {
        for j in 0..s.ny {
            for i in 0..s.nx {
                let p = [
                    s.origin[0] + i as f64 * s.h,
                    s.origin[1] + j as f64 * s.h,
                    s.origin[2] + k as f64 * s.h,
                ];
                let f = [0, 1, 2].map(|a| ((p[a] - g.origin[a]) / g.h).floor() as i64);
                // Samples on an element's upper faces also belong to it.
                let lo = [0, 1, 2].map(|a| {
                    let on_face = ((p[a] - g.origin[a]) / g.h - f[a] as f64).abs() < 1e-9;
                    if on_face {
                        f[a] - 1
                    } else {
                        f[a]
                    }
                });
                let v = s.get(i, j, k) >= iso;
                for ek in lo[2].max(0)..=f[2].min(g.nz as i64 - 1) {
                    for ej in lo[1].max(0)..=f[1].min(g.ny as i64 - 1) {
                        for ei in lo[0].max(0)..=f[0].min(g.nx as i64 - 1) {
                            let e = g.elem(ei as usize, ej as usize, ek as usize);
                            total[e] += 1;
                            if v {
                                inside[e] += 1;
                            }
                        }
                    }
                }
            }
        }
    }
    (0..g.n_elems())
        .map(|e| {
            if total[e] > 0 {
                inside[e] as f64 / total[e] as f64
            } else {
                0.0
            }
        })
        .collect()
}

struct Finished {
    geometry: CandidateGeometry,
    field: Field,
    frac: Vec<f64>,
    evals: usize,
    /// The loaded faces are not connected to the fixtures (not solved).
    broken: bool,
}

/// Solve the as-meshed part: element stiffness = solid fraction (lattice
/// elements: the homogenised C_E rho^n), void dropped, tight tolerance.
fn evaluate(problem: &Problem, eval: &dyn Eval, stiffness: &[f64]) -> Field {
    let mut bcs = problem.bcs.clone();
    bcs.penal = 1.0;
    bcs.void_cut = 1e-3;
    bcs.tol = 1e-6;
    eval.solve(Density::Field(&to_f32(stiffness)), &bcs)
}

/// Keep only the largest 26-connected piece of material and any piece
/// holding keep-out samples: floating islands carry no load and would fall
/// off the print. Returns the number of samples cleared.
pub fn drop_islands(
    s: &mut Samples,
    iso: f32,
    keep: &dyn Fn(usize, usize, usize) -> bool,
) -> usize {
    let (nx, ny, nz) = (s.nx, s.ny, s.nz);
    let mut label = vec![u32::MAX; s.v.len()];
    let mut comps: Vec<(usize, bool)> = Vec::new();
    for start in 0..s.v.len() {
        if label[start] != u32::MAX || s.v[start] < iso {
            continue;
        }
        let id = comps.len() as u32;
        let mut size = 0;
        let mut kept = false;
        let mut stack = vec![start];
        label[start] = id;
        while let Some(q) = stack.pop() {
            size += 1;
            let (i, j, k) = (q % nx, (q / nx) % ny, q / (nx * ny));
            kept |= keep(i, j, k);
            for dk in -1i64..=1 {
                for dj in -1i64..=1 {
                    for di in -1i64..=1 {
                        let (a, b, c) = (i as i64 + di, j as i64 + dj, k as i64 + dk);
                        if a < 0
                            || b < 0
                            || c < 0
                            || a >= nx as i64
                            || b >= ny as i64
                            || c >= nz as i64
                        {
                            continue;
                        }
                        let nq = a as usize + nx * (b as usize + ny * c as usize);
                        if label[nq] == u32::MAX && s.v[nq] >= iso {
                            label[nq] = id;
                            stack.push(nq);
                        }
                    }
                }
            }
        }
        comps.push((size, kept));
    }
    let Some(largest) = (0..comps.len()).max_by_key(|&c| (comps[c].0, std::cmp::Reverse(c))) else {
        return 0;
    };
    let mut cleared = 0;
    for q in 0..s.v.len() {
        let l = label[q];
        if l != u32::MAX && l as usize != largest && !comps[l as usize].1 {
            s.v[q] = 0.0;
            cleared += 1;
        }
    }
    cleared
}

fn smooth7(s: &Samples) -> Samples {
    let mut out = s.clone();
    for k in 0..s.nz {
        for j in 0..s.ny {
            for i in 0..s.nx {
                let mut acc = 2.0 * s.get(i, j, k);
                let mut w = 2.0;
                for (di, dj, dk) in [
                    (1i64, 0i64, 0i64),
                    (-1, 0, 0),
                    (0, 1, 0),
                    (0, -1, 0),
                    (0, 0, 1),
                    (0, 0, -1),
                ] {
                    let (a, b, c) = (i as i64 + di, j as i64 + dj, k as i64 + dk);
                    let v = if a < 0
                        || b < 0
                        || c < 0
                        || a >= s.nx as i64
                        || b >= s.ny as i64
                        || c >= s.nz as i64
                    {
                        0.0
                    } else {
                        s.get(a as usize, b as usize, c as usize)
                    };
                    acc += v;
                    w += 1.0;
                }
                let q = s.idx(i, j, k);
                out.v[q] = acc / w;
            }
        }
    }
    out
}

/// Thicken thin spots found on the mesh: dilate the field by one sample
/// (grey-scale, 7-point cross) within the minimum member of every facet
/// thinner than it. Necks where two members touch only between samples
/// are invisible to the opening; this sees them on the actual surface.
fn thicken(s: &mut Samples, per: &[(f64, f64, [f64; 3])], min_member: f64) -> usize {
    let r = (min_member / s.h).ceil() as i64 + 1;
    let mut mark = vec![false; s.v.len()];
    let mut thin = 0;
    for (th, _, c) in per {
        if *th >= min_member {
            continue;
        }
        thin += 1;
        let ci = [0, 1, 2].map(|a| ((c[a] - s.origin[a]) / s.h).round() as i64);
        for dk in -r..=r {
            for dj in -r..=r {
                for di in -r..=r {
                    let (a, b, cc) = (ci[0] + di, ci[1] + dj, ci[2] + dk);
                    if a < 0
                        || b < 0
                        || cc < 0
                        || a >= s.nx as i64
                        || b >= s.ny as i64
                        || cc >= s.nz as i64
                    {
                        continue;
                    }
                    mark[s.idx(a as usize, b as usize, cc as usize)] = true;
                }
            }
        }
    }
    if thin == 0 {
        return 0;
    }
    let old = s.v.clone();
    for k in 0..s.nz {
        for j in 0..s.ny {
            for i in 0..s.nx {
                let q = s.idx(i, j, k);
                if !mark[q] {
                    continue;
                }
                let mut m = old[q];
                for (di, dj, dk) in [
                    (1i64, 0i64, 0i64),
                    (-1, 0, 0),
                    (0, 1, 0),
                    (0, -1, 0),
                    (0, 0, 1),
                    (0, 0, -1),
                ] {
                    let (a, b, c) = (i as i64 + di, j as i64 + dj, k as i64 + dk);
                    if a < 0
                        || b < 0
                        || c < 0
                        || a >= s.nx as i64
                        || b >= s.ny as i64
                        || c >= s.nz as i64
                    {
                        continue;
                    }
                    m = m.max(old[s.idx(a as usize, b as usize, c as usize)]);
                }
                s.v[q] = m;
            }
        }
    }
    thin
}

/// Mesh a sample field at the target volume, then enforce the minimum
/// member on the mesh itself: drop islands, thicken thin spots, re-mesh,
/// re-measure (at most four rounds), and re-level if the repairs moved the
/// volume by more than 0.5 %.
pub fn mesh_enforced(
    s: &mut Samples,
    target_volume: Option<f64>,
    rules: &PrintRules,
    keep: &dyn Fn(usize, usize, usize) -> bool,
    thicken_thin: bool,
) -> (f32, Mesh) {
    let (mut iso, mut m) = mesh::surface_with_volume(s, target_volume, 0.5, 0.002);
    for _ in 0..4 {
        let cleared = drop_islands(s, iso, keep);
        let per = print::thickness_per_facet(&m, 4.0 * rules.min_member_mm.max(0.5));
        let thin = if thicken_thin && rules.min_member_mm > 0.0 {
            thicken(s, &per, rules.min_member_mm)
        } else {
            0
        };
        if cleared == 0 && thin == 0 {
            break;
        }
        m = mesh::isosurface(s, iso);
    }
    // The mass target wins over the repairs: re-level once if they moved
    // the volume, then measure honestly (a member thinned by the re-level is
    // flagged with its number, not hidden).
    if let Some(t) = target_volume {
        if (m.volume() - t).abs() / t > 0.005 {
            (iso, m) = mesh::surface_with_volume(s, Some(t), iso, 0.002);
            if drop_islands(s, iso, keep) > 0 {
                m = mesh::isosurface(s, iso);
            }
        }
    }
    (iso, m)
}

fn finish_density(
    problem: &Problem,
    eval: &dyn Eval,
    x: &[f64],
    target_volume: Option<f64>,
    rules: &PrintRules,
) -> Finished {
    let u = upsample(problem);
    let mut s = density_samples(problem, x, u);
    // Opening: a ball of radius r samples has an inscribed width of about
    // 1.6 r samples; choose r so that width covers the minimum member.
    if rules.min_member_mm > 0.0 {
        let r = (rules.min_member_mm / (1.6 * s.h)).ceil().max(1.0);
        s = open(&s, r);
        restore_keep(problem, &mut s, u);
    }
    let keep = keep_sampler(problem, s.h);
    let (iso, m) = mesh_enforced(&mut s, target_volume, rules, &keep, true);
    let frac = element_fraction(problem, &s, iso);
    let (field, broken) = evaluate_connected(problem, eval, &frac, &frac);
    Finished {
        geometry: CandidateGeometry {
            mesh: m,
            samples: s,
            iso,
        },
        field,
        frac,
        evals: (!broken) as usize,
        broken,
    }
}

/// Solve unless the material (`frac` >= 0.5) leaves the loads unconnected
/// to the fixtures: then the part cannot carry them and a solve would only
/// stall the solver on a singular system.
fn evaluate_connected(
    problem: &Problem,
    eval: &dyn Eval,
    frac: &[f64],
    stiffness: &[f64],
) -> (Field, bool) {
    let (_, loads_ok) = crate::param::connected(problem, frac);
    if !loads_ok {
        return (
            Field {
                compliance: f64::MAX,
                ..Default::default()
            },
            true,
        );
    }
    (evaluate(problem, eval, stiffness), false)
}

fn max_disp(f: &Field) -> f64 {
    f.u.chunks(3)
        .map(|d| (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt())
        .fold(0.0, f64::max)
}

#[allow(clippy::too_many_arguments)]
fn make_candidate(
    plan: &Plan,
    algo: Algo,
    name: String,
    settings: serde_json::Value,
    trace: Trace,
    fin: &Finished,
    lattice: Option<(Cell, &[bool])>,
    target_volume: Option<f64>,
) -> Candidate {
    let p = &plan.problem;
    let g = p.bcs.grid;
    let mat = &plan.material;
    let (scale, div): (Vec<f64>, Vec<f64>) = match lattice {
        None => fin
            .frac
            .iter()
            .map(|f| (if *f >= 0.5 { 1.0 } else { 0.0 }, *f))
            .unzip(),
        Some((cell, is_lat)) => {
            let (cs, m) = cell.strength();
            fin.frac
                .iter()
                .zip(is_lat)
                .map(|(f, l)| {
                    if *l {
                        (if *f > 0.0 { cs * f.powf(m) } else { 0.0 }, 1.0)
                    } else {
                        (if *f >= 0.5 { 1.0 } else { 0.0 }, *f)
                    }
                })
                .unzip()
        }
    };
    let mrep = mesh::check(&fin.geometry.mesh);
    let rules = &plan.spec.rules;
    let sf_t = plan.spec.target_safety_factor;
    // Orientation: the layer criterion and the overhang both depend on it.
    // Prefer safe, then printable, then the least overhang; +Z wins ties.
    let thick = print::thickness(&fin.geometry.mesh, 4.0 * rules.min_member_mm.max(0.5));
    let dirs: Vec<[f64; 3]> = if rules.auto_orient {
        print::ORIENTATIONS.to_vec()
    } else {
        vec![rules.build_dir]
    };
    let mut best: Option<((u8, u8, f64), Safety, PrintReport)> = None;
    for d in dirs {
        let s = if fin.broken {
            Safety {
                safety_factor: 0.0,
                governing: "a broken load path: the loaded faces are not connected to the fixtures"
                    .into(),
                ..Default::default()
            }
        } else {
            layer_safety(&fin.field, mat, d, &scale, &div, |e| g.elem_centre(e))
        };
        let pr = print::check_oriented(&fin.geometry.mesh, rules, d, thick);
        let ok = pr.overhang_ok && pr.min_member_ok && pr.fits_build_volume && pr.plate_fit;
        let key = (
            (s.safety_factor < sf_t) as u8,
            (!ok) as u8,
            pr.overhang_area_mm2,
        );
        if best.as_ref().is_none_or(|(k, _, _)| {
            key.0 < k.0 || (key.0 == k.0 && (key.1 < k.1 || (key.1 == k.1 && key.2 < k.2 - 1e-9)))
        }) {
            best = Some((key, s, pr));
        }
    }
    let (_, safety, prep) = best.expect("at least one orientation");
    let volume = mrep.volume_mm3;
    let mass = volume * mat.density_g_cm3 / 1000.0;
    let target_mass = target_volume.map(|v| v * mat.density_g_cm3 / 1000.0);
    let keep_elements = p.n_keep();
    let keep_removed = (0..g.n_elems())
        .filter(|&e| p.keep[e] && fin.frac[e] < 1.0)
        .count();
    let mut flags = Vec::new();
    if keep_removed > 0 {
        flags.push(format!(
            "keep-out lost material in {keep_removed} of {keep_elements} elements (hard fail)"
        ));
    }
    if !mrep.watertight {
        flags.push(format!(
            "mesh not watertight: {} edges not shared by exactly two triangles",
            mrep.bad_edges
        ));
    }
    if safety.safety_factor < sf_t {
        flags.push(format!(
            "safety factor {:.2} below target {:.2} ({})",
            safety.safety_factor, sf_t, safety.governing
        ));
    }
    if let (Some(t), true) = (target_mass, target_volume.is_some()) {
        let e = 100.0 * (mass - t) / t;
        if e.abs() > 1.0 {
            flags.push(format!("mass {mass:.1} g is {e:+.1} % off its {t:.1} g target (the minimum member size needed the material)"));
        }
    }
    if !prep.overhang_ok {
        flags.push(format!(
            "overhang: {:.0} mm² ({:.1} % of the surface) steeper than {:.0}° from vertical printed {}, limit {:.0} %",
            prep.overhang_area_mm2,
            100.0 * prep.overhang_frac,
            plan.spec.rules.overhang_deg,
            print::orientation_name(prep.build_dir),
            100.0 * plan.spec.rules.overhang_area_frac
        ));
    }
    if !prep.min_member_ok {
        flags.push(format!(
            "thinnest member {:.2} mm under the {:.2} mm minimum",
            prep.thinnest_mm, plan.spec.rules.min_member_mm
        ));
    }
    if !prep.fits_build_volume {
        let bv = plan.spec.rules.build_volume;
        flags.push(format!(
            "does not fit the {:.0} x {:.0} x {:.0} mm build volume (part is {:.0} x {:.0} x {:.0} mm)",
            bv[0], bv[1], bv[2], prep.extents_mm[0], prep.extents_mm[1], prep.extents_mm[2]
        ));
    } else if !prep.plate_fit {
        flags.push("no flat face rests on the plate in this orientation".into());
    }
    if mrep.shells > 1 {
        flags.push(format!("{} separate pieces", mrep.shells));
    }
    let rejected = keep_removed > 0 || !mrep.watertight;
    let print_ok = prep.overhang_ok
        && prep.min_member_ok
        && prep.fits_build_volume
        && prep.plate_fit
        && mrep.shells == 1;
    let tier = if safety.safety_factor < sf_t {
        2
    } else if print_ok {
        0
    } else {
        1
    };
    Candidate {
        id: String::new(),
        rank: 0,
        algorithm: name,
        algorithm_key: algo,
        settings,
        mass_g: mass,
        volume_mm3: volume,
        target_mass_g: target_mass,
        mass_error_pct: target_mass.map(|t| 100.0 * (mass - t) / t),
        safety_factor: safety.safety_factor,
        safety,
        target_safety_factor: sf_t,
        compliance_nmm: fin.field.compliance,
        max_displacement_mm: max_disp(&fin.field),
        mesh: mrep,
        print: prep,
        keep_removed_elements: keep_removed,
        keep_elements,
        tier,
        rejected,
        flags,
        trace,
        finish_evals: fin.evals,
        iso: fin.geometry.iso,
        summary: String::new(),
    }
}

/// Order: not rejected first, then tier, then mass (ties by id order).
pub fn rank(cands: &mut [Candidate]) {
    cands.sort_by(|a, b| {
        (a.rejected as u8, a.tier)
            .cmp(&(b.rejected as u8, b.tier))
            .then(a.mass_g.total_cmp(&b.mass_g))
    });
    for (i, c) in cands.iter_mut().enumerate() {
        c.rank = i + 1;
    }
}

fn summarise(c: &Candidate) -> String {
    let status = if c.rejected {
        "Rejected".to_string()
    } else if c.tier == 0 {
        format!(
            "Meets the safety target ({:.2} ≥ {:.2}) and every print check",
            c.safety_factor, c.target_safety_factor
        )
    } else if c.tier == 1 {
        format!(
            "Meets the safety target ({:.2} ≥ {:.2}) but has print flags",
            c.safety_factor, c.target_safety_factor
        )
    } else {
        format!(
            "Below the safety target ({:.2} < {:.2})",
            c.safety_factor, c.target_safety_factor
        )
    };
    let mass = match (c.target_mass_g, c.mass_error_pct) {
        (Some(t), Some(e)) => format!(
            "{:.1} g ({:+.1} % against the {:.1} g target)",
            c.mass_g, e, t
        ),
        _ => format!("{:.1} g", c.mass_g),
    };
    format!("#{} {}: {mass}. {status}.", c.rank, c.algorithm)
}

/// Explain one candidate in plain language with its numbers.
pub fn explain(report: &StudyReport, id: &str) -> Option<String> {
    let c = report.candidates.iter().find(|c| c.id == id)?;
    let t = &c.trace;
    let mut s = String::new();
    s.push_str(&format!(
        "{} ({}) is ranked #{} of {}.\n",
        c.id,
        c.algorithm,
        c.rank,
        report.candidates.len()
    ));
    s.push_str(&format!(
        "Made by {}: {} iterations, {}, {} solves, {:.1} s{}.\n",
        t.algorithm,
        t.iterations,
        if t.converged {
            format!("converged ({})", t.stop_reason)
        } else {
            format!("not converged ({})", t.stop_reason)
        },
        t.eval_calls + c.finish_evals,
        t.wall_ms as f64 / 1000.0,
        match (t.objective.first(), t.objective.last()) {
            (Some(a), Some(b)) => format!("; {} went from {:.4} to {:.4}", t.objective_label, a, b),
            _ => String::new(),
        }
    ));
    s.push_str(&format!(
        "Mass {:.1} g{}; safety factor {:.2} against a target of {:.2}, governed by {} stress at ({:.0}, {:.0}, {:.0}) mm; peak deflection {:.3} mm.\n",
        c.mass_g,
        match (c.target_mass_g, c.mass_error_pct) {
            (Some(tm), Some(e)) => format!(" ({:+.1} % against the {:.1} g target, {:.0} % lighter than the {:.1} g source)", e, tm, 100.0 * (1.0 - c.mass_g / report.source_mass_g), report.source_mass_g),
            _ => format!(" ({:.0} % lighter than the {:.1} g source)", 100.0 * (1.0 - c.mass_g / report.source_mass_g), report.source_mass_g),
        },
        c.safety_factor,
        c.target_safety_factor,
        c.safety.governing,
        c.safety.critical_at[0],
        c.safety.critical_at[1],
        c.safety.critical_at[2],
        c.max_displacement_mm
    ));
    s.push_str(&format!(
        "Printability: thinnest member {:.2} mm (minimum {:.2}), overhang {:.0} mm² = {:.1} % of the surface beyond {:.0}°, {:.0} x {:.0} x {:.0} mm {} the build volume; mesh of {} triangles, {}.\n",
        c.print.thinnest_mm,
        report.rules.min_member_mm,
        c.print.overhang_area_mm2,
        100.0 * c.print.overhang_frac,
        report.rules.overhang_deg,
        c.print.extents_mm[0],
        c.print.extents_mm[1],
        c.print.extents_mm[2],
        if c.print.fits_build_volume { "fits" } else { "does not fit" },
        c.mesh.triangles,
        if c.mesh.watertight { "watertight (every edge shared by two triangles)" } else { "NOT watertight" }
    ));
    s.push_str(&format!(
        "Keep-outs: {} of {} elements lost material.\n",
        c.keep_removed_elements, c.keep_elements
    ));
    let why = if c.rank == 1 && !c.rejected {
        if c.tier == 0 {
            "It won because it is the lightest candidate that meets the safety target and passes every print check.".to_string()
        } else if c.tier == 1 {
            "It ranks first because no candidate met the safety target and every print check; it is the lightest safe one, with the flags listed.".to_string()
        } else {
            "No candidate met the safety target; this is the lightest of them, so treat it as unsafe.".to_string()
        }
    } else if c.rejected {
        "It is rejected and never recommended.".to_string()
    } else {
        let better = report.candidates.iter().filter(|o| o.rank < c.rank).count();
        format!("{better} candidate(s) rank above it: a better tier (safe, printable) or the same tier at lower mass.")
    };
    s.push_str(&why);
    if !c.flags.is_empty() {
        s.push_str(&format!("\nFlags: {}.", c.flags.join("; ")));
    }
    Some(s)
}

/// Forwards solves and bumps the caller's live counter.
struct Tap<'a> {
    inner: &'a dyn Eval,
    solves: Option<&'a std::sync::atomic::AtomicUsize>,
}

impl Eval for Tap<'_> {
    fn solve(&self, density: Density<'_>, bcs: &crate::eval::Bcs) -> Field {
        if let Some(c) = self.solves {
            c.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        }
        self.inner.solve(density, bcs)
    }
    fn name(&self) -> &'static str {
        self.inner.name()
    }
}

impl Control<'_> {
    /// The same cancel flag and deadline for an algorithm inside the study
    /// (the study reports progress itself).
    fn inner(&self) -> Control<'_> {
        Control {
            cancel: self.cancel,
            progress: None,
            deadline: self.deadline,
            solves: None,
        }
    }
}

/// Run a planned study.
pub fn run(plan: &Plan, eval: &dyn Eval, ctl: &Control) -> Result<StudyOutput, GenError> {
    let sw = Stopwatch::start();
    let tap = Tap {
        inner: eval,
        solves: ctl.solves,
    };
    let counted = crate::eval::Counted::new(&tap);
    let ev: &dyn Eval = &counted;
    let p = &plan.problem;
    let rules = &plan.spec.rules;
    let mut traces = Vec::new();
    let mut out: Vec<(Candidate, CandidateGeometry)> = Vec::new();
    let mut stopped = None;
    let tv = plan.target_volume_mm3;
    let n_steps = plan.simp_runs.len()
        + plan.beso.is_some() as usize
        + plan.lattice_cells
        + if plan.ga.is_some() { 2 } else { 0 };
    let mut step = 0usize;
    let progress = |step: usize, what: &str| ctl.report(what, step as f64 / n_steps.max(1) as f64);
    // 1. SIMP.
    for (i, o) in plan.simp_runs.iter().enumerate() {
        if ctl.stop() {
            stopped = Some("deadline or cancel".to_string());
            break;
        }
        progress(
            step,
            &format!("SIMP run {} of {}", i + 1, plan.simp_runs.len()),
        );
        let r = simp::run(p, ev, o, &ctl.inner());
        traces.push(r.trace.clone());
        let fin = finish_density(p, ev, &r.density, tv, rules);
        let c = make_candidate(
            plan,
            Algo::Simp,
            format!("Topology (SIMP), filter {:.1} elements", o.rmin),
            serde_json::json!({"volume_fraction": o.volume_fraction, "filter_radius_elements": o.rmin, "filter_radius_mm": o.rmin * p.bcs.grid.h, "penal": o.penal, "grey_fraction": r.grey_fraction}),
            r.trace,
            &fin,
            None,
            tv,
        );
        let sf = c.safety_factor;
        out.push((c, fin.geometry));
        step += 1;
        // Safety-sized run: when the mass target leaves the part far safer
        // than asked, also find a lighter topology sized to the target
        // (stress scales roughly with 1 / material fraction).
        if i == 0 && plan.simp_sized && sf > 1.5 * plan.spec.target_safety_factor && !ctl.stop() {
            let vf2 = (o.volume_fraction * 1.3 * plan.spec.target_safety_factor / sf)
                .clamp(0.12, 0.9 * o.volume_fraction);
            let o2 = SimpOptions {
                volume_fraction: vf2,
                ..o.clone()
            };
            progress(step, "SIMP sized to the safety target");
            let r2 = simp::run(p, ev, &o2, &ctl.inner());
            traces.push(r2.trace.clone());
            let tv2 = tv.map(|v| v * vf2 / o.volume_fraction);
            let fin2 = finish_density(p, ev, &r2.density, tv2, rules);
            let c2 = make_candidate(
                plan,
                Algo::Simp,
                format!(
                    "Topology (SIMP), sized to SF {:.1}",
                    plan.spec.target_safety_factor
                ),
                serde_json::json!({"volume_fraction": vf2, "filter_radius_elements": o2.rmin, "sized_from_safety_factor": sf, "note": "mass target set from the safety factor, lighter than requested"}),
                r2.trace,
                &fin2,
                None,
                tv2,
            );
            out.push((c2, fin2.geometry));
        }
    }
    // 2. Bimodal.
    if let (Some(o), false) = (&plan.beso, ctl.stop()) {
        progress(step, "Bimodal shape update");
        let r = beso::run(p, ev, o, &ctl.inner());
        traces.push(r.trace.clone());
        // A 0/1 field makes the volume a staircase in the level; a light
        // smoothing lets the mass target be met within its tolerance.
        let smooth =
            crate::filter::ConeFilter::new(1.5).average(&p.bcs.grid, &p.design, &r.density);
        let fin = finish_density(p, ev, &smooth, tv, rules);
        let c = make_candidate(
            plan,
            Algo::Bimodal,
            "Topology (bimodal, perimeter-penalised)".into(),
            serde_json::json!({"volume_fraction": o.volume_fraction, "evolution_rate": o.evolution_rate, "perimeter_weight": o.kappa, "filter_radius_elements": o.rmin}),
            r.trace,
            &fin,
            None,
            tv,
        );
        out.push((c, fin.geometry));
        step += 1;
    }
    // 3. Lattice.
    let mut recommendation = None;
    if plan.lattice_cells > 0 && !ctl.stop() {
        progress(step, "Graded lattice");
        let mut bcs = p.bcs.clone();
        bcs.penal = 1.0;
        let solid_rho: Vec<f32> = p
            .design
            .iter()
            .map(|d| if *d { 1.0 } else { 0.0 })
            .collect();
        bcs.void_cut = 1e-3;
        let solid = ev.solve(Density::Field(&solid_rho), &bcs);
        let (rec, why) = lattice::recommend(&solid, p, rules.build_dir);
        recommendation = Some(format!("{}: {}", rec.name(), why));
        let mut cells = vec![rec];
        if rec != Cell::Gyroid {
            cells.push(Cell::Gyroid);
        } else {
            cells.push(Cell::Octet);
        }
        for cell in cells.into_iter().take(plan.lattice_cells) {
            if ctl.stop() {
                break;
            }
            let h = p.bcs.grid.h;
            // Cells big enough that the thinnest wall at rho_min clears the
            // minimum member, small enough for several across the part.
            let cell_mm = (12.0f64).max(10.0 * rules.min_member_mm).max(4.0 * h);
            let o = LatticeOptions {
                cell,
                cell_mm,
                rho_min: 0.25,
                rho_max: 0.9,
                skin_mm: (2.0 * rules.min_member_mm).max(h),
                target_sf: plan.spec.target_safety_factor,
                target_volume: tv,
                grading_steps: 3,
                sample_mm: (cell_mm / 12.0).max(h / 2.0),
            };
            let mut r = lattice::run(p, ev, &solid, &o, &ctl.inner());
            r.trace.eval_calls += 1; // the shared solid solve
            traces.push(r.trace.clone());
            let keep = keep_sampler(p, r.samples.h);
            // One 7-point smoothing pass softens the skin/cell junctions;
            // lattices are not thickened (it would drift the grade and the
            // mass): thin spots are flagged instead.
            let mut samples = smooth7(&r.samples);
            let (iso, m) = mesh_enforced(&mut samples, tv, rules, &keep, false);
            r.samples = samples;
            let frac = element_fraction(p, &r.samples, iso);
            let stiff = lattice::stiffness_fraction(cell, &frac, &r.is_lattice);
            let (field, broken) = evaluate_connected(p, ev, &frac, &stiff);
            let fin = Finished {
                geometry: CandidateGeometry {
                    mesh: m,
                    samples: r.samples,
                    iso,
                },
                field,
                frac,
                evals: (!broken) as usize,
                broken,
            };
            let c = make_candidate(
                plan,
                Algo::Lattice,
                format!("Graded {} lattice, {:.0} mm cells", cell.name(), cell_mm),
                serde_json::json!({"cell": cell.name(), "cell_mm": cell_mm, "rho_min": o.rho_min, "rho_max": o.rho_max, "skin_mm": o.skin_mm, "recommended": cell == rec}),
                r.trace,
                &fin,
                Some((cell, &r.is_lattice)),
                tv,
            );
            out.push((c, fin.geometry));
            step += 1;
        }
    }
    // 4. GA on a coarser grid, Nelder-Mead polish, re-checked at full size.
    if let (Some(o), false) = (&plan.ga, ctl.stop()) {
        progress(step, "Genetic search");
        let coarse_h = p.bcs.grid.h * 2.0;
        let (coarse, _) = voxel::build(&plan.geometry, coarse_h, plan.material.clone());
        let ok = !coarse.bcs.fixed_dofs.is_empty() && !coarse.bcs.loads.is_empty();
        let (search_p, search_h) = if ok {
            (&coarse, coarse_h)
        } else {
            (p, p.bcs.grid.h)
        };
        let template = Template::new(search_p);
        let mut evr = Evaluator::new(search_p, &template, ev, o.target_sf);
        let gr = ga::run(&mut evr, o, &ctl.inner());
        traces.push(gr.trace.clone());
        step += 1;
        progress(step, "Nelder-Mead polish");
        let mut picks: Vec<(String, Trace, ga::Individual)> =
            vec![("GA best".into(), gr.trace.clone(), gr.ranked[0].clone())];
        for seed in gr.ranked.iter().take(plan.nm_seeds) {
            if ctl.stop() {
                break;
            }
            let nm = nelder_mead::polish(&mut evr, &seed.genes, plan.nm_evals, &ctl.inner());
            traces.push(nm.trace.clone());
            if !picks.iter().any(|(_, _, i)| i.genes == nm.best.genes) {
                picks.push(("GA + Nelder-Mead".into(), nm.trace, nm.best));
            }
        }
        let full_template = Template::new(p);
        let raster = crate::param::Raster::new(p);
        for (label, trace, ind) in picks {
            if ctl.stop() {
                break;
            }
            let x = template.decode(&ind.genes);
            let mut rho = raster.density(&full_template, &x);
            let (reach, _) = crate::param::connected(p, &rho);
            for e in 0..rho.len() {
                if !reach[e] && !p.keep[e] {
                    rho[e] = 0.0;
                }
            }
            // Smooth the 0/1 template a little so the surface does not sit
            // exactly on sample values (no sliver facets, rounded edges).
            let smooth = crate::filter::ConeFilter::new(1.5).average(&p.bcs.grid, &p.design, &rho);
            let fin = finish_density(p, ev, &smooth, None, rules);
            let named: serde_json::Map<String, serde_json::Value> = crate::param::NAMES
                .iter()
                .zip(&x)
                .map(|(n, v)| {
                    (
                        n.to_string(),
                        serde_json::json!((v * 100.0).round() / 100.0),
                    )
                })
                .collect();
            let c = make_candidate(
                plan,
                Algo::Ga,
                format!("Parametric ribs ({label})"),
                serde_json::json!({"parameters": named, "search_element_mm": search_h, "search_mass_g": ind.eval.mass_g, "search_safety_factor": ind.eval.safety_factor}),
                trace,
                &fin,
                None,
                None,
            );
            out.push((c, fin.geometry));
        }
    }
    if ctl.stop() && stopped.is_none() {
        stopped = Some("deadline or cancel".into());
    }
    let mut cands: Vec<Candidate> = out.iter().map(|(c, _)| c.clone()).collect();
    for (i, c) in cands.iter_mut().enumerate() {
        c.id = format!("c{}", i + 1);
    }
    let order_ids: Vec<String> = cands.iter().map(|c| c.id.clone()).collect();
    rank(&mut cands);
    let limit = plan.spec.candidates.clamp(1, 12);
    cands.truncate(limit);
    for c in cands.iter_mut() {
        c.summary = summarise(c);
    }
    // Geometry in ranked order.
    let mut geoms: Vec<Option<CandidateGeometry>> = out.into_iter().map(|(_, g)| Some(g)).collect();
    let geometry: Vec<CandidateGeometry> = cands
        .iter()
        .map(|c| {
            let i = order_ids.iter().position(|id| *id == c.id).unwrap();
            geoms[i].take().unwrap()
        })
        .collect();
    let u = upsample(p);
    let ones: Vec<f64> = p
        .design
        .iter()
        .map(|d| if *d { 1.0 } else { 0.0 })
        .collect();
    let source_samples = density_samples(p, &ones, u);
    let report = StudyReport {
        name: if plan.spec.name.is_empty() {
            "Generative study".into()
        } else {
            plan.spec.name.clone()
        },
        material: plan.material.clone(),
        voxels: plan.voxels.clone(),
        source_mass_g: plan.source_mass_g(),
        target_mass_g: plan.target_mass_g(),
        target_safety_factor: plan.spec.target_safety_factor,
        rules: plan.spec.rules.clone(),
        planned_evals: plan.planned_evals,
        eval_calls: counted.count(),
        solver: eval.name().into(),
        wall_ms: sw.ms(),
        traces,
        candidates: cands,
        lattice_recommendation: recommendation,
        stopped_early: stopped,
    };
    Ok(StudyOutput {
        report,
        geometry,
        source_samples,
    })
}

/// Blend the design space into a candidate: `t` = 0 is the source, 1 the
/// candidate; the surface is the candidate's level of the blended field.
pub fn morph_frame(source: &Samples, cand: &CandidateGeometry, t: f64) -> Mesh {
    let mut s = cand.samples.clone();
    if source.v.len() == s.v.len() {
        let t = t.clamp(0.0, 1.0) as f32;
        for (v, a) in s.v.iter_mut().zip(&source.v) {
            *v = (1.0 - t) * a + t * *v;
        }
        mesh::isosurface(&s, cand.iso)
    } else {
        // Lattice candidates sample on their own grid: show the endpoint.
        if t < 0.5 {
            mesh::isosurface(source, 0.5)
        } else {
            cand.mesh.clone()
        }
    }
}
