//! One analysis end to end: mesh, solve, evaluate, and the summary an agent
//! or a person reads (numbers with units and where they are).

use crate::elastic::von_mises;
use crate::field::{nodal, Sampler};
use crate::linalg::{dot, norm, V3};
use crate::mesh::{self, Domain, MeshOptions, TetMesh};
use crate::print::{self, Candidate, Evaluation, Strengths};
use crate::solve::{self, Load, Solution, SolveOptions, Study};
use crate::FeaError;
use serde_json::{json, Value};
use std::time::Instant;

pub struct Run {
    pub mesh: TetMesh,
    pub sol: Solution,
    pub eval: Evaluation,
    pub study: Study,
    pub mesh_ms: f64,
    pub total_ms: f64,
}

pub fn run(
    domain: &dyn Domain,
    study: Study,
    mo: &MeshOptions,
    so: &SolveOptions,
) -> Result<Run, FeaError> {
    let t0 = Instant::now();
    let mut mo = mo.clone();
    mo.depth = mo.depth || study.infill.is_some();
    let mesh = mesh::build(domain, &mo)?;
    let mesh_ms = t0.elapsed().as_secs_f64() * 1e3;
    let sol = solve::solve(&mesh, &study, so)?;
    let eval = print::evaluate(
        &mesh,
        &sol.material_stress,
        study.up,
        &Strengths::of(&study.material),
    );
    Ok(Run {
        mesh,
        sol,
        eval,
        study,
        mesh_ms,
        total_ms: t0.elapsed().as_secs_f64() * 1e3,
    })
}

fn r(x: f64, d: i32) -> f64 {
    let k = 10f64.powi(d);
    (x * k).round() / k
}
fn rv(v: V3, d: i32) -> [f64; 3] {
    v.map(|x| r(x, d))
}
/// Three significant figures (stresses and deflections span decades).
fn sig(x: f64) -> f64 {
    if x == 0.0 || !x.is_finite() {
        return x;
    }
    let d = 2 - x.abs().log10().floor() as i32;
    r(x, d.max(0))
}

fn spot_json(s: &print::Spot) -> Value {
    json!({
        "element": s.element,
        "at_mm": rv(s.at, 2),
        "print_height_mm": r(s.print_height_mm, 2),
        "von_mises_mpa": sig(s.von_mises_mpa),
        "across_layers_mpa": sig(s.sigma_across_layers_mpa),
        "shear_between_layers_mpa": sig(s.shear_between_layers_mpa),
        "safety_factor": r(s.safety_factor, 2),
        "governed_by": s.mode,
    })
}

impl Run {
    pub fn max_von_mises(&self) -> (usize, f64) {
        self.sol
            .material_stress
            .iter()
            .map(von_mises)
            .enumerate()
            .fold((0, 0.0), |b, (i, v)| if v > b.1 { (i, v) } else { b })
    }

    pub fn max_deflection(&self) -> (usize, f64) {
        self.sol
            .disp
            .iter()
            .map(|d| norm(*d))
            .enumerate()
            .fold((0, 0.0), |b, (i, v)| if v > b.1 { (i, v) } else { b })
    }

    /// The numbers, for people and agents.
    pub fn summary(&self) -> Value {
        let m = &self.study.material;
        let (ve, vm) = self.max_von_mises();
        let (dn, dmax) = self.max_deflection();
        let ev = &self.eval;
        let crit = &ev.critical;
        let rep = &self.mesh.report;
        let applied = self.sol.applied;
        let imbalance = norm([
            applied[0] + self.sol.reaction[0],
            applied[1] + self.sol.reaction[1],
            applied[2] + self.sol.reaction[2],
        ]);
        let mut notes = vec![
            "Linear static, small strain: valid while deflections stay small and the stress stays below the strength.".to_string(),
            "Linear tetrahedra are stiff in bending: on a coarse mesh deflection is under-predicted (see the crate's cantilever test); refine element_size to check the numbers move by little.".to_string(),
        ];
        if let Some(e) = rep.volume_error_pct {
            notes.push(format!(
                "Voxel mesh: its volume differs from the part's by {:+.2} %; {} of {} boundary nodes were fitted to the surface, the rest sit within {:.2} mm of it.",
                e, rep.snapped_nodes, rep.boundary_nodes, rep.max_surface_gap
            ));
        }
        if rep.dropped_islands > 0 {
            notes.push(format!("{} island(s) of {} cells ({:.1} mm³) joined to the part only by an edge or corner were left out; a smaller element size keeps them.", rep.dropped_islands, rep.dropped_cells, rep.dropped_volume));
        }
        if let Some(inf) = &self.study.infill {
            notes.push(format!(
                "Infill model (approximate): material within {:.2} mm ({} walls × {:.2} mm) of the surface is solid, the rest is {:.0} % infill; stiffness by the Voigt rule of mixtures (an upper bound), and stress in the printed material is σ / solid fraction.",
                inf.wall_thickness, inf.walls, inf.line_width, inf.infill * 100.0
            ));
        } else {
            notes.push("Solid (100 % infill) assumed: no wall/infill correction applied.".into());
        }
        if !m.printed {
            notes.push(format!("{} is not printed: its across-layer values equal the in-plane ones, so the criterion is plain von Mises.", m.name));
        }
        let sentence = format!(
            "Lowest safety factor {:.2} at {:.1} mm of print height (band {:.1}–{:.1} mm, at ({:.1}, {:.1}, {:.1}) mm), governed by {}. Max von Mises {} MPa, max deflection {} mm.",
            ev.min_safety_factor,
            crit.print_height_mm,
            ev.critical_band.from_mm,
            ev.critical_band.to_mm,
            crit.at[0],
            crit.at[1],
            crit.at[2],
            crit.mode.words(),
            sig(vm),
            sig(dmax)
        );
        json!({
            "sentence": sentence,
            "max_von_mises": { "mpa": sig(vm), "at_mm": rv(self.mesh.centroid(ve), 2), "element": ve },
            "max_deflection": { "mm": sig(dmax), "at_mm": rv(self.mesh.nodes[dn], 2), "vector_mm": self.sol.disp[dn].map(sig), "node": dn },
            "min_safety_factor": { "value": r(ev.min_safety_factor, 2), "at_mm": rv(crit.at, 2), "governed_by": crit.mode, "element": crit.element },
            "critical_layer_band": {
                "from_mm": r(ev.critical_band.from_mm, 2),
                "to_mm": r(ev.critical_band.to_mm, 2),
                "height_mm": r(crit.print_height_mm, 2),
                "band_mm": r(ev.band_mm, 2),
                "print_height_total_mm": r(ev.print_height_mm, 2),
                "element": crit.element,
                "at_mm": rv(crit.at, 2),
                "safety_factor": r(crit.safety_factor, 2),
                "across_layers_mpa": sig(crit.sigma_across_layers_mpa),
                "shear_between_layers_mpa": sig(crit.shear_between_layers_mpa),
                "governed_by": crit.mode,
            },
            "worst_elements": ev.worst.iter().map(spot_json).collect::<Vec<_>>(),
            "print": {
                "up": rv(self.study.up, 4),
                "infill": self.study.infill,
            },
            "material": m,
            "criterion": "u = max(√((max(σ_nn,0)/Y_z)² + (τ_layer/S_z)²), σ_vm/Y_xy), S_z = Y_z/√3; safety factor = 1/u (capped at 100)",
            "equilibrium": {
                "applied_n": rv(applied, 4),
                "reaction_n": rv(self.sol.reaction, 4),
                "imbalance_n": sig(imbalance),
            },
            "coverage": self.sol.coverage,
            "mesh": rep,
            "solver": {
                "method": self.sol.stats.method,
                "iterations": self.sol.stats.iterations,
                "relative_residual": self.sol.stats.relative_residual,
                "free_dofs": self.sol.free_dofs,
                "nonzeros": self.sol.nnz,
            },
            "timings_ms": {
                "mesh": r(self.mesh_ms, 1),
                "assemble": r(self.sol.timings.assemble_ms, 1),
                "solve": r(self.sol.timings.solve_ms, 1),
                "stress": r(self.sol.timings.stress_ms, 1),
                "total": r(self.total_ms, 1),
            },
            "notes": notes,
        })
    }

    /// Fields at display vertices (f32, one value per vertex; displacement three).
    pub fn fields_on(&self, positions: &[f32]) -> Result<DisplayFields, FeaError> {
        let k = Strengths::of(&self.study.material);
        let nf = nodal(&self.sol.node_stress, &self.sol.disp, self.study.up, &k);
        let s = Sampler::new(&self.mesh, positions)?;
        let out = DisplayFields {
            von_mises: s.scalar(&self.mesh, &nf.von_mises),
            displacement_mag: s.scalar(&self.mesh, &nf.displacement_mag),
            safety_factor: s.scalar(&self.mesh, &nf.safety_factor),
            sigma_layer: s.scalar(&self.mesh, &nf.sigma_layer),
            displacement: s.vector(&self.mesh, &nf.displacement),
        };
        for (name, v) in [
            ("von Mises", &out.von_mises),
            ("displacement", &out.displacement_mag),
            ("safety factor", &out.safety_factor),
            ("layer stress", &out.sigma_layer),
            ("displacement vector", &out.displacement),
        ] {
            if v.iter().any(|x| !x.is_finite()) {
                return Err(FeaError::NonFinite(format!("the {name} field")));
            }
        }
        Ok(out)
    }

    /// Candidate orientations by rotating the layer normal; the best one is
    /// re-solved (when the stiffness is anisotropic) to measure what the
    /// rotation-only answer leaves out.
    pub fn orientation_study(
        &self,
        candidates: &[Candidate],
        verify: bool,
        so: &SolveOptions,
    ) -> Result<Value, FeaError> {
        let t0 = Instant::now();
        let k = Strengths::of(&self.study.material);
        let st = print::orientation_study(
            &self.mesh,
            &self.sol.material_stress,
            &k,
            self.study.up,
            candidates,
        );
        let study_ms = t0.elapsed().as_secs_f64() * 1e3;
        let best = &st.rows[st.best];
        let cur = &st.current;
        let ratio = best.min_safety_factor / cur.min_safety_factor.max(1e-12);
        let anisotropic = (self.study.material.e_z_mpa.value - self.study.material.e_xy_mpa.value)
            .abs()
            > 1e-9 * self.study.material.e_xy_mpa.value;
        let same = dot(best.up, cur.up).abs() > 1.0 - 1e-9;
        let mut verified = Value::Null;
        if verify && anisotropic && !same {
            let t1 = Instant::now();
            let mut s2 = self.study.clone();
            s2.up = best.up;
            let sol2 = solve::solve(&self.mesh, &s2, so)?;
            let ev2 = print::evaluate(&self.mesh, &sol2.material_stress, best.up, &k);
            let diff = (ev2.min_safety_factor - best.min_safety_factor)
                / best.min_safety_factor.max(1e-12)
                * 100.0;
            verified = json!({
                "re_solved_safety_factor": r(ev2.min_safety_factor, 3),
                "rotation_only_safety_factor": r(best.min_safety_factor, 3),
                "difference_pct": r(diff, 2),
                "ms": r(t1.elapsed().as_secs_f64() * 1e3, 1),
                "why": "the stiffness is anisotropic (E across layers differs), so re-orienting moves stress a little; this re-solve measures how much",
            });
        }
        let sentence = if same || ratio <= 1.0 + 1e-6 {
            format!(
                "Keep the orientation as set up: no candidate beats safety factor {:.2} (critical at {:.1} mm of print height, governed by {}).",
                cur.min_safety_factor,
                cur.critical_height_mm,
                cur.mode_words()
            )
        } else {
            format!(
                "Best orientation: {}. The safety factor goes {:.2} → {:.2} (×{:.2}); the weakest spot moves to {:.1} mm of print height, governed by {} (it was {}).",
                best.label,
                cur.min_safety_factor,
                best.min_safety_factor,
                ratio,
                best.critical_height_mm,
                best.mode_words(),
                cur.mode_words()
            )
        };
        let rows: Vec<Value> = st
            .rows
            .iter()
            .map(|row| {
                json!({
                    "label": row.label,
                    "up": rv(row.up, 4),
                    "min_safety_factor": r(row.min_safety_factor, 3),
                    "vs_current": r(row.min_safety_factor / cur.min_safety_factor.max(1e-12), 3),
                    "critical_height_mm": r(row.critical_height_mm, 2),
                    "print_height_mm": r(row.print_height_mm, 2),
                    "governed_by": row.mode,
                    "same_layers_as": row.same_layers_as,
                })
            })
            .collect();
        Ok(json!({
            "sentence": sentence,
            "current": { "up": rv(cur.up, 4), "min_safety_factor": r(cur.min_safety_factor, 3), "critical_height_mm": r(cur.critical_height_mm, 2), "governed_by": cur.mode },
            "best": { "label": best.label, "up": rv(best.up, 4), "min_safety_factor": r(best.min_safety_factor, 3), "improvement": r(ratio, 3) },
            "candidates": rows,
            "verified": verified,
            "method": "the solved stress tensor re-evaluated in each candidate's layer frame (loads and fixtures stay in the part frame), no re-solve per candidate",
            "ms": r(study_ms, 2),
        }))
    }

    /// The load list in words (for the run's echo).
    pub fn loads_in_words(&self) -> Vec<String> {
        self.study
            .loads
            .iter()
            .map(|l| match l {
                Load::Force { label, force, .. } => format!(
                    "{label}: force ({:.1}, {:.1}, {:.1}) N",
                    force[0], force[1], force[2]
                ),
                Load::Pressure { label, mpa, .. } => format!("{label}: pressure {mpa} MPa"),
                Load::Gravity { label, accel } => {
                    format!("{label}: gravity {:.3} m/s²", norm(*accel) / 1000.0)
                }
                Load::Acceleration { label, accel } => {
                    format!("{label}: acceleration {:.3} m/s²", norm(*accel) / 1000.0)
                }
            })
            .collect()
    }
}

impl print::StudyRow {
    pub fn mode_words(&self) -> &'static str {
        self.mode.words()
    }
}

pub struct DisplayFields {
    pub von_mises: Vec<f32>,
    pub displacement_mag: Vec<f32>,
    pub safety_factor: Vec<f32>,
    pub sigma_layer: Vec<f32>,
    pub displacement: Vec<f32>,
}
