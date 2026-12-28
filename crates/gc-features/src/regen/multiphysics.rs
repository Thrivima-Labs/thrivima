//! Multi-physics simulation bridge (thermal, modal, buckling, fatigue, CFD, beam, nonlinear, drop impact).
//!
//! Bridges a regenerated Component (`Regen`) to the pure-Rust solvers in `gc-fea`:
//! builds a `BodyDomain` & tetrahedral volume mesh (reusing `regen/fea.rs`),
//! resolves B-rep face references to face indices, extracts frame members when
//! running `beam` on weldment/frame models, and returns clean JSON summaries.

use super::analysis::mesh_of;
use super::fea::{body_named, freeform, parts_list, study_from_setup, BodyDomain, BUDGET};
use super::{BodyKind, Regen, R};
use gc_fea::beam::{
    solve_beam, BeamDistributedLoad, BeamMember, BeamModel, BeamNodalLoad, BeamSection,
    BeamSupport,
};
use gc_fea::cfd::{run_cfd, BoxFace, CfdConfig, CfdHeatSource};
use gc_fea::fatigue::{run_fatigue, FatigueConfig, MeanStressCriterion};
use gc_fea::linalg::{norm, scale, unit, V3};
use gc_fea::material::{self, Overrides};
use gc_fea::mesh::{self, MeshOptions, TetMesh};
use gc_fea::modal::{solve_buckling, solve_modal};
use gc_fea::nonlinear::{
    solve_drop_impact, solve_nonlinear, DropImpactConfig, NonlinearConfig,
};
use gc_fea::solve::{Fixture, Load, SolveOptions, Study};
use gc_fea::thermal::{default_conductivity_w_mk, solve_thermal, ThermalBc, ThermalStudy};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::time::Instant;

/// Alias matching other `regen/` analysis modules.
pub type RegenOutput = Regen;

/// Default auto-tet targets keep every multi-physics solve snappy (< 5 s).
const AUTO_TETS_THERMAL: usize = 16_000;
const AUTO_TETS_MODAL: usize = 6_000;
const AUTO_TETS_NONLINEAR: usize = 6_000;
const AUTO_TETS_STATIC: usize = 12_000;

/// Multi-physics simulation request dispatched by `kind`.
#[derive(Debug, Clone, Deserialize, Default)]
pub struct MultiphysicsRequest {
    /// Solver kind: `thermal`, `modal`, `buckling`, `fatigue`, `cfd` (or `airflow_cfd`),
    /// `beam`, `nonlinear`, or `drop_impact`.
    pub kind: String,
    /// Target solid part id or name (default: sole solid part in the Component).
    #[serde(default)]
    pub part: Option<String>,
    /// Target tetrahedral element edge length, mm (auto-sized when omitted).
    #[serde(default)]
    pub element_size: Option<f64>,
    /// Material library key (`al6061`, `steel1018`, `pla`, `petg`, `abs`, `asa`, `pa`, `resin`).
    #[serde(default)]
    pub material: Option<String>,
    /// Optional material property overrides.
    #[serde(default)]
    pub overrides: Option<Overrides>,
    /// Stored `fea` collection map from the Component tab (used to inherit fixtures/loads/material).
    #[serde(default)]
    pub setup: Option<Map<String, Value>>,
    /// Solver-specific parameters object.
    #[serde(default)]
    pub params: Map<String, Value>,
    /// Flattened solver-specific parameters (merged with `params` so either layout works).
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl MultiphysicsRequest {
    fn merged_params(&self) -> Map<String, Value> {
        let mut out = self.extra.clone();
        for (k, v) in &self.params {
            out.insert(k.clone(), v.clone());
        }
        out
    }
}

fn r(x: f64, d: i32) -> f64 {
    if !x.is_finite() {
        return x;
    }
    let k = 10f64.powi(d);
    (x * k).round() / k
}

fn rv(v: V3, d: i32) -> [f64; 3] {
    v.map(|x| r(x, d))
}

fn pick_solid_body(rg: &Regen, part: Option<&str>) -> R<usize> {
    if let Some(p) = part.filter(|s| !s.trim().is_empty()) {
        let idx = body_named(rg, p)?;
        if rg.bodies[idx].kind != BodyKind::Solid {
            return Err(format!("part `{}` is not a solid", rg.bodies[idx].name));
        }
        return Ok(idx);
    }
    let solids: Vec<usize> = (0..rg.bodies.len())
        .filter(|&i| rg.bodies[i].kind == BodyKind::Solid)
        .collect();
    match solids.as_slice() {
        [one] => Ok(*one),
        [] => Err("there is no solid part in this Component".into()),
        _ => Err(format!(
            "this Component has multiple solid parts ({}): pass `part` to pick one",
            parts_list(rg)
        )),
    }
}

fn build_tet_mesh(
    rg: &Regen,
    body_idx: usize,
    element_size: Option<f64>,
    auto_tets: usize,
    deadline: Instant,
) -> R<(TetMesh, f64)> {
    let body = &rg.bodies[body_idx];
    let (overlay, _) = mesh_of(body)?;
    let mut domain = BodyDomain::new(&body.shape, &overlay, deadline);
    if freeform(&body.shape) {
        domain = domain.with_parity(&overlay);
    }
    let size = match element_size {
        Some(s) if s.is_finite() && s > 0.0 => s,
        Some(s) => return Err(format!("element_size must be positive, got {s}")),
        None => mesh::size_for(&domain, auto_tets),
    };
    let mo = MeshOptions {
        element_size: size,
        deadline: Some(deadline),
        ..Default::default()
    };
    let m = mesh::build(&domain, &mo).map_err(|e| e.to_string())?;
    Ok((m, size))
}

fn resolve_faces(rg: &Regen, body_idx: usize, v: &Value, what: &str) -> R<Vec<u32>> {
    let items: Vec<&Value> = match v {
        Value::Array(a) => a.iter().collect(),
        Value::String(_) | Value::Number(_) => vec![v],
        _ => return Err(format!("{what}: `faces` must be a face ref or list of face refs")),
    };
    if items.is_empty() {
        return Err(format!("{what}: `faces` cannot be empty"));
    }
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        if let Some(s) = item.as_str() {
            let (bi, fi) = rg
                .find_face(s)
                .ok_or_else(|| format!("{what}: unknown face ref `{s}`"))?;
            if bi != body_idx {
                return Err(format!(
                    "{what}: face `{s}` is on {}, expected {}",
                    rg.bodies[bi].name, rg.bodies[body_idx].name
                ));
            }
            out.push(fi);
        } else if let Some(idx) = item.as_u64() {
            out.push(idx as u32);
        } else {
            return Err(format!("{what}: invalid face ref {item}"));
        }
    }
    Ok(out)
}

fn parse_v3(v: &Value, name: &str) -> R<V3> {
    let a = v
        .as_array()
        .ok_or_else(|| format!("{name} must be [x, y, z]"))?;
    if a.len() != 3 {
        return Err(format!("{name} must have 3 numbers"));
    }
    let x = a[0]
        .as_f64()
        .ok_or_else(|| format!("{name}[0] must be a number"))?;
    let y = a[1]
        .as_f64()
        .ok_or_else(|| format!("{name}[1] must be a number"))?;
    let z = a[2]
        .as_f64()
        .ok_or_else(|| format!("{name}[2] must be a number"))?;
    if !(x.is_finite() && y.is_finite() && z.is_finite()) {
        return Err(format!("{name} must contain finite numbers"));
    }
    Ok([x, y, z])
}

fn parse_dir(v: &Value, default: V3) -> R<V3> {
    if v.is_null() {
        return Ok(default);
    }
    material::parse_up(v)
}

/// Resolve material, fixtures, and loads from either stored `fea` setup or inline params.
fn build_structural_study(
    rg: &Regen,
    req: &MultiphysicsRequest,
    params: &Map<String, Value>,
    require_fixtures: bool,
    require_loads: bool,
) -> R<(usize, Study, Option<f64>)> {
    let mut body_idx: Option<usize> = None;
    let mut fixtures = Vec::new();
    let mut loads = Vec::new();
    let mut setup_mat: Option<material::Resolved> = None;
    let mut setup_up = [0.0, 0.0, 1.0];
    let mut setup_infill = None;
    let mut setup_el_size = None;

    if let Some(setup) = &req.setup {
        if let Ok((b, st, el, _)) = study_from_setup(rg, setup) {
            body_idx = Some(b);
            setup_mat = Some(st.material);
            setup_up = st.up;
            setup_infill = st.infill;
            fixtures = st.fixtures;
            loads = st.loads;
            setup_el_size = el;
        }
    }

    let body = match req.part.as_deref() {
        Some(p) if !p.trim().is_empty() => pick_solid_body(rg, Some(p))?,
        _ => match body_idx {
            Some(b) => b,
            None => pick_solid_body(rg, None)?,
        },
    };

    let mat = if let Some(mkey) = req
        .material
        .as_deref()
        .or_else(|| params.get("material").and_then(Value::as_str))
    {
        let ov = req.overrides.clone().unwrap_or_default();
        material::resolve(mkey, &ov)?
    } else if let Some(m) = setup_mat {
        m
    } else {
        let ov = req.overrides.clone().unwrap_or_default();
        material::resolve("al6061", &ov)?
    };

    // Inline fixtures override stored fixtures when provided.
    if let Some(fx_list) = params.get("fixtures").and_then(Value::as_array) {
        fixtures.clear();
        for (i, fx) in fx_list.iter().enumerate() {
            let label = fx["label"]
                .as_str()
                .or_else(|| fx["name"].as_str())
                .map(str::to_string)
                .unwrap_or_else(|| format!("Fixture {}", i + 1));
            let faces = resolve_faces(rg, body, &fx["faces"], &format!("fixture `{label}`"))?;
            let dofs = match fx["fix"].as_array() {
                Some(arr) if !arr.is_empty() => {
                    let mut d = [false; 3];
                    for v in arr {
                        match v.as_str().unwrap_or("").to_ascii_lowercase().as_str() {
                            "x" => d[0] = true,
                            "y" => d[1] = true,
                            "z" => d[2] = true,
                            "all" => d = [true; 3],
                            _ => {}
                        }
                    }
                    d
                }
                _ => [true; 3],
            };
            fixtures.push(Fixture { label, faces, dofs });
        }
    }

    // Inline loads override stored loads when provided.
    if let Some(ld_list) = params.get("loads").and_then(Value::as_array) {
        loads.clear();
        for (i, ld) in ld_list.iter().enumerate() {
            let label = ld["label"]
                .as_str()
                .or_else(|| ld["name"].as_str())
                .map(str::to_string)
                .unwrap_or_else(|| format!("Load {}", i + 1));
            let ty = ld["type"]
                .as_str()
                .or_else(|| ld["kind"].as_str())
                .unwrap_or("force");
            match ty {
                "force" => {
                    let faces = resolve_faces(rg, body, &ld["faces"], &format!("load `{label}`"))?;
                    let force = if let Some(vec_v) = ld.get("force_n").filter(|v| v.is_array()) {
                        parse_v3(vec_v, "force_n")?
                    } else if let Some(vec_v) = ld.get("force").filter(|v| v.is_array()) {
                        parse_v3(vec_v, "force")?
                    } else {
                        let mag = ld["force_n"]
                            .as_f64()
                            .ok_or_else(|| format!("load `{label}`: force_n is required"))?;
                        let dir = parse_dir(&ld["direction"], [0.0, 0.0, -1.0])?;
                        scale(dir, mag)
                    };
                    loads.push(Load::Force {
                        label,
                        faces,
                        force,
                    });
                }
                "pressure" => {
                    let faces = resolve_faces(rg, body, &ld["faces"], &format!("load `{label}`"))?;
                    let mpa = ld["mpa"]
                        .as_f64()
                        .ok_or_else(|| format!("load `{label}`: mpa is required"))?;
                    loads.push(Load::Pressure { label, faces, mpa });
                }
                "gravity" => {
                    let g = ld["g_m_s2"].as_f64().unwrap_or(9.80665);
                    let dir = parse_dir(&ld["direction"], [0.0, 0.0, -1.0])?;
                    loads.push(Load::Gravity {
                        label,
                        accel: scale(dir, g * 1000.0),
                    });
                }
                "acceleration" => {
                    let a = parse_v3(&ld["vector_m_s2"], "vector_m_s2")?;
                    loads.push(Load::Acceleration {
                        label,
                        accel: scale(a, 1000.0),
                    });
                }
                other => return Err(format!("load `{label}`: unknown type `{other}`")),
            }
        }
    }

    if require_fixtures && fixtures.is_empty() {
        return Err(
            "no fixtures found: add fixtures via add_fea_fixture or pass `fixtures` in params"
                .into(),
        );
    }
    if require_loads && loads.is_empty() {
        return Err(
            "no loads found: add loads via add_fea_load or pass `loads` in params".into(),
        );
    }

    let study = Study {
        material: mat,
        up: setup_up,
        infill: setup_infill,
        fixtures,
        loads,
    };
    Ok((body, study, req.element_size.or(setup_el_size)))
}

// ---------------------------------------------------------------- individual bridges

fn run_thermal_bridge(
    rg: &Regen,
    req: &MultiphysicsRequest,
    params: &Map<String, Value>,
    deadline: Instant,
) -> R<Value> {
    let body = pick_solid_body(rg, req.part.as_deref())?;
    let (tet_mesh, size) =
        build_tet_mesh(rg, body, req.element_size, AUTO_TETS_THERMAL, deadline)?;

    let mat_key = req
        .material
        .as_deref()
        .or_else(|| params.get("material").and_then(Value::as_str))
        .unwrap_or("al6061");
    let conductivity_w_mk = params
        .get("conductivity_w_mk")
        .and_then(Value::as_f64)
        .unwrap_or_else(|| default_conductivity_w_mk(mat_key));

    let mut bcs = Vec::new();
    if let Some(arr) = params.get("bcs").and_then(Value::as_array) {
        for (i, item) in arr.iter().enumerate() {
            let kind = item["kind"]
                .as_str()
                .or_else(|| item["type"].as_str())
                .ok_or_else(|| format!("thermal bc {i}: missing `kind`"))?;
            let label = item["label"]
                .as_str()
                .or_else(|| item["name"].as_str())
                .map(str::to_string)
                .unwrap_or_else(|| format!("{kind} {}", i + 1));
            let faces = resolve_faces(rg, body, &item["faces"], &format!("thermal bc `{label}`"))?;
            match kind {
                "fixed_temp" | "temperature" => {
                    let temp_c = item["temp_c"]
                        .as_f64()
                        .ok_or_else(|| format!("thermal bc `{label}`: temp_c required"))?;
                    bcs.push(ThermalBc::FixedTemp {
                        label,
                        faces,
                        temp_c,
                    });
                }
                "heat_flux" | "flux" => {
                    let flux_w_m2 = item["flux_w_m2"]
                        .as_f64()
                        .ok_or_else(|| format!("thermal bc `{label}`: flux_w_m2 required"))?;
                    bcs.push(ThermalBc::HeatFlux {
                        label,
                        faces,
                        flux_w_m2,
                    });
                }
                "heat_power" | "power" => {
                    let power_w = item["power_w"]
                        .as_f64()
                        .ok_or_else(|| format!("thermal bc `{label}`: power_w required"))?;
                    bcs.push(ThermalBc::HeatPower {
                        label,
                        faces,
                        power_w,
                    });
                }
                "convection" => {
                    let h_w_m2k = item["h_w_m2k"]
                        .as_f64()
                        .ok_or_else(|| format!("thermal bc `{label}`: h_w_m2k required"))?;
                    let ambient_c = item["ambient_c"].as_f64().unwrap_or(25.0);
                    bcs.push(ThermalBc::Convection {
                        label,
                        faces,
                        h_w_m2k,
                        ambient_c,
                    });
                }
                other => {
                    return Err(format!(
                        "thermal bc `{label}`: unknown kind `{other}` (use fixed_temp, heat_flux, heat_power, convection)"
                    ))
                }
            }
        }
    }

    // Also support shorthand top-level convection on all exposed faces when `ambient_h_w_m2k` is set.
    if let Some(h_all) = params.get("ambient_h_w_m2k").and_then(Value::as_f64) {
        if h_all > 0.0 {
            let ambient_c = params
                .get("ambient_c")
                .and_then(Value::as_f64)
                .unwrap_or(25.0);
            let mut all_faces: Vec<u32> = tet_mesh
                .boundary
                .iter()
                .map(|f| f.face)
                .filter(|&f| f != u32::MAX)
                .collect();
            all_faces.sort_unstable();
            all_faces.dedup();
            bcs.push(ThermalBc::Convection {
                label: "Ambient convection".into(),
                faces: all_faces,
                h_w_m2k: h_all,
                ambient_c,
            });
        }
    }

    let study = ThermalStudy {
        conductivity_w_mk,
        bcs,
        heat_gen_w_m3: params.get("heat_gen_w_m3").and_then(Value::as_f64),
        total_power_w: params
            .get("total_power_w")
            .or_else(|| params.get("power_w"))
            .and_then(Value::as_f64),
    };
    let so = SolveOptions {
        deadline: Some(deadline),
        ..Default::default()
    };
    let res = solve_thermal(&tet_mesh, &study, &so).map_err(|e| e.to_string())?;
    let sentence = format!(
        "Thermal steady-state: {:.2}–{:.2} °C (avg {:.2} °C, ΔT {:.2} °C), max heat flux {:.1} W/m²{}.",
        res.min_temp_c,
        res.max_temp_c,
        res.avg_temp_c,
        res.temp_delta_c,
        res.max_heat_flux_w_m2,
        res.thermal_resistance_c_per_w
            .map(|rth| format!(", R_th = {:.3} °C/W", rth))
            .unwrap_or_default()
    );
    Ok(json!({
        "ok": true,
        "kind": "thermal",
        "part": { "id": rg.bodies[body].id, "name": rg.bodies[body].name },
        "element_size_mm": r(size, 3),
        "sentence": sentence,
        "result": res,
    }))
}

fn run_modal_bridge(
    rg: &Regen,
    req: &MultiphysicsRequest,
    params: &Map<String, Value>,
    deadline: Instant,
) -> R<Value> {
    let (body, study, el_size) = build_structural_study(rg, req, params, false, false)?;
    let (tet_mesh, size) = build_tet_mesh(rg, body, el_size, AUTO_TETS_MODAL, deadline)?;
    let n_modes = params
        .get("n_modes")
        .and_then(Value::as_u64)
        .unwrap_or(6) as usize;
    let so = SolveOptions {
        deadline: Some(deadline),
        ..Default::default()
    };
    let res = solve_modal(&tet_mesh, &study, n_modes, &so).map_err(|e| e.to_string())?;
    let f1 = res.modes.first().map(|m| m.frequency_hz).unwrap_or(0.0);
    let sentence = format!(
        "Modal analysis ({} modes, {}): f₁ = {:.2} Hz, mass = {:.3} kg, converged = {}.",
        res.modes.len(),
        if res.free_free { "free-free" } else { "constrained" },
        f1,
        res.total_mass_kg,
        res.converged
    );
    Ok(json!({
        "ok": true,
        "kind": "modal",
        "part": { "id": rg.bodies[body].id, "name": rg.bodies[body].name },
        "material": study.material.key,
        "element_size_mm": r(size, 3),
        "sentence": sentence,
        "result": res,
    }))
}

fn run_buckling_bridge(
    rg: &Regen,
    req: &MultiphysicsRequest,
    params: &Map<String, Value>,
    deadline: Instant,
) -> R<Value> {
    let (body, study, el_size) = build_structural_study(rg, req, params, true, true)?;
    let (tet_mesh, size) = build_tet_mesh(rg, body, el_size, AUTO_TETS_MODAL, deadline)?;
    let n_modes = params
        .get("n_modes")
        .and_then(Value::as_u64)
        .unwrap_or(4) as usize;
    let so = SolveOptions {
        deadline: Some(deadline),
        ..Default::default()
    };
    let res = solve_buckling(&tet_mesh, &study, n_modes, &so).map_err(|e| e.to_string())?;
    let sentence = match res.critical_load_factor {
        Some(lam) => format!(
            "Linear buckling: critical load factor λ_cr = {:.3} ({}).",
            lam,
            if lam < 1.0 {
                "BUCKLES under applied load"
            } else {
                "stable against buckling at 1× applied load"
            }
        ),
        None => "Linear buckling: no positive compressive buckling mode found (structure is in tension).".into(),
    };
    Ok(json!({
        "ok": true,
        "kind": "buckling",
        "part": { "id": rg.bodies[body].id, "name": rg.bodies[body].name },
        "material": study.material.key,
        "element_size_mm": r(size, 3),
        "sentence": sentence,
        "result": res,
    }))
}

fn run_fatigue_bridge(
    rg: &Regen,
    req: &MultiphysicsRequest,
    params: &Map<String, Value>,
    deadline: Instant,
) -> R<Value> {
    let (body, study, el_size) = build_structural_study(rg, req, params, true, true)?;
    let (tet_mesh, size) = build_tet_mesh(rg, body, el_size, AUTO_TETS_STATIC, deadline)?;

    let mut cfg = FatigueConfig::from_material(&study.material);
    if let Some(v) = params.get("ultimate_mpa").and_then(Value::as_f64) {
        cfg.ultimate_mpa = v;
    }
    if let Some(v) = params.get("yield_mpa").and_then(Value::as_f64) {
        cfg.yield_mpa = v;
    }
    if let Some(v) = params.get("endurance_mpa").and_then(Value::as_f64) {
        cfg.endurance_mpa = Some(v);
    }
    if let Some(s) = params.get("criterion").and_then(Value::as_str) {
        cfg.criterion = match s.trim().to_ascii_lowercase().as_str() {
            "goodman" => MeanStressCriterion::Goodman,
            "gerber" => MeanStressCriterion::Gerber,
            "soderberg" => MeanStressCriterion::Soderberg,
            other => {
                return Err(format!(
                    "unknown fatigue criterion `{other}`: use goodman, gerber or soderberg"
                ))
            }
        };
    }
    if let Some(v) = params.get("load_ratio_r").and_then(Value::as_f64) {
        cfg.load_ratio_r = v;
    }
    if let Some(v) = params.get("kt").and_then(Value::as_f64) {
        cfg.kt = v;
    }
    if let Some(v) = params.get("k_surface").and_then(Value::as_f64) {
        cfg.k_surface = v;
    }
    if let Some(v) = params.get("k_size").and_then(Value::as_f64) {
        cfg.k_size = v;
    }
    if let Some(v) = params.get("k_reliability").and_then(Value::as_f64) {
        cfg.k_reliability = v;
    }
    if let Some(v) = params.get("n_endurance").and_then(Value::as_f64) {
        cfg.n_endurance = v;
    }

    let so = SolveOptions {
        deadline: Some(deadline),
        ..Default::default()
    };
    let (_sol, res) = run_fatigue(&tet_mesh, &study, &cfg, &so).map_err(|e| e.to_string())?;
    let sentence = if res.infinite_life {
        format!(
            "S-N Fatigue ({:?}, R={:.2}): INFINITE LIFE (min fatigue SF = {:.2}, max stress = {:.1} MPa, 100% elements infinite life).",
            res.criterion, res.load_ratio_r, res.min_fatigue_sf, res.max_stress_mpa
        )
    } else {
        format!(
            "S-N Fatigue ({:?}, R={:.2}): min life = {:.2e} cycles (log10 N = {:.2}), min fatigue SF = {:.2} at {:?} mm ({:.1}% elements infinite life).",
            res.criterion,
            res.load_ratio_r,
            res.min_cycles,
            res.min_log10_cycles,
            res.min_fatigue_sf,
            rv(res.critical_location_mm, 1),
            res.infinite_life_pct
        )
    };
    Ok(json!({
        "ok": true,
        "kind": "fatigue",
        "part": { "id": rg.bodies[body].id, "name": rg.bodies[body].name },
        "material": study.material.key,
        "element_size_mm": r(size, 3),
        "sentence": sentence,
        "result": res,
    }))
}

fn run_cfd_bridge(
    rg: &Regen,
    req: &MultiphysicsRequest,
    params: &Map<String, Value>,
    deadline: Instant,
) -> R<Value> {
    let body = pick_solid_body(rg, req.part.as_deref())?;
    let (overlay, _) = mesh_of(&rg.bodies[body])?;
    let mut domain = BodyDomain::new(&rg.bodies[body].shape, &overlay, deadline);
    if freeform(&rg.bodies[body].shape) {
        domain = domain.with_parity(&overlay);
    }

    let inlet_face = match params.get("inlet_face").and_then(Value::as_str) {
        Some(s) => BoxFace::parse(s).map_err(|e| e.to_string())?,
        None => BoxFace::NegX,
    };
    let outlet_face = match params.get("outlet_face").and_then(Value::as_str) {
        Some(s) => BoxFace::parse(s).map_err(|e| e.to_string())?,
        None => inlet_face.opposite(),
    };
    let inlet_velocity_m_s = params
        .get("inlet_velocity_m_s")
        .and_then(Value::as_f64)
        .unwrap_or(2.0);
    let inlet_temp_c = params
        .get("inlet_temp_c")
        .and_then(Value::as_f64)
        .unwrap_or(25.0);
    let resolution = params
        .get("resolution")
        .and_then(Value::as_u64)
        .unwrap_or(24) as usize;
    let max_steps = params
        .get("max_steps")
        .and_then(Value::as_u64)
        .unwrap_or(320) as usize;
    let padding_mm = params
        .get("padding_mm")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);

    let mut heat_sources = Vec::new();
    if let Some(arr) = params.get("heat_sources").and_then(Value::as_array) {
        for (i, hs) in arr.iter().enumerate() {
            let label = hs["label"]
                .as_str()
                .map(str::to_string)
                .unwrap_or_else(|| format!("Heat source {}", i + 1));
            let center_mm = parse_v3(
                hs.get("center_mm")
                    .or_else(|| hs.get("center"))
                    .unwrap_or(&Value::Null),
                "heat_source.center_mm",
            )?;
            let radius_mm = hs["radius_mm"].as_f64().unwrap_or(10.0);
            let power_w = hs["power_w"]
                .as_f64()
                .ok_or_else(|| format!("heat source `{label}`: power_w required"))?;
            heat_sources.push(CfdHeatSource {
                label,
                center_mm,
                radius_mm,
                power_w,
            });
        }
    }

    let cfg = CfdConfig {
        inlet_face,
        outlet_face,
        inlet_velocity_m_s,
        inlet_temp_c,
        heat_sources,
        resolution,
        max_steps,
        padding_mm,
    };
    let res = run_cfd(&domain, &cfg).map_err(|e| e.to_string())?;
    let sentence = format!(
        "3D Airflow CFD ({}×{}×{}): max vel {:.2} m/s, ΔP = {:.2} Pa, flow = {:.1} L/min ({:.2} CFM), outlet temp = {:.1} °C, peak air = {:.1} °C, stagnation = {:.0}%.",
        res.grid[0],
        res.grid[1],
        res.grid[2],
        res.max_velocity_m_s,
        res.pressure_drop_pa,
        res.inlet_flow_l_min,
        res.flow_rate_cfm,
        res.outlet_mean_temp_c,
        res.peak_air_temp_c,
        res.stagnation_fraction * 100.0
    );
    Ok(json!({
        "ok": true,
        "kind": "cfd",
        "part": { "id": rg.bodies[body].id, "name": rg.bodies[body].name },
        "sentence": sentence,
        "result": res,
    }))
}

fn parse_section(v: &Value) -> R<BeamSection> {
    if let Ok(sec) = serde_json::from_value::<BeamSection>(v.clone()) {
        return Ok(sec);
    }
    let kind = v["kind"]
        .as_str()
        .or_else(|| v["type"].as_str())
        .unwrap_or("rect");
    match kind {
        "rect" | "rectangle" => Ok(BeamSection::Rect {
            width_mm: v["width_mm"].as_f64().unwrap_or(20.0),
            height_mm: v["height_mm"].as_f64().unwrap_or(40.0),
        }),
        "tube" | "shs" | "rhs" => Ok(BeamSection::Tube {
            width_mm: v["width_mm"].as_f64().unwrap_or(40.0),
            height_mm: v["height_mm"].as_f64().unwrap_or(40.0),
            wall_mm: v["wall_mm"].as_f64().unwrap_or(3.0),
        }),
        "pipe" | "round" => Ok(BeamSection::Pipe {
            outer_diameter_mm: v["outer_diameter_mm"].as_f64().unwrap_or(30.0),
            wall_mm: v["wall_mm"].as_f64().unwrap_or(3.0),
        }),
        "i_beam" | "ibeam" => Ok(BeamSection::IBeam {
            height_mm: v["height_mm"].as_f64().unwrap_or(100.0),
            width_mm: v["width_mm"].as_f64().unwrap_or(60.0),
            flange_mm: v["flange_mm"].as_f64().unwrap_or(8.0),
            web_mm: v["web_mm"].as_f64().unwrap_or(5.0),
        }),
        other => Err(format!("unknown beam section kind `{other}`")),
    }
}

/// Extract a 1D beam graph from weldment/frame members stored in `rg.r6.members`.
fn extract_frame_members(rg: &Regen, default_section: &BeamSection) -> R<(Vec<V3>, Vec<BeamMember>)> {
    let mut nodes: Vec<V3> = Vec::new();
    let mut members: Vec<BeamMember> = Vec::new();
    let snap_tol = 1.0; // merge endpoints within 1 mm into shared joints
    let mut intern = |p: V3| -> usize {
        for (i, q) in nodes.iter().enumerate() {
            if norm([p[0] - q[0], p[1] - q[1], p[2] - q[2]]) <= snap_tol {
                return i;
            }
        }
        nodes.push(p);
        nodes.len() - 1
    };

    for (body_id, m) in &rg.r6.members {
        if m.kind == "end_cap" || m.kind == "gusset" {
            continue;
        }
        let Some([p0, p1]) = m.ends else {
            continue;
        };
        let i0 = intern(p0);
        let i1 = intern(p1);
        if i0 == i1 {
            continue;
        }
        members.push(BeamMember {
            label: if !m.label.is_empty() {
                m.label.clone()
            } else {
                body_id.clone()
            },
            start_node: i0,
            end_node: i1,
            section: default_section.clone(),
            up: None,
        });
    }
    if members.is_empty() {
        return Err(
            "no frame members found in this Component: pass explicit `nodes` and `members` or create a Frame feature first".into(),
        );
    }
    Ok((nodes, members))
}

fn run_beam_bridge(rg: &Regen, req: &MultiphysicsRequest, params: &Map<String, Value>) -> R<Value> {
    let mat_key = req
        .material
        .as_deref()
        .or_else(|| params.get("material").and_then(Value::as_str))
        .unwrap_or("steel1018");
    let mat = material::resolve(mat_key, &req.overrides.clone().unwrap_or_default())?;

    let e_mpa = params
        .get("e_mpa")
        .and_then(Value::as_f64)
        .unwrap_or(mat.e_xy_mpa.value);
    let poisson = params
        .get("poisson")
        .and_then(Value::as_f64)
        .unwrap_or(mat.poisson_xy.value);
    let yield_mpa = params
        .get("yield_mpa")
        .and_then(Value::as_f64)
        .unwrap_or(mat.yield_xy_mpa.value);

    let default_section = match params.get("section") {
        Some(v) if !v.is_null() => parse_section(v)?,
        _ => BeamSection::Tube {
            width_mm: 40.0,
            height_mm: 40.0,
            wall_mm: 3.0,
        },
    };

    let (nodes, members) = if let (Some(n_arr), Some(m_arr)) = (
        params.get("nodes").and_then(Value::as_array),
        params.get("members").and_then(Value::as_array),
    ) {
        let mut nodes = Vec::with_capacity(n_arr.len());
        for (i, nv) in n_arr.iter().enumerate() {
            nodes.push(parse_v3(nv, &format!("nodes[{i}]"))?);
        }
        let mut members = Vec::with_capacity(m_arr.len());
        for (i, mv) in m_arr.iter().enumerate() {
            let label = mv["label"]
                .as_str()
                .map(str::to_string)
                .unwrap_or_else(|| format!("Member {}", i + 1));
            let start_node = mv["start_node"]
                .as_u64()
                .or_else(|| mv["start"].as_u64())
                .ok_or_else(|| format!("member `{label}`: start_node required"))?
                as usize;
            let end_node = mv["end_node"]
                .as_u64()
                .or_else(|| mv["end"].as_u64())
                .ok_or_else(|| format!("member `{label}`: end_node required"))?
                as usize;
            let section = match mv.get("section") {
                Some(sv) if !sv.is_null() => parse_section(sv)?,
                _ => default_section.clone(),
            };
            let up = mv
                .get("up")
                .filter(|v| !v.is_null())
                .map(|v| parse_v3(v, "member.up"))
                .transpose()?;
            members.push(BeamMember {
                label,
                start_node,
                end_node,
                section,
                up,
            });
        }
        (nodes, members)
    } else {
        extract_frame_members(rg, &default_section)?
    };

    let mut supports = Vec::new();
    if let Some(s_arr) = params.get("supports").and_then(Value::as_array) {
        for (i, sv) in s_arr.iter().enumerate() {
            let node = sv["node"]
                .as_u64()
                .ok_or_else(|| format!("supports[{i}]: node index required"))?
                as usize;
            let kind = sv["kind"]
                .as_str()
                .or_else(|| sv["type"].as_str())
                .unwrap_or("fixed");
            let sup = match kind {
                "pinned" | "pin" => BeamSupport::pinned(node),
                "fixed" => BeamSupport::fixed(node),
                "custom" => {
                    let fd = sv["fixed_disp"]
                        .as_array()
                        .and_then(|a| {
                            if a.len() == 3 {
                                Some([
                                    a[0].as_bool().unwrap_or(false),
                                    a[1].as_bool().unwrap_or(false),
                                    a[2].as_bool().unwrap_or(false),
                                ])
                            } else {
                                None
                            }
                        })
                        .unwrap_or([true; 3]);
                    let fr = sv["fixed_rot"]
                        .as_array()
                        .and_then(|a| {
                            if a.len() == 3 {
                                Some([
                                    a[0].as_bool().unwrap_or(false),
                                    a[1].as_bool().unwrap_or(false),
                                    a[2].as_bool().unwrap_or(false),
                                ])
                            } else {
                                None
                            }
                        })
                        .unwrap_or([false; 3]);
                    BeamSupport {
                        node,
                        fixed_disp: fd,
                        fixed_rot: fr,
                    }
                }
                other => {
                    return Err(format!(
                        "supports[{i}]: unknown kind `{other}` (use fixed, pinned or custom)"
                    ))
                }
            };
            supports.push(sup);
        }
    }

    let mut nodal_loads = Vec::new();
    if let Some(l_arr) = params.get("nodal_loads").and_then(Value::as_array) {
        for (i, lv) in l_arr.iter().enumerate() {
            let node = lv["node"]
                .as_u64()
                .ok_or_else(|| format!("nodal_loads[{i}]: node index required"))?
                as usize;
            let force_n = match lv.get("force_n") {
                Some(v) if !v.is_null() => parse_v3(v, "nodal_loads.force_n")?,
                _ => [0.0; 3],
            };
            let moment_n_mm = match lv.get("moment_n_mm") {
                Some(v) if !v.is_null() => parse_v3(v, "nodal_loads.moment_n_mm")?,
                _ => [0.0; 3],
            };
            nodal_loads.push(BeamNodalLoad {
                node,
                force_n,
                moment_n_mm,
            });
        }
    }

    let mut distributed_loads = Vec::new();
    if let Some(d_arr) = params.get("distributed_loads").and_then(Value::as_array) {
        for (i, dv) in d_arr.iter().enumerate() {
            let member = dv["member"]
                .as_u64()
                .ok_or_else(|| format!("distributed_loads[{i}]: member index required"))?
                as usize;
            let load_n_per_mm = parse_v3(&dv["load_n_per_mm"], "distributed_loads.load_n_per_mm")?;
            distributed_loads.push(BeamDistributedLoad {
                member,
                load_n_per_mm,
            });
        }
    }

    let model = BeamModel {
        nodes,
        members,
        supports,
        nodal_loads,
        distributed_loads,
        e_mpa,
        poisson,
        yield_mpa,
    };
    let res = solve_beam(&model).map_err(|e| e.to_string())?;
    let sentence = format!(
        "3D Beam/Frame ({} nodes, {} members): max disp = {:.3} mm, max von Mises = {:.1} MPa, min SF = {:.2} (utilization {:.0}%).",
        res.nodes,
        res.members_count,
        res.max_displacement_mm,
        res.max_von_mises_mpa,
        res.min_safety_factor,
        res.max_utilization * 100.0
    );
    Ok(json!({
        "ok": true,
        "kind": "beam",
        "material": mat.key,
        "sentence": sentence,
        "result": res,
    }))
}

fn run_nonlinear_bridge(
    rg: &Regen,
    req: &MultiphysicsRequest,
    params: &Map<String, Value>,
    deadline: Instant,
) -> R<Value> {
    let (body, study, el_size) = build_structural_study(rg, req, params, true, true)?;
    let (tet_mesh, size) = build_tet_mesh(rg, body, el_size, AUTO_TETS_NONLINEAR, deadline)?;
    let cfg = NonlinearConfig {
        yield_mpa: params.get("yield_mpa").and_then(Value::as_f64),
        tangent_modulus_mpa: params.get("tangent_modulus_mpa").and_then(Value::as_f64),
        n_steps: params.get("n_steps").and_then(Value::as_u64).unwrap_or(5) as usize,
        max_iter_per_step: params
            .get("max_iter_per_step")
            .and_then(Value::as_u64)
            .unwrap_or(15) as usize,
        tol: params.get("tol").and_then(Value::as_f64).unwrap_or(1e-3),
    };
    let so = SolveOptions {
        deadline: Some(deadline),
        ..Default::default()
    };
    let res = solve_nonlinear(&tet_mesh, &study, &cfg, &so).map_err(|e| e.to_string())?;
    let sentence = format!(
        "Nonlinear elasto-plastic: max von Mises = {:.1} MPa (yield {:.1} MPa), max disp = {:.3} mm, peak plastic strain = {:.5}, yielded volume = {:.1}%, yield SF = {:.2}.",
        res.max_von_mises_mpa,
        res.yield_mpa,
        res.max_displacement_mm,
        res.peak_plastic_strain,
        res.yielded_volume_pct,
        res.yield_safety_factor
    );
    Ok(json!({
        "ok": true,
        "kind": "nonlinear",
        "part": { "id": rg.bodies[body].id, "name": rg.bodies[body].name },
        "material": study.material.key,
        "element_size_mm": r(size, 3),
        "sentence": sentence,
        "result": res,
    }))
}

fn run_drop_impact_bridge(
    rg: &Regen,
    req: &MultiphysicsRequest,
    params: &Map<String, Value>,
    deadline: Instant,
) -> R<Value> {
    let (body, study, el_size) = build_structural_study(rg, req, params, false, false)?;
    let (tet_mesh, size) = build_tet_mesh(rg, body, el_size, AUTO_TETS_STATIC, deadline)?;
    let drop_height_mm = params
        .get("drop_height_mm")
        .and_then(Value::as_f64)
        .unwrap_or(1000.0);
    let impact_direction = match params.get("impact_direction") {
        Some(v) if !v.is_null() => unit(parse_dir(v, [0.0, 0.0, -1.0])?)
            .ok_or("impact_direction cannot be zero")?,
        _ => [0.0, 0.0, -1.0],
    };
    let cfg = DropImpactConfig {
        drop_height_mm,
        impact_direction,
        impact_duration_ms: params.get("impact_duration_ms").and_then(Value::as_f64),
        contact_stiffness_n_per_mm: params
            .get("contact_stiffness_n_per_mm")
            .and_then(Value::as_f64),
        run_plastic_check: params
            .get("run_plastic_check")
            .and_then(Value::as_bool)
            .unwrap_or(true),
        tangent_modulus_ratio: params
            .get("tangent_modulus_ratio")
            .and_then(Value::as_f64)
            .unwrap_or(0.05),
    };
    let so = SolveOptions {
        deadline: Some(deadline),
        ..Default::default()
    };
    let res = solve_drop_impact(&tet_mesh, &study, &cfg, &so).map_err(|e| e.to_string())?;
    Ok(json!({
        "ok": true,
        "kind": "drop_impact",
        "part": { "id": rg.bodies[body].id, "name": rg.bodies[body].name },
        "material": study.material.key,
        "element_size_mm": r(size, 3),
        "sentence": res.verdict.clone(),
        "result": res,
    }))
}

/// Dispatch and execute any multi-physics simulation against a regenerated Component.
pub fn run_multiphysics(regen: &RegenOutput, req: &MultiphysicsRequest) -> Result<Value, String> {
    let deadline = Instant::now() + BUDGET;
    let params = req.merged_params();
    match req.kind.trim().to_ascii_lowercase().as_str() {
        "thermal" => run_thermal_bridge(regen, req, &params, deadline),
        "modal" => run_modal_bridge(regen, req, &params, deadline),
        "buckling" => run_buckling_bridge(regen, req, &params, deadline),
        "fatigue" => run_fatigue_bridge(regen, req, &params, deadline),
        "cfd" | "airflow_cfd" | "airflow" => run_cfd_bridge(regen, req, &params, deadline),
        "beam" | "frame" => run_beam_bridge(regen, req, &params),
        "nonlinear" | "elasto_plastic" => run_nonlinear_bridge(regen, req, &params, deadline),
        "drop_impact" | "drop" | "impact" => run_drop_impact_bridge(regen, req, &params, deadline),
        other => Err(format!(
            "unknown multiphysics kind `{other}`: use thermal, modal, buckling, fatigue, cfd, beam, nonlinear or drop_impact"
        )),
    }
}
